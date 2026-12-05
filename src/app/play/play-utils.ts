/* eslint-disable @typescript-eslint/ban-ts-comment, @typescript-eslint/no-explicit-any, react-hooks/exhaustive-deps, no-console, @next/next/no-img-element */

/**
 * 播放頁純函式工具集合。
 *
 * 將不依賴 React 狀態/生命週期、可獨立測試的純邏輯從巨型播放頁中剝離，
 * 便於後續單元測試與複用。
 */

import {
  stripAdSegmentsByMediaProfile,
  stripAdSegmentsFromM3U8,
} from '@/lib/ad-filter';
import {
  type SegmentByteRange,
  normalizeByteRange,
} from '@/lib/video-byte-range';
import {
  buildSegmentCacheKey,
  DEFAULT_CACHE_SETTINGS,
  loadCacheSettings,
  probeSegmentProfileCacheFirst,
  readCachedSegment,
  recordSegmentProbe,
  touchMeta,
} from '@/lib/video-cache';

/** 切集後延遲恢復彈幕可見性的毫秒數 */
export const DANMAKU_VISIBLE_RESTORE_DELAY_MS = 1500;

/** 跳過片頭片尾設定結構 */
export interface SkipConfig {
  enable: boolean;
  intro_time: number;
  outro_time: number;
}

/**
 * 將秒數格式化為 00:00 或 00:00:00。
 */
export function formatTime(seconds: number): string {
  if (seconds === 0) return '00:00';

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = Math.round(seconds % 60);

  if (hours === 0) {
    // 不到一小時，格式為 00:00
    return `${minutes.toString().padStart(2, '0')}:${remainingSeconds
      .toString()
      .padStart(2, '0')}`;
  } else {
    // 超過一小時，格式為 00:00:00
    return `${hours.toString().padStart(2, '0')}:${minutes
      .toString()
      .padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}`;
  }
}

/**
 * 按需剔除播放列表中的廣告分片（僅結構特徵，同步）。
 *
 * 舊實現只刪除 `#EXT-X-DISCONTINUITY` 行：既不刪廣告分片，又丟掉 PTS
 * 斷點資訊，時間軸因此出現空洞（拖動報 `bufferSeekOverHole`、畫面回推、
 * 音畫錯位、最終撞 MSE 配額）。現在改為真正刪除廣告分片條目
 * （見 `@/lib/ad-filter`），所有不連續標記與 KEY/MAP 都保留。
 *
 * @param removeAds 是否啟用（設定面板裡的「去廣告」）；預設關閉
 */
export function filterAdsFromM3U8(
  m3u8Content: string,
  removeAds = false
): string {
  if (!m3u8Content || !removeAds) return m3u8Content;
  return stripAdSegmentsFromM3U8(m3u8Content);
}

/**
 * 按需剔除播放列表中的廣告分片（結構特徵 + 分片媒體引數，非同步）。
 *
 * 採集站的 VIP 播放來源會把廣告重新編碼後拼進正片：沒有 CUE 標記、分片地址
 * 是同 CDN 的隨機雜湊、塊時長與正文同量級，純結構規則一條都命不中。
 * 這類廣告由 `stripAdSegmentsByMediaProfile()` 讀取分片頭部的 SPS，
 * 按「與正文畫面尺寸不一致」來判定（詳見 `@/lib/ad-filter`）。
 *
 * 探測只讀每個塊首分片的前 4KB，且**先從 Cache Storage 裡取**（預取過的分片
 * 零網路請求），結果按 URL 快取、播放器與預取器共用同一條鏈路
 * （`probeSegmentProfileCacheFirst`）。任何失敗都會退回同步版本，因此這裡
 * 永遠不會把播放列表改壞。
 *
 * @param baseUrl 播放列表地址，用於解析相對分片地址
 * @param removeAds 是否啟用（設定面板裡的「去廣告」）；預設關閉
 */
export async function filterAdsFromM3U8Async(
  m3u8Content: string,
  baseUrl?: string,
  removeAds = false
): Promise<string> {
  if (!m3u8Content || !removeAds) return m3u8Content;
  try {
    return await stripAdSegmentsByMediaProfile(m3u8Content, {
      baseUrl,
      probe: probeSegmentProfileCacheFirst,
    });
  } catch {
    return stripAdSegmentsFromM3U8(m3u8Content);
  }
}

/** 彈幕密度擋位；預設擋位為 `normal`（標準） */
export type DanmakuDensity = 'sparse' | 'normal' | 'dense';

/** 彈幕密度擋位文案 */
export const DANMAKU_DENSITY_LABELS: Record<DanmakuDensity, string> = {
  sparse: '疏鬆',
  normal: '標準',
  dense: '密集',
};

/**
 * 各擋位的密度引數。
 *
 * 密度以「每軌每秒放行條數」為基準，實際速率隨當前可用軌道數動態變化：
 *
 *   interval = perInterval / (ratePerLane × 當前軌道數)
 *
 * - sparse：每軌 0.2 條/秒（約每軌 5 秒 1 條）；
 * - normal：每軌 0.5 條/秒；
 * - dense：每軌 1 條/秒。
 *
 * 這樣手機橫向（軌道少）和桌面全螢幕（軌道多）的觀感一致，也不會在高屏上
 * 浪費軌道。以 15 軌為例：疏鬆約 3 條/秒、標準約 7.5 條/秒、密集約
 * 15 條/秒，與此前固定引數基本一致。
 *
 * 舊實現是容量 28 的令牌桶：密集時段的前 28 條會被瞬間全部放行，之後長時間
 * 沒有彈幕（額度被同一時刻吃光）。這些同時放行的彈幕又會擠在第一條軌道右側
 * 排隊，導致時間和軌道分佈都不均勻。改為時間槽取樣後，放行量被均勻攤到整條
 * 時間軸上，配合軌道分配即可鋪滿所有開放軌道。
 */
export const DANMAKU_DENSITY_PRESETS: Record<
  DanmakuDensity,
  { ratePerLane: number; perInterval: number }
> = {
  sparse: { ratePerLane: 0.2, perInterval: 2 },
  normal: { ratePerLane: 0.5, perInterval: 2 },
  dense: { ratePerLane: 1, perInterval: 3 },
};

let activeDanmakuDensity: DanmakuDensity = 'normal';

/** 設定彈幕密度擋位；未設定 / 非法值回落到標準。 */
export function setDanmakuDensity(density: unknown): DanmakuDensity {
  activeDanmakuDensity =
    density === 'sparse' || density === 'dense' ? density : 'normal';
  return activeDanmakuDensity;
}

/** 讀取當前彈幕密度擋位。 */
export function getDanmakuDensity(): DanmakuDensity {
  return activeDanmakuDensity;
}

/**
 * 基礎過濾：只校驗物件與文字長度，不限制單集總量。
 *
 * 執行期只處理當前時間視窗內的彈幕與 ready 佇列，佇列長度本身不產生額外
 * 渲染開銷；密度節流與 ready 預算分別控制上屏速率和每幀 DOM 測量量，因此
 * 不需要在 load 階段截斷佇列。
 */
export function createDanmakuFilter() {
  return (danmu: any) => {
    if (!danmu || typeof danmu !== 'object') return false;

    if (typeof danmu.text === 'string' && danmu.text.length > 100) {
      return false;
    }

    return true;
  };
}

/**
 * 密度節流器：按當前擋位限制彈幕上屏速率。
 *
 * 返回 true 表示當前時間槽還有配額，呼叫方可以讓一條彈幕上屏；返回 false
 * 時呼叫方應把軌道結果置為 undefined，讓官方把彈幕放回 ready 佇列，下一幀
 * 再試。
 *
 * 為什麼不直接在 `beforeVisible` 裡丟棄：官方只會處理時間視窗（當前時間
 * ±0.1 秒）內的 wait 彈幕，同一時刻成簇的彈幕一旦在這裡被拒就會永久丟失，
 * 實測每秒只能上屏幾條。放回 ready 佇列後，積壓彈幕會按擋位速率陸續上屏，
 * 既不丟彈幕也不會瞬間爆量。
 *
 * 取樣按真實時鐘（上屏時刻）而不是彈幕自身時間，因此切換擋位後立即生效，
 * 且切回疏鬆時積壓彈幕也只會按新速率慢慢放出。
 */
export function createDanmakuDensityThrottle(
  now: () => number = () => Date.now() / 1000
) {
  let currentSlot = -1;
  let usedInSlot = 0;
  let lastDensity = activeDanmakuDensity;
  let lastInterval = -1;

  return (laneCount = 1): boolean => {
    if (lastDensity !== activeDanmakuDensity) {
      lastDensity = activeDanmakuDensity;
      currentSlot = -1;
      usedInSlot = 0;
    }

    const preset = DANMAKU_DENSITY_PRESETS[activeDanmakuDensity];
    const lanes = Math.max(1, Math.floor(Number(laneCount) || 1));
    // 軌道數變化（全螢幕、字號調整）時重新計算時間槽長度
    const interval = preset.perInterval / (lanes * preset.ratePerLane);
    if (interval !== lastInterval) {
      lastInterval = interval;
      currentSlot = -1;
      usedInSlot = 0;
    }

    const slot = Math.floor(now() / interval);
    if (slot !== currentSlot) {
      currentSlot = slot;
      usedInSlot = 0;
    }

    if (usedInSlot >= preset.perInterval) return false;

    usedInSlot += 1;
    return true;
  };
}

/**
 * 計算播放源綜合評分。
 *
 * 權重：解析度 60% + 下載速度 30% + 網路延遲 10%。
 *
 * 原則：**畫質優先，但慢源降權**——高解析度源優先；速度作為同檔位內的
 * 打破平局（同樣 1080p 時選更快的），並把慢到會卡的源明顯壓低，避免
 * 選到"解析度高但卡成 PPT"的源。
 */
export function calculateSourceScore(
  testResult: {
    quality: string;
    loadSpeed: string;
    pingTime: number;
  },
  maxSpeed: number,
  minPing: number,
  maxPing: number
): number {
  let score = 0;

  // 解析度評分 (60% 權重) —— 畫質優先
  const qualityScore = (() => {
    switch (testResult.quality) {
      case '4K':
        return 100;
      case '2K':
        return 85;
      case '1080p':
        return 75;
      case '720p':
        return 60;
      case '480p':
        return 40;
      case 'SD':
        return 20;
      default:
        return 0;
    }
  })();
  score += qualityScore * 0.6;

  // 下載速度評分 (30% 權重) —— 達標加分 + 同檔打破平局
  const speedScore = (() => {
    const speedStr = testResult.loadSpeed;
    if (speedStr === '未知' || speedStr === '測量中...') return 30;

    // 解析速度值
    const match = speedStr.match(/^([\d.]+)\s*(KB\/s|MB\/s)$/);
    if (!match) return 30;

    const value = parseFloat(match[1]);
    const unit = match[2];
    const speedKBps = unit === 'MB/s' ? value * 1024 : value;

    // 基於最大速度線性對映，最高100分
    const speedRatio = speedKBps / maxSpeed;
    return Math.min(100, Math.max(0, speedRatio * 100));
  })();
  score += speedScore * 0.3;

  // 網路延遲評分 (10% 權重) - 基於延遲範圍線性對映
  const pingScore = (() => {
    const ping = testResult.pingTime;
    if (ping <= 0) return 0; // 無效延遲給預設分

    // 如果所有延遲都相同，給滿分
    if (maxPing === minPing) return 100;

    // 線性對映：最低延遲=100分，最高延遲=0分
    const pingRatio = (maxPing - ping) / (maxPing - minPing);
    return Math.min(100, Math.max(0, pingRatio * 100));
  })();
  score += pingScore * 0.1;

  return Math.round(score * 100) / 100; // 保留兩位小數
}

/**
 * 建立彈幕外掛的預設設定物件。
 *
 * 每次呼叫返回全新物件，避免多處共享同一引用導致狀態汙染。
 */
export function createDanmakuDefaultConfig(): any {
  return {
    danmuku: '',
    speed: 5,
    margin: [10, '25%'],
    opacity: 1,
    color: '#FFFFFF',
    mode: 0,
    modes: [0, 1, 2],
    fontSize: 25,
    antiOverlap: true,
    synchronousPlayback: false,
    mount: undefined,
    heatmap: false,
    width: 512,
    points: [],
    filter: createDanmakuFilter(),
    beforeVisible: () => true,
    visible: true,
    emitter: false,
    maxLength: 200,
    lockTime: 5,
    theme: 'dark',
    OPACITY: {},
    FONT_SIZE: {},
    MARGIN: {},
    SPEED: {},
    COLOR: [],
    beforeEmit(_danmu: any) {
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve(true);
        }, 1000);
      });
    },
  };
}

/** 彈幕設定本地儲存鍵 */
export const DANMAKU_SETTINGS_STORAGE_KEY = 'danmaku_settings';

/**
 * 可持久化到本地的彈幕設定欄位。
 *
 * 僅包含使用者可調的展示類設定，不包含 danmuku 地址、mount 等執行時欄位。
 */
export interface DanmakuSettings {
  /** 彈幕是否可見 */
  visible: boolean;
  /** 不透明度，範圍 [0, 1] */
  opacity: number;
  /** 字號（畫素） */
  fontSize: number;
  /** 彈幕速度，範圍 [1, 10] */
  speed: number;
  /** 顯示區域 [上邊距, 下邊距] */
  margin: [number | string, number | string];
  /** 傳送彈幕的模式：0-滾動，1-頂部，2-底部 */
  mode: number;
  /** 可見的彈幕模式列表 */
  modes: number[];
  /** 是否防止彈幕重疊 */
  antiOverlap: boolean;
  /** 是否同步影片速度 */
  synchronousPlayback: boolean;
  /** 預設彈幕顏色 */
  color: string;
  /** 彈幕密度擋位（不傳給 artplayer，僅用於限流器） */
  density: DanmakuDensity;
}

/** 將數值限制在 [min, max] 區間內，非法值返回 undefined */
function clampNumber(
  value: unknown,
  min: number,
  max: number
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, value));
}

/** 校驗彈幕上下邊距（支援畫素數字與百分比字串） */
function normalizeMargin(
  value: unknown
): [number | string, number | string] | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;

  const normalizeEdge = (edge: unknown): number | string | undefined => {
    if (typeof edge === 'number' && Number.isFinite(edge)) return edge;
    if (typeof edge === 'string' && /^\d+(\.\d+)?%$/.test(edge)) return edge;
    return undefined;
  };

  const top = normalizeEdge(value[0]);
  const bottom = normalizeEdge(value[1]);
  if (top === undefined || bottom === undefined) return undefined;

  return [top, bottom];
}

/**
 * 從（可能不完整或不可信的）彈幕設定物件中提取可持久化的設定欄位。
 *
 * 同時用於寫入前的欄位提取與讀取後的資料校驗，避免髒資料注入播放器設定。
 */
export function pickDanmakuSettings(config: any): Partial<DanmakuSettings> {
  const result: Partial<DanmakuSettings> = {};
  if (!config || typeof config !== 'object') return result;

  if (typeof config.visible === 'boolean') result.visible = config.visible;

  const opacity = clampNumber(config.opacity, 0, 1);
  if (opacity !== undefined) result.opacity = opacity;

  const fontSize = clampNumber(config.fontSize, 12, 120);
  if (fontSize !== undefined) result.fontSize = fontSize;

  const speed = clampNumber(config.speed, 1, 10);
  if (speed !== undefined) result.speed = speed;

  const margin = normalizeMargin(config.margin);
  if (margin) result.margin = margin;

  const mode = clampNumber(config.mode, 0, 2);
  if (mode !== undefined) result.mode = Math.round(mode);

  if (Array.isArray(config.modes)) {
    const modes = config.modes.filter(
      (m: unknown): m is number =>
        typeof m === 'number' && Number.isFinite(m) && m >= 0 && m <= 2
    );
    result.modes = Array.from(new Set(modes));
  }

  if (typeof config.antiOverlap === 'boolean') {
    result.antiOverlap = config.antiOverlap;
  }

  if (typeof config.synchronousPlayback === 'boolean') {
    result.synchronousPlayback = config.synchronousPlayback;
  }

  if (typeof config.color === 'string' && config.color) {
    result.color = config.color;
  }

  if (
    config.density === 'sparse' ||
    config.density === 'normal' ||
    config.density === 'dense'
  ) {
    result.density = config.density;
  }

  return result;
}

/**
 * 讀取本地儲存的彈幕設定（含校驗），無有效資料時返回空物件。
 */
export function loadDanmakuSettings(): Partial<DanmakuSettings> {
  if (typeof window === 'undefined') return {};

  try {
    const raw = window.localStorage.getItem(DANMAKU_SETTINGS_STORAGE_KEY);
    if (!raw) return {};
    return pickDanmakuSettings(JSON.parse(raw));
  } catch {
    return {};
  }
}

/**
 * 將彈幕設定寫入本地儲存。
 *
 * 預設與已有設定合併，便於只更新部分欄位；replace 為 true 時整體覆蓋。
 */
export function saveDanmakuSettings(
  settings: Partial<DanmakuSettings>,
  options: { replace?: boolean } = {}
): void {
  if (typeof window === 'undefined') return;

  try {
    const merged = options.replace
      ? settings
      : { ...loadDanmakuSettings(), ...settings };
    window.localStorage.setItem(
      DANMAKU_SETTINGS_STORAGE_KEY,
      JSON.stringify(merged)
    );
  } catch {
    // localStorage 不可用（如隱私模式）時靜默失敗，不影響播放
  }
}

/**
 * 建立彈幕外掛初始設定：預設設定疊加本地已儲存的設定，重新整理後可自動恢復。
 */
export function createDanmakuInitialConfig(): any {
  // density 只用於限流器，不作為 artplayer 外掛的設定欄位傳入
  const { density, ...saved } = loadDanmakuSettings();
  setDanmakuDensity(density);
  return {
    ...createDanmakuDefaultConfig(),
    ...saved,
  };
}

/* ------------------------------------------------------------------ */
/* HLS 記憶體緩衝預算                                                     */
/* ------------------------------------------------------------------ */

/** 1MB，按 1024 進位制，和瀏覽器 MSE 的統計口徑一致 */
const MB = 1024 * 1024;

/**
 * 位元組預算的安全係數。
 *
 * 播放列表裡的 BANDWIDTH 是平均位元速率，實際分片（尤其是高動態畫面）會短暫
 * 高於它；留 15% 餘量，避免"剛好算滿"時先撞 SourceBuffer 配額。
 */
const BUFFER_SAFETY = 1.15;

/** 前向緩衝的最小有效時長：再短就不足以抗抖動 */
const MIN_FORWARD_SECONDS = 30;

/** 單個 SourceBuffer 的最小位元組預算，避免低位元速率時算出過小的值 */
const MIN_BUFFER_BYTES = 32 * MB;

/** 裝置檔位：0 寬裕 / 1 中等 / 2 緊張 */
type DeviceTier = 0 | 1 | 2;

/**
 * 各檔裝置可安全佔用的 MSE 位元組預算。
 *
 * 取值參考 Chrome 桌面端與移動端 SourceBuffer 的常見配額，並給影片 + 音訊
 * 兩個 SourceBuffer 留出餘量；超出這個值更容易觸發 `bufferFullError`。
 */
const DEVICE_BYTE_BUDGET: Record<DeviceTier, number> = {
  0: 192 * MB,
  1: 128 * MB,
  2: 72 * MB,
};

/** 時長目標：[前向目標, 前向硬上限, 回看時長]（秒） */
const TIME_TARGETS: Record<
  'cacheOff' | 'cacheOn',
  Record<DeviceTier, readonly [number, number, number]>
> = {
  // 未開快取：記憶體緩衝就是抗抖動的資本，儘量拉長
  cacheOff: {
    0: [120, 600, 30],
    1: [90, 360, 20],
    2: [60, 180, 15],
  },
  // 已開快取：Cache Storage 讀出來幾乎零延遲，記憶體緩衝只需保證平滑
  cacheOn: {
    0: [60, 300, 20],
    1: [45, 240, 15],
    2: [30, 120, 10],
  },
};

export interface HlsBufferPlan {
  /** 前向緩衝目標（秒） */
  maxBufferLength: number;
  /** 前向緩衝硬上限（秒） */
  maxMaxBufferLength: number;
  /** 已播放內容的保留時長（秒） */
  backBufferLength: number;
  /** MSE 單 SourceBuffer 位元組預算（位元組） */
  maxBufferSize: number;
  /** 目標時長裝不進位元組預算，已按位元組預算回壓時長（排查用） */
  limitedByBytes: boolean;
}

export interface HlsBufferPlanInput {
  /** 當前檔位位元速率（bit/s）。未知時只按裝置預算給出時長目標 */
  levelBitrate?: number | null;
  cacheEnabled?: boolean;
  /** navigator.deviceMemory（GB，Chrome 上限 8） */
  deviceMemory?: number;
  hardwareConcurrency?: number;
  /** 移動端 / 平板：MSE 配額通常比桌面緊張 */
  mobile?: boolean;
  saveData?: boolean;
}

function resolveDeviceTier(input: HlsBufferPlanInput): DeviceTier {
  const memory = input.deviceMemory ?? 0;
  const cores = input.hardwareConcurrency ?? 0;
  if (
    input.mobile ||
    (memory > 0 && memory <= 2) ||
    (cores > 0 && cores <= 2)
  ) {
    return 2;
  }
  if ((memory > 0 && memory <= 4) || (cores > 0 && cores <= 4)) return 1;
  return 0;
}

/**
 * 計算 hls.js 的記憶體緩衝計劃。
 *
 * hls.js 裡兩個閾值是相乘關係：
 *
 *   maxBufLen = min(maxBufferLength, maxBufferSize / 位元速率)
 *
 * 所以固定 90MB 時，8Mbps 只裝得下約 90s——**120s 的目標永遠達不成**。
 * 兩套閾值互相打架：hls.js 以為自己還能往前裝，實際早已頂到位元組上限，
 * 配額一緊就拋 `bufferFullError`，再走 flush 全緩衝的分支（畫面回退）。
 *
 * 這裡改成由「當前檔位位元速率 × 目標時長」反推位元組預算：
 * - 裝得下：位元組預算按需放大（上限為裝置預算），120s 真的能達成；
 * - 裝不下：位元組預算封頂，同時把時長目標回壓到能兌現的值，
 *   保證 `maxBufferLength` 與 `maxBufferSize` 始終自洽。
 */
export function planHlsBuffer(input: HlsBufferPlanInput = {}): HlsBufferPlan {
  const tier = resolveDeviceTier(input);
  const [targetForward, targetMax, targetBack] =
    TIME_TARGETS[input.cacheEnabled ? 'cacheOn' : 'cacheOff'][tier];

  let maxBufferLength = targetForward;
  let maxMaxBufferLength = targetMax;
  const backBufferLength = targetBack;
  if (input.saveData) {
    maxBufferLength = Math.min(maxBufferLength, 45);
    maxMaxBufferLength = Math.min(maxMaxBufferLength, 240);
  }

  const byteBudget = DEVICE_BYTE_BUDGET[tier];
  const bitrate = Number(input.levelBitrate);
  if (!Number.isFinite(bitrate) || bitrate <= 0) {
    return {
      maxBufferLength,
      maxMaxBufferLength,
      backBufferLength,
      maxBufferSize: byteBudget,
      limitedByBytes: false,
    };
  }

  const bytesPerSecond = bitrate / 8;
  const desired = Math.ceil(
    (maxBufferLength + backBufferLength) * bytesPerSecond * BUFFER_SAFETY
  );
  if (desired <= byteBudget) {
    return {
      maxBufferLength,
      maxMaxBufferLength,
      backBufferLength,
      // 不再固定 90MB，按位元速率與目標時長給足（8Mbps × 120s ≈ 172MB）
      maxBufferSize: Math.max(MIN_BUFFER_BYTES, desired),
      limitedByBytes: false,
    };
  }

  // 位元組預算裝不下目標時長：回壓時長，避免留下一個永遠達不成的目標
  const affordable = Math.floor(
    byteBudget / BUFFER_SAFETY / bytesPerSecond - backBufferLength
  );
  maxBufferLength = Math.max(
    MIN_FORWARD_SECONDS,
    Math.min(maxBufferLength, affordable)
  );
  maxMaxBufferLength = Math.max(
    maxBufferLength,
    Math.min(maxMaxBufferLength, maxBufferLength * 3)
  );
  return {
    maxBufferLength,
    maxMaxBufferLength,
    backBufferLength,
    maxBufferSize: byteBudget,
    limitedByBytes: true,
  };
}

/** 讀取當前裝置能力並計算緩衝計劃 */
export function planCurrentHlsBuffer(
  input: HlsBufferPlanInput = {}
): HlsBufferPlan {
  if (typeof navigator === 'undefined') return planHlsBuffer(input);
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean };
  };
  return planHlsBuffer({
    ...input,
    deviceMemory: nav.deviceMemory,
    hardwareConcurrency: nav.hardwareConcurrency,
    saveData: nav.connection?.saveData,
    mobile: /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(
      nav.userAgent || ''
    ),
  });
}

/** 寫回 hls 例項；hls.js 每個 tick 都會讀 config，執行期修改立即生效 */
export function applyHlsBufferPlan(hls: any, plan: HlsBufferPlan): void {
  const config = hls?.config;
  if (!config) return;
  config.maxBufferLength = plan.maxBufferLength;
  config.maxMaxBufferLength = plan.maxMaxBufferLength;
  config.backBufferLength = plan.backBufferLength;
  config.maxBufferSize = plan.maxBufferSize;
}

export interface HlsLoaderOptions {
  /**
   * 是否從點播播放列表中剔除廣告分片（設定面板裡的「去廣告」）。
   *
   * 只刪除廣告分片條目，`#EXT-X-DISCONTINUITY` / KEY / MAP 全部保留，
   * 因此不會像舊實現那樣製造時間軸空洞。直播列表與無法安全判定的
   * 播放列表會原樣返回。
   */
  blockAd?: boolean;
  /** 片段快取鍵是否走同源代理，必須與 VideoPrefetcher 保持一致 */
  useProxy?: boolean;
  /** 快取診斷回撥（命中/未命中），用於觀測快取鍵是否與預取器一致 */
  onProbe?: (hit: boolean) => void;
}

/**
 * 合成 hls.js 的 LoaderStats。
 *
 * 關鍵點：命中快取時不能上報"耗時 0"。hls.js 的 ABR 用 EWMA 估算頻寬，
 * 0 延遲會被當成無限頻寬，導致下一批片段直接判到最高位元速率而卡頓。
 * 這裡複用預取時記錄的真實耗時，讓頻寬估算保持連續。
 *
 * 另一個必須滿足的約束：各階段時間必須自洽且單調。hls.js 在
 * `onFragBuffered` 裡這樣反推"處理耗時"用於頻寬取樣：
 *
 *   processingMs = parsing.end - loading.start
 *                  - min(loading.first - loading.start, bwEstimator.getEstimateTTFB())
 *
 * 如果像舊實現那樣把 `parsing` / `buffering` 全填 0，這個差值就是
 * `0 - (now - span) - ...` 的負數；`EwmaBandWidthEstimator.sample()` 會把負值
 * 鉗到 `minDelayMs`（50ms），等價於**每個命中快取的分片都被當成 20–300 Mbps
 * 的下載**。ABR 隨即判到最高位元速率，真實頻寬跟不上就卡頓，觸發本站的弱網降檔；
 * 換檔會 flush 前向緩衝，播放位置因此被打回，聽起來就是"畫面突然閃回、
 * 音畫不同步"。所以時間線要整體鋪在 [start, end] 內：下載 80%、解析 20%。
 */
function buildCachedStats(
  costMs: number,
  bytes: number
): Record<string, unknown> {
  const end = performance.now();
  const span = Math.max(1, costMs);
  const start = end - span;
  const downloadEnd = start + span * 0.8;
  return {
    aborted: false,
    loaded: bytes,
    retry: 0,
    total: bytes,
    chunkCount: 1,
    bwEstimate: (bytes / span) * 1000,
    loading: { start, first: start + span * 0.2, end: downloadEnd },
    parsing: { start: downloadEnd, first: downloadEnd, end },
    buffering: { start: end, first: end, end },
  };
}

/**
 * 建立「去廣告 + 快取優先」的 HLS Loader。
 *
 * - manifest / level：按需剔除廣告分片（不連續標記保持不變）
 * - fragment：先查 Cache Storage（由 VideoPrefetcher 預取填充），命中直接返回，
 *   未命中再走原 loader 回源。因此快取未命中時行為與預設 loader 完全一致。
 */
export function createCustomHlsLoader(
  Hls: any,
  options: HlsLoaderOptions = {}
): any {
  const BaseLoader = Hls.DefaultConfig.loader;
  // 關閉時不改寫播放列表，行為與預設 loader 完全一致
  const useAdFilter = options.blockAd === true;
  const onProbe = options.onProbe ?? recordSegmentProbe;

  /**
   * 構建候選快取鍵列表（按可能性先後排序）。
   *  - 不再信任建立時快照的 useProxy：設定面板裡切開關後，loader 和預取器
   *    用的 format 可能不統一，因此兩種 format 都生成，逐個試。
   *  - 再疊加 readCachedSegment 內部的「相對路徑/絕對 URL」雙重兜底，
   *    基本能覆蓋所有 key 不一致的情況。
   */
  function candidateCacheKeys(
    contextUrl: string,
    range?: SegmentByteRange
  ): string[] {
    const liveSettings =
      typeof window !== 'undefined'
        ? loadCacheSettings()
        : DEFAULT_CACHE_SETTINGS;
    const preferredUseProxy =
      options.useProxy !== undefined ? options.useProxy : liveSettings.useProxy;
    const urls = new Set<string>();
    // 優先按當前偏好的 useProxy 生成，其次反過來兜底
    urls.add(buildSegmentCacheKey(contextUrl, preferredUseProxy, range));
    urls.add(buildSegmentCacheKey(contextUrl, !preferredUseProxy, range));
    return Array.from(urls);
  }

  return class MoontvHlsLoader extends BaseLoader {
    constructor(config: any) {
      super(config);
      const baseLoad = this.load.bind(this);
      const baseAbort =
        typeof this.abort === 'function' ? this.abort.bind(this) : null;
      const baseDestroy =
        typeof this.destroy === 'function' ? this.destroy.bind(this) : null;

      // 基類是 any，成員無法直接推斷，這裡做一次顯式斷言。
      // `stats` 是 hls.js 內部讀取頻寬估算的來源，必須就地更新。
      const self = this as unknown as { stats: Record<string, unknown> };

      // 快取查詢是非同步的：若期間 hls.js 取消了這次載入（seek / 切位元速率 /
      // 元件解除安裝），必須讓後續的 onSuccess 與回源請求同時失效，
      // 否則會發出一個沒人接收的網路請求。
      let cancelled = false;

      this.abort = function () {
        cancelled = true;
        baseAbort?.();
      };

      this.destroy = function () {
        cancelled = true;
        baseDestroy?.();
      };

      this.load = function (context: any, cfg: any, callbacks: any) {
        // hls.js 不同版本 loader 呼叫約定不一致，type/url 可能在 context 或 cfg 上：
        //   - type: manifest / level / fragment
        //   - url / uri: 實際請求地址
        // 這裡做一次健壯的欄位探測。
        const rawType =
          (context && typeof context.type === 'string'
            ? context.type
            : undefined) ??
          (cfg && typeof cfg.type === 'string' ? cfg.type : undefined);
        const rawUrl =
          (context &&
          (typeof context.url === 'string' || typeof context.uri === 'string')
            ? context.url || context.uri
            : undefined) ??
          (cfg && (typeof cfg.url === 'string' || typeof cfg.uri === 'string')
            ? cfg.url || cfg.uri
            : undefined);
        const rangeStart = context?.rangeStart ?? cfg?.rangeStart;
        const rangeEnd = context?.rangeEnd ?? cfg?.rangeEnd;
        const type: string | undefined = rawType as any;
        const url = typeof rawUrl === 'string' ? rawUrl : '';

        // ① 文字播放列表：顯式開啟時剔除廣告分片
        if (type === 'manifest' || type === 'level') {
          if (useAdFilter) {
            const onSuccess = callbacks.onSuccess;
            callbacks.onSuccess = function (
              response: any,
              stats: any,
              ctx: any
            ) {
              const data = response?.data;
              if (typeof data !== 'string') {
                return onSuccess(response, stats, ctx, null);
              }
              // 需要讀分片頭才能判斷「廣告是不是另一套編碼」，所以這裡必須
              // 非同步等待；filterAdsFromM3U8Async 內部已兜住所有異常，最壞
              // 情況就是退回同步的結構特徵過濾。
              const baseUrl =
                typeof response?.url === 'string' && response.url
                  ? response.url
                  : url || undefined;
              void filterAdsFromM3U8Async(data, baseUrl, true).then(
                (filtered) => {
                  // 探測期間 hls.js 可能已經取消（seek / 切位元速率 / 解除安裝）
                  if (cancelled) return;
                  response.data = filtered;
                  onSuccess(response, stats, ctx, null);
                }
              );
            };
          }
          baseLoad(context, cfg, callbacks);
          return;
        }

        // ② 片段：快取優先
        //    - 有效的 [rangeStart, rangeEnd) 使用獨立快取鍵，包含從 0 開始的區間。
        //      rangeEnd=0 / undefined 是 hls.js 的整檔案哨兵，不應誤判。
        //    - 沒有明確 type 時：優先用 hls.js 的 `context.frag` 判定，
        //      URL 字尾/關鍵詞只作為兜底啟發式。
        const looksLikeFragment =
          /\.(ts|m4s|m4v|mp4|webm|aac|mp3)(\?|$)/i.test(url) ||
          /segment|fragment|clip|part|chunk|frag|plist/i.test(url);
        /** 子播放列表 / 字幕等文字請求：即使 hls.js 塞了 frag 也不能當分片查詢 */
        const looksLikeTextResource = /\.(m3u8|m3u|vtt|webvtt)(\?|$)/i.test(
          url
        );
        /**
         * 分片判定。
         *
         * hls.js 1.6 的 `createLoaderContext()` 只給分片上下文塞
         * `{ frag, part, responseType: 'arraybuffer', url, headers, rangeStart, rangeEnd }`，
         * **沒有 `type` 欄位**（`type` 只出現在 manifest / level / track 等播放列表請求上），
         * 所以 `type === 'fragment'` 實際永遠不成立，過去全靠 URL 字尾猜。
         *
         * 採集站常把 TS 切片偽裝成 `.jpeg` / `.jpg` / `.png`（響應頭也是 image/jpeg，
         * 內容仍是 TS），這類 URL 字尾猜不出來，於是快取查詢整段被跳過：
         * 預取照常下載寫入、播放卻永遠回源，命中率恆為 0。
         * 因此以 `context.frag` 這個 hls.js 內部標誌為主來判斷。
         */
        const treatAsFragment =
          !looksLikeTextResource &&
          (type === 'fragment' ||
            Boolean(context && context.frag) ||
            (!type && looksLikeFragment));
        const range = normalizeByteRange(rangeStart, rangeEnd);
        const invalidRange = !range && (rangeStart > 0 || rangeEnd > 0);

        if (!treatAsFragment || invalidRange || typeof caches === 'undefined') {
          baseLoad(context, cfg, callbacks);
          return;
        }

        // 候選快取鍵按 (useProxy=true/false) × (相對路徑/絕對URL) 生成，
        // 任何一個命中就算命中，解決設定切換 / 瀏覽器自動補全 origin 導致的不匹配。
        const keys = candidateCacheKeys(url, range);

        (async () => {
          for (const cacheKey of keys) {
            const res = await readCachedSegment(cacheKey);
            if (!res) continue;
            if (cancelled) return;

            const { fragment, matchedKey } = res;

            onProbe(true);
            void touchMeta(matchedKey);

            // 就地更新基礎類的 stats，避免 hls.js 頻寬估算失真
            const stats = buildCachedStats(
              fragment.costMs,
              fragment.data.byteLength
            );
            Object.assign(self.stats, stats);

            callbacks.onSuccess(
              { url: context.url, data: fragment.data },
              self.stats,
              context
            );
            return;
          }

          // 所有候選鍵都沒命中 → 走網路
          if (cancelled) return;
          onProbe(false);
          baseLoad(context, cfg, callbacks);
        })().catch(() => {
          if (!cancelled) baseLoad(context, cfg, callbacks);
        });
      };
    }
  };
}
