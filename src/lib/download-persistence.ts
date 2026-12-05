/**
 * 下載任務的片段完成狀態持久化。
 *
 * 背景：`DownloadManager` 儲存任務到 localStorage 時排除了 `parsedTask`
 * （finishList 各片段的 success/error/pending 狀態），導致頁面重新整理後
 * finishList 丟失、斷點續傳實際從頭再來。這裡把 finishList 狀態和
 * 普通模式下已下載的片段資料單獨持久化，使重新整理後能真正續傳。
 */

import { M3U8Task } from './m3u8-downloader';

const DOWNLOAD_STATE_KEY = 'downloadTaskStates';
/** 普通模式下已下載片段的 Cache Storage 桶名 */
const DOWNLOAD_SEGMENT_CACHE = 'moontv-download-segments';

/** 單個任務持久化的最小狀態：只存各片段完成狀態，不存 ArrayBuffer 資料 */
export interface DownloadTaskPersistState {
  /** 每個片段的完成狀態（與 M3U8Task.finishList 對齊，只留 status 與 retryCount） */
  finishList: Array<{ status: '' | 'downloading' | 'success' | 'error'; retryCount?: number }>;
  /** 片段總數（用於校驗 m3u8 是否變更） */
  totalSegments: number;
  /** 最後更新時間戳 */
  updatedAt: number;
}

type StateMap = Record<string, DownloadTaskPersistState>;

function readAll(): StateMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(DOWNLOAD_STATE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as StateMap;
  } catch {
    return {};
  }
}

function writeAll(map: StateMap): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DOWNLOAD_STATE_KEY, JSON.stringify(map));
  } catch {
    // 隱私模式 / 配額滿時靜默失敗，不影響下載本身
  }
}

/** 從任務裡抽取可持久化的完成狀態 */
export function persistDownloadState(taskId: string, task: M3U8Task): void {
  const map = readAll();
  map[taskId] = {
    finishList: task.finishList.map((item) => ({
      status: item.status,
      ...(item.retryCount !== undefined ? { retryCount: item.retryCount } : {}),
    })),
    totalSegments: task.finishList.length,
    updatedAt: Date.now(),
  };
  writeAll(map);
}

/** 讀取任務的持久化狀態（不存在或片段數不匹配時返回 null） */
export function loadDownloadState(taskId: string): DownloadTaskPersistState | null {
  const state = readAll()[taskId];
  return state && state.totalSegments > 0 ? state : null;
}

/** 任務完成/刪除後清理持久化狀態 */
export function clearDownloadState(taskId: string): void {
  const map = readAll();
  if (map[taskId]) {
    delete map[taskId];
    writeAll(map);
  }
  // 清理該任務的已下片段快取
  void clearDownloadSegments(taskId);
}

/* ------------------------------------------------------------------ */
/* 普通模式下已下載片段的 Cache Storage 持久化（用於重新整理後續傳複用）  */
/* ------------------------------------------------------------------ */

function segmentCacheKey(taskId: string, index: number): string {
  return `${taskId}:${index}`;
}

export async function saveDownloadSegment(
  taskId: string,
  index: number,
  data: ArrayBuffer
): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(DOWNLOAD_SEGMENT_CACHE);
    await cache.put(
      segmentCacheKey(taskId, index),
      new Response(data, {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      })
    );
  } catch {
    // 寫快取失敗不影響下載，只是無法跨重新整理複用
  }
}

export async function loadDownloadSegment(
  taskId: string,
  index: number
): Promise<ArrayBuffer | null> {
  if (typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open(DOWNLOAD_SEGMENT_CACHE);
    const resp = await cache.match(segmentCacheKey(taskId, index));
    if (!resp) return null;
    return await resp.arrayBuffer();
  } catch {
    return null;
  }
}

export async function clearDownloadSegments(taskId: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(DOWNLOAD_SEGMENT_CACHE);
    const keys = await cache.keys();
    const prefix = `${taskId}:`;
    await Promise.all(
      keys
        .filter((req) => req.url.includes(prefix))
        .map((req) => cache.delete(req))
    );
  } catch {
    // ignore
  }
}
