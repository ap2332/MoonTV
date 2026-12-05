/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 檔案系統直寫模式下的「儲存資料夾」管理。
 *
 * 批次下載時每集都需要一個寫入流，但 `showSaveFilePicker` 每次呼叫都要求
 * 使用者手勢；排隊/非同步解析後的任務無法再次彈出視窗。這裡改為只在使用者點擊時
 * `showDirectoryPicker` 選一次目錄，之後所有任務透過目錄控制代碼建立檔案，
 * 從而保證批次任務真正統一使用「檔案系統直寫」模式。
 */

import type { DirectoryHandleLike } from './stream-saver-fallback';

export type { DirectoryHandleLike } from './stream-saver-fallback';

const DB_NAME = 'moontv-download-directory';
const DB_VERSION = 1;
const STORE_NAME = 'handles';
const HANDLE_KEY = 'download-directory';

let cachedHandle: DirectoryHandleLike | null = null;
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return dbPromise;
}

async function readHandleFromDb(): Promise<DirectoryHandleLike | null> {
  const db = await openDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const request = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
      request.onsuccess = () =>
        resolve((request.result as DirectoryHandleLike) || null);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeHandleToDb(handle: DirectoryHandleLike): Promise<void> {
  const db = await openDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(handle, HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** 當前瀏覽器是否支援選擇儲存資料夾（File System Access API） */
export function supportsDirectoryPicker(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as any).showDirectoryPicker === 'function'
  );
}

/**
 * 讓使用者選擇儲存資料夾。必須在使用者手勢（點擊/change）中呼叫。
 * 選中的控制代碼會快取在記憶體與 IndexedDB 中，批次任務共用同一個目錄。
 */
export async function pickDownloadDirectory(): Promise<DirectoryHandleLike> {
  if (!supportsDirectoryPicker()) {
    throw new Error('當前瀏覽器不支援選擇儲存資料夾');
  }

  const handle = (await (window as any).showDirectoryPicker({
    id: 'moontv-downloads',
    mode: 'readwrite',
    startIn: 'downloads',
  })) as DirectoryHandleLike;

  cachedHandle = handle;
  await writeHandleToDb(handle);
  return handle;
}

export function getCachedDownloadDirectory(): DirectoryHandleLike | null {
  return cachedHandle;
}

/** 恢復上次選擇的儲存資料夾（不主動請求許可權，避免無手勢時被瀏覽器拒絕） */
export async function restoreDownloadDirectory(): Promise<DirectoryHandleLike | null> {
  if (cachedHandle) return cachedHandle;

  const handle = await readHandleFromDb();
  if (handle) cachedHandle = handle;
  return handle;
}

/**
 * 檢查/申請儲存資料夾的讀寫許可權。
 *
 * `request=true` 時會呼叫 `requestPermission`，需要使用者手勢；
 * 頁面重新整理後的自動恢復沒有手勢，此時返回 false，讓任務保持暫停，
 * 等使用者手動點擊「繼續」再申請許可權即可。
 */
export async function ensureDirectoryPermission(
  handle: DirectoryHandleLike,
  request = true
): Promise<boolean> {
  if (typeof handle.queryPermission !== 'function') return true;

  try {
    let permission = await handle.queryPermission({ mode: 'readwrite' });
    if (permission === 'granted') return true;
    if (!request) return false;

    // requestPermission 需要 transient user activation。
    // 自動恢復階段沒有手勢，直接返回 false，避免拋異常或靜默換模式。
    const activation =
      typeof navigator !== 'undefined'
        ? (navigator as any).userActivation
        : null;
    if (activation && activation.isActive === false) return false;

    if (typeof handle.requestPermission !== 'function') return false;
    permission = await handle.requestPermission({ mode: 'readwrite' });
    return permission === 'granted';
  } catch {
    return false;
  }
}
