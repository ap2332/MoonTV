/**
 * HLS 播放列表廣告分片剔除。
 *
 * 舊實現只刪除 `#EXT-X-DISCONTINUITY` 行：既不刪廣告分片，又丟掉 PTS 斷點
 * 資訊，導致時間軸空洞（拖動報 `bufferSeekOverHole`）、畫面回推與音畫錯位。
 * 這裡改為**真正刪除廣告分片條目**，並保留所有不連續標記與 KEY/MAP 標籤。
 *
 * 判定以「塊」為單位（兩個 `#EXT-X-DISCONTINUITY` 之間），命中任一即視為廣告：
 *  1. 塊內**所有**分片都落在 SCTE-35 廣告窗內
 *     （`#EXT-X-CUE-OUT` 之後、`#EXT-X-CUE-IN` 之前；標記經常落在相鄰塊上，
 *     所以按"分片是否處於廣告窗"判斷，而不是看塊裡有沒有標記行）；
 *  2. 塊內所有分片 URL 都帶廣告特徵詞（`/ad/`、`preroll`、`guanggao` 等）；
 *  3. 短塊（≤ 90s）裡部分分片帶廣告特徵 URL；
 *  4. 被兩側長內容夾住的短塊（無 CUE、無 URL 特徵的中插廣告）。
 *
 * 以上四條都是「結構特徵」。採集站的 VIP 播放來源還會把廣告**重新編碼後拼接**
 * 進正片：分片地址是同 CDN 的隨機雜湊、沒有任何 CUE 標記、塊時長與正文同量級，
 * 結構上一無所獲（實測 44 個塊裡 2 個廣告塊全部漏判）。這種情況由
 * `stripAdSegmentsByMediaProfile()` 用分片本體的編碼引數識別：
 * 廣告幀尺寸與正文不同（實測正文 1920x800，廣告 1920x1080）。
 *
 * 安全性：
 *  - 僅處理含 `#EXT-X-ENDLIST` 的點播列表，直播列表原樣返回；
 *  - 單塊超過 5 分鐘不判廣告；
 *  - 剔除時長超過總時長 50%、或會把分片刪光時放棄；
 *  - `#EXT-X-KEY` / `#EXT-X-MAP` 等標籤永不刪除；
 *  - 媒體引數探測失敗 / 樣本不足時不做判定（只會少刪，不會誤刪）。
 *
 * 排查：處理過程會輸出 `[ad-filter]` 日誌，包含塊數 / 段數 / 總時長與
 * 命中的廣告塊資訊，可據此確認廣告為什麼沒被識別。
 */

import { mapWithConcurrency } from './concurrency';
import {
  type MediaProfile,
  mediaProfileKey,
  probeSegmentProfile,
  resolveDominantProfile,
  sameMediaProfile,
} from './segment-media-probe';

/**
 * 已判定過的播放列表結論快取（同一份列表會被解析多次）。
 *
 * 播放器的 `LEVEL_LOADING`、預取器的 `ensure()`、下一集預熱、切集後的重新
 * 解析——同一集播放列表在一次觀影裡會被解析 3–4 次。每解析一次就重新探測
 * 一遍分片頭，既慢又會把源站的 403 / CORS 刷到控制檯上；更糟的是幾次呼叫
 * 拿到的樣本數不同，可能出現「播放器刪了廣告、預取器沒刪」這種**兩個呼叫方
 * 時間軸不一致**（快取後設資料裡的開始時間整體偏後一個廣告時長）。
 *
 * 所以只要某次解析真的刪掉了廣告塊，就把結論（過濾後的文字）記住，後續同一
 * 份列表直接複用：零探測、零請求、結論完全一致。
 *
 * 只快取「有刪除」的結論：失敗/樣本不足的結論不快取，否則一旦某次因為在
 * 快取還沒寫入時探測失敗而被釘死成"沒廣告"，之後即使分片已落盤也再也糾正
 * 不過來（寧可多探測一次，也不能永久漏刪）。
 */
const DECISION_TTL_MS = 10 * 60 * 1000;
const DECISION_CACHE_LIMIT = 24;
const decisions = new Map<string, { output: string; at: number }>();

/** 輕量內容指紋（FNV-1a 32 位）：播放列表 20–30KB，沒必要上密碼學雜湊 */
function contentFingerprint(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(36)}-${input.length}`;
}

function readDecision(content: string): string | null {
  const entry = decisions.get(contentFingerprint(content));
  if (!entry) return null;
  if (Date.now() - entry.at > DECISION_TTL_MS) {
    decisions.delete(contentFingerprint(content));
    return null;
  }
  return entry.output;
}

function rememberDecision(content: string, output: string): void {
  const key = contentFingerprint(content);
  decisions.delete(key);
  if (decisions.size >= DECISION_CACHE_LIMIT) {
    const oldest = decisions.keys().next();
    if (!oldest.done) decisions.delete(oldest.value);
  }
  decisions.set(key, { output, at: Date.now() });
}

/** 清除結論快取（測試用；切源/清快取時無需手動呼叫，TTL 會自然過期） */
export function resetAdFilterDecisionCache(): void {
  decisions.clear();
}

/** 強廣告特徵：必須出現在路徑/檔名的分隔邊界上，避免 `shadow` 誤判 */
const AD_URL_PATTERN =
  /(^|[/_.-])(ad|ads|adv|advert|advertisement|advertising|guanggao|preroll|pre-roll|midroll|mid-roll|commercial|cueout|cue-out)([/_.-]|$)/i;

/** 單個廣告塊的時長上限（秒），超過更可能是正文 */
const MAX_AD_BLOCK_SECONDS = 300;

/** 短塊閾值（秒）：區域性命中廣告特徵即可判定 */
const SHORT_BLOCK_SECONDS = 90;

/**
 * 「中插短塊」閾值（秒）。
 *
 * 採集站常見形態：廣告塊沒有任何 CUE 標記、檔名也是隨機雜湊，但會被
 * `#EXT-X-DISCONTINUITY` 切成 15–30s 的獨立塊，兩側是數十分鐘的正文。
 * 被長內容夾住的短塊幾乎只能是廣告。
 */
const SANDWICHED_AD_SECONDS = 30;

/** 兩側正文至少是短塊的多少倍才判定為中插廣告 */
const SANDWICHED_CONTENT_RATIO = 4;

/** 最多允許剔除的時長佔比，超過則視為規則誤判 */
const MAX_REMOVED_RATIO = 0.5;

/**
 * 媒體引數探測的預設併發。
 *
 * 每塊只讀 4KB，走瀏覽器同源/跨域 Range 請求，12 路並行足以讓 44 個塊在
 * 0.3–0.5s 內探完（實測 RTT 100ms 左右）；再高只會給採集站 CDN 添亂。
 */
const PROFILE_PROBE_CONCURRENCY = 12;

/**
 * 參與媒體引數探測的塊數上限。
 *
 * 每塊要發一個 Range 請求，塊數太多時收益不抵成本（長影集通常 20–60 塊）。
 * 超過上限直接跳過探測，退化為結構特徵判定。
 */
const MAX_PROFILE_PROBE_BLOCKS = 120;

/** 判定「正文引數」所需的最低佔比，低於它說明播放列表本身混著多種編碼 */
const MIN_DOMINANT_RATIO = 0.6;

/** 試探階段的塊數：全部失敗就認定這份播放列表的分片不可讀，直接放棄 */
const PROFILE_WARMUP_BLOCKS = 3;

/**
 * 每個塊最多探測幾個分片。
 *
 * 只讀塊內**第一個**分片是不夠穩的：採集站個別分片會 404 / 被清理，首分片
 * 掛掉並不代表整塊讀不到引數。塊內分片本來就是同一套編碼，換個分片再讀一次
 * 既不會改變判定結論，也不會引入誤判；上限 2 是為了不給死源翻倍刷請求
 * （真正整站 403 時，`segment-media-probe` 的 origin 負快取會在第 2 次失敗後
 * 直接掐斷，實際請求數仍然只有 2–3 個）。
 */
const PROBE_SEGMENTS_PER_BLOCK = 2;

/**
 * 探測的總時間預算（毫秒）。
 *
 * 單個探測自帶 4s 超時，但採集站 CDN 偶發掛起時，44 個塊按波次排隊會把
 * 播放列表解析拖到十幾秒——那比廣告本身還難受。這裡給整輪探測一個硬上限：
 * 超預算的塊直接按「未知」處理（不參與判定），已經拿到的樣本照常使用。
 */
const PROFILE_PROBE_BUDGET_MS = 6000;

/** 與具體分片繫結、可隨分片一起刪除的標籤 */
const SEGMENT_TAGS = [
  '#EXTINF:',
  '#EXT-X-BYTERANGE:',
  '#EXT-X-PROGRAM-DATE-TIME:',
  '#EXT-X-GAP',
  '#EXT-X-BITRATE:',
] as const;

type RemovalReason =
  | 'live'
  | 'filtered'
  | 'no-ad-block'
  | 'ratio-guard'
  | 'would-remove-all';

/** 命中來源，僅用於日誌區分 */
type RemovalSource = 'structural' | 'profile' | 'mixed' | 'none';

interface SegmentToken {
  kind: 'segment';
  lines: string[];
  uri: string;
  duration: number;
  blockId: number;
}

interface PlainToken {
  kind: 'plain';
  lines: string[];
}

type Token = SegmentToken | PlainToken;

interface BlockStats {
  id: number;
  duration: number;
  uris: string[];
  hasCueOut: boolean;
  hasCueIn: boolean;
  /** 落在 SCTE-35 廣告窗內的分片數 */
  cueSegments: number;
  segmentCount: number;
}

interface AnalyzedPlaylist {
  tokens: Token[];
  /** 按出現順序、只含分片的塊 */
  blocks: BlockStats[];
  totalDuration: number;
  totalSegments: number;
}

function isSegmentTag(line: string): boolean {
  return SEGMENT_TAGS.some((tag) => line.startsWith(tag));
}

function isAdBlock(block: BlockStats): boolean {
  if (block.segmentCount === 0 || block.duration <= 0) return false;
  if (block.duration > MAX_AD_BLOCK_SECONDS) return false;

  // 整塊都在 SCTE-35 廣告窗內：最可靠的訊號
  if (block.cueSegments > 0 && block.cueSegments === block.segmentCount) {
    return true;
  }

  const hits = block.uris.filter((uri) => AD_URL_PATTERN.test(uri)).length;
  if (hits === 0) return false;
  // 整個塊都是廣告地址，或短塊裡出現廣告地址
  return hits === block.uris.length || block.duration <= SHORT_BLOCK_SECONDS;
}

/** 秒數簡寫：只保留整數，避免日誌出現 34.90000000000001 */
function formatSeconds(value: number): string {
  return `${Math.round(value)}s`;
}

/**
 * 日誌去重。
 *
 * 播放器與進度條抽幀各有一個 Hls 例項，都會過濾同一份 level 播放列表；
 * 兩條完全相同的日誌除了刷屏沒有價值。5 秒內相同結果只輸出一次。
 */
let lastLogSignature = '';
let lastLogAt = 0;
const LOG_DEDUPE_MS = 5_000;

function shouldLog(signature: string): boolean {
  const now = Date.now();
  if (signature === lastLogSignature && now - lastLogAt < LOG_DEDUPE_MS) {
    return false;
  }
  lastLogSignature = signature;
  lastLogAt = now;
  return true;
}

/**
 * 把播放列表切成 token 與塊。
 *
 * @returns 直播列表 / 主播放列表 / 空內容返回 null（呼叫方原樣返回）
 */
function analyzePlaylist(content: string): AnalyzedPlaylist | null {
  if (!content) return null;
  // 主播放列表沒有分片，交給子播放列表處理，避免刷無意義的日誌
  if (content.includes('#EXT-X-STREAM-INF')) return null;
  // 直播列表不做處理，也不打日誌（每次重新整理播放列表都會觸發，純噪音）
  if (!content.includes('#EXT-X-ENDLIST')) return null;

  const lines = content.split('\n');
  const tokens: Token[] = [];
  const blocks = new Map<number, BlockStats>();

  let blockId = 0;
  let pending: string[] = [];
  let pendingDuration = 0;
  /** 當前分片是否處於 SCTE-35 廣告窗內（CUE-OUT 之後、CUE-IN 之前） */
  let cueWindow = false;

  const ensureBlock = (id: number): BlockStats => {
    let block = blocks.get(id);
    if (!block) {
      block = {
        id,
        duration: 0,
        uris: [],
        hasCueOut: false,
        hasCueIn: false,
        cueSegments: 0,
        segmentCount: 0,
      };
      blocks.set(id, block);
    }
    return block;
  };

  const flushPending = () => {
    if (pending.length === 0) return;
    tokens.push({ kind: 'plain', lines: pending });
    pending = [];
    pendingDuration = 0;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line) {
      pending.push(rawLine);
      continue;
    }

    if (line.startsWith('#EXT-X-DISCONTINUITY')) {
      flushPending();
      blockId += 1;
      tokens.push({ kind: 'plain', lines: [rawLine] });
      continue;
    }

    if (line.startsWith('#EXT-X-CUE-OUT')) {
      ensureBlock(blockId).hasCueOut = true;
      cueWindow = true;
      tokens.push({ kind: 'plain', lines: [rawLine] });
      continue;
    }
    if (line.startsWith('#EXT-X-CUE-IN')) {
      ensureBlock(blockId).hasCueIn = true;
      // CUE-IN 之後的分片回到正文，先關閉視窗再處理後續行
      cueWindow = false;
      tokens.push({ kind: 'plain', lines: [rawLine] });
      continue;
    }

    if (line.startsWith('#')) {
      // 只有"繫結到具體分片"的標籤跟隨分片，其餘（KEY/MAP/版本等）一律保留
      if (isSegmentTag(line)) {
        if (line.startsWith('#EXTINF:')) {
          pendingDuration =
            Number.parseFloat(line.slice('#EXTINF:'.length)) || 0;
        }
        pending.push(rawLine);
      } else {
        flushPending();
        tokens.push({ kind: 'plain', lines: [rawLine] });
      }
      continue;
    }

    // 分片地址
    const block = ensureBlock(blockId);
    block.duration += pendingDuration;
    block.uris.push(line);
    block.segmentCount += 1;
    if (cueWindow) block.cueSegments += 1;

    tokens.push({
      kind: 'segment',
      lines: [...pending, rawLine],
      uri: line,
      duration: pendingDuration,
      blockId,
    });
    pending = [];
    pendingDuration = 0;
  }
  flushPending();

  const ordered = Array.from(blocks.values())
    .filter((block) => block.segmentCount > 0)
    .sort((a, b) => a.id - b.id);

  let totalDuration = 0;
  let totalSegments = 0;
  ordered.forEach((block) => {
    totalDuration += block.duration;
    totalSegments += block.segmentCount;
  });

  return { tokens, blocks: ordered, totalDuration, totalSegments };
}

/** 結構特徵判定：CUE 廣告窗 / 廣告特徵 URL / 被長內容夾住的短塊 */
function detectStructuralAdBlocks(blocks: BlockStats[]): Set<number> {
  const adBlocks = new Set<number>();
  blocks.forEach((block) => {
    if (isAdBlock(block)) adBlocks.add(block.id);
  });

  // 被兩側長內容夾住的短塊（無 CUE / 無 URL 特徵的中插廣告）
  blocks.forEach((block, index) => {
    if (adBlocks.has(block.id)) return;
    if (block.duration <= 0 || block.duration > SANDWICHED_AD_SECONDS) return;
    const prev = index > 0 ? blocks[index - 1] : null;
    const next = index < blocks.length - 1 ? blocks[index + 1] : null;
    // 只處理"中插"：首塊可能是片頭、末塊可能是片尾，不做無依據的刪除
    if (!prev || !next) return;
    if (
      prev.duration >= block.duration * SANDWICHED_CONTENT_RATIO &&
      next.duration >= block.duration * SANDWICHED_CONTENT_RATIO
    ) {
      adBlocks.add(block.id);
    }
  });

  return adBlocks;
}

/**
 * 應用守衛並輸出結果。
 *
 * 三個兜底：不許刪光、刪除佔比不超過 50%、真的刪了才返回新播放列表。
 */
function finalizeAdRemoval(
  content: string,
  analyzed: AnalyzedPlaylist,
  adBlocks: Set<number>,
  source: RemovalSource,
  detail?: string
): string {
  let removedDuration = 0;
  let removedSegments = 0;
  analyzed.blocks.forEach((block) => {
    if (!adBlocks.has(block.id)) return;
    removedDuration += block.duration;
    removedSegments += block.segmentCount;
  });

  let reason: RemovalReason = 'no-ad-block';
  if (adBlocks.size > 0) {
    reason = 'filtered';
    if (removedSegments === 0) reason = 'no-ad-block';
    else if (removedSegments >= analyzed.totalSegments) {
      reason = 'would-remove-all';
    } else if (
      analyzed.totalDuration > 0 &&
      removedDuration / analyzed.totalDuration > MAX_REMOVED_RATIO
    ) {
      reason = 'ratio-guard';
    }
  }

  const suffix = detail ? `（${detail}）` : '';
  const signature =
    `${reason}|${source}|${analyzed.totalSegments}|${removedSegments}|` +
    `${Math.round(analyzed.totalDuration)}|${Math.round(removedDuration)}`;
  if (shouldLog(signature)) {
    if (reason === 'filtered') {
      const how =
        source === 'profile'
          ? '媒體引數'
          : source === 'mixed'
          ? '結構特徵+媒體引數'
          : '結構特徵';
      // 只有真的刪了東西才用 info，便於使用者確認去廣告生效
      // eslint-disable-next-line no-console
      console.info(
        `[ad-filter] 已移除 ${adBlocks.size} 個廣告塊（${how}命中${suffix}）：` +
          `${removedSegments}/${analyzed.totalSegments} 段，約 ${formatSeconds(
            removedDuration
          )}（總長 ${formatSeconds(analyzed.totalDuration)}）`
      );
    } else {
      // 未命中廣告是常態：降到 debug，預設控制檯不顯示
      // eslint-disable-next-line no-console
      console.debug(
        `[ad-filter] 未發現可識別廣告（${analyzed.blocks.length} 個塊 / ` +
          `${analyzed.totalSegments} 段，總長 ${formatSeconds(
            analyzed.totalDuration
          )}）${suffix}`
      );
    }
  }

  if (reason !== 'filtered') return content;

  const kept: string[] = [];
  for (const token of analyzed.tokens) {
    if (token.kind === 'segment' && adBlocks.has(token.blockId)) continue;
    kept.push(...token.lines);
  }
  return kept.join('\n');
}

/**
 * 從點播 HLS 播放列表中移除廣告分片（結構特徵）。
 *
 * @returns 過濾後的播放列表；無法安全判定時原樣返回
 */
export function stripAdSegmentsFromM3U8(content: string): string {
  if (!content) return content;
  // 只讀不寫：結構特徵看不到「重新編碼拼接」的廣告，如果讓它搶先寫入結論，
  // 後面的媒體引數探測就再也沒機會糾正了。
  const decided = readDecision(content);
  if (decided !== null) return decided;
  const analyzed = analyzePlaylist(content);
  if (!analyzed) return content;
  const adBlocks = detectStructuralAdBlocks(analyzed.blocks);
  return finalizeAdRemoval(content, analyzed, adBlocks, 'structural');
}

export interface ProfileAdFilterOptions {
  /**
   * 播放列表地址；用來把相對分片地址解析成絕對地址。
   * 預設時只探測本身就是絕對地址的分片。
   */
  baseUrl?: string;
  /** 自定義探測函式（測試注入）；預設走 Range 請求讀取分片頭 */
  probe?: (absoluteUrl: string) => Promise<MediaProfile | null>;
  /** 探測併發，預設 12 */
  concurrency?: number;
  /** 整輪探測的總時間預算（毫秒），預設 6s；超時的塊按「未知」處理 */
  budgetMs?: number;
  /** 判定正文引數的最低佔比，預設 0.6 */
  minDominantRatio?: number;
  /** 參與探測的塊數上限，超過則跳過探測 */
  maxProbeBlocks?: number;
}

/**
 * 給 Promise 套一個「到點就走」的時限。
 *
 * 底層請求（fetch / 快取讀取）不跟著取消也沒關係，它自己的超時會收尾；
 * 播放列表解析不能為了等它把首幀拖住。
 */
function withDeadline<T>(task: Promise<T>, ms: number): Promise<T | null> {
  if (!(ms > 0)) return Promise.resolve(null);
  return new Promise<T | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    task.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      }
    );
  });
}

/** 相對地址按播放列表地址解析；解析失敗返回 null（跳過該塊探測） */
function absoluteSegmentUrl(uri: string, baseUrl?: string): string | null {
  if (!uri) return null;
  try {
    return baseUrl ? new URL(uri, baseUrl).href : new URL(uri).href;
  } catch {
    return null;
  }
}

/**
 * 從點播 HLS 播放列表中移除廣告分片（結構特徵 + 分片媒體引數）。
 *
 * 兩套規則**互補取並集**，不是二選一：結構特徵只用來確定"這批塊是廣告"，
 * 並不會因此跳過對剩餘塊的媒體引數探測——同一集裡完全可能既有帶
 * `CUE-OUT` 標記的片頭貼片廣告，又有重新編碼後拼進來的中插廣告
 * （編碼引數與正文不同）。所以流程是：
 *
 *  1. 結構特徵先圈出已知廣告塊（這些塊不再參與探測）；
 *  2. 其餘塊按 `#EXT-X-DISCONTINUITY` 逐塊讀首分片頭的 SPS，
 *     與「正文引數」（出現最多的寬高 + 幀率）不一致的也判為廣告；
 *  3. 兩次結果取並集，再統一套"不許刪光 / 不超 50%"守衛。
 *
 * 廣告塊的一個前提：廣告是**整塊**拼接的（採集站實際做法），塊內首分片的
 * 引數就能代表整塊；首分片與正文一致的中途切換不做猜測。
 *
 * @returns 過濾後的播放列表；探測失敗 / 樣本不足時只保留結構特徵結論
 */
export async function stripAdSegmentsByMediaProfile(
  content: string,
  options: ProfileAdFilterOptions = {}
): Promise<string> {
  if (!content) return content;
  // 已經判定過（且真的刪了東西）的同一份列表：直接複用，不再探測
  const decided = readDecision(content);
  if (decided !== null) {
    if (shouldLog(`reuse|${contentFingerprint(content)}`)) {
      // eslint-disable-next-line no-console
      console.debug(
        '[ad-filter] 複用上一輪判定結論（同一份列表，不再探測分片）'
      );
    }
    return decided;
  }
  const output = await computeStrippedByMediaProfile(content, options);
  if (output !== content) rememberDecision(content, output);
  return output;
}

/** 實際判定流程：結構特徵與分片媒體引數取並集（見上方函式註釋） */
async function computeStrippedByMediaProfile(
  content: string,
  options: ProfileAdFilterOptions = {}
): Promise<string> {
  const analyzed = analyzePlaylist(content);
  if (!analyzed) return content;

  const structural = detectStructuralAdBlocks(analyzed.blocks);

  /** 探測沒給出結論時，退回"只按結構特徵刪"（沒有命中就原樣返回） */
  const finishWithoutProbe = (detail?: string) =>
    finalizeAdRemoval(
      content,
      analyzed,
      structural,
      structural.size > 0 ? 'structural' : 'none',
      detail
    );

  const maxProbeBlocks = options.maxProbeBlocks ?? MAX_PROFILE_PROBE_BLOCKS;
  const candidates = analyzed.blocks.filter(
    (block) =>
      // 結構特徵判定的廣告塊已經要刪了，不必再為它們發請求
      !structural.has(block.id) &&
      block.segmentCount > 0 &&
      block.duration > 0 &&
      block.duration <= MAX_AD_BLOCK_SECONDS
  );
  // 剩餘塊太少/太多都不足以做統計判斷，只保留結構特徵結論
  if (candidates.length < 3 || candidates.length > maxProbeBlocks) {
    return finishWithoutProbe();
  }

  const probe =
    options.probe ??
    ((absoluteUrl: string) => probeSegmentProfile(absoluteUrl));
  const concurrency = options.concurrency ?? PROFILE_PROBE_CONCURRENCY;
  const deadline = Date.now() + (options.budgetMs ?? PROFILE_PROBE_BUDGET_MS);
  /**
   * 探測一個塊的編碼引數。
   *
   * 按順序試塊內前 `PROBE_SEGMENTS_PER_BLOCK` 個分片：首分片 404 / 讀不到頭時
   * 換下一個再試（同塊同編碼，判定結論不變）。每次嘗試都重新檢查時間預算，
   * 超預算立刻放棄，不會為了重試把播放列表解析拖住。
   */
  const probeBlock = async (block: BlockStats) => {
    const targets = block.uris
      .slice(0, PROBE_SEGMENTS_PER_BLOCK)
      .map((uri) => absoluteSegmentUrl(uri, options.baseUrl))
      .filter(
        (url): url is string => typeof url === 'string' && url.length > 0
      );
    for (const target of targets) {
      const remaining = deadline - Date.now();
      // 已經超預算：不再發起新請求，也不等它
      if (remaining <= 0) return null;
      const profile = await withDeadline(
        probe(target).catch(() => null),
        remaining
      );
      if (profile) return { block, profile };
    }
    return null;
  };

  /**
   * 先探一小批再決定要不要鋪開：反盜鏈 / 無 CORS 的源每次探測都會失敗，
   * 前幾個全空就沒必要再發幾十個註定失敗的請求（瀏覽器控制檯會刷一屏報錯）。
   */
  const warmup = candidates.slice(0, PROFILE_WARMUP_BLOCKS);
  const warmupEntries = await mapWithConcurrency(
    warmup,
    Math.min(concurrency, warmup.length),
    probeBlock
  );
  if (warmupEntries.every((entry) => entry === null)) {
    return finishWithoutProbe('分片媒體引數不可讀');
  }
  const restEntries =
    candidates.length > PROFILE_WARMUP_BLOCKS
      ? await mapWithConcurrency(
          candidates.slice(PROFILE_WARMUP_BLOCKS),
          concurrency,
          probeBlock
        )
      : [];
  const entries = [...warmupEntries, ...restEntries];

  /**
   * 樣本覆蓋率守衛。
   *
   * `resolveDominantProfile` 只統計「真正讀到引數」的塊，探測掛起或失敗的塊
   * 不參與投票。如果只成功了三五個塊，就可能出現「兩個廣告塊 + 一個正文塊」
   * 這樣的畸形樣本，把廣告認成正文、反手刪掉正文。因此要求至少一半的塊
   * 讀到引數（且不少於 3 個），否則這輪不做任何刪除。
   */
  const probedCount = entries.filter((entry) => entry !== null).length;
  const minSamples = Math.max(3, Math.ceil(candidates.length * 0.5));
  if (probedCount < minSamples) {
    return finishWithoutProbe(
      `媒體引數樣本不足（${probedCount}/${candidates.length}）`
    );
  }

  const dominant = resolveDominantProfile(
    entries.map((entry) => ({
      profile: entry?.profile ?? null,
      weight: entry ? 1 : 0,
    })),
    options.minDominantRatio ?? MIN_DOMINANT_RATIO
  );
  if (!dominant) {
    return finishWithoutProbe('媒體引數樣本不足');
  }

  const dominantKey = mediaProfileKey(dominant.profile);
  const profileBlocks = new Set<number>();
  const adProfiles = new Set<string>();
  entries.forEach((entry) => {
    if (!entry) return;
    // 寬高相同但幀率不同（正文 25fps / 廣告 30fps）同樣算另一套編碼
    if (sameMediaProfile(entry.profile, dominant.profile)) return;
    profileBlocks.add(entry.block.id);
    adProfiles.add(mediaProfileKey(entry.profile));
  });

  // 兩套規則的結論取並集：結構特徵命中 + 媒體引數命中
  const adBlocks = new Set<number>(structural);
  profileBlocks.forEach((id) => adBlocks.add(id));

  if (adBlocks.size === 0) {
    return finalizeAdRemoval(content, analyzed, adBlocks, 'none');
  }

  const source: RemovalSource =
    structural.size > 0 && profileBlocks.size > 0
      ? 'mixed'
      : profileBlocks.size > 0
      ? 'profile'
      : 'structural';
  const details: string[] = [];
  if (structural.size > 0) details.push(`結構特徵 ${structural.size} 塊`);
  if (profileBlocks.size > 0) {
    details.push(
      `正文 ${dominantKey}，廣告 ${Array.from(adProfiles).join(' / ')}`
    );
  }

  return finalizeAdRemoval(
    content,
    analyzed,
    adBlocks,
    source,
    details.join('；')
  );
}
