/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * M3U8 影片下載工具
 * 基於 get-m3u8 專案的核心功能改編
 */

import CryptoJS from 'crypto-js';

import {
  stripAdSegmentsByMediaProfile,
  stripAdSegmentsFromM3U8,
} from './ad-filter';
import { inferHeightFromBitrate } from './hls-quality';
import { StreamingTransmuxer, transmuxTSToMP4 } from './mp4-transmuxer';
import type { DirectoryHandleLike } from './stream-saver-fallback';
import { fetchMediaUrl } from './url-guard';
import {
  type SegmentByteRange,
  byteRangeHeader,
  parseByteRange,
  readByteRangeResponse,
} from './video-byte-range';
import { probeSegmentProfileCacheFirst } from './video-cache';

export type StreamSaverMode = 'disabled' | 'service-worker' | 'file-system';

/**
 * 暫停/恢復控制器
 * 用於控制下載任務的暫停和恢復，而不是直接銷燬下載執行緒
 */
export class PauseResumeController {
  private isPaused = false;
  private resumeResolve: (() => void) | null = null;
  private pausePromise: Promise<void> | null = null;

  pause() {
    if (!this.isPaused) {
      this.isPaused = true;
      this.pausePromise = new Promise<void>((resolve) => {
        this.resumeResolve = resolve;
      });
    }
  }

  resume() {
    if (this.isPaused && this.resumeResolve) {
      this.isPaused = false;
      this.resumeResolve();
      this.resumeResolve = null;
      this.pausePromise = null;
    }
  }

  async waitIfPaused(): Promise<void> {
    if (this.isPaused && this.pausePromise) {
      await this.pausePromise;
    }
  }

  getPaused(): boolean {
    return this.isPaused;
  }

  destroy() {
    this.isPaused = false;
    if (this.resumeResolve) {
      this.resumeResolve();
      this.resumeResolve = null;
    }
    this.pausePromise = null;
  }
}

export interface M3U8Task {
  url: string;
  title: string;
  type: 'TS' | 'MP4';
  tsUrlList: string[];
  /** 未結束的播放列表可能繼續更新，不應長期複用解析結果。 */
  isLive?: boolean;
  segmentByteRanges?: Array<SegmentByteRange | undefined>;
  finishList: Array<{
    title: string;
    status: '' | 'downloading' | 'success' | 'error';
    retryCount?: number;
  }>;
  downloadIndex: number;
  finishNum: number;
  errorNum: number;
  aesConf: {
    method: string;
    uri: string;
    iv: string;
    key: string;
  };
  durationSecond: number;
  segmentDurations: number[]; // 新增：每個片段的實際時長
  rangeDownload: {
    startSegment: number;
    endSegment: number;
    targetSegment: number;
  };
  totalSize?: number;
  downloadedSegments?: Map<number, ArrayBuffer>;
}

/**
 * 應用URL - 處理相對路徑和絕對路徑
 *
 * 必須使用標準 URL 解析：手寫字串拼接不會歸一化 `../`，也不會剝離 base 的
 * query，導致解析結果與 hls.js（內部用 `new URL(target, base)`）不一致。
 * 一旦不一致，播放器請求的片段 URL 與預取寫入快取的 key 就對不上，快取永遠 0 命中。
 */
export function applyURL(targetURL: string, baseURL: string): string {
  try {
    return new URL(targetURL, baseURL).href;
  } catch {
    return targetURL;
  }
}

/**
 * 檢查是否為主播放列表（Master Playlist）
 */
function isMasterPlaylist(m3u8Content: string): boolean {
  // 主播放列表包含 #EXT-X-STREAM-INF 標籤
  return m3u8Content.includes('#EXT-X-STREAM-INF');
}

/**
 * 主播放列表的選檔偏好。
 *
 * 不傳時沿用歷史行為（取最高頻寬）；傳入 `height` 後優先匹配該畫面高度，
 * 使預取器快取的分片與使用者當前選擇的畫質一致——否則使用者手動切到 480p 後，
 * 預取器仍在快取 1080p 的分片，命中率會直接掉到 0。
 */
export interface PreferredVariant {
  /** 期望的畫面高度（如 1080）。null / undefined 表示"最高頻寬" */
  height?: number | null;
  signal?: AbortSignal;
  /** Server-side parsing must also validate nested playlists and AES keys. */
  validateUrls?: boolean;
  /**
   * 瀏覽器側直連播放列表失敗（CORS / 反盜鏈 403 / DNS）時，允許改走同源
   * `/api/m3u8?url=` 代理重試。
   *
   * 只能由用戶端開啟：服務端解析本身就跑在 `/api/m3u8` 後面，再回打代理
   * 會形成自我遞迴。`validateUrls` 為 true 時一律忽略此開關。
   */
  allowProxyFallback?: boolean;
  /**
   * 解析前剔除廣告分片（點播列表）。
   *
   * 預取器必須與播放器使用同一份過濾結果，否則預取器會按「含廣告」的
   * 時間軸記錄 startTime/endTime，與 hls.js 的播放時間對不上。
   */
  dropAds?: boolean;
  /**
   * 去廣告時額外探測分片媒體引數（畫面寬高）。
   *
   * 採集站的 VIP 播放來源把廣告重新編碼後拼進正片，播放列表裡沒有任何結構
   * 特徵，只能讀分片頭部的 SPS 才能識別（見 `@/lib/ad-filter`）。
   * 只能在瀏覽器側開啟：服務端解析不應額外拉取大量分片頭。
   */
  probeMediaProfile?: boolean;
}

/** 從 `RESOLUTION=1920x1080` 中取出高度 */
function parseResolutionHeight(resolution?: string): number {
  if (!resolution) return 0;
  const matched = resolution.match(/^\d+x(\d+)$/);
  if (!matched) return 0;
  const height = Number.parseInt(matched[1], 10);
  return Number.isFinite(height) && height > 0 ? height : 0;
}

/**
 * 從主播放列表中提取子播放列表URL。
 *
 * `preferred.height` 存在且列表裡帶得出解析度時：同高度優先，其次取更高的
 * 最低檔，再其次取更低的最高檔——保證不會因為"沒有完全一致的高度"而回退到
 * 最高頻寬（那等於忽略使用者選擇）。
 */
function extractSubPlaylistUrl(
  m3u8Content: string,
  baseUrl: string,
  preferred?: PreferredVariant
): string | null {
  const lines = m3u8Content.split('\n');

  // 查詢所有子播放列表
  const playlists: Array<{
    url: string;
    bandwidth?: number;
    resolution?: string;
  }> = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    if (line.startsWith('#EXT-X-STREAM-INF')) {
      // 提取頻寬資訊
      const bandwidthMatch = line.match(/BANDWIDTH=(\d+)/);
      const resolutionMatch = line.match(/RESOLUTION=([\dx]+)/);

      // 下一行應該是播放列表URL
      if (i + 1 < lines.length) {
        const nextLine = lines[i + 1].trim();
        if (nextLine && !nextLine.startsWith('#')) {
          playlists.push({
            url: applyURL(nextLine, baseUrl),
            bandwidth: bandwidthMatch ? parseInt(bandwidthMatch[1]) : undefined,
            resolution: resolutionMatch ? resolutionMatch[1] : undefined,
          });
        }
      }
    }
  }

  if (playlists.length === 0) {
    return null;
  }

  const targetHeight = preferred?.height ?? null;
  if (targetHeight && targetHeight > 0) {
    // 沒有 `RESOLUTION` 的源站只能按頻寬推斷高度。這裡與播放側
    // （`hls-quality.resolveLevelHeight`）共用同一套推斷規則：兩邊不一致
    // 會讓預取到的檔位和使用者選中的檔位錯開，快取命中率直接歸零。
    const withHeight = playlists
      .map((item) => ({
        ...item,
        height:
          parseResolutionHeight(item.resolution) ||
          inferHeightFromBitrate(item.bandwidth),
      }))
      .filter((item) => item.height > 0);

    if (withHeight.length > 0) {
      const exact = withHeight.filter((item) => item.height === targetHeight);
      let pool = exact;
      if (pool.length === 0) {
        const higher = withHeight
          .filter((item) => item.height > targetHeight)
          .sort((a, b) => a.height - b.height);
        pool =
          higher.length > 0
            ? higher.filter((item) => item.height === higher[0].height)
            : withHeight
                .filter((item) => item.height < targetHeight)
                .sort((a, b) => b.height - a.height)
                .slice(0, 1);
      }
      if (pool.length > 0) {
        pool.sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
        return pool[0].url;
      }
    }
  }

  // 未指定偏好，或列表裡沒有任何解析度資訊：取最高頻寬
  playlists.sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));

  return playlists[0].url;
}

/** 瀏覽器側可用的播放列表代理地址；同源地址沒必要繞代理，直接返回 null */
function playlistProxyUrl(target: string): string | null {
  if (typeof window === 'undefined') return null;
  const origin = window.location?.origin;
  if (!origin) return null;
  try {
    const parsed = new URL(target);
    if (parsed.origin === origin) return null;
    return `/api/m3u8?url=${encodeURIComponent(parsed.href)}`;
  } catch {
    return null;
  }
}

/**
 * 拉取播放列表文字。
 *
 * 採集站的 m3u8 普遍帶反盜鏈：瀏覽器直連會因為 `Origin` / `Referer` 被
 * 403，且響應缺少 `Access-Control-Allow-Origin`，控制檯只會留下一條
 * "blocked by CORS policy"，預取佇列隨之直接報「播放列表解析失敗」。
 * 分片下載早就有同源代理兜底，播放列表沒有，於是整條預熱鏈路在這裡斷掉。
 *
 * 代理只作為傳輸通道：相對地址仍必須相對**原始播放列表地址**解析，
 * 否則 `segment.ts` 會被解析到 MoonTV 自己的域名下。
 */
async function fetchPlaylistResponse(
  target: string,
  preferred?: PreferredVariant
): Promise<{ response: Response; baseUrl: string }> {
  const fetchDirect = () =>
    preferred?.validateUrls
      ? fetchMediaUrl(target, { signal: preferred.signal })
      : fetch(target, { signal: preferred?.signal });

  try {
    const response = await fetchDirect();
    if (!response.ok) {
      throw new Error(`M3U8 request failed: ${response.status}`);
    }
    // Relative URIs are relative to the final URL after redirects.
    return { response, baseUrl: response.url || target };
  } catch (error) {
    if (preferred?.signal?.aborted) throw error;
    // 服務端解析（validateUrls）自身就跑在 /api/m3u8 後面，回打代理會自我遞迴
    const proxy =
      preferred?.allowProxyFallback && !preferred.validateUrls
        ? playlistProxyUrl(target)
        : null;
    if (!proxy) throw error;

    const response = await fetch(proxy, { signal: preferred?.signal });
    if (!response.ok) {
      const detail =
        error instanceof Error && error.message
          ? `（直連失敗：${error.message}）`
          : '';
      throw new Error(`M3U8 request failed: ${response.status}${detail}`);
    }
    return { response, baseUrl: target };
  }
}

async function fetchPlaylistText(
  target: string,
  preferred?: PreferredVariant
): Promise<{ text: string; baseUrl: string }> {
  const { response, baseUrl } = await fetchPlaylistResponse(target, preferred);
  return { text: await response.text(), baseUrl };
}

/**
 * 去廣告的播放列表處理。
 *
 * 預設只做結構特徵過濾；`probeMediaProfile` 開啟時再加一層分片媒體引數
 * 探測（讀每個塊首分片的前 4KB，按畫面尺寸 + 幀率找出另一套編碼的廣告塊）。
 * 探測只允許在瀏覽器側發生，且任何異常都要退回同步版本。
 *
 * 這裡必須和播放器 Loader 用**同一個**探測函式（快取優先）：預取器走網路、
 * 播放器走快取的話，遇到直連 403 的源就會出現「播放器刪了廣告、預取器沒刪」，
 * 兩邊的分片時間軸相差一個廣告時長。
 */
async function filterPlaylistAds(
  playlistText: string,
  baseUrl: string,
  preferred: PreferredVariant
): Promise<string> {
  const canProbe =
    preferred.probeMediaProfile === true &&
    !preferred.validateUrls &&
    typeof window !== 'undefined';
  if (!canProbe) return stripAdSegmentsFromM3U8(playlistText);
  try {
    return await stripAdSegmentsByMediaProfile(playlistText, {
      baseUrl,
      probe: probeSegmentProfileCacheFirst,
    });
  } catch {
    return stripAdSegmentsFromM3U8(playlistText);
  }
}

/**
 * 解析M3U8檔案（支援主播放列表自動解析）
 *
 * @param preferred 主播放列表的選檔偏好，透傳到遞迴的子播放列表解析
 */
export async function parseM3U8(
  url: string,
  depth = 0,
  preferred?: PreferredVariant
): Promise<M3U8Task> {
  // 防止無限遞迴
  if (depth > 5) {
    throw new Error('M3U8 解析層級過深，可能存在迴圈引用');
  }

  const { text: playlistText, baseUrl } = await fetchPlaylistText(
    url,
    preferred
  );
  url = baseUrl;
  const m3u8Str = preferred?.dropAds
    ? await filterPlaylistAds(playlistText, baseUrl, preferred)
    : playlistText;

  if (m3u8Str.substring(0, 7).toUpperCase() !== '#EXTM3U') {
    throw new Error('無效的 m3u8 連結');
  }

  // 檢查是否為主播放列表
  if (isMasterPlaylist(m3u8Str)) {
    const subPlaylistUrl = extractSubPlaylistUrl(m3u8Str, url, preferred);

    if (!subPlaylistUrl) {
      throw new Error('無法從主播放列表中提取子播放列表');
    }

    // 遞迴解析子播放列表
    return parseM3U8(subPlaylistUrl, depth + 1, preferred);
  }

  const task: M3U8Task = {
    url,
    title: extractTitleFromUrl(url),
    type: 'TS',
    tsUrlList: [],
    isLive: !/^#EXT-X-ENDLIST\s*$/m.test(m3u8Str),
    segmentByteRanges: [],
    finishList: [],
    downloadIndex: 0,
    finishNum: 0,
    errorNum: 0,
    aesConf: {
      method: '',
      uri: '',
      iv: '',
      key: '',
    },
    durationSecond: 0,
    segmentDurations: [],
    rangeDownload: {
      startSegment: 1,
      endSegment: 0,
      targetSegment: 0,
    },
    totalSize: 0,
  };

  // 提取 ts 影片片段地址和每個片段的時長
  const lines = m3u8Str.split('\n');
  let lastDuration: number | null = null;
  let pendingByteRange: string | undefined;
  let previousUrl: string | undefined;
  let previousRange: SegmentByteRange | undefined;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('#EXTINF:')) {
      lastDuration = parseFloat(line.split('#EXTINF:')[1]);
      task.durationSecond += lastDuration;
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingByteRange = line.slice('#EXT-X-BYTERANGE:'.length);
    } else if (/^[^#]/.test(line) && line.trim()) {
      const tsUrl = applyURL(line.trim(), url);
      const range =
        pendingByteRange === undefined
          ? undefined
          : parseByteRange(
              pendingByteRange,
              previousUrl === tsUrl ? previousRange?.end : undefined
            );
      task.tsUrlList.push(tsUrl);
      task.segmentByteRanges?.push(range);
      previousUrl = tsUrl;
      previousRange = range;
      pendingByteRange = undefined;
      task.finishList.push({ title: line.trim(), status: '' });
      // 記錄每個片段的時長
      task.segmentDurations.push(lastDuration ?? 0);
      lastDuration = null;
    }
  }

  task.rangeDownload.endSegment = task.tsUrlList.length;
  task.rangeDownload.targetSegment = task.tsUrlList.length;

  // 估算總檔案大小（基於時長和位元率）
  // 假設平均位元率為 2Mbps (TS 流媒體的常見值)
  const estimatedBitrate = (2 * 1024 * 1024) / 8; // 2Mbps 轉為位元組/秒
  task.totalSize = Math.round(task.durationSecond * estimatedBitrate);

  // 檢測 AES 加密
  if (m3u8Str.includes('#EXT-X-KEY')) {
    const methodMatch = m3u8Str.match(/METHOD=([^,\s]+)/);
    const uriMatch = m3u8Str.match(/URI="([^"]+)"/);
    const ivMatch = m3u8Str.match(/IV=([^,\s]+)/);

    task.aesConf.method = methodMatch ? methodMatch[1] : '';
    task.aesConf.uri = uriMatch ? applyURL(uriMatch[1], url) : '';
    task.aesConf.iv = ivMatch ? ivMatch[1] : '';

    // 獲取 AES key（與播放列表走同一套直連 + 代理兜底，否則預熱會在 key 上 403）
    if (task.aesConf.uri) {
      const { response: keyResponse } = await fetchPlaylistResponse(
        task.aesConf.uri,
        preferred
      );
      const keyArrayBuffer = await keyResponse.arrayBuffer();
      task.aesConf.key = arrayBufferToWordArray(keyArrayBuffer);
    }
  }

  return task;
}

/**
 * 從URL中提取標題
 */
function extractTitleFromUrl(url: string): string {
  try {
    const urlObj = new URL(url);
    const title = urlObj.searchParams.get('title');
    if (title) return title;
  } catch (e) {
    // ignore
  }

  const now = new Date();
  return `video_${now.getFullYear()}${String(now.getMonth() + 1).padStart(
    2,
    '0'
  )}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(
    2,
    '0'
  )}${String(now.getMinutes()).padStart(2, '0')}${String(
    now.getSeconds()
  ).padStart(2, '0')}`;
}

/**
 * ArrayBuffer 轉 WordArray (CryptoJS格式)
 */
function arrayBufferToWordArray(arrayBuffer: ArrayBuffer): any {
  const u8 = new Uint8Array(arrayBuffer);
  const len = u8.length;
  const words: number[] = [];
  for (let i = 0; i < len; i += 1) {
    words[i >>> 2] |= (u8[i] & 0xff) << (24 - (i % 4) * 8);
  }
  return CryptoJS.lib.WordArray.create(words, len);
}

/**
 * AES 解密
 */
export function aesDecrypt(
  data: ArrayBuffer,
  key: any,
  iv: string
): ArrayBuffer {
  if (!key) return data;

  const wordArray = arrayBufferToWordArray(data);
  const ivWordArray = iv
    ? CryptoJS.enc.Hex.parse(iv.replace('0x', ''))
    : CryptoJS.lib.WordArray.create();

  const decrypted = CryptoJS.AES.decrypt(
    { ciphertext: wordArray } as any,
    key,
    {
      iv: ivWordArray,
      mode: CryptoJS.mode.CBC,
      padding: CryptoJS.pad.Pkcs7,
    }
  );

  // 將 WordArray 轉回 ArrayBuffer
  const typedArray = new Uint8Array(decrypted.sigBytes);
  const words = decrypted.words;
  for (let i = 0; i < decrypted.sigBytes; i++) {
    typedArray[i] = (words[i >>> 2] >>> (24 - (i % 4) * 8)) & 0xff;
  }
  return typedArray.buffer;
}

/**
 * 下載單個 TS 片段
 */
export async function downloadTsSegment(
  url: string,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`下載失敗: ${response.status}`);
  }
  return response.arrayBuffer();
}

/** 大於此大小的片段才啟用 Range 分塊下載（位元組） */
const RANGE_CHUNK_THRESHOLD = 512 * 1024;
/** 單個片段分塊數 */
const RANGE_CHUNK_COUNT = 4;

/** 按 Range 併發分塊下載一個片段，合併後返回 */
async function downloadByRanges(
  url: string,
  totalSize: number,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  const chunkSize = Math.ceil(totalSize / RANGE_CHUNK_COUNT);
  const tasks: Promise<{ index: number; data: ArrayBuffer }>[] = [];
  for (let i = 0; i < RANGE_CHUNK_COUNT; i++) {
    const start = i * chunkSize;
    if (start >= totalSize) break;
    const end = Math.min(start + chunkSize - 1, totalSize - 1);
    tasks.push(
      (async () => {
        const resp = await fetch(url, {
          signal,
          headers: { Range: `bytes=${start}-${end}` },
        });
        // 必須是 206，否則說明源站忽略了 Range（會返回完整檔案，導致拼接錯誤）
        return {
          index: i,
          data: await readByteRangeResponse(resp, { start, end: end + 1 }),
        };
      })()
    );
  }
  const results = await Promise.all(tasks);
  const merged = new Uint8Array(totalSize);
  let offset = 0;
  results.sort((a, b) => a.index - b.index);
  for (const r of results) {
    merged.set(new Uint8Array(r.data), offset);
    offset += r.data.byteLength;
  }
  return merged.buffer;
}

/**
 * 帶 Range 分塊的片段下載（下載核心用）。
 *
 * 對較大片段先用 `Range: bytes=0-0` 探測大小，再分 4 塊併發下載，突破
 * 單連線限速。小片段 / 不支援 Range 的源自動回退整段下載。
 */
export async function downloadTsSegmentConcurrent(
  url: string,
  signal?: AbortSignal,
  range?: SegmentByteRange
): Promise<ArrayBuffer> {
  if (range) {
    const response = await fetch(url, {
      signal,
      headers: { Range: byteRangeHeader(range) },
    });
    return readByteRangeResponse(response, range);
  }
  // 1) 探測檔案大小。注意：不支援 Range 的源會忽略請求頭、返回 200 + 完整檔案，
  //    此時 probe 本身就是完整片段，必須直接返回——否則會白白下載一遍再整段重下，
  //    等於每個片段下載兩遍（曾導致下載速度直接減半）。
  let totalSize = 0;
  try {
    const probe = await fetch(url, { signal, headers: { Range: 'bytes=0-0' } });
    if (probe.status === 206) {
      const cr = probe.headers.get('Content-Range');
      const m = cr?.match(/\/(\d+)$/);
      if (m) totalSize = parseInt(m[1], 10);
      // 消費探測響應 body（1 位元組），避免連線洩漏
      await probe.arrayBuffer().catch(() => undefined);
    } else if (probe.ok) {
      // 源站不支援 Range：這個響應就是完整片段，直接用，不再重複下載
      return await probe.arrayBuffer();
    }
  } catch {
    // 探測失敗（含 abort），走整段下載兜底
  }

  // 2) 大片段分塊下載；失敗回退整段
  if (totalSize > RANGE_CHUNK_THRESHOLD) {
    try {
      return await downloadByRanges(url, totalSize, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      // 分塊失敗（如 Range 未生效），回退整段下載
    }
  }

  // 3) 整段下載
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`下載失敗: ${response.status}`);
  }
  return response.arrayBuffer();
}

/**
 * 合併所有片段為 Blob
 */
export function mergeSegments(
  segments: ArrayBuffer[],
  type: 'TS' | 'MP4'
): Blob {
  const mimeType = type === 'MP4' ? 'video/mp4' : 'video/MP2T';
  return new Blob(segments, { type: mimeType });
}

/**
 * 觸發瀏覽器下載
 */
export function triggerDownload(
  blob: Blob,
  filename: string,
  type: 'TS' | 'MP4'
): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  // 移除檔名中已有的影片副檔名，避免重複
  const cleanFilename = filename.replace(/\.(mp4|ts|m3u8)$/i, '');
  a.download = `${cleanFilename}.${type.toLowerCase()}`;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();

  // 延遲清理，確保下載已開始
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 100);
}

/**
 * 下載進度回撥型別
 */
export interface DownloadProgress {
  current: number;
  total: number;
  percentage: number;
  status: 'downloading' | 'processing' | 'done' | 'error';
  message?: string;
}

/**
 * 下載M3U8影片（支援多執行緒併發）
 */
export async function downloadM3U8Video(
  task: M3U8Task,
  onProgress?: (progress: DownloadProgress) => void,
  signal?: AbortSignal,
  pauseResumeController?: PauseResumeController, // 暫停/恢復控制器
  concurrency = 16, // 預設16個併發（下載提速）
  streamMode: StreamSaverMode = 'disabled', // 邊下邊存模式
  maxRetries = 3, // 最大重試次數
  completeStreamRef?: { current: (() => Promise<void>) | null }, // 完成流函式引用（用於邊下邊存模式立即儲存）
  persistTaskId?: string, // 任務ID：傳入時啟用斷點續傳持久化
  directoryHandle?: DirectoryHandleLike // 已選中的儲存資料夾：批次任務共用，無需再次彈出視窗
): Promise<void> {
  const { startSegment, endSegment } = task.rangeDownload;
  const totalSegments = endSegment - startSegment + 1;

  // 計算範圍下載的實際時長（用每個片段的真實時長相加）
  const rangeDuration = task.segmentDurations
    .slice(startSegment - 1, endSegment)
    .reduce((sum, d) => sum + d, 0);

  // 流式寫入器（邊下邊存模式）
  let writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  // MP4 流式轉碼器
  let streamingTransmuxer: StreamingTransmuxer | null = null;
  // 邊下邊存模式：待寫入佇列（按順序寫入）
  const pendingWrites = new Map<number, ArrayBuffer | 'failed'>();
  let nextWriteIndex = startSegment - 1; // 下一個要寫入的片段索引
  // 寫入鎖：確保寫入操作的序列化，避免多執行緒併發寫入導致資料丟失
  let writeLock: Promise<void> = Promise.resolve();

  if (streamMode !== 'disabled') {
    try {
      // 移除標題中已有的影片副檔名，避免重複
      const cleanTitle = task.title.replace(/\.(mp4|ts|m3u8)$/i, '');
      const ext = task.type === 'MP4' ? '.mp4' : '.ts';
      // 強制加正確字尾
      let filename = cleanTitle + ext;
      if (!filename.toLowerCase().endsWith(ext)) filename += ext;

      // 估算檔案大小（如果可能）
      const estimatedSize = task.totalSize || undefined;

      let stream: WritableStream<Uint8Array> | null = null;

      // 根據使用者選擇的模式建立寫入流
      if (streamMode === 'service-worker') {
        // 使用 Service Worker 模式
        const { createWriteStream } = await import('./stream-saver');
        stream = createWriteStream(filename);
        // eslint-disable-next-line no-console
        console.log('✅ 使用 Service Worker 流式下載');
      } else if (streamMode === 'file-system') {
        // 使用 File System Access API
        const { createFileSystemWriteStream, createDirectoryFileWriteStream } =
          await import('./stream-saver-fallback');

        if (directoryHandle) {
          // 批次下載：寫入使用者一次性選定的目錄，後續任務無需再次要求手勢
          stream = await createDirectoryFileWriteStream(
            directoryHandle,
            filename
          );
          if (stream) {
            // eslint-disable-next-line no-console
            console.log('✅ 使用檔案系統直寫（批次儲存目錄）');
          }
        } else {
          // 單任務：相容舊的「另存為」互動
          stream = await createFileSystemWriteStream(filename, estimatedSize);
          if (stream) {
            // eslint-disable-next-line no-console
            console.log('✅ 使用檔案系統直寫');
          }
        }

        if (!stream) {
          throw new Error('未選擇儲存位置或儲存被取消');
        }
      }

      if (stream) {
        writer = stream.getWriter();

        // 如果是 MP4 格式，初始化流式轉碼器
        if (task.type === 'MP4') {
          streamingTransmuxer = new StreamingTransmuxer(writer, rangeDuration);
          // eslint-disable-next-line no-console
          console.log('✅ 啟用 MP4 流式轉碼');
        }
      }
    } catch (error) {
      if (streamMode === 'file-system') {
        // 使用者明確選擇了「檔案系統直寫」，不能靜默降級為記憶體下載，
        // 否則批次任務會出現“顯示直寫、實際普通下載”的模式不一致。
        throw error;
      }
      // eslint-disable-next-line no-console
      console.error('建立流式寫入器失敗，降級為普通下載:', error);
      writer = null;
    }
  }

  let completedCount = 0;

  // 斷點續傳：初始化時統計範圍內已成功的片段，確保進度條顯示正確的恢復進度
  for (let i = startSegment - 1; i < endSegment; i++) {
    if (task.finishList[i]?.status === 'success') {
      completedCount++;
    }
  }
  // 同步更新 task.finishNum，確保內部統計一致
  if (completedCount > 0) {
    task.finishNum = completedCount;
    // 立即觸發一次進度回撥，確保UI立刻顯示正確的恢復進度
    onProgress?.({
      current: completedCount,
      total: totalSegments,
      percentage: Math.floor((completedCount / totalSegments) * 100),
      status: 'downloading',
      message: `正在恢復下載 ${completedCount}/${totalSegments} 個片段已完成`,
    });
  }

  // 序列化寫入函式：確保寫入操作按順序執行，避免多執行緒併發寫入導致資料丟失
  const flushPendingWrites = async (): Promise<void> => {
    // 等待之前的寫入操作完成
    await writeLock;

    // 如果沒有 writer，直接返回
    if (!writer) {
      return;
    }

    // 將新的寫入操作新增到 Promise 鏈中，確保寫入操作的序列化
    writeLock = writeLock.then(async () => {
      // 按順序寫入所有待寫入的片段
      while (pendingWrites.has(nextWriteIndex)) {
        // 在寫入迴圈中檢查暫停狀態
        if (pauseResumeController) {
          await pauseResumeController.waitIfPaused();
        }
        if (signal?.aborted) {
          throw new Error('下載已取消');
        }

        const data = pendingWrites.get(nextWriteIndex);

        if (data === 'failed') {
          // 失敗的片段，跳過
          // eslint-disable-next-line no-console
          console.warn(`⚠️ 跳過失敗片段 ${nextWriteIndex + 1}`);
          pendingWrites.delete(nextWriteIndex);
          nextWriteIndex++;
          continue;
        }

        if (!data) {
          // 資料不存在，等待下載
          break;
        }

        // 寫入成功下載的片段
        try {
          if (streamingTransmuxer) {
            await streamingTransmuxer.pushAndTransmux(new Uint8Array(data));
          } else {
            if (writer) {
              await writer.write(new Uint8Array(data));
            } else {
              throw new Error('Writer is not initialized');
            }
          }
          pendingWrites.delete(nextWriteIndex);
          nextWriteIndex++;
        } catch (error) {
          // eslint-disable-next-line no-console
          console.error(`片段 ${nextWriteIndex + 1} 寫入流失敗:`, error);
          // 寫入失敗意味著使用者可能取消了下載，應該停止整個下載任務
          throw new Error(
            `寫入失敗: ${
              error instanceof Error ? error.message : String(error)
            }`
          );
        }
      }
    });

    // 等待當前寫入操作完成
    await writeLock;
  };

  // 如果提供了完成流函式引用，設定完成流的函式（需要在 completedCount 和 writer 初始化後設定）
  if (completeStreamRef && streamMode !== 'disabled' && writer) {
    completeStreamRef.current = async () => {
      if (!writer) return;

      try {
        // 等待所有待寫入的資料完成
        await flushPendingWrites();

        // 如果使用了流式轉碼器，需要先完成轉碼
        if (streamingTransmuxer) {
          await streamingTransmuxer.finish();
        } else {
          await writer.close();
        }

        onProgress?.({
          current: completedCount,
          total: totalSegments,
          percentage: 100,
          status: 'done',
          message: '下載完成！',
        });
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error('提前完成時關閉流失敗:', error);
        throw error;
      }
    };
  }

  // 建立下載佇列
  const downloadQueue: number[] = [];
  for (let i = startSegment - 1; i < endSegment; i++) {
    downloadQueue.push(i);
  }

  // 併發下載函式（帶重試機制）
  const downloadSegment = async (
    index: number,
    retryCount = 0
  ): Promise<void> => {
    const retryDelay = 1000; // 重試延遲（毫秒）

    // 斷點續傳：已成功的片段直接跳過（finishList 可能從持久化狀態恢復）
    if (task.finishList[index]?.status === 'success') {
      return;
    }

    if (signal?.aborted) {
      throw new Error('下載已取消');
    }

    // 檢查是否暫停，如果暫停則等待恢復
    if (pauseResumeController) {
      await pauseResumeController.waitIfPaused();
    }

    // 標記為下載中
    task.finishList[index].status = 'downloading';
    task.finishList[index].retryCount = retryCount;

    try {
      // 在下載前再次檢查暫停狀態
      if (pauseResumeController) {
        await pauseResumeController.waitIfPaused();
      }
      if (signal?.aborted) {
        throw new Error('下載已取消');
      }

      let segmentData = await downloadTsSegmentConcurrent(
        task.tsUrlList[index],
        signal,
        task.segmentByteRanges?.[index]
      );

      // 下載完成後檢查暫停狀態，如果暫停則等待恢復
      if (pauseResumeController) {
        await pauseResumeController.waitIfPaused();
      }
      if (signal?.aborted) {
        throw new Error('下載已取消');
      }

      // AES 解密
      if (task.aesConf.key) {
        segmentData = aesDecrypt(
          segmentData,
          task.aesConf.key,
          task.aesConf.iv
        );
      }

      // 解密後再次檢查暫停狀態
      if (pauseResumeController) {
        await pauseResumeController.waitIfPaused();
      }
      if (signal?.aborted) {
        throw new Error('下載已取消');
      }

      // 如果使用邊下邊存，加入待寫入佇列
      if (writer) {
        // 將片段資料加入佇列
        pendingWrites.set(index, segmentData);

        // 使用序列化寫入函式，確保寫入操作按順序執行，避免多執行緒併發寫入
        await flushPendingWrites();
      } else {
        // 普通模式：儲存到記憶體
        if (!task.downloadedSegments) {
          task.downloadedSegments = new Map();
        }
        task.downloadedSegments.set(index, segmentData);
      }

      // 在處理完資料後、更新狀態前再次檢查暫停狀態
      if (pauseResumeController) {
        await pauseResumeController.waitIfPaused();
      }
      if (signal?.aborted) {
        throw new Error('下載已取消');
      }

      // 更新片段狀態為成功
      task.finishList[index].status = 'success';

      completedCount++;
      task.finishNum++;

      // 斷點續傳：普通模式下把已下片段寫入 Cache Storage，並持久化完成狀態
      if (persistTaskId) {
        if (!writer) {
          void import('./download-persistence').then(
            ({ saveDownloadSegment }) =>
              saveDownloadSegment(persistTaskId, index, segmentData)
          );
        }
        void import('./download-persistence').then(({ persistDownloadState }) =>
          persistDownloadState(persistTaskId, task)
        );
      }

      // 更新進度
      onProgress?.({
        current: completedCount,
        total: totalSegments,
        percentage: Math.floor((completedCount / totalSegments) * 100),
        status: 'downloading',
        message: `正在下載 ${completedCount}/${totalSegments} 個片段 (${concurrency} 執行緒)${
          retryCount > 0 ? ` [重試成功]` : ''
        }`,
      });
    } catch (error) {
      // 檢查是否是寫入失敗（使用者取消下載）
      const isWriteError =
        error instanceof Error && error.message.includes('寫入失敗');
      if (isWriteError) {
        // 寫入失敗意味著使用者可能取消了下載，不應該重試，直接丟擲錯誤停止下載
        // eslint-disable-next-line no-console
        console.error('寫入流失敗，使用者可能取消了下載，停止下載任務');
        throw error;
      }

      // 如果還有重試機會，進行重試
      if (retryCount < maxRetries) {
        // eslint-disable-next-line no-console
        console.warn(
          `片段 ${index + 1} 下載失敗，${retryDelay}ms 後進行第 ${
            retryCount + 1
          } 次重試...`
        );

        onProgress?.({
          current: completedCount,
          total: totalSegments,
          percentage: Math.floor((completedCount / totalSegments) * 100),
          status: 'downloading',
          message: `片段 ${index + 1} 重試中 (${retryCount + 1}/${maxRetries})`,
        });

        // 等待一段時間後重試
        await new Promise((resolve) => setTimeout(resolve, retryDelay));
        return downloadSegment(index, retryCount + 1);
      }

      // 所有重試都失敗
      task.errorNum++;
      // 標記片段為失敗狀態
      task.finishList[index].status = 'error';
      task.finishList[index].retryCount = retryCount;

      // 斷點續傳：失敗狀態也要持久化，供重新整理後跳過
      if (persistTaskId) {
        void import('./download-persistence').then(({ persistDownloadState }) =>
          persistDownloadState(persistTaskId, task)
        );
      }

      // eslint-disable-next-line no-console
      console.error(
        `片段 ${index + 1} 下載失敗（已重試 ${maxRetries} 次）:`,
        error
      );

      // 邊下邊存模式下，失敗的片段標記為 'failed' 並加入佇列
      if (streamMode !== 'disabled' && writer) {
        // 標記為失敗，以便按順序跳過
        pendingWrites.set(index, 'failed');

        // 使用序列化寫入函式，確保寫入操作按順序執行，避免多執行緒併發寫入
        await flushPendingWrites();

        // eslint-disable-next-line no-console
        console.warn(`邊下邊存模式：已跳過失敗片段 ${index + 1}，繼續下載...`);
        onProgress?.({
          current: completedCount,
          total: totalSegments,
          percentage: Math.floor((completedCount / totalSegments) * 100),
          status: 'downloading',
          message: `片段 ${
            index + 1
          } 失敗已跳過 (已完成 ${completedCount}/${totalSegments})`,
        });
      } else {
        // 普通模式下，片段失敗不影響任務狀態，保持 downloading 等待手動重試
        onProgress?.({
          current: completedCount,
          total: totalSegments,
          percentage: Math.floor((completedCount / totalSegments) * 100),
          status: 'downloading',
          message: `片段 ${
            index + 1
          } 下載失敗，等待重試 (已完成 ${completedCount}/${totalSegments})`,
        });
      }
    }
  };

  // 併發控制：同時最多 concurrency 個下載任務
  const workers: Promise<void>[] = [];

  const processQueue = async () => {
    while (downloadQueue.length > 0) {
      if (signal?.aborted) {
        throw new Error('下載已取消');
      }

      // 檢查是否暫停，如果暫停則等待恢復
      if (pauseResumeController) {
        await pauseResumeController.waitIfPaused();
      }

      const index = downloadQueue.shift();
      if (index !== undefined) {
        await downloadSegment(index);
      }
    }
  };

  // 啟動多個併發worker
  for (let i = 0; i < Math.min(concurrency, totalSegments); i++) {
    workers.push(processQueue());
  }

  try {
    // 等待所有worker完成
    await Promise.all(workers);

    // 邊下邊存模式：關閉流
    if (writer) {
      try {
        // 等待所有待寫入的資料完成
        await flushPendingWrites();

        // 如果使用了流式轉碼器，需要先完成轉碼
        if (streamingTransmuxer) {
          await streamingTransmuxer.finish();
        } else {
          await writer.close();
        }

        onProgress?.({
          current: completedCount,
          total: totalSegments,
          percentage: 100,
          status: 'done',
          message: '下載完成！',
        });
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error('關閉流失敗:', error);
        throw error;
      }
      return;
    }
  } catch (error) {
    // 如果是中止下載，需要關閉流以顯示瀏覽器取消狀態
    if (writer) {
      try {
        await writer.abort();
      } catch (abortError) {
        // eslint-disable-next-line no-console
        console.error('中止流失敗:', abortError);
      }
    }
    throw error;
  }

  // 普通模式：合併並下載
  if (!task.downloadedSegments || task.downloadedSegments.size === 0) {
    throw new Error('沒有成功下載的片段');
  }

  // 檢查是否有失敗的片段（在下載範圍內）
  const hasFailedSegments = task.finishList
    .slice(startSegment - 1, endSegment)
    .some((item) => item.status === 'error');

  if (hasFailedSegments) {
    // 有失敗片段，不執行儲存，保持下載狀態等待手動重試
    const failedCount = task.finishList
      .slice(startSegment - 1, endSegment)
      .filter((item) => item.status === 'error').length;

    // eslint-disable-next-line no-console
    console.warn(`⚠️ 有 ${failedCount} 個片段下載失敗，等待手動重試...`);

    onProgress?.({
      current: completedCount,
      total: totalSegments,
      percentage: Math.round((completedCount / totalSegments) * 100),
      status: 'downloading',
      message: `${failedCount} 個片段失敗，等待重試...`,
    });

    // 不繼續執行合併，保持下載狀態
    return;
  }

  // 按順序合併片段
  const segments: ArrayBuffer[] = [];
  for (let i = startSegment - 1; i < endSegment; i++) {
    const segment = task.downloadedSegments.get(i);
    if (segment) {
      segments.push(segment);
    }
  }

  onProgress?.({
    current: segments.length,
    total: endSegment - startSegment + 1,
    percentage: 100,
    status: 'processing',
    message:
      task.type === 'MP4' ? '正在轉碼為 MP4 格式...' : '正在合併影片檔案...',
  });

  // 如果是 MP4 格式，進行轉碼
  let blob: Blob;
  if (task.type === 'MP4') {
    // 傳遞範圍內片段的實際時長累加值
    const actualDuration = task.segmentDurations
      .slice(startSegment - 1, endSegment)
      .reduce((a, b) => a + b, 0);
    blob = transmuxTSToMP4(segments, actualDuration);
  } else {
    blob = mergeSegments(segments, task.type);
  }

  triggerDownload(blob, task.title, task.type);

  onProgress?.({
    current: segments.length,
    total: endSegment - startSegment + 1,
    percentage: 100,
    status: 'done',
    message: '下載完成！',
  });
}

/**
 * 獲取影片片段列表資訊
 */
export interface SegmentInfo {
  index: number;
  url: string;
  duration: number;
  status: '' | 'downloading' | 'success' | 'error';
}

export function getSegmentList(task: M3U8Task): SegmentInfo[] {
  return task.tsUrlList.map((url, index) => ({
    index: index + 1,
    url,
    duration: 0,
    status: task.finishList[index]?.status || '',
  }));
}
