import { RoomRequest, RoomResponse } from './types';

const REQUEST_TIMEOUT_MS = 6_000;

/**
 * 成員 id 按標籤頁快取在 sessionStorage。
 *
 * 抽到共享模組是為了讓「觀影室頁面點播放此房間」和「播放頁面板」讀寫同一把
 * key：前者透過 enterOwned 拿到服務端確認的 memberId 後必須先落盤，否則跳轉
 * 到播放頁時 URL 入房會帶著空 / 舊 id，觸發不必要的房主重接管。
 */
const memberKey = (roomId: string) => `moontv:watchroom:member:${roomId}`;

export function cachedMemberId(roomId: string): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.sessionStorage.getItem(memberKey(roomId)) || '';
  } catch {
    return '';
  }
}

export function cacheMemberId(roomId: string, memberId: string): void {
  if (typeof window === 'undefined' || !memberId) return;
  try {
    window.sessionStorage.setItem(memberKey(roomId), memberId);
  } catch {
    /* 隱私模式下忽略 */
  }
}

export function clearCachedMemberId(roomId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(memberKey(roomId));
  } catch {
    /* ignore */
  }
}

/**
 * 觀影室唯一請求入口。統一走 POST + no-store，避免被 PWA Service Worker
 * 或 CDN 快取成舊狀態。
 */
export async function roomRequest(
  payload: RoomRequest | Record<string, unknown>
): Promise<RoomResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch('/api/watch-room', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
    });

    let data: RoomResponse | null = null;
    try {
      data = (await res.json()) as RoomResponse;
    } catch {
      // middleware 返回的是純文字 Unauthorized
      return {
        ok: false,
        error:
          res.status === 401
            ? '登入狀態已失效，請重新登入'
            : `請求失敗 (${res.status})`,
      };
    }

    if (!res.ok && !data?.ok) {
      return { ok: false, error: data?.error || `請求失敗 (${res.status})` };
    }
    return data;
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      error: aborted ? '請求超時，正在重試' : '網路連線異常',
    };
  } finally {
    clearTimeout(timer);
  }
}
