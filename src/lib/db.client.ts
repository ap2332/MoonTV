/* eslint-disable no-console, @typescript-eslint/no-explicit-any, @typescript-eslint/no-empty-function */
'use client';

/**
 * 僅在瀏覽器端使用的資料庫工具，目前基於 localStorage 實現。
 * 之所以單獨拆分檔案，是為了避免在用戶端 bundle 中引入 `fs`, `path` 等 Node.js 內建模組，
 * 從而解決諸如 "Module not found: Can't resolve 'fs'" 的問題。
 *
 * 功能：
 * 1. 獲取全部播放紀錄（getAllPlayRecords）。
 * 2. 儲存播放紀錄（savePlayRecord）。
 * 3. 資料庫儲存模式下的混合快取策略，提升使用者體驗。
 *
 * 如後續需要在用戶端讀取收藏等其它資料，可按同樣方式在此檔案中補充實現。
 */

import { getAuthInfoFromBrowserCookie } from './auth';
import { Following, SkipConfig, TodayUpdatedRecord } from './types';

/**
 * 後臺靜默同步失敗的上報。
 *
 * 這類失敗發生在"快取優先"的讀取路徑上：呼叫方已經拿到本地快取資料，頁面功能
 * 完全正常，使用者也沒有可做的動作。此前這裡會彈全域性紅字，而紅字提示不會自動消失
 * ——進入播放頁時追蹤/收藏的後臺重新整理一旦失敗，就會一直掛著一條紅色錯誤條。
 * 改為只寫控制檯，避免非致命的後臺同步失敗干擾觀看。
 */
function reportBackgroundSyncFailure(label: string, err: unknown) {
  console.warn(`後臺同步${label}失敗:`, err);
}

// ---- 型別 ----
export interface PlayRecord {
  title: string;
  source_name: string;
  year: string;
  cover: string;
  index: number; // 第幾集
  total_episodes: number; // 總集數
  play_time: number; // 播放進度（秒）
  total_time: number; // 總進度（秒）
  save_time: number; // 記錄儲存時間（時間戳）
  search_title?: string; // 搜尋時使用的標題
}

// ---- 收藏型別 ----
export interface Favorite {
  title: string;
  source_name: string;
  year: string;
  cover: string;
  total_episodes: number;
  save_time: number;
  search_title?: string;
}

// ---- 快取資料結構 ----
interface CacheData<T> {
  data: T;
  timestamp: number;
  version: string;
}

interface UserCacheStore {
  playRecords?: CacheData<Record<string, PlayRecord>>;
  favorites?: CacheData<Record<string, Favorite>>;
  followings?: CacheData<Record<string, Following>>;
  searchHistory?: CacheData<string[]>;
  skipConfigs?: CacheData<Record<string, SkipConfig>>;
  todayUpdated?: CacheData<TodayUpdatedRecord | null>;
}

// ---- 常量 ----
const PLAY_RECORDS_KEY = 'moontv_play_records';
const FAVORITES_KEY = 'moontv_favorites';
const FOLLOWINGS_KEY = 'moontv_followings';
const SEARCH_HISTORY_KEY = 'moontv_search_history';

// 快取相關常量
const CACHE_PREFIX = 'moontv_cache_';
const CACHE_VERSION = '1.0.0';
const CACHE_EXPIRE_TIME = 60 * 60 * 1000; // 一小時快取過期

// ---- 環境變數 ----
const STORAGE_TYPE = (() => {
  const raw =
    (typeof window !== 'undefined' &&
      (window as any).RUNTIME_CONFIG?.STORAGE_TYPE) ||
    (process.env.STORAGE_TYPE as
      | 'localstorage'
      | 'redis'
      | 'upstash'
      | undefined) ||
    'localstorage';
  return raw;
})();

// ---------------- 搜尋紀錄相關常量 ----------------
// 搜尋紀錄最大儲存條數
const SEARCH_HISTORY_LIMIT = 20;

// ---- 快取管理器 ----
class HybridCacheManager {
  private static instance: HybridCacheManager;

  static getInstance(): HybridCacheManager {
    if (!HybridCacheManager.instance) {
      HybridCacheManager.instance = new HybridCacheManager();
    }
    return HybridCacheManager.instance;
  }

  /**
   * 獲取當前帳號
   */
  private getCurrentUsername(): string | null {
    const authInfo = getAuthInfoFromBrowserCookie();
    return authInfo?.username || null;
  }

  /**
   * 生成使用者專屬的快取key
   */
  private getUserCacheKey(username: string): string {
    return `${CACHE_PREFIX}${username}`;
  }

  /**
   * 獲取使用者快取資料
   */
  private getUserCache(username: string): UserCacheStore {
    if (typeof window === 'undefined') return {};

    try {
      const cacheKey = this.getUserCacheKey(username);
      const cached = localStorage.getItem(cacheKey);
      return cached ? JSON.parse(cached) : {};
    } catch (error) {
      console.warn('獲取使用者快取失敗:', error);
      return {};
    }
  }

  /**
   * 儲存使用者快取資料
   */
  private saveUserCache(username: string, cache: UserCacheStore): void {
    if (typeof window === 'undefined') return;

    try {
      // 檢查快取大小，超過15MB時清理舊資料
      const cacheSize = JSON.stringify(cache).length;
      if (cacheSize > 15 * 1024 * 1024) {
        console.warn('快取過大，清理舊資料');
        this.cleanOldCache(cache);
      }

      const cacheKey = this.getUserCacheKey(username);
      localStorage.setItem(cacheKey, JSON.stringify(cache));
    } catch (error) {
      console.warn('儲存使用者快取失敗:', error);
      // 儲存空間不足時清理快取後重試
      if (
        error instanceof DOMException &&
        error.name === 'QuotaExceededError'
      ) {
        this.clearAllCache();
        try {
          const cacheKey = this.getUserCacheKey(username);
          localStorage.setItem(cacheKey, JSON.stringify(cache));
        } catch (retryError) {
          console.error('重試儲存快取仍然失敗:', retryError);
        }
      }
    }
  }

  /**
   * 清理過期快取資料
   */
  private cleanOldCache(cache: UserCacheStore): void {
    const now = Date.now();
    const maxAge = 60 * 24 * 60 * 60 * 1000; // 兩個月

    // 清理過期的播放紀錄快取
    if (cache.playRecords && now - cache.playRecords.timestamp > maxAge) {
      delete cache.playRecords;
    }

    // 清理過期的收藏快取
    if (cache.favorites && now - cache.favorites.timestamp > maxAge) {
      delete cache.favorites;
    }
  }

  /**
   * 清理所有快取
   */
  private clearAllCache(): void {
    const keys = Object.keys(localStorage);
    keys.forEach((key) => {
      if (key.startsWith('moontv_cache_')) {
        localStorage.removeItem(key);
      }
    });
  }

  /**
   * 檢查快取是否有效
   */
  private isCacheValid<T>(cache: CacheData<T>): boolean {
    const now = Date.now();
    return (
      cache.version === CACHE_VERSION &&
      now - cache.timestamp < CACHE_EXPIRE_TIME
    );
  }

  /**
   * 建立快取資料
   */
  private createCacheData<T>(data: T): CacheData<T> {
    return {
      data,
      timestamp: Date.now(),
      version: CACHE_VERSION,
    };
  }

  /**
   * 獲取快取的播放紀錄
   */
  getCachedPlayRecords(): Record<string, PlayRecord> | null {
    const username = this.getCurrentUsername();
    if (!username) return null;

    const userCache = this.getUserCache(username);
    const cached = userCache.playRecords;

    if (cached && this.isCacheValid(cached)) {
      return cached.data;
    }

    return null;
  }

  /**
   * 快取播放紀錄
   */
  cachePlayRecords(data: Record<string, PlayRecord>): void {
    const username = this.getCurrentUsername();
    if (!username) return;

    const userCache = this.getUserCache(username);
    userCache.playRecords = this.createCacheData(data);
    this.saveUserCache(username, userCache);
  }

  /**
   * 獲取快取的收藏
   */
  getCachedFavorites(): Record<string, Favorite> | null {
    const username = this.getCurrentUsername();
    if (!username) return null;

    const userCache = this.getUserCache(username);
    const cached = userCache.favorites;

    if (cached && this.isCacheValid(cached)) {
      return cached.data;
    }

    return null;
  }

  /**
   * 快取收藏
   */
  cacheFavorites(data: Record<string, Favorite>): void {
    const username = this.getCurrentUsername();
    if (!username) return;

    const userCache = this.getUserCache(username);
    userCache.favorites = this.createCacheData(data);
    this.saveUserCache(username, userCache);
  }

  /**
   * 獲取快取的追蹤
   */
  getCachedFollowings(): Record<string, Following> | null {
    const username = this.getCurrentUsername();
    if (!username) return null;

    const userCache = this.getUserCache(username);
    const cached = userCache.followings;

    if (cached && this.isCacheValid(cached)) {
      return cached.data;
    }

    return null;
  }

  /**
   * 快取追蹤
   */
  cacheFollowings(data: Record<string, Following>): void {
    const username = this.getCurrentUsername();
    if (!username) return;

    const userCache = this.getUserCache(username);
    userCache.followings = this.createCacheData(data);
    this.saveUserCache(username, userCache);
  }

  /**
   * 獲取快取的搜尋紀錄
   */
  getCachedSearchHistory(): string[] | null {
    const username = this.getCurrentUsername();
    if (!username) return null;

    const userCache = this.getUserCache(username);
    const cached = userCache.searchHistory;

    if (cached && this.isCacheValid(cached)) {
      return cached.data;
    }

    return null;
  }

  /**
   * 快取搜尋紀錄
   */
  cacheSearchHistory(data: string[]): void {
    const username = this.getCurrentUsername();
    if (!username) return;

    const userCache = this.getUserCache(username);
    userCache.searchHistory = this.createCacheData(data);
    this.saveUserCache(username, userCache);
  }

  /**
   * 獲取快取的跳過片頭片尾設定
   */
  getCachedSkipConfigs(): Record<string, SkipConfig> | null {
    const username = this.getCurrentUsername();
    if (!username) return null;

    const userCache = this.getUserCache(username);
    const cached = userCache.skipConfigs;

    if (cached && this.isCacheValid(cached)) {
      return cached.data;
    }

    return null;
  }

  /**
   * 快取跳過片頭片尾設定
   */
  cacheSkipConfigs(data: Record<string, SkipConfig>): void {
    const username = this.getCurrentUsername();
    if (!username) return;

    const userCache = this.getUserCache(username);
    userCache.skipConfigs = this.createCacheData(data);
    this.saveUserCache(username, userCache);
  }

  /**
   * 獲取快取的“今日更新”記錄
   */
  getCachedTodayUpdated(): TodayUpdatedRecord | null {
    const username = this.getCurrentUsername();
    if (!username) return null;

    const userCache = this.getUserCache(username);
    const cached = userCache.todayUpdated;

    if (cached && this.isCacheValid(cached)) {
      return cached.data;
    }

    return null;
  }

  /**
   * 快取“今日更新”記錄
   */
  cacheTodayUpdated(data: TodayUpdatedRecord | null): void {
    const username = this.getCurrentUsername();
    if (!username) return;

    const userCache = this.getUserCache(username);
    userCache.todayUpdated = this.createCacheData(data);
    this.saveUserCache(username, userCache);
  }

  /**
   * 清除指定使用者的所有快取
   */
  clearUserCache(username?: string): void {
    const targetUsername = username || this.getCurrentUsername();
    if (!targetUsername) return;

    try {
      const cacheKey = this.getUserCacheKey(targetUsername);
      localStorage.removeItem(cacheKey);
    } catch (error) {
      console.warn('清除使用者快取失敗:', error);
    }
  }

  /**
   * 清除所有過期快取
   */
  clearExpiredCaches(): void {
    if (typeof window === 'undefined') return;

    try {
      const keysToRemove: string[] = [];

      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(CACHE_PREFIX)) {
          try {
            const cache = JSON.parse(localStorage.getItem(key) || '{}');
            // 檢查是否有任何快取資料過期
            let hasValidData = false;
            for (const [, cacheData] of Object.entries(cache)) {
              if (cacheData && this.isCacheValid(cacheData as CacheData<any>)) {
                hasValidData = true;
                break;
              }
            }
            if (!hasValidData) {
              keysToRemove.push(key);
            }
          } catch {
            // 解析失敗的快取也刪除
            keysToRemove.push(key);
          }
        }
      }

      keysToRemove.forEach((key) => localStorage.removeItem(key));
    } catch (error) {
      console.warn('清除過期快取失敗:', error);
    }
  }
}

// 獲取快取管理器例項
const cacheManager = HybridCacheManager.getInstance();

// ---- 錯誤處理輔助函式 ----
/**
 * 樂觀更新型寫操作（先寫本地快取、後同步遠端）失敗時的降級處理。
 *
 * 此時本地快取已經生效（UI 已經"成功"），遠端同步失敗不該彈全域性紅字——
 * 那會製造"操作失敗"的假象（使用者看到"能正常新增卻提示失敗"）。
 * 也不該再拉取遠端資料覆蓋本地：遠端還是舊資料，拉回來會把剛做的樂觀
 * 更新沖掉。因此這裡只記錄日誌，保留本地樂觀結果。
 */
async function handleDatabaseOperationFailure(
  dataType: 'playRecords' | 'favorites' | 'followings' | 'searchHistory',
  error: any
): Promise<void> {
  console.warn(`資料庫同步失敗 (${dataType})，已保留本地結果:`, error);
}

// 頁面載入時清理過期快取
if (typeof window !== 'undefined') {
  setTimeout(() => cacheManager.clearExpiredCaches(), 1000);
}

// ---- 工具函式 ----
/**
 * 通用的 fetch 函式，處理 401 狀態碼自動跳轉登入
 */
async function fetchWithAuth(
  url: string,
  options?: RequestInit
): Promise<Response> {
  const res = await fetch(url, options);
  if (!res.ok) {
    // 如果是 401 未授權，跳轉到登入頁面
    if (res.status === 401) {
      // 呼叫 logout 介面
      try {
        await fetch('/api/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        });
      } catch (error) {
        console.error('登出請求失敗:', error);
      }
      const currentUrl = window.location.pathname + window.location.search;
      const loginUrl = new URL('/login', window.location.origin);
      loginUrl.searchParams.set('redirect', currentUrl);
      window.location.href = loginUrl.toString();
      throw new Error('使用者未授權，已跳轉到登入頁面');
    }
    throw new Error(`請求 ${url} 失敗: ${res.status}`);
  }
  return res;
}

/**
 * 併發去重的 GET 請求。
 *
 * 首頁每張卡片都會調 isFollowing/isFavorited → 各自觸發一次
 * /api/followings、/api/favorites：20 張卡片就是 40 個相同請求，
 * 介面一旦失敗還會連環彈錯。這裡按 path 合併併發中的相同請求，
 * 共享同一個 Promise（連同解析後的 JSON 一起共享，避免 Response 只能讀一次）。
 */
const inflightGets = new Map<string, Promise<unknown>>();

function fetchFromApi<T>(path: string): Promise<T> {
  const existing = inflightGets.get(path) as Promise<T> | undefined;
  if (existing) return existing;

  const request = fetchWithAuth(path).then((res) => res.json() as Promise<T>);
  inflightGets.set(path, request);
  const clear = () => {
    inflightGets.delete(path);
  };
  request.then(clear, clear);
  return request;
}

/**
 * 生成儲存key
 */
export function generateStorageKey(source: string, id: string): string {
  return `${source}+${id}`;
}

// ---- API ----
/**
 * 讀取全部播放紀錄。
 * 非本地儲存模式下使用混合快取策略：優先返回快取資料，後臺非同步同步最新資料。
 * 在服務端渲染階段 (window === undefined) 時返回空物件，避免報錯。
 */
export async function getAllPlayRecords(): Promise<Record<string, PlayRecord>> {
  // 伺服器端渲染階段直接返回空，交由用戶端 useEffect 再行請求
  if (typeof window === 'undefined') {
    return {};
  }

  // 資料庫儲存模式：使用混合快取策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 優先從快取獲取資料
    const cachedData = cacheManager.getCachedPlayRecords();

    if (cachedData) {
      // 返回快取資料，同時後臺非同步更新
      fetchFromApi<Record<string, PlayRecord>>(`/api/playrecords`)
        .then((freshData) => {
          // 只有資料真正不同時才更新快取
          if (JSON.stringify(cachedData) !== JSON.stringify(freshData)) {
            cacheManager.cachePlayRecords(freshData);
            // 觸發資料更新事件，供元件監聽
            window.dispatchEvent(
              new CustomEvent('playRecordsUpdated', {
                detail: freshData,
              })
            );
          }
        })
        .catch((err) => {
          reportBackgroundSyncFailure('播放紀錄', err);
        });

      return cachedData;
    } else {
      // 快取為空，直接從 API 獲取並快取
      try {
        const freshData = await fetchFromApi<Record<string, PlayRecord>>(
          `/api/playrecords`
        );
        cacheManager.cachePlayRecords(freshData);
        return freshData;
      } catch (err) {
        console.warn('獲取播放紀錄失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
        return {};
      }
    }
  }

  // localstorage 模式
  try {
    const raw = localStorage.getItem(PLAY_RECORDS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, PlayRecord>;
  } catch (err) {
    console.warn('讀取播放紀錄失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
    return {};
  }
}

/**
 * 儲存播放紀錄。
 * 資料庫儲存模式下使用樂觀更新：先更新快取（立即生效），再非同步同步到資料庫。
 */
export async function savePlayRecord(
  source: string,
  id: string,
  record: PlayRecord
): Promise<void> {
  const key = generateStorageKey(source, id);

  // 資料庫儲存模式：樂觀更新策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新快取
    const cachedRecords = cacheManager.getCachedPlayRecords() || {};
    
    // 刪除同名的舊記錄
    if (record.title) {
      Object.keys(cachedRecords).forEach((existingKey) => {
        if (existingKey !== key && cachedRecords[existingKey].title === record.title) {
          delete cachedRecords[existingKey];
        }
      });
    }
    
    cachedRecords[key] = record;
    cacheManager.cachePlayRecords(cachedRecords);

    // 觸發立即更新事件
    window.dispatchEvent(
      new CustomEvent('playRecordsUpdated', {
        detail: cachedRecords,
      })
    );

    // 非同步同步到資料庫
    try {
      await fetchWithAuth('/api/playrecords', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ key, record }),
      });
    } catch (err) {
      await handleDatabaseOperationFailure('playRecords', err);
      console.warn('儲存播放紀錄失敗(已本地處理, 不彈全域性提示)');
      throw err;
    }
    return;
  }

  // localstorage 模式
  if (typeof window === 'undefined') {
    console.warn('無法在服務端儲存播放紀錄到 localStorage');
    return;
  }

  try {
    const allRecords = await getAllPlayRecords();
    
    // 刪除同名的舊記錄
    if (record.title) {
      Object.keys(allRecords).forEach((existingKey) => {
        if (existingKey !== key && allRecords[existingKey].title === record.title) {
          delete allRecords[existingKey];
        }
      });
    }
    
    allRecords[key] = record;
    localStorage.setItem(PLAY_RECORDS_KEY, JSON.stringify(allRecords));
    window.dispatchEvent(
      new CustomEvent('playRecordsUpdated', {
        detail: allRecords,
      })
    );
  } catch (err) {
    console.error('儲存播放紀錄失敗:', err);
    console.warn('儲存播放紀錄失敗(已本地處理, 不彈全域性提示)');
    throw err;
  }
}

/**
 * 刪除播放紀錄。
 * 資料庫儲存模式下使用樂觀更新：先更新快取，再非同步同步到資料庫。
 */
export async function deletePlayRecord(
  source: string,
  id: string
): Promise<void> {
  const key = generateStorageKey(source, id);

  // 資料庫儲存模式：樂觀更新策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新快取
    const cachedRecords = cacheManager.getCachedPlayRecords() || {};
    delete cachedRecords[key];
    cacheManager.cachePlayRecords(cachedRecords);

    // 觸發立即更新事件
    window.dispatchEvent(
      new CustomEvent('playRecordsUpdated', {
        detail: cachedRecords,
      })
    );

    // 非同步同步到資料庫
    try {
      await fetchWithAuth(`/api/playrecords?key=${encodeURIComponent(key)}`, {
        method: 'DELETE',
      });
    } catch (err) {
      await handleDatabaseOperationFailure('playRecords', err);
      console.warn('刪除播放紀錄失敗(已本地處理, 不彈全域性提示)');
      throw err;
    }
    return;
  }

  // localstorage 模式
  if (typeof window === 'undefined') {
    console.warn('無法在服務端刪除播放紀錄到 localStorage');
    return;
  }

  try {
    const allRecords = await getAllPlayRecords();
    delete allRecords[key];
    localStorage.setItem(PLAY_RECORDS_KEY, JSON.stringify(allRecords));
    window.dispatchEvent(
      new CustomEvent('playRecordsUpdated', {
        detail: allRecords,
      })
    );
  } catch (err) {
    console.error('刪除播放紀錄失敗:', err);
    console.warn('刪除播放紀錄失敗(已本地處理, 不彈全域性提示)');
    throw err;
  }
}

/* ---------------- 搜尋紀錄相關 API ---------------- */

/**
 * 獲取搜尋紀錄。
 * 資料庫儲存模式下使用混合快取策略：優先返回快取資料，後臺非同步同步最新資料。
 */
export async function getSearchHistory(): Promise<string[]> {
  // 伺服器端渲染階段直接返回空
  if (typeof window === 'undefined') {
    return [];
  }

  // 資料庫儲存模式：使用混合快取策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 優先從快取獲取資料
    const cachedData = cacheManager.getCachedSearchHistory();

    if (cachedData) {
      // 返回快取資料，同時後臺非同步更新
      fetchFromApi<string[]>(`/api/searchhistory`)
        .then((freshData) => {
          // 只有資料真正不同時才更新快取
          if (JSON.stringify(cachedData) !== JSON.stringify(freshData)) {
            cacheManager.cacheSearchHistory(freshData);
            // 觸發資料更新事件
            window.dispatchEvent(
              new CustomEvent('searchHistoryUpdated', {
                detail: freshData,
              })
            );
          }
        })
        .catch((err) => {
          reportBackgroundSyncFailure('搜尋紀錄', err);
        });

      return cachedData;
    } else {
      // 快取為空，直接從 API 獲取並快取
      try {
        const freshData = await fetchFromApi<string[]>(`/api/searchhistory`);
        cacheManager.cacheSearchHistory(freshData);
        return freshData;
      } catch (err) {
        console.warn('獲取搜尋紀錄失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
        return [];
      }
    }
  }

  // localStorage 模式
  try {
    const raw = localStorage.getItem(SEARCH_HISTORY_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as string[];
    // 僅返回字串陣列
    return Array.isArray(arr) ? arr : [];
  } catch (err) {
    console.warn('讀取搜尋紀錄失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
    return [];
  }
}

/**
 * 將關鍵字新增到搜尋紀錄。
 * 資料庫儲存模式下使用樂觀更新：先更新快取，再非同步同步到資料庫。
 */
export async function addSearchHistory(keyword: string): Promise<void> {
  const trimmed = keyword.trim();
  if (!trimmed) return;

  // 資料庫儲存模式：樂觀更新策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新快取
    const cachedHistory = cacheManager.getCachedSearchHistory() || [];
    const newHistory = [trimmed, ...cachedHistory.filter((k) => k !== trimmed)];
    // 限制長度
    if (newHistory.length > SEARCH_HISTORY_LIMIT) {
      newHistory.length = SEARCH_HISTORY_LIMIT;
    }
    cacheManager.cacheSearchHistory(newHistory);

    // 觸發立即更新事件
    window.dispatchEvent(
      new CustomEvent('searchHistoryUpdated', {
        detail: newHistory,
      })
    );

    // 非同步同步到資料庫
    try {
      await fetchWithAuth('/api/searchhistory', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ keyword: trimmed }),
      });
    } catch (err) {
      await handleDatabaseOperationFailure('searchHistory', err);
    }
    return;
  }

  // localStorage 模式
  if (typeof window === 'undefined') return;

  try {
    const history = await getSearchHistory();
    const newHistory = [trimmed, ...history.filter((k) => k !== trimmed)];
    // 限制長度
    if (newHistory.length > SEARCH_HISTORY_LIMIT) {
      newHistory.length = SEARCH_HISTORY_LIMIT;
    }
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(newHistory));
    window.dispatchEvent(
      new CustomEvent('searchHistoryUpdated', {
        detail: newHistory,
      })
    );
  } catch (err) {
    console.error('儲存搜尋紀錄失敗:', err);
    console.warn('儲存搜尋紀錄失敗(已本地處理, 不彈全域性提示)');
  }
}

/**
 * 清除搜尋紀錄。
 * 資料庫儲存模式下使用樂觀更新：先更新快取，再非同步同步到資料庫。
 */
export async function clearSearchHistory(): Promise<void> {
  // 資料庫儲存模式：樂觀更新策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新快取
    cacheManager.cacheSearchHistory([]);

    // 觸發立即更新事件
    window.dispatchEvent(
      new CustomEvent('searchHistoryUpdated', {
        detail: [],
      })
    );

    // 非同步同步到資料庫
    try {
      await fetchWithAuth(`/api/searchhistory`, {
        method: 'DELETE',
      });
    } catch (err) {
      await handleDatabaseOperationFailure('searchHistory', err);
    }
    return;
  }

  // localStorage 模式
  if (typeof window === 'undefined') return;
  localStorage.removeItem(SEARCH_HISTORY_KEY);
  window.dispatchEvent(
    new CustomEvent('searchHistoryUpdated', {
      detail: [],
    })
  );
}

/**
 * 刪除單條搜尋紀錄。
 * 資料庫儲存模式下使用樂觀更新：先更新快取，再非同步同步到資料庫。
 */
export async function deleteSearchHistory(keyword: string): Promise<void> {
  const trimmed = keyword.trim();
  if (!trimmed) return;

  // 資料庫儲存模式：樂觀更新策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新快取
    const cachedHistory = cacheManager.getCachedSearchHistory() || [];
    const newHistory = cachedHistory.filter((k) => k !== trimmed);
    cacheManager.cacheSearchHistory(newHistory);

    // 觸發立即更新事件
    window.dispatchEvent(
      new CustomEvent('searchHistoryUpdated', {
        detail: newHistory,
      })
    );

    // 非同步同步到資料庫
    try {
      await fetchWithAuth(
        `/api/searchhistory?keyword=${encodeURIComponent(trimmed)}`,
        {
          method: 'DELETE',
        }
      );
    } catch (err) {
      await handleDatabaseOperationFailure('searchHistory', err);
    }
    return;
  }

  // localStorage 模式
  if (typeof window === 'undefined') return;

  try {
    const history = await getSearchHistory();
    const newHistory = history.filter((k) => k !== trimmed);
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(newHistory));
    window.dispatchEvent(
      new CustomEvent('searchHistoryUpdated', {
        detail: newHistory,
      })
    );
  } catch (err) {
    console.error('刪除搜尋紀錄失敗:', err);
    console.warn('刪除搜尋紀錄失敗(已本地處理, 不彈全域性提示)');
  }
}

// ---------------- 收藏相關 API ----------------

/**
 * 獲取全部收藏。
 * 資料庫儲存模式下使用混合快取策略：優先返回快取資料，後臺非同步同步最新資料。
 */
export async function getAllFavorites(): Promise<Record<string, Favorite>> {
  // 伺服器端渲染階段直接返回空
  if (typeof window === 'undefined') {
    return {};
  }

  // 資料庫儲存模式：使用混合快取策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 優先從快取獲取資料
    const cachedData = cacheManager.getCachedFavorites();

    if (cachedData) {
      // 返回快取資料，同時後臺非同步更新
      fetchFromApi<Record<string, Favorite>>(`/api/favorites`)
        .then((freshData) => {
          // 只有資料真正不同時才更新快取
          if (JSON.stringify(cachedData) !== JSON.stringify(freshData)) {
            cacheManager.cacheFavorites(freshData);
            // 觸發資料更新事件
            window.dispatchEvent(
              new CustomEvent('favoritesUpdated', {
                detail: freshData,
              })
            );
          }
        })
        .catch((err) => {
          reportBackgroundSyncFailure('收藏', err);
        });

      return cachedData;
    } else {
      // 快取為空，直接從 API 獲取並快取
      try {
        const freshData = await fetchFromApi<Record<string, Favorite>>(
          `/api/favorites`
        );
        cacheManager.cacheFavorites(freshData);
        return freshData;
      } catch (err) {
        console.warn('獲取收藏失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
        return {};
      }
    }
  }

  // localStorage 模式
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, Favorite>;
  } catch (err) {
    console.warn('讀取收藏失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
    return {};
  }
}

/**
 * 獲取全部追蹤列表。
 */
export async function getAllFollowings(
  forceRemote = false
): Promise<Record<string, Following>> {
  if (typeof window === 'undefined') {
    return {};
  }

  if (STORAGE_TYPE !== 'localstorage') {
    const cachedData = cacheManager.getCachedFollowings();

    // 強制以遠端為準：若有本地快取則先返回快取用於立即展示（避免顯示載入中），
    // 同時後臺拉取遠端資料，若與本地快取不一致則用遠端覆蓋本地快取並觸發重新整理；
    // 若無本地快取則阻塞拉取遠端。
    if (forceRemote) {
      if (cachedData) {
        fetchFromApi<Record<string, Following>>(`/api/followings`)
          .then((freshData) => {
            if (JSON.stringify(cachedData) !== JSON.stringify(freshData)) {
              cacheManager.cacheFollowings(freshData);
              window.dispatchEvent(
                new CustomEvent('followingsUpdated', {
                  detail: freshData,
                })
              );
            }
          })
          .catch((err) => {
            reportBackgroundSyncFailure('追蹤', err);
          });
        return cachedData;
      }
      try {
        const freshData = await fetchFromApi<Record<string, Following>>(
          `/api/followings`
        );
        cacheManager.cacheFollowings(freshData);
        return freshData;
      } catch (err) {
        console.warn('獲取追蹤失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
        return {};
      }
    }

    if (cachedData) {
      fetchFromApi<Record<string, Following>>(`/api/followings`)
        .then((freshData) => {
          if (JSON.stringify(cachedData) !== JSON.stringify(freshData)) {
            cacheManager.cacheFollowings(freshData);
            window.dispatchEvent(
              new CustomEvent('followingsUpdated', {
                detail: freshData,
              })
            );
          }
        })
        .catch((err) => {
          reportBackgroundSyncFailure('追蹤', err);
        });

      return cachedData;
    }

    try {
      const freshData = await fetchFromApi<Record<string, Following>>(
        `/api/followings`
      );
      cacheManager.cacheFollowings(freshData);
      return freshData;
    } catch (err) {
      console.warn('獲取追蹤失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
      return {};
    }
  }

  try {
    const raw = localStorage.getItem(FOLLOWINGS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, Following>;
  } catch (err) {
    console.warn('讀取追蹤列表失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
    return {};
  }
}

/**
 * 儲存追蹤。
 */
export async function saveFollowing(
  source: string,
  id: string,
  following: Following
): Promise<void> {
  const key = generateStorageKey(source, id);

  if (STORAGE_TYPE !== 'localstorage') {
    const cached = cacheManager.getCachedFollowings() || {};
    cached[key] = following;
    cacheManager.cacheFollowings(cached);
    window.dispatchEvent(
      new CustomEvent('followingsUpdated', {
        detail: cached,
      })
    );

    try {
      await fetchWithAuth('/api/followings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ key, following }),
      });
    } catch (err) {
      await handleDatabaseOperationFailure('followings', err);
      console.warn('儲存追蹤失敗(已本地處理, 不彈全域性提示)');
      throw err;
    }
    return;
  }

  if (typeof window === 'undefined') return;

  try {
    const allFollowings = await getAllFollowings();
    allFollowings[key] = following;
    localStorage.setItem(FOLLOWINGS_KEY, JSON.stringify(allFollowings));
    window.dispatchEvent(
      new CustomEvent('followingsUpdated', {
        detail: allFollowings,
      })
    );
  } catch (err) {
    console.error('儲存追蹤失敗:', err);
    console.warn('儲存追蹤失敗(已本地處理, 不彈全域性提示)');
    throw err;
  }
}

/**
 * 刪除追蹤。
 */
export async function deleteFollowing(
  source: string,
  id: string
): Promise<void> {
  const key = generateStorageKey(source, id);

  if (STORAGE_TYPE !== 'localstorage') {
    const cached = cacheManager.getCachedFollowings() || {};
    delete cached[key];
    cacheManager.cacheFollowings(cached);
    window.dispatchEvent(
      new CustomEvent('followingsUpdated', {
        detail: cached,
      })
    );

    try {
      await fetchWithAuth(`/api/followings?key=${encodeURIComponent(key)}`, {
        method: 'DELETE',
      });
    } catch (err) {
      await handleDatabaseOperationFailure('followings', err);
      console.warn('刪除追蹤失敗(已本地處理, 不彈全域性提示)');
      throw err;
    }
    return;
  }

  if (typeof window === 'undefined') return;

  try {
    const allFollowings = await getAllFollowings();
    delete allFollowings[key];
    localStorage.setItem(FOLLOWINGS_KEY, JSON.stringify(allFollowings));
    window.dispatchEvent(
      new CustomEvent('followingsUpdated', {
        detail: allFollowings,
      })
    );
  } catch (err) {
    console.error('刪除追蹤失敗:', err);
    console.warn('刪除追蹤失敗(已本地處理, 不彈全域性提示)');
    throw err;
  }
}

/**
 * 判斷是否已追蹤。
 */
export async function isFollowing(
  source: string,
  id: string
): Promise<boolean> {
  const key = generateStorageKey(source, id);
  const allFollowings = await getAllFollowings();
  return !!allFollowings[key];
}

/**
 * 批次重新整理追蹤條目的最新集數。
 *
 * 透過一次 POST 呼叫服務端批次重新整理介面，服務端會用搜尋方式獲取每個追蹤條目的
 * 最新集數並一次性寫回資料庫，避免逐個 POST。
 *
 * @param followings 當前使用者的追蹤列表（key 為 source+id）。不傳則由服務端從資料庫讀取。
 * @returns 重新整理後的完整追蹤列表
 */
export interface FollowingRefreshItem {
  key: string;
  source: string;
  id: string;
  title: string;
  total_episodes?: number;
  updated?: boolean;
  reason?: string;
}

export interface FollowingRefreshResult {
  updatedCount: number;
  failedCount: number;
  successCount: number;
  total: number;
}

export interface FollowingRefreshCallbacks {
  onStart?: (total: number) => void;
  onItemResult?: (item: FollowingRefreshItem) => void;
  onItemFailed?: (item: FollowingRefreshItem) => void;
  onComplete?: (result: FollowingRefreshResult) => void;
}

/**
 * 流式批次重新整理追蹤集數。
 *
 * 服務端透過 SSE 逐條推送成功獲取的集數結果，本函式實時解析並：
 *  - 透過 onItemResult / onItemFailed 回撥逐條通知呼叫方（用於實時更新 UI）；
 *  - 維護本地 refreshed 副本，最終返回重新整理後的完整追蹤列表。
 *
 * @param followings 本次要重新整理（傳送給服務端）的追蹤子集。首次重新整理時為完整列表，
 *                   重試失敗項時僅含失敗項。
 * @param callbacks 流式回撥。
 * @param fullFollowings 完整追蹤列表（可選）。當 followings 僅為子集（如重試失敗項）時，
 *                       傳入完整列表作為本地副本/快取/廣播的基礎，避免僅含子集的
 *                       refreshed 覆蓋掉完整追蹤快取與 UI。
 */
export async function refreshFollowingsStream(
  followings: Record<string, Following>,
  callbacks?: FollowingRefreshCallbacks,
  fullFollowings?: Record<string, Following>
): Promise<Record<string, Following>> {
  if (STORAGE_TYPE === 'localstorage') {
    // localstorage 模式無服務端，直接返回當前資料
    return followings || {};
  }

  // 本地副本：逐條應用服務端返回的最新集數。
  // 以完整列表為基礎（若提供），確保廣播/快取時不會丟失未參與本次重新整理的條目。
  const refreshed: Record<string, Following> = {
    ...(fullFollowings && Object.keys(fullFollowings).length > 0
      ? fullFollowings
      : followings),
  };

  try {
    const res = await fetchWithAuth('/api/followings/refresh', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ followings }),
    });

    if (!res.body) {
      throw new Error('響應無 body，無法流式讀取');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const handleEvent = (raw: string) => {
      const line = raw.trim();
      if (!line.startsWith('data:')) return;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr) return;
      let payload: Record<string, any>;
      try {
        payload = JSON.parse(jsonStr);
      } catch {
        return;
      }

      switch (payload.type) {
        case 'start': {
          callbacks?.onStart?.(payload.total || 0);
          break;
        }
        case 'item_result': {
          const item: FollowingRefreshItem = {
            key: payload.key,
            source: payload.source,
            id: payload.id,
            title: payload.title || '',
            total_episodes: payload.total_episodes,
            updated: payload.updated,
          };
          // 更新本地副本
          const existing = refreshed[item.key];
          if (existing && item.total_episodes) {
            refreshed[item.key] = {
              ...existing,
              total_episodes: item.total_episodes,
              title: item.title || existing.title,
            };
          }
          callbacks?.onItemResult?.(item);
          break;
        }
        case 'item_failed': {
          callbacks?.onItemFailed?.({
            key: payload.key,
            source: payload.source,
            id: payload.id,
            title: payload.title || '',
            reason: payload.reason || '',
          });
          break;
        }
        case 'complete': {
          callbacks?.onComplete?.({
            updatedCount: payload.updatedCount || 0,
            failedCount: payload.failedCount || 0,
            successCount: payload.successCount || 0,
            total: payload.total || 0,
          });
          break;
        }
        default:
          break;
      }
    };

    // 讀取流並解析 SSE 事件
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      // SSE 事件以空行分隔
      let sepIndex: number;
      while ((sepIndex = buffer.indexOf('\n\n')) !== -1) {
        const eventBlock = buffer.slice(0, sepIndex);
        buffer = buffer.slice(sepIndex + 2);
        handleEvent(eventBlock);
      }
    }
    // 處理剩餘緩衝
    if (buffer.trim()) {
      handleEvent(buffer);
    }

    // 更新本地快取並通知元件
    cacheManager.cacheFollowings(refreshed);
    window.dispatchEvent(
      new CustomEvent('followingsUpdated', {
        detail: refreshed,
      })
    );

    return refreshed;
  } catch (err) {
    console.error('批次重新整理追蹤失敗:', err);
    console.warn('批次重新整理追蹤失敗(已本地處理, 不彈全域性提示)');
    return refreshed;
  }
}

/**
 * 儲存收藏。
 * 資料庫儲存模式下使用樂觀更新：先更新快取，再非同步同步到資料庫。
 */
export async function saveFavorite(
  source: string,
  id: string,
  favorite: Favorite
): Promise<void> {
  const key = generateStorageKey(source, id);

  // 資料庫儲存模式：樂觀更新策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新快取
    const cachedFavorites = cacheManager.getCachedFavorites() || {};
    cachedFavorites[key] = favorite;
    cacheManager.cacheFavorites(cachedFavorites);

    // 觸發立即更新事件
    window.dispatchEvent(
      new CustomEvent('favoritesUpdated', {
        detail: cachedFavorites,
      })
    );

    // 非同步同步到資料庫
    try {
      await fetchWithAuth('/api/favorites', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ key, favorite }),
      });
    } catch (err) {
      await handleDatabaseOperationFailure('favorites', err);
      console.warn('儲存收藏失敗(已本地處理, 不彈全域性提示)');
      throw err;
    }
    return;
  }

  // localStorage 模式
  if (typeof window === 'undefined') {
    console.warn('無法在服務端儲存收藏到 localStorage');
    return;
  }

  try {
    const allFavorites = await getAllFavorites();
    allFavorites[key] = favorite;
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(allFavorites));
    window.dispatchEvent(
      new CustomEvent('favoritesUpdated', {
        detail: allFavorites,
      })
    );
  } catch (err) {
    console.error('儲存收藏失敗:', err);
    console.warn('儲存收藏失敗(已本地處理, 不彈全域性提示)');
    throw err;
  }
}

/**
 * 刪除收藏。
 * 資料庫儲存模式下使用樂觀更新：先更新快取，再非同步同步到資料庫。
 */
export async function deleteFavorite(
  source: string,
  id: string
): Promise<void> {
  const key = generateStorageKey(source, id);

  // 資料庫儲存模式：樂觀更新策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新快取
    const cachedFavorites = cacheManager.getCachedFavorites() || {};
    delete cachedFavorites[key];
    cacheManager.cacheFavorites(cachedFavorites);

    // 觸發立即更新事件
    window.dispatchEvent(
      new CustomEvent('favoritesUpdated', {
        detail: cachedFavorites,
      })
    );

    // 非同步同步到資料庫
    try {
      await fetchWithAuth(`/api/favorites?key=${encodeURIComponent(key)}`, {
        method: 'DELETE',
      });
    } catch (err) {
      await handleDatabaseOperationFailure('favorites', err);
      console.warn('刪除收藏失敗(已本地處理, 不彈全域性提示)');
      throw err;
    }
    return;
  }

  // localStorage 模式
  if (typeof window === 'undefined') {
    console.warn('無法在服務端刪除收藏到 localStorage');
    return;
  }

  try {
    const allFavorites = await getAllFavorites();
    delete allFavorites[key];
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(allFavorites));
    window.dispatchEvent(
      new CustomEvent('favoritesUpdated', {
        detail: allFavorites,
      })
    );
  } catch (err) {
    console.error('刪除收藏失敗:', err);
    console.warn('刪除收藏失敗(已本地處理, 不彈全域性提示)');
    throw err;
  }
}

/**
 * 判斷是否已收藏。
 * 資料庫儲存模式下使用混合快取策略：優先返回快取資料，後臺非同步同步最新資料。
 */
export async function isFavorited(
  source: string,
  id: string
): Promise<boolean> {
  const key = generateStorageKey(source, id);

  // 資料庫儲存模式：使用混合快取策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    const cachedFavorites = cacheManager.getCachedFavorites();

    if (cachedFavorites) {
      // 返回快取資料，同時後臺非同步更新
      fetchFromApi<Record<string, Favorite>>(`/api/favorites`)
        .then((freshData) => {
          // 只有資料真正不同時才更新快取
          if (JSON.stringify(cachedFavorites) !== JSON.stringify(freshData)) {
            cacheManager.cacheFavorites(freshData);
            // 觸發資料更新事件
            window.dispatchEvent(
              new CustomEvent('favoritesUpdated', {
                detail: freshData,
              })
            );
          }
        })
        .catch((err) => {
          reportBackgroundSyncFailure('收藏', err);
        });

      return !!cachedFavorites[key];
    } else {
      // 快取為空，直接從 API 獲取並快取
      try {
        const freshData = await fetchFromApi<Record<string, Favorite>>(
          `/api/favorites`
        );
        cacheManager.cacheFavorites(freshData);
        return !!freshData[key];
      } catch (err) {
        console.warn('檢查收藏狀態失敗:', err);
        return false;
      }
    }
  }

  // localStorage 模式
  const allFavorites = await getAllFavorites();
  return !!allFavorites[key];
}

/**
 * 清除全部播放紀錄
 * 資料庫儲存模式下使用樂觀更新：先更新快取，再非同步同步到資料庫。
 */
export async function clearAllPlayRecords(): Promise<void> {
  // 資料庫儲存模式：樂觀更新策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新快取
    cacheManager.cachePlayRecords({});

    // 觸發立即更新事件
    window.dispatchEvent(
      new CustomEvent('playRecordsUpdated', {
        detail: {},
      })
    );

    // 非同步同步到資料庫
    try {
      await fetchWithAuth(`/api/playrecords`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
      });
    } catch (err) {
      await handleDatabaseOperationFailure('playRecords', err);
      console.warn('清除播放紀錄失敗(已本地處理, 不彈全域性提示)');
      throw err;
    }
    return;
  }

  // localStorage 模式
  if (typeof window === 'undefined') return;
  localStorage.removeItem(PLAY_RECORDS_KEY);
  window.dispatchEvent(
    new CustomEvent('playRecordsUpdated', {
      detail: {},
    })
  );
}

/**
 * 清除全部收藏
 * 資料庫儲存模式下使用樂觀更新：先更新快取，再非同步同步到資料庫。
 */
export async function clearAllFavorites(): Promise<void> {
  // 資料庫儲存模式：樂觀更新策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新快取
    cacheManager.cacheFavorites({});

    // 觸發立即更新事件
    window.dispatchEvent(
      new CustomEvent('favoritesUpdated', {
        detail: {},
      })
    );

    // 非同步同步到資料庫
    try {
      await fetchWithAuth(`/api/favorites`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
      });
    } catch (err) {
      await handleDatabaseOperationFailure('favorites', err);
      console.warn('清除收藏失敗(已本地處理, 不彈全域性提示)');
      throw err;
    }
    return;
  }

  // localStorage 模式
  if (typeof window === 'undefined') return;
  localStorage.removeItem(FAVORITES_KEY);
  window.dispatchEvent(
    new CustomEvent('favoritesUpdated', {
      detail: {},
    })
  );
}

// ---------------- 混合快取輔助函式 ----------------

/**
 * 清除當前使用者的所有快取資料
 * 用於使用者登出時清理快取
 */
export function clearUserCache(): void {
  if (STORAGE_TYPE !== 'localstorage') {
    cacheManager.clearUserCache();
  }
}

/**
 * 手動重新整理所有快取資料
 * 強制從伺服器重新獲取資料並更新快取
 */
export async function refreshAllCache(): Promise<void> {
  if (STORAGE_TYPE === 'localstorage') return;

  try {
    // 並行重新整理所有資料
    const [playRecords, favorites, followings, searchHistory, skipConfigs] =
      await Promise.allSettled([
        fetchFromApi<Record<string, PlayRecord>>(`/api/playrecords`),
        fetchFromApi<Record<string, Favorite>>(`/api/favorites`),
        fetchFromApi<Record<string, Following>>(`/api/followings`),
        fetchFromApi<string[]>(`/api/searchhistory`),
        fetchFromApi<Record<string, SkipConfig>>(`/api/skipconfigs`),
      ]);

    if (playRecords.status === 'fulfilled') {
      cacheManager.cachePlayRecords(playRecords.value);
      window.dispatchEvent(
        new CustomEvent('playRecordsUpdated', {
          detail: playRecords.value,
        })
      );
    }

    if (favorites.status === 'fulfilled') {
      cacheManager.cacheFavorites(favorites.value);
      window.dispatchEvent(
        new CustomEvent('favoritesUpdated', {
          detail: favorites.value,
        })
      );
    }

    if (followings.status === 'fulfilled') {
      cacheManager.cacheFollowings(followings.value);
      window.dispatchEvent(
        new CustomEvent('followingsUpdated', {
          detail: followings.value,
        })
      );
    }

    if (searchHistory.status === 'fulfilled') {
      cacheManager.cacheSearchHistory(searchHistory.value);
      window.dispatchEvent(
        new CustomEvent('searchHistoryUpdated', {
          detail: searchHistory.value,
        })
      );
    }

    if (skipConfigs.status === 'fulfilled') {
      cacheManager.cacheSkipConfigs(skipConfigs.value);
      window.dispatchEvent(
        new CustomEvent('skipConfigsUpdated', {
          detail: skipConfigs.value,
        })
      );
    }
  } catch (err) {
    console.warn('重新整理快取失敗(不影響使用):', err);
  }
}

/**
 * 獲取快取狀態資訊
 * 用於除錯和監控快取健康狀態
 */
export function getCacheStatus(): {
  hasPlayRecords: boolean;
  hasFavorites: boolean;
  hasFollowings: boolean;
  hasSearchHistory: boolean;
  hasSkipConfigs: boolean;
  username: string | null;
} {
  if (STORAGE_TYPE === 'localstorage') {
    return {
      hasPlayRecords: false,
      hasFavorites: false,
      hasFollowings: false,
      hasSearchHistory: false,
      hasSkipConfigs: false,
      username: null,
    };
  }

  const authInfo = getAuthInfoFromBrowserCookie();
  return {
    hasPlayRecords: !!cacheManager.getCachedPlayRecords(),
    hasFavorites: !!cacheManager.getCachedFavorites(),
    hasFollowings: !!cacheManager.getCachedFollowings(),
    hasSearchHistory: !!cacheManager.getCachedSearchHistory(),
    hasSkipConfigs: !!cacheManager.getCachedSkipConfigs(),
    username: authInfo?.username || null,
  };
}

// ---------------- React Hook 輔助型別 ----------------

export type CacheUpdateEvent =
  | 'playRecordsUpdated'
  | 'favoritesUpdated'
  | 'followingsUpdated'
  | 'searchHistoryUpdated'
  | 'skipConfigsUpdated'
  | 'todayUpdatedUpdated';

/**
 * 用於 React 元件監聽資料更新的事件監聽器
 * 使用方法：
 *
 * useEffect(() => {
 *   const unsubscribe = subscribeToDataUpdates('playRecordsUpdated', (data) => {
 *     setPlayRecords(data);
 *   });
 *   return unsubscribe;
 * }, []);
 */
export function subscribeToDataUpdates<T>(
  eventType: CacheUpdateEvent,
  callback: (data: T) => void
): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }

  const handleUpdate = (event: CustomEvent) => {
    callback(event.detail);
  };

  window.addEventListener(eventType, handleUpdate as EventListener);

  return () => {
    window.removeEventListener(eventType, handleUpdate as EventListener);
  };
}

/**
 * 預載入所有使用者資料到快取
 * 適合在應用啟動時呼叫，提升後續存取速度
 */
export async function preloadUserData(): Promise<void> {
  if (STORAGE_TYPE === 'localstorage') return;

  // 檢查是否已有有效快取，避免重複請求
  const status = getCacheStatus();
  if (
    status.hasPlayRecords &&
    status.hasFavorites &&
    status.hasFollowings &&
    status.hasSearchHistory &&
    status.hasSkipConfigs
  ) {
    return;
  }

  // 後臺靜默預載入，不阻塞介面
  refreshAllCache().catch((err) => {
    console.warn('預載入使用者資料失敗:', err);
  });
}

// ---------------- 跳過片頭片尾設定相關 API ----------------

/**
 * 獲取跳過片頭片尾設定。
 * 資料庫儲存模式下使用混合快取策略：優先返回快取資料，後臺非同步同步最新資料。
 */
export async function getSkipConfig(
  source: string,
  id: string
): Promise<SkipConfig | null> {
  // 伺服器端渲染階段直接返回空
  if (typeof window === 'undefined') {
    return null;
  }

  const key = generateStorageKey(source, id);

  // 資料庫儲存模式：使用混合快取策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 優先從快取獲取資料
    const cachedData = cacheManager.getCachedSkipConfigs();

    if (cachedData) {
      // 返回快取資料，同時後臺非同步更新
      fetchFromApi<Record<string, SkipConfig>>(`/api/skipconfigs`)
        .then((freshData) => {
          // 只有資料真正不同時才更新快取
          if (JSON.stringify(cachedData) !== JSON.stringify(freshData)) {
            cacheManager.cacheSkipConfigs(freshData);
            // 觸發資料更新事件
            window.dispatchEvent(
              new CustomEvent('skipConfigsUpdated', {
                detail: freshData,
              })
            );
          }
        })
        .catch((err) => {
          console.warn('後臺同步跳過片頭片尾設定失敗:', err);
        });

      return cachedData[key] || null;
    } else {
      // 快取為空，直接從 API 獲取並快取
      try {
        const freshData = await fetchFromApi<Record<string, SkipConfig>>(
          `/api/skipconfigs`
        );
        cacheManager.cacheSkipConfigs(freshData);
        return freshData[key] || null;
      } catch (err) {
        console.warn('獲取跳過片頭片尾設定失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
        return null;
      }
    }
  }

  // localStorage 模式
  try {
    const raw = localStorage.getItem('moontv_skip_configs');
    if (!raw) return null;
    const configs = JSON.parse(raw) as Record<string, SkipConfig>;
    return configs[key] || null;
  } catch (err) {
    console.warn('讀取跳過片頭片尾設定失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
    return null;
  }
}

/**
 * 儲存跳過片頭片尾設定。
 * 資料庫儲存模式下使用樂觀更新：先更新快取，再非同步同步到資料庫。
 */
export async function saveSkipConfig(
  source: string,
  id: string,
  config: SkipConfig
): Promise<void> {
  const key = generateStorageKey(source, id);

  // 資料庫儲存模式：樂觀更新策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新快取
    const cachedConfigs = cacheManager.getCachedSkipConfigs() || {};
    cachedConfigs[key] = config;
    cacheManager.cacheSkipConfigs(cachedConfigs);

    // 觸發立即更新事件
    window.dispatchEvent(
      new CustomEvent('skipConfigsUpdated', {
        detail: cachedConfigs,
      })
    );

    // 非同步同步到資料庫
    try {
      await fetchWithAuth('/api/skipconfigs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ key, config }),
      });
    } catch (err) {
      console.error('儲存跳過片頭片尾設定失敗:', err);
      console.warn('儲存跳過片頭片尾設定失敗(已本地處理, 不彈全域性提示)');
    }
    return;
  }

  // localStorage 模式
  if (typeof window === 'undefined') {
    console.warn('無法在服務端儲存跳過片頭片尾設定到 localStorage');
    return;
  }

  try {
    const raw = localStorage.getItem('moontv_skip_configs');
    const configs = raw ? (JSON.parse(raw) as Record<string, SkipConfig>) : {};
    configs[key] = config;
    localStorage.setItem('moontv_skip_configs', JSON.stringify(configs));
    window.dispatchEvent(
      new CustomEvent('skipConfigsUpdated', {
        detail: configs,
      })
    );
  } catch (err) {
    console.error('儲存跳過片頭片尾設定失敗:', err);
    console.warn('儲存跳過片頭片尾設定失敗(已本地處理, 不彈全域性提示)');
    throw err;
  }
}

/**
 * 獲取所有跳過片頭片尾設定。
 * 資料庫儲存模式下使用混合快取策略：優先返回快取資料，後臺非同步同步最新資料。
 */
export async function getAllSkipConfigs(): Promise<Record<string, SkipConfig>> {
  // 伺服器端渲染階段直接返回空
  if (typeof window === 'undefined') {
    return {};
  }

  // 資料庫儲存模式：使用混合快取策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 優先從快取獲取資料
    const cachedData = cacheManager.getCachedSkipConfigs();

    if (cachedData) {
      // 返回快取資料，同時後臺非同步更新
      fetchFromApi<Record<string, SkipConfig>>(`/api/skipconfigs`)
        .then((freshData) => {
          // 只有資料真正不同時才更新快取
          if (JSON.stringify(cachedData) !== JSON.stringify(freshData)) {
            cacheManager.cacheSkipConfigs(freshData);
            // 觸發資料更新事件
            window.dispatchEvent(
              new CustomEvent('skipConfigsUpdated', {
                detail: freshData,
              })
            );
          }
        })
        .catch((err) => {
          reportBackgroundSyncFailure('跳過片頭片尾設定', err);
        });

      return cachedData;
    } else {
      // 快取為空，直接從 API 獲取並快取
      try {
        const freshData = await fetchFromApi<Record<string, SkipConfig>>(
          `/api/skipconfigs`
        );
        cacheManager.cacheSkipConfigs(freshData);
        return freshData;
      } catch (err) {
        console.warn('獲取跳過片頭片尾設定失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
        return {};
      }
    }
  }

  // localStorage 模式
  try {
    const raw = localStorage.getItem('moontv_skip_configs');
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, SkipConfig>;
  } catch (err) {
    console.warn('讀取跳過片頭片尾設定失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
    return {};
  }
}

/**
 * 刪除跳過片頭片尾設定。
 * 資料庫儲存模式下使用樂觀更新：先更新快取，再非同步同步到資料庫。
 */
export async function deleteSkipConfig(
  source: string,
  id: string
): Promise<void> {
  const key = generateStorageKey(source, id);

  // 資料庫儲存模式：樂觀更新策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新快取
    const cachedConfigs = cacheManager.getCachedSkipConfigs() || {};
    delete cachedConfigs[key];
    cacheManager.cacheSkipConfigs(cachedConfigs);

    // 觸發立即更新事件
    window.dispatchEvent(
      new CustomEvent('skipConfigsUpdated', {
        detail: cachedConfigs,
      })
    );

    // 非同步同步到資料庫
    try {
      await fetchWithAuth(`/api/skipconfigs?key=${encodeURIComponent(key)}`, {
        method: 'DELETE',
      });
    } catch (err) {
      console.error('刪除跳過片頭片尾設定失敗:', err);
      console.warn('刪除跳過片頭片尾設定失敗(已本地處理, 不彈全域性提示)');
    }
    return;
  }

  // localStorage 模式
  if (typeof window === 'undefined') {
    console.warn('無法在服務端刪除跳過片頭片尾設定到 localStorage');
    return;
  }

  try {
    const raw = localStorage.getItem('moontv_skip_configs');
    if (raw) {
      const configs = JSON.parse(raw) as Record<string, SkipConfig>;
      delete configs[key];
      localStorage.setItem('moontv_skip_configs', JSON.stringify(configs));
      window.dispatchEvent(
        new CustomEvent('skipConfigsUpdated', {
          detail: configs,
        })
      );
    }
  } catch (err) {
    console.error('刪除跳過片頭片尾設定失敗:', err);
    console.warn('刪除跳過片頭片尾設定失敗(已本地處理, 不彈全域性提示)');
    throw err;
  }
}

// ---------------- “今日更新”相關 API ----------------

// localStorage 模式下“今日更新”記錄的儲存 key
const TODAY_UPDATED_KEY = 'moontv_today_updated';

/**
 * 獲取“今日更新”記錄。
 * 資料庫儲存模式下使用混合快取策略：優先返回快取資料，後臺非同步同步最新資料。
 * 伺服器端渲染階段返回 null。
 */
export async function getTodayUpdated(): Promise<TodayUpdatedRecord | null> {
  // 伺服器端渲染階段直接返回空
  if (typeof window === 'undefined') {
    return null;
  }

  // 資料庫儲存模式：使用混合快取策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 優先從快取獲取資料
    const cachedData = cacheManager.getCachedTodayUpdated();

    if (cachedData !== null) {
      // 返回快取資料，同時後臺非同步更新
      fetchFromApi<TodayUpdatedRecord | null>(`/api/today-updated`)
        .then((freshData) => {
          // 只有資料真正不同時才更新快取
          if (JSON.stringify(cachedData) !== JSON.stringify(freshData)) {
            cacheManager.cacheTodayUpdated(freshData);
            // 觸發資料更新事件
            window.dispatchEvent(
              new CustomEvent('todayUpdatedUpdated', {
                detail: freshData,
              })
            );
          }
        })
        .catch((err) => {
          console.warn('後臺同步“今日更新”記錄失敗:', err);
        });

      return cachedData;
    } else {
      // 快取為空，直接從 API 獲取並快取
      try {
        const freshData = await fetchFromApi<TodayUpdatedRecord | null>(
          `/api/today-updated`
        );
        cacheManager.cacheTodayUpdated(freshData);
        return freshData;
      } catch (err) {
        console.warn('獲取“今日更新”記錄失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
        return null;
      }
    }
  }

  // localStorage 模式
  try {
    const raw = localStorage.getItem(TODAY_UPDATED_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as TodayUpdatedRecord;
  } catch (err) {
    console.warn('讀取“今日更新”記錄失敗(使用快取/空資料繼續, 不彈全域性提示):', err);
    return null;
  }
}

/**
 * 儲存“今日更新”記錄。
 * 資料庫儲存模式下使用樂觀更新：先更新快取，再非同步同步到資料庫。
 */
export async function saveTodayUpdated(
  record: TodayUpdatedRecord
): Promise<void> {
  // 資料庫儲存模式：樂觀更新策略（包括 redis 和 upstash）
  if (STORAGE_TYPE !== 'localstorage') {
    // 立即更新快取
    cacheManager.cacheTodayUpdated(record);

    // 觸發立即更新事件
    window.dispatchEvent(
      new CustomEvent('todayUpdatedUpdated', {
        detail: record,
      })
    );

    // 非同步同步到資料庫
    try {
      await fetchWithAuth('/api/today-updated', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(record),
      });
    } catch (err) {
      console.error('儲存“今日更新”記錄失敗:', err);
      console.warn('儲存“今日更新”記錄失敗(已本地處理, 不彈全域性提示)');
    }
    return;
  }

  // localStorage 模式
  if (typeof window === 'undefined') {
    console.warn('無法在服務端儲存“今日更新”記錄到 localStorage');
    return;
  }

  try {
    localStorage.setItem(TODAY_UPDATED_KEY, JSON.stringify(record));
    window.dispatchEvent(
      new CustomEvent('todayUpdatedUpdated', {
        detail: record,
      })
    );
  } catch (err) {
    console.error('儲存“今日更新”記錄失敗:', err);
    console.warn('儲存“今日更新”記錄失敗(已本地處理, 不彈全域性提示)');
    throw err;
  }
}
