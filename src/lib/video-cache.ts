/**
 * 影片片段本地快取層。
 *
 * 職責邊界：Cache Storage 讀寫 + IndexedDB 後設資料 + LRU 淘汰 + 設定持久化。
 * 不做任何與播放器狀態相關的判斷，因此可以在影片暫停、頁面切到後臺時繼續工作。
 *
 * 關於「為什麼不用 Service Worker」：
 *   1. 程式碼裡本來就在替換 hls.js 的 loader（做去廣告），疊加 cache-first 零註冊成本；
 *   2. next-pwa 的 dest 是 public，會在生產構建時覆蓋手寫的 public/sw.js，scope 會衝突；
 *   3. 跨域片段經 SW 攔截拿到的是 opaque response，cache.put 存不了內容。
 */

import {
  type MediaProfile,
  MEDIA_PROFILE_HEAD_BYTES,
  parseMediaProfileHead,
  probeSegmentProfile,
  readResponseHeadBytes,
  rememberSegmentProfile,
} from './segment-media-probe';
import { type SegmentByteRange } from './video-byte-range';

/** 片段響應體的 Cache Storage 桶名 */
export const VIDEO_CACHE_NAME = 'moontv-video-v1';

const META_DB = 'moontv-video-meta';
const META_VERSION = 1;
const META_STORE = 'segments';

export const CACHE_SETTINGS_KEY = 'video_cache_settings';

export interface SegmentMeta {
  /** Cache Storage 中的 key（同源代理 URL 或源站絕對 URL） */
  key: string;
  /** 影集標識 `${source}:${id}:${episodeIndex}`，用於按集淘汰 */
  episodeKey: string;
  /** 影片標題，用於快取面板展示 */
  title?: string;
  /** 影視源說明文字，用於快取面板展示 */
  source?: string;
  /** 片段序號（1 基，便於排查） */
  index: number;
  /** 片段在影片中的實際起止時間（秒），舊快取可能沒有 */
  startTime?: number;
  endTime?: number;
  /** 位元組數 */
  bytes: number;
  /** 預取時的實際耗時(ms)，用於給 hls.js 合成 LoaderStats，避免 ABR 高估頻寬 */
  costMs: number;
  /** 最後存取時間戳，LRU 依據 */
  lastAccess: number;
}

/**
 * 前向快取"不設上限"的哨兵值。
 *
 * 傳 0 表示一直往後鋪，直到播放列表最後一個分片；播放推進時只做增量續跑，
 * 暫停、頁面切到後臺都不會讓佇列停下來。真正的兜底交給位元組上限
 * （`maxBytesPerEpisode` / `maxTotalBytes`）與 LRU 淘汰，而不是時間。
 */
export const UNLIMITED_HORIZON_SECONDS = 0;

/** 快取併發檔位：只提供低/中/高三檔，不開放任意數值 */
export type CacheConcurrencyMode = 'low' | 'medium' | 'high';

/**
 * 檔位與分片併發數的對應關係（設定介面與排程器共用同一份定義）。
 *
 * 取值依據（採集站 HLS 的實際分佈：分片 0.5–5 MB，偶爾到 8–12 MB；
 * 1080p 常見位元速率 2.5–6 Mbps，分片 4–10 s）：
 *
 * - 預取只需追上播放位元速率（1080p ≈ 0.6 MB/s），2 路就能覆蓋實時預取，
 *   所以低檔取 2，給弱網/省流留一檔不搶頻寬的選擇；
 * - 中檔 4 路是日常預設：按單分片 3 MB、單請求 ~0.6 s 計，
 *   4 路 ≈ 20 MB/s，一部 40 分鐘、2.25 GB 的 1080p 約 2 分鐘補齊視野，
 *   同時不會讓播放器的 hls 請求排在大量預取後面；
 * - 高檔 8 路用於批次預熱：8 路足以跑滿 50–100 Mbps 的家用頻寬，
 *   再往上只是把 0.5–5 MB 的小分片堆成排隊，收益遞減而尾延遲變差。
 */
export const CACHE_CONCURRENCY_PRESETS: Record<CacheConcurrencyMode, number> = {
  low: 2,
  medium: 4,
  high: 8,
};

export interface CacheSettings {
  /** 總開關 */
  enabled: boolean;
  /** 切換集數或換片時清理快取，保留當前集與下一集預熱 */
  autoClearOnEpisodeChange: boolean;
  /** 分片下載併發數，由 concurrencyMode 決定（2 / 4 / 8），只讀派生值 */
  concurrency: number;
  /** 併發檔位 */
  concurrencyMode: CacheConcurrencyMode;
  /**
   * 前向快取目標時長（秒）。
   *
   * `UNLIMITED_HORIZON_SECONDS`（0）= 不設時間上限，快取到片尾。
   */
  horizonSeconds: number;
  /** 單集最大佔用（位元組） */
  maxBytesPerEpisode: number;
  /** 全部快取最大佔用（位元組） */
  maxTotalBytes: number;
  /** 直連失敗時是否允許同源代理兜底；同時決定快取鍵格式以相容舊快取 */
  useProxy: boolean;
}

export const DEFAULT_CACHE_SETTINGS: CacheSettings = {
  enabled: false,
  autoClearOnEpisodeChange: false,
  concurrency: CACHE_CONCURRENCY_PRESETS.low,
  concurrencyMode: 'low',
  // 預設不設時間上限：暫停後一直往後快取，直到片尾或觸發位元組上限淘汰
  horizonSeconds: UNLIMITED_HORIZON_SECONDS,
  maxBytesPerEpisode: 800 * 1024 * 1024,
  maxTotalBytes: 3 * 1024 * 1024 * 1024,
  useProxy: true,
};

function clampNumber(
  value: unknown,
  min: number,
  max: number
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, value));
}

/* ------------------------------------------------------------------ */
/* 設定讀寫                                                            */
/* ------------------------------------------------------------------ */

export function loadCacheSettings(): CacheSettings {
  if (typeof window === 'undefined') return DEFAULT_CACHE_SETTINGS;
  try {
    const raw = window.localStorage.getItem(CACHE_SETTINGS_KEY);
    if (!raw) return DEFAULT_CACHE_SETTINGS;
    return normalizeCacheSettings(JSON.parse(raw));
  } catch {
    return DEFAULT_CACHE_SETTINGS;
  }
}

/** 把任意併發數收斂到最接近的預設檔位 */
export function closestConcurrencyMode(value: number): CacheConcurrencyMode {
  const modes: CacheConcurrencyMode[] = ['low', 'medium', 'high'];
  let best: CacheConcurrencyMode = modes[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const mode of modes) {
    const distance = Math.abs(CACHE_CONCURRENCY_PRESETS[mode] - value);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = mode;
    }
  }
  return best;
}

/**
 * 解析併發檔位。
 *
 * 舊版本支援"自定義併發"，存量設定裡可能是 `concurrencyMode: 'custom'`
 * 加一個 `customConcurrency`（也可能是更早的只存 `concurrency`）。
 * 現在只保留三檔預設，這些歷史值一律按最接近的檔位收斂，
 * 保證升級後不會因為欄位缺失回落到 1 路。
 */
function normalizeConcurrencyMode(
  raw: Record<string, unknown>
): CacheConcurrencyMode {
  const mode = raw.concurrencyMode;
  if (mode === 'low' || mode === 'medium' || mode === 'high') return mode;
  if (mode !== undefined && mode !== 'custom') {
    return DEFAULT_CACHE_SETTINGS.concurrencyMode;
  }
  const legacy = clampNumber(
    raw.customConcurrency ?? raw.concurrency,
    1,
    Number.MAX_SAFE_INTEGER
  );
  return legacy === undefined
    ? DEFAULT_CACHE_SETTINGS.concurrencyMode
    : closestConcurrencyMode(legacy);
}

/** 對可能不可信的設定做欄位級校驗，避免髒資料導致配額失控 */
export function normalizeCacheSettings(input: unknown): CacheSettings {
  if (!input || typeof input !== 'object') return DEFAULT_CACHE_SETTINGS;
  const raw = input as Record<string, unknown>;

  const settings: CacheSettings = { ...DEFAULT_CACHE_SETTINGS };

  if (typeof raw.enabled === 'boolean') settings.enabled = raw.enabled;
  if (typeof raw.autoClearOnEpisodeChange === 'boolean') {
    settings.autoClearOnEpisodeChange = raw.autoClearOnEpisodeChange;
  }
  if (typeof raw.useProxy === 'boolean') settings.useProxy = raw.useProxy;

  // 併發只能來自三檔預設，寫入端的 concurrency 欄位被忽略並重新派生。
  settings.concurrencyMode = normalizeConcurrencyMode(raw);
  settings.concurrency = CACHE_CONCURRENCY_PRESETS[settings.concurrencyMode];

  const horizon = clampNumber(raw.horizonSeconds, 0, 7200);
  if (horizon !== undefined) {
    // 0 是「無限」哨兵，必須原樣保留；其餘值低於 1 分鐘沒有意義，抬到 60s
    settings.horizonSeconds =
      horizon === 0
        ? UNLIMITED_HORIZON_SECONDS
        : Math.max(60, Math.round(horizon));
  }

  const perEpisode = clampNumber(
    raw.maxBytesPerEpisode,
    50 * 1024 * 1024,
    8 * 1024 ** 3
  );
  if (perEpisode !== undefined)
    settings.maxBytesPerEpisode = Math.round(perEpisode);

  const total = clampNumber(
    raw.maxTotalBytes,
    100 * 1024 * 1024,
    20 * 1024 ** 3
  );
  if (total !== undefined) settings.maxTotalBytes = Math.round(total);

  if (settings.maxBytesPerEpisode > settings.maxTotalBytes) {
    settings.maxBytesPerEpisode = settings.maxTotalBytes;
  }

  return settings;
}

export function saveCacheSettings(next: Partial<CacheSettings>): CacheSettings {
  const merged = normalizeCacheSettings({ ...loadCacheSettings(), ...next });
  try {
    window.localStorage.setItem(CACHE_SETTINGS_KEY, JSON.stringify(merged));
  } catch {
    // 隱私模式 / 儲存配額滿時靜默失敗，不影響播放
  }
  return merged;
}

/* ------------------------------------------------------------------ */
/* IndexedDB 後設資料                                                    */
/* ------------------------------------------------------------------ */

let dbPromise: Promise<IDBDatabase> | null = null;

function indexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openMetaDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(META_DB, META_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(META_STORE)) {
        const store = db.createObjectStore(META_STORE, { keyPath: 'key' });
        store.createIndex('by_episode', 'episodeKey');
        store.createIndex('by_access', 'lastAccess');
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });

  // 開啟失敗時清除快取控制代碼，允許下次重試
  dbPromise.catch(() => {
    dbPromise = null;
  });

  return dbPromise;
}

function runTx<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest
): Promise<T> {
  return openMetaDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(META_STORE, mode);
        const request = fn(transaction.objectStore(META_STORE));
        // Request success precedes commit; a transaction may still abort.
        transaction.oncomplete = () => resolve(request.result as T);
        transaction.onabort = () =>
          reject(
            transaction.error || new Error('Metadata transaction aborted')
          );
        transaction.onerror = () => reject(transaction.error);
        request.onerror = () => reject(request.error);
      })
  );
}

export const metaStore = {
  put(record: SegmentMeta): Promise<void> {
    return runTx<void>('readwrite', (store) => store.put(record));
  },
  get(key: string): Promise<SegmentMeta | undefined> {
    return runTx<SegmentMeta | undefined>('readonly', (store) =>
      store.get(key)
    );
  },
  del(key: string): Promise<void> {
    return runTx<void>('readwrite', (store) => store.delete(key));
  },
  all(): Promise<SegmentMeta[]> {
    return runTx<SegmentMeta[]>('readonly', (store) => store.getAll());
  },
  clear(): Promise<void> {
    return runTx<void>('readwrite', (store) => store.clear());
  },
};

/** 30 秒內同一 key 只寫一次 lastAccess，避免命中快取時頻繁寫盤 */
const lastTouchAt = new Map<string, number>();
const TOUCH_INTERVAL_MS = 30_000;

export async function touchMeta(key: string): Promise<void> {
  const now = Date.now();
  // 先按所有變體更新記憶體裡的 lastTouchAt，避免同一快取內容因 key 形式不同頻繁寫盤
  const variants = getCacheKeyVariants(key);
  const throttled = variants.some((v) => {
    const previous = lastTouchAt.get(v);
    return previous !== undefined && now - previous < TOUCH_INTERVAL_MS;
  });
  if (throttled) return;
  for (const [entry, touchedAt] of Array.from(lastTouchAt)) {
    if (now - touchedAt >= TOUCH_INTERVAL_MS) lastTouchAt.delete(entry);
  }
  variants.forEach((v) => lastTouchAt.set(v, now));

  try {
    // 按每個變體都嘗試查詢並更新 lastAccess，保證 LRU 語義正確
    for (const v of variants) {
      const record = await metaStore.get(v);
      if (record) {
        record.lastAccess = now;
        await metaStore.put(record);
      }
    }
  } catch {
    // 後設資料寫入失敗不影響播放
  }
}

/* ------------------------------------------------------------------ */
/* Cache Storage                                                       */
/* ------------------------------------------------------------------ */

export function isCacheStorageAvailable(): boolean {
  return typeof caches !== 'undefined';
}

export async function openVideoCache(): Promise<Cache | null> {
  if (!isCacheStorageAvailable()) return null;
  try {
    return await caches.open(VIDEO_CACHE_NAME);
  } catch {
    return null;
  }
}

/**
 * 把快取鍵在「相對路徑形式」和「絕對 URL 形式」之間互相換算，用於
 * 解決 cache.put 寫入時某些瀏覽器自動把相對路徑補成帶 origin 的絕對 URL，
 * 導致讀取側用相對路徑查不到的問題。
 */
export function getCacheKeyVariants(key: string): string[] {
  const variants: string[] = [key];
  try {
    if (typeof location !== 'undefined') {
      const origin = location.origin;
      // 傳入 key 是相對路徑（以 / 開頭，不是 //，不是 http...）
      if (
        key.startsWith('/') &&
        !key.startsWith('//') &&
        !/^https?:/i.test(key)
      ) {
        const abs = `${origin}${key}`;
        if (abs !== key) variants.push(abs);
      } else {
        // 傳入 key 是絕對 URL：如果 origin 一致，推回相對路徑再查一次
        const u = new URL(key);
        if (u.origin === origin && u.pathname !== '') {
          const rel = `${u.pathname}${u.search}${u.hash}`;
          if (rel !== key) variants.push(rel);
        }
      }
    }
  } catch {
    /* ignore */
  }
  return Array.from(new Set(variants));
}

export async function hasCachedSegment(key: string): Promise<boolean> {
  const cache = await openVideoCache();
  if (!cache) return false;
  try {
    for (const candidate of getCacheKeyVariants(key)) {
      if ((await cache.match(candidate)) !== undefined) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** 申請持久化儲存，降低磁碟緊張時被瀏覽器整塊清理的機率 */
export async function ensurePersistentStorage(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist)
    return false;
  try {
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export interface CacheStorageEstimate {
  usage: number;
  quota: number;
  ratio: number;
}

export async function estimateStorage(): Promise<CacheStorageEstimate | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate)
    return null;
  try {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    return { usage, quota, ratio: quota > 0 ? usage / quota : 0 };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 命中率探針                                                          */
/* ------------------------------------------------------------------ */

/**
 * 片段快取命中/未命中計數。
 *
 * 用途：預取器與 loader 的快取鍵必須位元組一致，一旦 `applyURL` 之類的
 * URL 解析出現分歧，快取會靜默 0 命中（表現為"預取白跑、播放依舊走網路"）。
 * 命中率是最直接的觀測手段，設定面板裡會展示。
 */
const segmentProbe = { hits: 0, misses: 0 };

export function recordSegmentProbe(hit: boolean): void {
  if (hit) segmentProbe.hits += 1;
  else segmentProbe.misses += 1;
}

export function getSegmentProbe(): {
  hits: number;
  misses: number;
  hitRate: number;
} {
  const total = segmentProbe.hits + segmentProbe.misses;
  return {
    hits: segmentProbe.hits,
    misses: segmentProbe.misses,
    hitRate: total > 0 ? segmentProbe.hits / total : 0,
  };
}

export function resetSegmentProbe(): void {
  segmentProbe.hits = 0;
  segmentProbe.misses = 0;
}

/**
 * LRU 淘汰。
 *
 * 兩輪：先按 episodeKey 內淘汰最久未存取的片段滿足單集上限，
 * 再按全域性最久未存取淘汰滿足總上限。
 *
 * @returns 實際刪除的片段數量
 */
export async function enforceQuota(
  settings: CacheSettings = loadCacheSettings()
): Promise<number> {
  const cache = await openVideoCache();
  if (!cache) return 0;

  let records: SegmentMeta[];
  try {
    records = await metaStore.all();
  } catch {
    return 0;
  }
  if (records.length === 0) return 0;

  const victims = new Set<string>();
  let total = records.reduce((sum, record) => sum + (record.bytes || 0), 0);

  // ① 單集超限
  const grouped = new Map<string, SegmentMeta[]>();
  for (const record of records) {
    const list = grouped.get(record.episodeKey);
    if (list) list.push(record);
    else grouped.set(record.episodeKey, [record]);
  }

  for (const list of Array.from(grouped.values())) {
    list.sort((a, b) => a.lastAccess - b.lastAccess);
    let size = list.reduce((sum, record) => sum + (record.bytes || 0), 0);
    for (const record of list) {
      if (size <= settings.maxBytesPerEpisode) break;
      victims.add(record.key);
      size -= record.bytes || 0;
      total -= record.bytes || 0;
    }
  }

  // ② 全域性超限
  if (total > settings.maxTotalBytes) {
    const rest = records
      .filter((record) => !victims.has(record.key))
      .sort((a, b) => a.lastAccess - b.lastAccess);
    for (const record of rest) {
      if (total <= settings.maxTotalBytes) break;
      victims.add(record.key);
      total -= record.bytes || 0;
    }
  }

  if (victims.size === 0) return 0;

  let removed = 0;
  const victimKeys = Array.from(victims);
  // Bound storage work instead of opening a transaction for every victim at once.
  for (let offset = 0; offset < victimKeys.length; offset += 8) {
    await Promise.all(
      victimKeys.slice(offset, offset + 8).map(async (key) => {
        try {
          if (await cache.delete(key)) removed += 1;
        } catch {
          // ignore
        }
        try {
          await metaStore.del(key);
        } catch {
          // ignore
        }
        lastTouchAt.delete(key);
      })
    );
    if (offset + 8 < victimKeys.length) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  return removed;
}

export async function clearVideoCache(
  keepEpisodeKeys: readonly string[] = []
): Promise<void> {
  if (keepEpisodeKeys.length > 0) {
    const keep = new Set(keepEpisodeKeys);
    const records = await metaStore.all();
    const preservedKeys = new Set(
      records
        .filter((record) => keep.has(record.episodeKey))
        .flatMap((record) => getCacheKeyVariants(record.key))
    );
    const cache = await openVideoCache();
    if (cache) {
      const requests = await cache.keys();
      await Promise.all(
        requests
          .filter((request) => !preservedKeys.has(request.url))
          .map((request) => cache.delete(request))
      );
    }
    await Promise.all(
      records
        .filter((record) => !keep.has(record.episodeKey))
        .map(async (record) => {
          await metaStore.del(record.key);
          lastTouchAt.delete(record.key);
        })
    );
    return;
  }
  try {
    await caches.delete(VIDEO_CACHE_NAME);
  } catch {
    // ignore
  }
  try {
    await metaStore.clear();
  } catch {
    // ignore
  }
  lastTouchAt.clear();
}

/** 統計已快取位元組數與片段數（設定面板展示用） */
export async function getCacheSummary(): Promise<{
  bytes: number;
  segments: number;
  episodes: number;
}> {
  try {
    const records = await metaStore.all();
    return {
      bytes: records.reduce((sum, record) => sum + (record.bytes || 0), 0),
      segments: records.length,
      episodes: new Set(records.map((record) => record.episodeKey)).size,
    };
  } catch {
    return { bytes: 0, segments: 0, episodes: 0 };
  }
}

/** 單集快取的聚合統計 */
export interface EpisodeCacheStat {
  /** 影集標識 `${source}:${id}:${episodeIndex}` */
  episodeKey: string;
  /** 影片標題 */
  title?: string;
  /** 影視源展示名稱 */
  source?: string;
  /** 片段數 */
  segments: number;
  /** 佔用位元組數 */
  bytes: number;
  /** 最近存取時間（用於排序） */
  lastAccess: number;
}

export interface CachedTimeRange {
  startTime: number;
  endTime: number;
  firstIndex: number;
  lastIndex: number;
}

/** 合併相鄰或重疊的實際時間段，不把未快取的間隙計入覆蓋時長。 */
export function mergeCachedTimeRanges(
  records: Pick<SegmentMeta, 'index' | 'startTime' | 'endTime'>[]
): CachedTimeRange[] {
  const sorted = records
    .filter(
      (
        record
      ): record is { index: number; startTime: number; endTime: number } =>
        typeof record.startTime === 'number' &&
        typeof record.endTime === 'number' &&
        Number.isFinite(record.startTime) &&
        Number.isFinite(record.endTime) &&
        record.startTime >= 0 &&
        record.endTime > record.startTime
    )
    .sort((a, b) => a.startTime - b.startTime);
  const ranges: CachedTimeRange[] = [];
  for (const record of sorted) {
    const previous = ranges[ranges.length - 1];
    if (previous && record.startTime <= previous.endTime + 0.001) {
      previous.endTime = Math.max(previous.endTime, record.endTime);
      previous.firstIndex = Math.min(previous.firstIndex, record.index);
      previous.lastIndex = Math.max(previous.lastIndex, record.index);
    } else {
      ranges.push({
        startTime: record.startTime,
        endTime: record.endTime,
        firstIndex: record.index,
        lastIndex: record.index,
      });
    }
  }
  return ranges;
}

/** 只返回仍存在於 Cache Storage 的後設資料，排除已淘汰或被清除的片段。 */
export async function getCachedSegmentRecords(): Promise<SegmentMeta[]> {
  const cache = await openVideoCache();
  if (!cache) return [];
  const [records, requests] = await Promise.all([
    metaStore.all(),
    cache.keys(),
  ]);
  const keys = new Set<string>();
  for (let i = 0; i < requests.length; i += 1) {
    keys.add(requests[i].url);
    if (i > 0 && i % 256 === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  const cached: SegmentMeta[] = [];
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (getCacheKeyVariants(record.key).some((key) => keys.has(key))) {
      cached.push(record);
    }
    if (i > 0 && i % 256 === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  return cached;
}

/** 按影集聚合已快取內容的統計（快取管理面板用），按最近存取倒序 */
export async function getEpisodeCacheStats(): Promise<EpisodeCacheStat[]> {
  try {
    const records = await getCachedSegmentRecords();
    const grouped = new Map<string, EpisodeCacheStat>();
    for (const record of records) {
      const stat = grouped.get(record.episodeKey);
      if (stat) {
        stat.segments += 1;
        stat.bytes += record.bytes || 0;
        if (record.lastAccess > stat.lastAccess)
          stat.lastAccess = record.lastAccess;
        if (!stat.title && record.title) stat.title = record.title;
        if (!stat.source && record.source) stat.source = record.source;
      } else {
        const source =
          record.source ||
          record.episodeKey.split(':').slice(0, -2).join(':') ||
          '未知來源';
        const title = record.title || '未知影片';
        grouped.set(record.episodeKey, {
          episodeKey: record.episodeKey,
          title,
          source,
          segments: 1,
          bytes: record.bytes || 0,
          lastAccess: record.lastAccess,
        });
      }
    }
    return Array.from(grouped.values()).sort(
      (a, b) => b.lastAccess - a.lastAccess
    );
  } catch {
    return [];
  }
}

/** 刪除指定影集的全部快取（片段 + 後設資料） */
export async function deleteEpisodeCache(episodeKey: string): Promise<number> {
  const cache = await openVideoCache();
  if (!cache) return 0;

  let records: SegmentMeta[];
  try {
    records = await metaStore.all();
  } catch {
    return 0;
  }

  const victims = records.filter((record) => record.episodeKey === episodeKey);
  if (victims.length === 0) return 0;

  let removed = 0;
  await Promise.all(
    victims.map(async (record) => {
      try {
        if (await cache.delete(record.key)) removed += 1;
      } catch {
        // ignore
      }
      try {
        await metaStore.del(record.key);
      } catch {
        // ignore
      }
      lastTouchAt.delete(record.key);
    })
  );
  return removed;
}

/* ------------------------------------------------------------------ */
/* 快取鍵                                                              */
/* ------------------------------------------------------------------ */

/**
 * 歸一化片段 URL。
 *
 * 預取器（從 m3u8 文字解析）與讀取側（hls.js 的 context.url）必須得到
 * **位元組完全一致**的 key，否則快取永遠 0 命中。統一走 URL 構造器，
 * 讓預設埠、百分號編碼、路徑 `..` 的差異都被抹平。
 */
export function normalizeSegmentUrl(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

/**
 * 生成片段快取鍵。
 *
 * - `useProxy = true`：使用同源的 `/api/m3u8?url=...` 格式；
 * - `useProxy = false`：使用源站絕對 URL 格式。
 * 快取鍵格式獨立於下載路由：預取始終優先直連，按設定允許代理兜底。
 */
export function buildSegmentCacheKey(
  segmentUrl: string,
  useProxy = true,
  range?: SegmentByteRange
): string {
  const normalized = normalizeSegmentUrl(segmentUrl);
  const key = useProxy
    ? `/api/m3u8?url=${encodeURIComponent(normalized)}`
    : normalized;
  if (!range) return key;
  // A synthetic query belongs only to Cache Storage, never to the CDN request.
  const url = new URL(key, 'https://cache.invalid');
  url.hash = '';
  url.searchParams.set('__moontv_range', `${range.start}-${range.end}`);
  return useProxy ? `${url.pathname}${url.search}` : url.href;
}

/* ------------------------------------------------------------------ */
/* 片段讀寫                                                            */
/* ------------------------------------------------------------------ */

/**
 * 快取一個片段響應。僅保留渲染/解碼必需的頭，避免把源站的
 * CSP、鑑權相關頭一起帶進快取。
 */
export async function putCachedSegment(
  key: string,
  buffer: ArrayBuffer,
  contentType?: string | null
): Promise<void> {
  const cache = await openVideoCache();
  if (!cache) throw new Error('Video cache storage unavailable');

  await cache.put(
    key,
    new Response(buffer, {
      status: 200,
      headers: {
        'Content-Type': contentType || 'application/octet-stream',
        'Content-Length': String(buffer.byteLength),
      },
    })
  );
}

/** 判斷是否為 Cache Storage 配額耗盡（各瀏覽器報錯型別不一，按 name + message 雙判） */
export function isQuotaExceededError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === 'QuotaExceededError')
    return true;
  const name = (err as { name?: unknown }).name;
  if (name === 'QuotaExceededError') return true;
  const message = err instanceof Error ? err.message : String(err);
  return /quota/i.test(message);
}

export type PutSegmentResult = 'ok' | 'quota' | 'failed';

/**
 * 帶配額自救的分片寫入。
 *
 * 前向快取在"無限模式"下會把整集都鋪下來，必然更容易撞到儲存配額。
 * 直接 `cache.put` 拋 QuotaExceededError 的話，worker 的 try/catch 會
 * 把每個後續分片都吞掉——表現為"快取悄悄停在某個位置不動了"，
 * 很難排查。這裡先按 LRU 淘汰一批再重試一次，真騰不出空間才上報。
 */
export async function putCachedSegmentResilient(
  key: string,
  buffer: ArrayBuffer,
  contentType?: string | null,
  settings: CacheSettings = loadCacheSettings()
): Promise<PutSegmentResult> {
  try {
    await putCachedSegment(key, buffer, contentType);
    return 'ok';
  } catch (err) {
    if (!isQuotaExceededError(err)) return 'failed';

    const removed = await enforceQuota(settings);
    if (removed === 0) return 'quota';

    try {
      await putCachedSegment(key, buffer, contentType);
      return 'ok';
    } catch {
      return 'quota';
    }
  }
}

export interface CachedFragment {
  data: ArrayBuffer;
  costMs: number;
}

/** 讀取快取片段，同時取回預取時記錄的真實耗時（供合成 LoaderStats 用）。
 *  返回 { fragment, matchedKey }，便於後續用同一個 matchedKey 去更新 IndexedDB 的
 *  lastAccess（因為預取寫入時可能用了絕對 URL 作為 key，和讀取側傳的相對路徑不一致）。
 */
export async function readCachedSegment(
  key: string
): Promise<{ fragment: CachedFragment; matchedKey: string } | null> {
  const cache = await openVideoCache();
  if (!cache) return null;

  let hit: Response | undefined;
  let matchedKey = key;
  try {
    for (const candidate of getCacheKeyVariants(key)) {
      hit = await cache.match(candidate);
      if (hit) {
        matchedKey = candidate;
        break;
      }
    }
  } catch {
    return null;
  }
  if (!hit) return null;

  // 同時按「讀取側傳入的 key」和「實際命中的 key」去 IndexedDB 查後設資料
  try {
    const [data, recordPrimary, recordMatched] = await Promise.all([
      hit.arrayBuffer(),
      metaStore.get(key).catch(() => undefined),
      matchedKey !== key
        ? metaStore.get(matchedKey).catch(() => undefined)
        : undefined,
    ]);
    const record = recordPrimary ?? recordMatched;
    return {
      fragment: { data, costMs: record?.costMs ?? 150 },
      matchedKey,
    };
  } catch {
    return null;
  }
}

/**
 * 從 Cache Storage 裡讀某個分片的**頭部**（只讀前幾 KB）。
 *
 * 注意：不能用 `readCachedSegment()`——它會把整片（1–2MB）`arrayBuffer()` 讀進
 * 記憶體，44 個塊輪一遍就是近百 MB 的瞬時分配，手機上很容易觸發 GC 抖動。
 * 這裡直接拿 `Response.body` 流，讀夠 `limit` 就 cancel。
 */
async function readCachedSegmentHead(
  segmentUrl: string,
  limit: number
): Promise<Uint8Array | null> {
  const cache = await openVideoCache();
  if (!cache) return null;
  for (const useProxy of [true, false]) {
    const key = buildSegmentCacheKey(segmentUrl, useProxy);
    for (const candidate of getCacheKeyVariants(key)) {
      let hit: Response | undefined;
      try {
        hit = await cache.match(candidate);
      } catch {
        return null;
      }
      if (!hit) continue;
      const head = await readResponseHeadBytes(hit, limit);
      if (head && head.length > 0) return head;
    }
  }
  return null;
}

/** 只查快取（零網路）：命中則返回該分片的編碼引數 */
export async function probeCachedSegmentProfile(
  segmentUrl: string
): Promise<MediaProfile | null> {
  if (!segmentUrl || !isCacheStorageAvailable()) return null;
  try {
    const head = await readCachedSegmentHead(
      segmentUrl,
      MEDIA_PROFILE_HEAD_BYTES
    );
    return head ? parseMediaProfileHead(head) : null;
  } catch {
    // 配額 / 隱私模式 / 快取被清除：當作沒快取，交給呼叫方決定是否回源
    return null;
  }
}

/**
 * 去廣告用的分片探測：**快取優先，零請求**。
 *
 * 播放器與預取器都按「結構特徵 + 分片媒體引數」過濾同一份播放列表，而分片
 * 大多已經被預取寫進 Cache Storage（上次播放 / 本次預取 / 拖動重解析）。
 * 兩邊必須用**完全同一條鏈路**：只要一方走快取、另一方走網路，遇到防盜鏈的
 * 源就會出現「播放器讀到引數刪了廣告、預取器 403 沒刪」——兩個時間軸差一段
 * 廣告時長，快取後設資料的開始時間、進度條覆蓋區間全部錯位。
 *
 * 命中快取時探測開銷為 0 網路請求；只有確實沒快取的分片才回源讀 4KB。
 */
export async function probeSegmentProfileCacheFirst(
  segmentUrl: string
): Promise<MediaProfile | null> {
  const cached = await probeCachedSegmentProfile(segmentUrl);
  if (cached) {
    // 回寫共享快取：另一個呼叫方解析同一份播放列表時直接命中
    rememberSegmentProfile(segmentUrl, cached);
    return cached;
  }
  return probeSegmentProfile(segmentUrl);
}

/** 供除錯：indexedDB 是否可用 */
export function isMetaStoreAvailable(): boolean {
  return indexedDbAvailable();
}
