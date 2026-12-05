import { getAvailableApiSites } from '@/lib/config';
import { SearchResult } from '@/lib/types';

import { getDetailFromApi, searchFromApiStream } from './downstream';

interface FetchVideoDetailOptions {
  source: string;
  id: string;
  fallbackTitle?: string;
  timeout?: number; // 超時時間（毫秒）
}

/**
 * 根據 source 與 id 獲取影片詳情（支援流式搜尋）。
 *
 * 獲取集數的優先順序：搜尋 > 詳情。
 *  - 優先透過流式搜尋精確匹配 source+id（保證 source 一致）；
 *  - 不使用標題模糊匹配兜底，避免誤取其他來源/其他影片的集數；
 *  - 僅當搜尋無精確命中時，才呼叫詳情介面兜底。
 */
export async function fetchVideoDetail({
  source,
  id,
  fallbackTitle = '',
  timeout,
}: FetchVideoDetailOptions): Promise<SearchResult> {
  const apiSites = await getAvailableApiSites();
  const apiSite = apiSites.find((site) => site.key === source);
  if (!apiSite) {
    throw new Error('無效的API來源');
  }

  // 使用流式搜尋獲取集數（優先順序最高），僅接受 source 一致的精確匹配
  if (fallbackTitle) {
    try {
      for await (const results of searchFromApiStream(
        apiSite,
        fallbackTitle.trim(),
        true,
        timeout
      )) {
        for (const item of results) {
          // 精確匹配 source+id 且有集數，立即返回
          if (
            item.source.toString() === source.toString() &&
            item.id.toString() === id.toString() &&
            item.episodes &&
            item.episodes.length > 0
          ) {
            return item;
          }
        }
      }
    } catch (error) {
      // 流式搜尋失敗時忽略，繼續走詳情兜底
    }
  }

  // 搜尋未精確命中或未提供 fallbackTitle，則呼叫詳情介面兜底
  const detail = await getDetailFromApi(apiSite, id);
  if (!detail) {
    throw new Error('獲取影片詳情失敗');
  }

  return detail;
}
