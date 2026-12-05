'use client';

import { memoizeAsync } from './async-cache';

/**
 * 播放源簡介獲取（瀏覽器端）。
 * 簡介來自播放源搜尋結果中的 `vod_content`，與播放頁保持一致。
 */
async function requestVideoDesc(
  source: string,
  id: string,
  title: string
): Promise<string> {
  const controller = new AbortController();
  // 搜尋單源可能較慢，留出比詳情介面更長的等待時間
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    const params = new URLSearchParams({ source, id, fields: 'desc' });
    if (title) {
      params.set('title', title);
    }

    const response = await fetch(`/api/detail?${params.toString()}`, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = (await response.json()) as { desc?: unknown };
    return typeof data.desc === 'string' ? data.desc : '';
  } finally {
    clearTimeout(timeoutId);
  }
}

export const getVideoDesc = memoizeAsync(
  (source: string, id: string, title = '') => `${source}::${id}::${title}`,
  requestVideoDesc
);
