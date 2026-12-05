/**
 * 分片媒體引數探測：只讀分片前 32KB，解析出畫面的寬高。
 *
 * 為什麼需要它：採集站（非凡/電影天堂一類的 VIP 播放來源）把廣告「拼接」進正片時，
 * 播放列表裡看不到任何廣告痕跡——
 *
 *  - 沒有 `#EXT-X-CUE-OUT` / `CUE-IN` 這類 SCTE-35 標記；
 *  - 分片地址全是同一臺 CDN 上的隨機雜湊（`703ae0bd….ts?hash=…`），
 *    沒有 `/ad/`、`preroll` 之類關鍵詞；
 *  - 廣告塊與正文塊時長同量級（實測 14.2s / 4.9s vs 正文 18–80s），
 *    按「被長內容夾住的短塊」也判不出來。
 *
 * 唯一穩定的特徵是**編碼引數**：廣告通常由另一套轉碼流程產出，解析度 / 幀率
 * 與正文不同（實測正文 1920x800@25fps，廣告 1920x1080@30fps）。播放列表裡
 * 沒有這些資訊，只能讀分片本體。
 *
 * 實現要點：
 *  - 只發 Range 請求取頭部若干位元組。實測 TS 裡 SPS 位於分片第 **602–1376**
 *    位元組（6 個樣本，含正文與廣告），所以首輪只讀 4KB；萬一沒解析到 SPS
 *    再補讀 32KB 兜底。44 個塊一輪下來約 176KB，不到一個 1080p 分片的 1/10。
 *  - 結果按分片 URL 快取，播放器與預取器解析同一份播放列表時只會真正探測一次；
 *    播放器側還會先查 Cache Storage（見 `play-utils` 的探測函式），已快取的
 *    分片零請求。
 *  - 任何失敗（網路、CORS、非 2xx、解析不出 SPS）都返回 null，呼叫方據此
 *    「不做判定」，永遠退化為原有邏輯，不會因為探測失敗而誤刪正文。
 */

/** 首輪探測讀取的位元組數（實測 SPS 在 602–1376 位元組處） */
export const MEDIA_PROFILE_HEAD_BYTES = 4 * 1024;

/** 首輪沒解析到 SPS 時的兜底讀取長度 */
const FALLBACK_HEAD_BYTES = 32 * 1024;

/** 單次探測的超時（毫秒） */
const DEFAULT_TIMEOUT_MS = 4000;

/**
 * 「soft 失敗」第一次重試前的等待（毫秒）。
 *
 * soft = 5xx / 超時 / 讀到空響應：源站可能只是抖了一下，重試一次往往就好了。
 * 401/403/404/410 與 CORS/網路錯誤屬於 hard，重試只會多刷一條控制檯報錯，
 * 所以不重試。
 */
const PROBE_RETRY_DELAY_MS = 300;

/**
 * soft 失敗的負快取時長（毫秒）。
 *
 * hard 失敗是定論（這個源就是不給讀），本會話不再嘗試；
 * soft 失敗只記住 30s，等下一次播放列表解析（切集 / 拖回 / 預取）時再試。
 * 否則一次瞬時 502 會讓這個分片在整場會話裡永遠讀不到引數。
 */
const SOFT_FAILURE_TTL_MS = 30 * 1000;

/** 探測結果快取條數上限（播放器 + 預取器共用） */
const PROFILE_CACHE_LIMIT = 4096;

/**
 * 分片的編碼引數指紋。
 *
 * 只比寬高是不夠的：實測同一條播放來源里廣告與正文都是 1920x1080，差別只在
 * **幀率**（正文 25fps、廣告 30fps，來自 SPS VUI 裡的 timing_info）。
 * 因此把 `fps` 也納入指紋，但它是可選的——SPS 裡沒有 VUI 時留空，
 * 比較時退化為只看寬高（`sameMediaProfile()`）。
 */
export interface MediaProfile {
  width: number;
  height: number;
  /** 幀率（來自 SPS VUI timing_info）；缺失表示該 SPS 未寫幀率資訊 */
  fps?: number;
}

/** profile_idc 落在這些取值上時 SPS 裡帶 chroma_format_idc 等擴充套件欄位 */
const HIGH_PROFILE_IDCS = new Set([
  100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135,
]);

interface ProfileCacheEntry {
  profile: MediaProfile | null;
  /** 過期時間戳；0 表示不過期（成功結果與 hard 失敗） */
  expiresAt: number;
}

const profileCache = new Map<string, ProfileCacheEntry>();
const inflightProbes = new Map<string, Promise<MediaProfile | null>>();

/** 清除探測快取（測試用） */
export function resetMediaProfileCache(): void {
  profileCache.clear();
  inflightProbes.clear();
  originFailures.clear();
  unreadableOrigins.clear();
}

/** 畫面尺寸 + 幀率的字串鍵，用於投票與日誌輸出 */
export function mediaProfileKey(profile: MediaProfile): string {
  const size = `${profile.width}x${profile.height}`;
  return profile.fps ? `${size}@${profile.fps}fps` : size;
}

/**
 * 兩個分片是否屬於"同一套編碼"。
 *
 * 寬高必須一致；幀率只在**兩邊都讀得到**時才參與比較（25 vs 30 判不同，
 * 29.97 vs 30 判相同）。任何一邊缺幀率就退化為只看寬高，避免誤判。
 */
export function sameMediaProfile(a: MediaProfile, b: MediaProfile): boolean {
  if (a.width !== b.width || a.height !== b.height) return false;
  if (!a.fps || !b.fps) return true;
  return Math.abs(a.fps - b.fps) < 1.5;
}

/**
 * SPS 的按位讀取器（H.264 語法元素是 ue/se 這類變長碼）。
 *
 * 位寬最大只用到 32，因此用浮點累乘而不是 `<<`，避免 32 位進位溢位。
 */
class BitReader {
  private readonly bytes: Uint8Array;
  private bitPos = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  readBit(): number {
    const byteIndex = this.bitPos >> 3;
    if (byteIndex >= this.bytes.length) throw new RangeError('SPS 越界');
    const bit = (this.bytes[byteIndex] >> (7 - (this.bitPos & 7))) & 1;
    this.bitPos += 1;
    return bit;
  }

  readBits(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i += 1) value = value * 2 + this.readBit();
    return value;
  }

  readUe(): number {
    let zeros = 0;
    while (this.readBit() === 0) {
      zeros += 1;
      if (zeros > 31) throw new RangeError('SPS ue(v) 非法');
    }
    return 2 ** zeros - 1 + this.readBits(zeros);
  }

  readSe(): number {
    const code = this.readUe();
    const magnitude = Math.ceil(code / 2);
    return code % 2 === 1 ? magnitude : -magnitude;
  }
}

/** 跳過 scaling list（High profile 才可能出現） */
function skipScalingList(reader: BitReader, size: number): void {
  let last = 8;
  let next = 8;
  for (let i = 0; i < size; i += 1) {
    if (next !== 0) next = (last + reader.readSe() + 256) % 256;
    if (next !== 0) last = next;
  }
}

/** 去掉 H.264 的防競爭位元組（00 00 03 → 00 00） */
function stripEmulationPrevention(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  let written = 0;
  let zeros = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i];
    if (zeros >= 2 && byte === 0x03) {
      zeros = 0;
      continue;
    }
    out[written] = byte;
    written += 1;
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return out.subarray(0, written);
}

/**
 * 解析一個 H.264 SPS NAL，返回畫面寬高。
 *
 * @param nal 可帶 NAL 頭（0x67），也可直接是 SPS 的 RBSP 負載
 */
export function parseSpsProfile(nal: Uint8Array): MediaProfile | null {
  if (!nal || nal.length < 5) return null;
  const payload = (nal[0] & 0x1f) === 7 ? nal.subarray(1) : nal;
  const rbsp = stripEmulationPrevention(payload);

  try {
    const reader = new BitReader(rbsp);
    const profileIdc = reader.readBits(8);
    reader.readBits(8); // constraint flags
    reader.readBits(8); // level_idc
    reader.readUe(); // seq_parameter_set_id

    let chromaFormatIdc = 1;
    let separateColourPlane = 0;
    if (HIGH_PROFILE_IDCS.has(profileIdc)) {
      chromaFormatIdc = reader.readUe();
      if (chromaFormatIdc === 3) separateColourPlane = reader.readBit();
      reader.readUe(); // bit_depth_luma_minus8
      reader.readUe(); // bit_depth_chroma_minus8
      reader.readBit(); // qpprime_y_zero_transform_bypass_flag
      if (reader.readBit() === 1) {
        // seq_scaling_matrix_present_flag
        const lists = chromaFormatIdc !== 3 ? 8 : 12;
        for (let i = 0; i < lists; i += 1) {
          if (reader.readBit() === 1) skipScalingList(reader, i < 6 ? 16 : 64);
        }
      }
    }

    reader.readUe(); // log2_max_frame_num_minus4
    const pocType = reader.readUe();
    if (pocType === 0) {
      reader.readUe(); // log2_max_pic_order_cnt_lsb_minus4
    } else if (pocType === 1) {
      reader.readBit(); // delta_pic_order_always_zero_flag
      reader.readSe(); // offset_for_non_ref_pic
      reader.readSe(); // offset_for_top_to_bottom_field
      const cycle = reader.readUe();
      for (let i = 0; i < cycle; i += 1) reader.readSe();
    }

    reader.readUe(); // max_num_ref_frames
    reader.readBit(); // gaps_in_frame_num_value_allowed_flag
    const widthInMbs = reader.readUe() + 1;
    const heightInMapUnits = reader.readUe() + 1;
    const frameMbsOnly = reader.readBit();
    if (frameMbsOnly === 0) reader.readBit(); // mb_adaptive_frame_field_flag
    reader.readBit(); // direct_8x8_inference_flag

    let cropLeft = 0;
    let cropRight = 0;
    let cropTop = 0;
    let cropBottom = 0;
    if (reader.readBit() === 1) {
      cropLeft = reader.readUe();
      cropRight = reader.readUe();
      cropTop = reader.readUe();
      cropBottom = reader.readUe();
    }

    /**
     * VUI 裡可能帶 timing_info：`fps = time_scale / (2 * num_units_in_tick)`。
     *
     * 同一解析度下廣告與正文往往只差幀率（實測 25fps vs 30fps），這是把
     * 它們區分開的唯一編碼級訊號。SPS 沒寫 VUI 時 fps 留空。
     */
    let fps: number | undefined;
    if (reader.readBit() === 1) {
      // vui_parameters_present_flag
      if (reader.readBit() === 1) {
        // aspect_ratio_info_present_flag
        if (reader.readBits(8) === 255) {
          reader.readBits(16); // sar_width
          reader.readBits(16); // sar_height
        }
      }
      if (reader.readBit() === 1) reader.readBit(); // overscan_info
      if (reader.readBit() === 1) {
        // video_signal_type_present_flag
        reader.readBits(3); // video_format
        reader.readBit(); // video_full_range_flag
        if (reader.readBit() === 1) {
          // colour_description_present_flag
          reader.readBits(8); // colour_primaries
          reader.readBits(8); // transfer_characteristics
          reader.readBits(8); // matrix_coefficients
        }
      }
      if (reader.readBit() === 1) {
        // chroma_loc_info_present_flag
        reader.readUe();
        reader.readUe();
      }
      if (reader.readBit() === 1) {
        // timing_info_present_flag
        const numUnitsInTick = reader.readBits(32);
        const timeScale = reader.readBits(32);
        if (numUnitsInTick > 0 && timeScale > 0) {
          const value = timeScale / (2 * numUnitsInTick);
          if (Number.isFinite(value) && value > 0 && value < 1000) {
            // 保留兩位小數：29.97 / 23.98 這類不能取整
            fps = Math.round(value * 100) / 100;
          }
        }
      }
    }

    const chromaArrayType = separateColourPlane ? 0 : chromaFormatIdc;
    const subWidthC = chromaArrayType === 1 || chromaArrayType === 2 ? 2 : 1;
    const subHeightC = chromaArrayType === 1 ? 2 : 1;
    const cropUnitX = chromaArrayType === 0 ? 1 : subWidthC;
    const cropUnitY =
      chromaArrayType === 0
        ? 2 - frameMbsOnly
        : subHeightC * (2 - frameMbsOnly);

    const width = widthInMbs * 16 - (cropLeft + cropRight) * cropUnitX;
    const height =
      (2 - frameMbsOnly) * heightInMapUnits * 16 -
      (cropTop + cropBottom) * cropUnitY;
    if (!(width > 0) || !(height > 0)) return null;
    return fps ? { width, height, fps } : { width, height };
  } catch {
    return null;
  }
}

/** 從 `index` 起找下一個 Annex B 起始碼位置，找不到返回 -1 */
function findStartCode(bytes: Uint8Array, from: number): number {
  for (let i = from; i + 3 <= bytes.length; i += 1) {
    if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1) {
      return i > 0 && bytes[i - 1] === 0 ? i - 1 : i;
    }
  }
  return -1;
}

/**
 * 在 Annex B（TS 分片）位元組流裡找第一個 SPS 並解析尺寸。
 *
 * 不完整解 TS 複用：只要桶裡還帶著起始碼就能定位 NAL；TS 包頭本身不會
 * 製造 `00 00 01` 之外的假同步（起始碼前的 0 也已校驗）。
 */
export function parseAnnexBDimensions(bytes: Uint8Array): MediaProfile | null {
  for (let i = 2; i + 4 <= bytes.length; i += 1) {
    if (bytes[i] !== 0x01 || bytes[i - 1] !== 0 || bytes[i - 2] !== 0) {
      continue;
    }
    const headerAt = i + 1;
    if ((bytes[headerAt] & 0x1f) !== 7) continue;
    const next = findStartCode(bytes, headerAt + 1);
    const end = next === -1 ? bytes.length : next;
    const profile = parseSpsProfile(bytes.subarray(headerAt, end));
    if (profile) return profile;
  }
  return null;
}

/**
 * 從 fMP4 的 `avcC`（AVCDecoderConfigurationRecord）裡解析尺寸。
 *
 * 結構：`avcC` 之後 4 個位元組是設定版本/profile/compat/level，第 5 個位元組低
 * 5 位是 SPS 數量，隨後每個 SPS 以 2 位元組長度字首開頭。
 */
export function parseAvcCDimensions(bytes: Uint8Array): MediaProfile | null {
  for (let i = 0; i + 12 <= bytes.length; i += 1) {
    if (
      bytes[i] !== 0x61 ||
      bytes[i + 1] !== 0x76 ||
      bytes[i + 2] !== 0x63 ||
      bytes[i + 3] !== 0x43
    ) {
      continue;
    }
    const spsCount = bytes[i + 9] & 0x1f;
    let offset = i + 10;
    for (let n = 0; n < spsCount; n += 1) {
      if (offset + 2 > bytes.length) return null;
      const length = (bytes[offset] << 8) | bytes[offset + 1];
      offset += 2;
      if (length <= 0 || offset + length > bytes.length) return null;
      const profile = parseSpsProfile(bytes.subarray(offset, offset + length));
      if (profile) return profile;
      offset += length;
    }
    return null;
  }
  return null;
}

/** 從分片頭部的位元組裡解析畫面尺寸（先按 fMP4 找 avcC，再按 Annex B 找 SPS） */
export function parseMediaProfileHead(bytes: Uint8Array): MediaProfile | null {
  if (!bytes || bytes.length === 0) return null;
  return parseAvcCDimensions(bytes) ?? parseAnnexBDimensions(bytes);
}

/**
 * 讀取響應體的前 `limit` 位元組，超出部分直接取消。
 *
 * 兩個呼叫方都靠它避免把整個分片（1–2MB）讀進記憶體：網路探測時伺服器可能
 * 忽略 Range 直接回 200 全量，Cache Storage 裡則本來就是整片位元組。
 */
export async function readResponseHeadBytes(
  response: Response,
  limit: number
): Promise<Uint8Array | null> {
  const body = (response as unknown as { body?: ReadableStream<Uint8Array> })
    .body;
  const reader =
    body && typeof body.getReader === 'function' ? body.getReader() : null;

  if (!reader) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    return buffer.subarray(0, limit);
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.length === 0) continue;
    chunks.push(value);
    total += value.length;
  }
  // 伺服器忽略了 Range 時也必須及時收手
  void reader.cancel().catch(() => undefined);

  const out = new Uint8Array(Math.min(total, limit));
  let offset = 0;
  for (const chunk of chunks) {
    if (offset >= out.length) break;
    const take = Math.min(chunk.length, out.length - offset);
    out.set(chunk.subarray(0, take), offset);
    offset += take;
  }
  return out;
}

export interface MediaProfileProbeOptions {
  /** 便於測試注入；預設用全域性 fetch */
  fetchImpl?: typeof fetch;
  /** 單次探測的超時，預設 4s */
  timeoutMs?: number;
  /** 首輪讀取的位元組數，預設 4KB（解析不到 SPS 會自動補讀 32KB） */
  headBytes?: number;
  /** soft 失敗重試前的等待，預設 300ms；傳 0 表示立刻重試 */
  retryDelayMs?: number;
}

/** 連續多少次"硬失敗"後，認定該源在本會話不可探測 */
const ORIGIN_FAILURE_THRESHOLD = 2;

/**
 * 按 origin 記錄"探測硬失敗"（CORS / 網路錯誤 / 401·403·404·410）。
 *
 * 採集站常見整站防盜鏈：分片直連 403 且不帶 ACAO，探測必然全滅。要是每份
 * 播放列表都白打幾十個請求，控制檯會被 CORS 報錯刷屏、首幀也被拖慢。
 * 所以同一個 origin 連續失敗到閾值後就本次會話不再嘗試——退化為結構特徵
 * 判定（不刪廣告，但也不會誤刪）。
 */
const originFailures = new Map<string, number>();
const unreadableOrigins = new Set<string>();

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** 該分片所在源在本會話是否已被判定"不可探測"（測試/除錯用） */
export function isSegmentProbeBlocked(url: string): boolean {
  const origin = originOf(url);
  return origin !== null && unreadableOrigins.has(origin);
}

function noteProbeOutcome(url: string, hardFailure: boolean): void {
  const origin = originOf(url);
  if (!origin) return;
  if (!hardFailure) {
    originFailures.delete(origin);
    return;
  }
  const failures = (originFailures.get(origin) ?? 0) + 1;
  originFailures.set(origin, failures);
  if (failures >= ORIGIN_FAILURE_THRESHOLD) unreadableOrigins.add(origin);
}

type HeadResult =
  | { kind: 'ok'; head: Uint8Array }
  | { kind: 'hard' } // CORS / 網路 / 鑑權：重試與換分片都沒用
  | { kind: 'soft' }; // 5xx / 超時：可能只是瞬時問題

/** 發一次 Range 請求，返回前 `limit` 位元組 */
async function fetchHeadBytes(
  url: string,
  limit: number,
  options: MediaProfileProbeOptions
): Promise<HeadResult> {
  const fetchImpl =
    options.fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) return { kind: 'hard' };
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller =
    typeof AbortController === 'function' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      headers: { Range: `bytes=0-${limit - 1}` },
      signal: controller?.signal,
    });
    if (!response) return { kind: 'hard' };
    if (!response.ok) {
      const status = (response as unknown as { status?: number }).status;
      const hard =
        status === 401 || status === 403 || status === 404 || status === 410;
      return { kind: hard ? 'hard' : 'soft' };
    }
    const head = await readResponseHeadBytes(response, limit);
    return head ? { kind: 'ok', head } : { kind: 'soft' };
  } catch {
    // 超時是我們自己 abort 的：源站可能只是慢，歸入可重試
    if (controller?.signal.aborted) return { kind: 'soft' };
    // CORS / DNS / 連線被拒都會走到這裡，重試無用
    return { kind: 'hard' };
  } finally {
    clearTimeout(timer);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 讀分片頭，soft 失敗（5xx / 超時 / 空響應）重試一次。
 *
 * 只重試一次：探測是播放列表解析的前置步驟，不能讓一個壞源把首幀拖住；
 * 而 hard 失敗（401/403/404/410、CORS）重試註定還是同樣的結果，直接放棄。
 */
async function fetchHeadBytesWithRetry(
  url: string,
  limit: number,
  options: MediaProfileProbeOptions
): Promise<HeadResult> {
  const first = await fetchHeadBytes(url, limit, options);
  if (first.kind !== 'soft') return first;
  const delayMs = options.retryDelayMs ?? PROBE_RETRY_DELAY_MS;
  if (delayMs > 0) await delay(delayMs);
  return fetchHeadBytes(url, limit, options);
}

interface ProbeOutcome {
  profile: MediaProfile | null;
  /** 失敗是否只是瞬時的（soft）：true 時只做短期負快取，稍後可以再試 */
  retryable: boolean;
}

async function requestProfile(
  url: string,
  options: MediaProfileProbeOptions
): Promise<ProbeOutcome> {
  const headBytes = options.headBytes ?? MEDIA_PROFILE_HEAD_BYTES;
  const first = await fetchHeadBytesWithRetry(url, headBytes, options);
  if (first.kind !== 'ok') {
    const hard = first.kind === 'hard';
    noteProbeOutcome(url, hard);
    return { profile: null, retryable: !hard };
  }
  noteProbeOutcome(url, false);
  const profile = parseMediaProfileHead(first.head);
  if (profile) return { profile, retryable: false };
  // 少數源把 SPS 放得靠後：補讀一次再試，仍失敗就當不可讀
  if (headBytes >= FALLBACK_HEAD_BYTES)
    return { profile: null, retryable: false };
  const fallback = await fetchHeadBytesWithRetry(
    url,
    FALLBACK_HEAD_BYTES,
    options
  );
  if (fallback.kind !== 'ok') {
    const hard = fallback.kind === 'hard';
    // 補讀這一步也要記賬，否則這個源會一直被當成"可探測"而白打請求
    noteProbeOutcome(url, hard);
    return { profile: null, retryable: !hard };
  }
  // 讀到了位元組卻解析不出 SPS：再讀也沒用
  return { profile: parseMediaProfileHead(fallback.head), retryable: false };
}

/** 寫快取；`retryable` 為 true 時只記一個短 TTL，等下一次解析再試 */
function writeCache(
  url: string,
  profile: MediaProfile | null,
  retryable: boolean
): void {
  if (profileCache.size >= PROFILE_CACHE_LIMIT) profileCache.clear();
  profileCache.set(url, {
    profile,
    expiresAt:
      profile === null && retryable ? Date.now() + SOFT_FAILURE_TTL_MS : 0,
  });
}

/** 讀快取；命中且未過期才算命中 */
function readCache(url: string): {
  hit: boolean;
  profile: MediaProfile | null;
} {
  const entry = profileCache.get(url);
  if (!entry) return { hit: false, profile: null };
  if (entry.expiresAt !== 0 && entry.expiresAt <= Date.now()) {
    profileCache.delete(url);
    return { hit: false, profile: null };
  }
  return { hit: true, profile: entry.profile };
}

/**
 * 探測單個分片的畫面尺寸。
 *
 * 結果（包括 null）都會被快取：同一份播放列表會被播放器和預取器各解析一次，
 * 沒有快取就白白多付一倍的請求。區別在失敗的性質：
 *
 *  - 成功 / hard 失敗（401·403·404·410、CORS）→ 本會話的定論，永久快取；
 *  - soft 失敗（5xx / 超時 / 空響應）→ 先重試一次，仍失敗只記 30s，
 *    過一會兒（切集重解析、預取）還會再試，不會被一次抖動釘死。
 */
export function probeSegmentProfile(
  url: string,
  options: MediaProfileProbeOptions = {}
): Promise<MediaProfile | null> {
  if (!url) return Promise.resolve(null);
  // 該源已判定不可探測：直接放棄，不再產生註定 403 / CORS 的請求
  if (isSegmentProbeBlocked(url)) return Promise.resolve(null);
  const cached = readCache(url);
  if (cached.hit) return Promise.resolve(cached.profile);
  const pending = inflightProbes.get(url);
  if (pending) return pending;

  const task = requestProfile(url, options)
    .catch(() => ({ profile: null, retryable: true } as ProbeOutcome))
    .then((outcome) => {
      inflightProbes.delete(url);
      writeCache(url, outcome.profile, outcome.retryable);
      return outcome.profile;
    });
  inflightProbes.set(url, task);
  return task;
}

/**
 * 把外部已經拿到的結果寫回快取。
 *
 * 播放器側會先從 Cache Storage 裡讀分片頭（零網路）再解析；那個結果必須
 * 回寫到同一份快取裡，預取器解析同一份播放列表時才能直接命中——否則兩邊
 * 一個用快取、一個走網路，探測結論不一致就會讓預取時間軸和播放器錯位。
 */
export function rememberSegmentProfile(
  url: string,
  profile: MediaProfile
): void {
  if (!url || !profile) return;
  writeCache(url, profile, false);
}

export interface ProfileSample {
  profile: MediaProfile | null;
  /** 該樣本的權重，預設 1（按塊計數） */
  weight?: number;
}

export interface DominantProfile {
  profile: MediaProfile;
  weight: number;
  total: number;
}

/**
 * 取「正文」的媒體引數：出現次數最多的畫面尺寸。
 *
 * @param minRatio 最高票數佔總票數的下限；低於它說明這份播放列表本身就混著
 *   多種編碼（或樣本太少），此時不做任何判定，避免誤刪。
 */
export function resolveDominantProfile(
  samples: readonly ProfileSample[],
  minRatio = 0.6
): DominantProfile | null {
  const tally = new Map<string, DominantProfile>();
  let total = 0;

  for (const sample of samples) {
    if (!sample?.profile) continue;
    const weight = sample.weight ?? 1;
    if (!(weight > 0)) continue;
    total += weight;
    const key = mediaProfileKey(sample.profile);
    const entry = tally.get(key);
    if (entry) entry.weight += weight;
    else tally.set(key, { profile: sample.profile, weight, total: 0 });
  }

  let best: DominantProfile | null = null;
  tally.forEach((entry) => {
    if (!best || entry.weight > best.weight) best = entry;
  });
  if (!best || total === 0) return null;
  const winner = best as DominantProfile;
  if (winner.weight / total < minRatio) return null;
  return { profile: winner.profile, weight: winner.weight, total };
}
