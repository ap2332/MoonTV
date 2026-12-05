import { API_CONFIG, ApiSite, getConfig } from '@/lib/config';
import { getFallbackSearchQuery } from '@/lib/search-title';
import { SearchResult } from '@/lib/types';
import { cleanHtmlTags } from '@/lib/utils';

interface ApiSearchItem {
  vod_id: string;
  vod_name: string;
  vod_pic: string;
  vod_remarks?: string;
  vod_play_url?: string;
  vod_class?: string;
  vod_year?: string;
  vod_content?: string;
  vod_douban_id?: number;
  type_name?: string;
}

/** 上游搜尋介面的響應結構 */
interface ApiSearchResponse {
  list?: unknown[];
  pagecount?: number;
}

/** 單個採集站搜尋請求的硬超時（毫秒），避免個別慢源拖垮整次搜尋 */
const SEARCH_API_TIMEOUT_MS = 5000;

// 匹配 m3u8 連結的正則
const M3U8_PATTERN = /(https?:\/\/[^"'\s]+?\.m3u8)/g;

/** 封裝帶超時的 fetch，區分超時和網路錯誤 */
async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeout = 30000
): Promise<Response> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (options.signal?.aborted) abort();
  options.signal?.addEventListener('abort', abort, { once: true });
  const timeoutMs =
    Number.isFinite(timeout) && timeout > 0 ? Math.min(timeout, 120000) : 30000;
  const timeoutId = setTimeout(abort, timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error: unknown) {
    // 區分超時錯誤和網路錯誤
    const err = error as Error;
    if (err.name === 'AbortError') {
      throw new Error('請求超時');
    } else if (
      err.message?.includes('Failed to fetch') ||
      err.message?.includes('fetch failed') ||
      err.message?.includes('NetworkError')
    ) {
      throw new Error('請求失敗');
    } else {
      throw new Error(`網路錯誤: ${err.message || '未知錯誤'}`);
    }
  } finally {
    clearTimeout(timeoutId);
    options.signal?.removeEventListener('abort', abort);
  }
}

/**
 * 通用的播放源解析
 * 支援：
 *  1. vod_play_url (透過 $$$、#、$ 分割)
 *  2. 內容中的 m3u8 連結（正則提取）
 */
function parseEpisodes(
  vod_play_url?: string,
  fallbackContent?: string
): { episodes: string[]; titles: string[] } {
  let episodes: string[] = [];
  let titles: string[] = [];

  // 1. 優先解析 vod_play_url
  if (vod_play_url) {
    const sources = vod_play_url.split('$$$');
    sources.forEach((source) => {
      const currentEpisodes: string[] = [];
      const currentTitles: string[] = [];

      source.split('#').forEach((entry) => {
        const separator = entry.indexOf('$');
        if (separator < 0) return;
        const title = entry.slice(0, separator);
        const url = entry.slice(separator + 1).trim();
        if (/^https?:\/\/.+\.m3u8(?:[?#].*)?$/i.test(url)) {
          currentTitles.push(title);
          currentEpisodes.push(url);
        }
      });

      // 選用分集最多的播放源
      if (currentEpisodes.length > episodes.length) {
        episodes = currentEpisodes;
        titles = currentTitles;
      }
    });
  }

  // 2. 如果沒有解析到，嘗試 fallback 內容
  if (episodes.length === 0 && fallbackContent) {
    episodes = (fallbackContent.match(M3U8_PATTERN) ?? []).map((link: string) =>
      link.replace(/^\$/, '')
    );
    titles = episodes.map((_, i) => (i + 1).toString()); // 預設用序號作為標題
  }

  return { episodes, titles };
}

/**
 * 對映 API 資料到 SearchResult。
 * 單條資料缺欄位或型別異常時返回 null，避免整頁 map 拋錯拖垮整個源。
 */
function mapItemToResult(
  item: unknown,
  apiSite: ApiSite,
  apiName: string
): SearchResult | null {
  if (!item || typeof item !== 'object') return null;

  const raw = item as Partial<ApiSearchItem>;
  if (
    raw.vod_id === undefined ||
    raw.vod_id === null ||
    String(raw.vod_id).trim() === ''
  ) {
    return null;
  }

  const title = typeof raw.vod_name === 'string' ? raw.vod_name.trim() : '';
  if (!title) return null;

  const { episodes, titles } = parseEpisodes(
    typeof raw.vod_play_url === 'string' ? raw.vod_play_url : undefined,
    typeof raw.vod_content === 'string' ? raw.vod_content : undefined
  );

  return {
    id: String(raw.vod_id),
    title: title.replace(/\s+/g, ' '),
    poster: typeof raw.vod_pic === 'string' ? raw.vod_pic : '',
    episodes,
    episodes_titles: titles,
    source: apiSite.key,
    source_name: apiName,
    class: typeof raw.vod_class === 'string' ? raw.vod_class : undefined,
    // 上游可能把年份返回成數字，統一轉成字串再提取
    year: String(raw.vod_year ?? '').match(/\d{4}/)?.[0] || 'unknown',
    desc: cleanHtmlTags(
      typeof raw.vod_content === 'string' ? raw.vod_content : ''
    ),
    type_name: typeof raw.type_name === 'string' ? raw.type_name : undefined,
    douban_id:
      raw.vod_douban_id === undefined || raw.vod_douban_id === null
        ? undefined
        : Number(raw.vod_douban_id) || undefined,
  };
}

/** 批次對映並丟棄髒資料 */
function mapItemsToResults(
  items: unknown[],
  apiSite: ApiSite,
  apiName: string
): SearchResult[] {
  const results: SearchResult[] = [];
  for (const item of items) {
    const mapped = mapItemToResult(item, apiSite, apiName);
    if (mapped) results.push(mapped);
  }
  return results;
}

/** API 搜尋流 */
export async function* searchFromApiStream(
  apiSite: ApiSite,
  query: string,
  parallel = true,
  timeout?: number,
  signal?: AbortSignal
): AsyncGenerator<SearchResult[], void, unknown> {
  if (signal?.aborted) return;
  // Normalize only the upstream keyword; callers retain the full query for matching.
  const searchQuery = getFallbackSearchQuery(query) ?? query;
  const seen = new Set<string>();

  for await (const page of searchApiQuery(
    apiSite,
    searchQuery,
    parallel,
    timeout,
    signal
  )) {
    if (signal?.aborted) return;
    const results = page.filter((result) => {
      const key = JSON.stringify([result.source, result.id]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (results.length > 0) yield results;
  }
}

/** Search one literal keyword, including all configured pages. */
async function* searchApiQuery(
  apiSite: ApiSite,
  query: string,
  parallel = true,
  timeout?: number,
  signal?: AbortSignal
): AsyncGenerator<SearchResult[], void, unknown> {
  if (signal?.aborted) return;
  const apiUrl =
    apiSite.api + API_CONFIG.search.path + encodeURIComponent(query);

  const effectiveTimeout = timeout ?? SEARCH_API_TIMEOUT_MS;

  const response = await fetchWithTimeout(
    apiUrl,
    { headers: API_CONFIG.search.headers, signal },
    effectiveTimeout
  );
  if (!response.ok) {
    // 不再靜默當作“無結果”，讓失敗源顯示真實原因
    throw new Error(`請求失敗（HTTP ${response.status}）`);
  }

  let data: ApiSearchResponse;
  try {
    data = (await response.json()) as ApiSearchResponse;
  } catch {
    throw new Error('響應格式錯誤');
  }
  if (!Array.isArray(data?.list)) {
    throw new Error('響應格式錯誤');
  }

  // 第一頁
  yield mapItemsToResults(data.list, apiSite, apiSite.name);

  // 分頁
  if (signal?.aborted) return;
  const { SiteConfig } = await getConfig();
  const maxPages = SiteConfig.SearchDownstreamMaxPage;
  const pageCount = data.pagecount || 1;
  const pagesToFetch = Math.min(pageCount, maxPages);

  if (pagesToFetch > 1) {
    if (parallel) {
      // ------------------ 並行模式 ------------------
      const pagePromises: Promise<{
        page: number;
        results: SearchResult[];
      } | null>[] = [];

      for (let page = 2; page <= pagesToFetch; page++) {
        if (signal?.aborted) return;
        const pageUrl =
          apiSite.api +
          API_CONFIG.search.pagePath
            .replace('{query}', encodeURIComponent(query))
            .replace('{page}', page.toString());

        const promise = (async () => {
          const pageRes = await fetchWithTimeout(
            pageUrl,
            { headers: API_CONFIG.search.headers, signal },
            effectiveTimeout
          );
          if (!pageRes.ok) return null;

          const pageData = (await pageRes.json()) as ApiSearchResponse;
          if (!Array.isArray(pageData?.list)) return null;

          const results = mapItemsToResults(
            pageData.list,
            apiSite,
            apiSite.name
          );
          return { page, results };
        })();

        pagePromises.push(promise);
      }

      const settled = await Promise.allSettled(pagePromises);
      const successful = settled.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : []
      );
      for (const res of successful
        .filter(
          (r): r is { page: number; results: SearchResult[] } =>
            !!r && r.results.length > 0
        )
        .sort((a, b) => a.page - b.page)) {
        if (signal?.aborted) return;
        yield res.results;
      }
    } else {
      // ------------------ 順序模式 ------------------
      for (let page = 2; page <= pagesToFetch; page++) {
        if (signal?.aborted) return;
        const pageUrl =
          apiSite.api +
          API_CONFIG.search.pagePath
            .replace('{query}', encodeURIComponent(query))
            .replace('{page}', page.toString());

        try {
          const pageRes = await fetchWithTimeout(
            pageUrl,
            { headers: API_CONFIG.search.headers, signal },
            effectiveTimeout
          );
          if (!pageRes.ok) continue;

          const pageData = (await pageRes.json()) as ApiSearchResponse;
          if (Array.isArray(pageData?.list)) {
            const results = mapItemsToResults(
              pageData.list,
              apiSite,
              apiSite.name
            );
            if (results.length > 0) yield results;
          }
        } catch {
          // 單頁失敗不影響已獲得的結果，與並行模式保持一致
          if (signal?.aborted) return;
        }
      }
    }
  }
}

/** 獲取詳情 */
export async function getDetailFromApi(
  apiSite: ApiSite,
  id: string
): Promise<SearchResult> {
  if (apiSite.detail) return handleSpecialSourceDetail(id, apiSite);

  const detailUrl = `${apiSite.api}${API_CONFIG.detail.path}${id}`;
  const response = await fetchWithTimeout(detailUrl, {
    headers: API_CONFIG.detail.headers,
  });

  if (!response.ok) throw new Error(`詳情請求失敗: ${response.status}`);

  const data = await response.json();
  if (!Array.isArray(data?.list) || data.list.length === 0) {
    throw new Error('獲取到的詳情內容無效');
  }

  const video = data.list[0];
  const { episodes, titles } = parseEpisodes(
    video.vod_play_url,
    video.vod_content
  );

  return {
    id: id.toString(),
    title: video.vod_name,
    poster: video.vod_pic,
    episodes,
    episodes_titles: titles,
    source: apiSite.key,
    source_name: apiSite.name,
    class: video.vod_class,
    year: video.vod_year?.match(/\d{4}/)?.[0] || 'unknown',
    desc: cleanHtmlTags(video.vod_content),
    type_name: video.type_name,
    douban_id: video.vod_douban_id,
  };
}

/** 特殊站點詳情處理 */
async function handleSpecialSourceDetail(
  id: string,
  apiSite: ApiSite
): Promise<SearchResult> {
  const detailUrl = `${apiSite.detail}/index.php/vod/detail/id/${id}.html`;
  const response = await fetchWithTimeout(detailUrl, {
    headers: API_CONFIG.detail.headers,
  });

  if (!response.ok) throw new Error(`詳情頁請求失敗: ${response.status}`);

  const html = await response.text();

  // 特定站點規則（優先）
  let matches: string[] = [];
  if (apiSite.key === 'ffzy') {
    matches =
      html.match(
        /\$(https?:\/\/[^"'\s]+?\/\d{8}\/\d+_[a-f0-9]+\/index\.m3u8)/g
      ) || [];
  }

  // 通用正則
  if (matches.length === 0) {
    matches = html.match(/\$(https?:\/\/[^"'\s]+?\.m3u8)/g) || [];
  }

  // 去重並清理
  matches = Array.from(new Set(matches)).map((link) => {
    const clean = link.substring(1); // 去掉 $
    const parenIndex = clean.indexOf('(');
    return parenIndex > 0 ? clean.substring(0, parenIndex) : clean;
  });

  // 如果依舊沒解析到，用 parseEpisodes fallback
  if (matches.length === 0) {
    const { episodes } = parseEpisodes(undefined, html);
    matches = episodes;
  }

  const episodes_titles = matches.map((_, i) => (i + 1).toString());

  const title = html.match(/<h1[^>]*>([^<]+)<\/h1>/)?.[1]?.trim() || '';
  const desc = cleanHtmlTags(
    html.match(/<div[^>]*class=["']sketch["'][^>]*>([\s\S]*?)<\/div>/)?.[1] ||
      ''
  );
  const cover = html.match(/(https?:\/\/[^"'\s]+?\.jpg)/)?.[0]?.trim() || '';
  const year = html.match(/>(\d{4})</)?.[1] || 'unknown';

  return {
    id,
    title,
    poster: cover,
    episodes: matches,
    episodes_titles,
    source: apiSite.key,
    source_name: apiSite.name,
    class: '',
    year,
    desc,
    type_name: '',
    douban_id: 0,
  };
}
