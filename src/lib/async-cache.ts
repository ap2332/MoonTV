/**
 * 為非同步載入函式增加「近似 LRU 快取 + 併發去重」。
 *
 * - 成功結果才會快取；失敗會被剔除，下一次呼叫可以重試。
 * - 同一 key 在請求返回前複用同一個 Promise。
 */
export function memoizeAsync<TArgs extends unknown[], TResult>(
  keyFn: (...args: TArgs) => string,
  load: (...args: TArgs) => Promise<TResult>,
  limit = 200
): (...args: TArgs) => Promise<TResult> {
  const cache = new Map<string, TResult>();
  const inflight = new Map<string, Promise<TResult>>();

  const store = (key: string, value: TResult) => {
    if (cache.size >= limit) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
    cache.set(key, value);
  };

  return (...args: TArgs) => {
    const key = keyFn(...args);
    const cached = cache.get(key);
    if (cached !== undefined) {
      // 命中後重新整理順序，實現近似 LRU 的淘汰順序
      cache.delete(key);
      cache.set(key, cached);
      return Promise.resolve(cached);
    }

    const pending = inflight.get(key);
    if (pending) {
      return pending;
    }

    const request = load(...args).then((value) => {
      store(key, value);
      return value;
    });

    inflight.set(key, request);
    void request
      .catch(() => {
        // 失敗結果由呼叫方處理，此處僅避免未處理的 Promise 拒絕
      })
      .finally(() => {
        inflight.delete(key);
      });

    return request;
  };
}
