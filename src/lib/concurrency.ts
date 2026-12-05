/** 搜尋結果源級併發的預設值（使用者設定缺失時使用）。 */
export const DEFAULT_SEARCH_CONCURRENCY = 6;

/** 搜尋結果源級併發的上限，避免單個請求開出過多上游連線。 */
export const MAX_SEARCH_CONCURRENCY = 20;

/**
 * 把任意輸入收斂到合法的併發區間 [1, MAX_SEARCH_CONCURRENCY]。
 * 空值、非數字、0 與負數視為未設定，回退預設值。
 */
export function clampSearchConcurrency(value: unknown): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
      ? Number(value)
      : Number.NaN;

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_SEARCH_CONCURRENCY;
  }

  return Math.max(1, Math.min(MAX_SEARCH_CONCURRENCY, Math.floor(parsed)));
}

/**
 * 從 localStorage 讀取使用者設定的搜尋併發數。
 * 服務端或讀取異常時回退預設值。
 */
export function getSearchConcurrency(): number {
  if (typeof window === 'undefined') {
    return DEFAULT_SEARCH_CONCURRENCY;
  }

  try {
    return clampSearchConcurrency(localStorage.getItem('searchConcurrency'));
  } catch {
    return DEFAULT_SEARCH_CONCURRENCY;
  }
}

/**
 * 以受限併發執行非同步任務，返回值順序與輸入順序一致。
 *
 * 任一任務拋錯時整體 reject；如果希望“單項失敗不影響其他項”，
 * 請在任務內部自行捕獲異常並返回兜底值。
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];

  // 非法/過小的上限退化為序列，上限也不會超過任務總數。
  const concurrency = Math.max(
    1,
    Math.min(Math.floor(limit) || 1, items.length)
  );
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const worker = async () => {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await task(items[index], index);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}
