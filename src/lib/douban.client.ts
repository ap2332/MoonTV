/* eslint-disable @typescript-eslint/no-explicit-any,no-console,no-case-declarations */

import { memoizeAsync } from './async-cache';
import { DoubanItem, DoubanResult } from './types';

interface DoubanCategoriesParams {
  kind: 'tv' | 'movie';
  category: string;
  type: string;
  pageLimit?: number;
  pageStart?: number;
}

interface DoubanCategoryApiResponse {
  total: number;
  items: Array<{
    id: string;
    title: string;
    card_subtitle: string;
    pic: {
      large: string;
      normal: string;
    };
    rating: {
      value: number;
    };
  }>;
}

interface DoubanListApiResponse {
  total: number;
  subjects: Array<{
    id: string;
    title: string;
    card_subtitle: string;
    cover: string;
    rate: string;
  }>;
}

interface DoubanRecommendApiResponse {
  total: number;
  items: Array<{
    id: string;
    title: string;
    year: string;
    type: string;
    pic: {
      large: string;
      normal: string;
    };
    rating: {
      value: number;
    };
  }>;
}

/**
 * 帶超時的 fetch 請求
 */
async function fetchWithTimeout(
  url: string,
  proxyUrl: string
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000); // 10秒超時

  // 檢查是否使用代理
  const finalUrl = proxyUrl ? `${proxyUrl}${encodeURIComponent(url)}` : url;

  const fetchOptions: RequestInit = {
    signal: controller.signal,
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
      Referer: 'https://movie.douban.com/',
      Accept: 'application/json, text/plain, */*',
    },
  };

  try {
    const response = await fetch(finalUrl, fetchOptions);
    clearTimeout(timeoutId);
    return response;
  } catch (error) {
    clearTimeout(timeoutId);
    throw error;
  }
}

function getDoubanProxyConfig(): {
  proxyType:
    | 'direct'
    | 'cors-proxy-zwei'
    | 'cmliussss-cdn-tencent'
    | 'cmliussss-cdn-ali'
    | 'custom';
  proxyUrl: string;
} {
  const doubanProxyType =
    localStorage.getItem('doubanDataSource') ||
    (window as any).RUNTIME_CONFIG?.DOUBAN_PROXY_TYPE ||
    'direct';
  const doubanProxy =
    localStorage.getItem('doubanProxyUrl') ||
    (window as any).RUNTIME_CONFIG?.DOUBAN_PROXY ||
    '';
  return {
    proxyType: doubanProxyType,
    proxyUrl: doubanProxy,
  };
}

/**
 * 瀏覽器端豆瓣分類資料獲取函式
 */
export async function fetchDoubanCategories(
  params: DoubanCategoriesParams,
  proxyUrl: string,
  useTencentCDN = false,
  useAliCDN = false
): Promise<DoubanResult> {
  const { kind, category, type, pageLimit = 20, pageStart = 0 } = params;

  // 驗證引數
  if (!['tv', 'movie'].includes(kind)) {
    throw new Error('kind 引數必須是 tv 或 movie');
  }

  if (!category || !type) {
    throw new Error('category 和 type 引數不能為空');
  }

  if (pageLimit < 1 || pageLimit > 100) {
    throw new Error('pageLimit 必須在 1-100 之間');
  }

  if (pageStart < 0) {
    throw new Error('pageStart 不能小於 0');
  }

  const target = useTencentCDN
    ? `https://m.douban.cmliussss.net/rexxar/api/v2/subject/recent_hot/${kind}?start=${pageStart}&limit=${pageLimit}&category=${category}&type=${type}`
    : useAliCDN
    ? `https://m.douban.cmliussss.com/rexxar/api/v2/subject/recent_hot/${kind}?start=${pageStart}&limit=${pageLimit}&category=${category}&type=${type}`
    : `https://m.douban.com/rexxar/api/v2/subject/recent_hot/${kind}?start=${pageStart}&limit=${pageLimit}&category=${category}&type=${type}`;

  try {
    const response = await fetchWithTimeout(
      target,
      useTencentCDN || useAliCDN ? '' : proxyUrl
    );

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    const doubanData: DoubanCategoryApiResponse = await response.json();

    // 轉換資料格式
    const list: DoubanItem[] = doubanData.items.map((item) => ({
      id: item.id,
      title: item.title,
      poster: item.pic?.normal || item.pic?.large || '',
      rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
      year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
    }));

    return {
      code: 200,
      message: '獲取成功',
      list: list,
    };
  } catch (error) {
    // 觸發全域性錯誤提示
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('globalError', {
          detail: { message: '獲取豆瓣分類資料失敗' },
        })
      );
    }
    throw new Error(`獲取豆瓣分類資料失敗: ${(error as Error).message}`);
  }
}

// 豆瓣的分類參數使用上游原有名稱。
const doubanFilterValues = new Map([
  ['中國大陸', '中国大陆'],
  ['中國香港', '中国香港'],
  ['丹麥', '丹麦'],
  ['俄羅斯', '俄罗斯'],
  ['傳記', '传记'],
  ['優酷', '优酷'],
  ['兒童', '儿童'],
  ['冒險', '冒险'],
  ['冷門佳片', '冷门佳片'],
  ['劇情', '剧情'],
  ['動作', '动作'],
  ['動物', '动物'],
  ['動畫', '动画'],
  ['勵志', '励志'],
  ['古裝', '古装'],
  ['台灣', '中国台湾'],
  ['喜劇', '喜剧'],
  ['國外', '国外'],
  ['國漫', '国漫'],
  ['地區', '地区'],
  ['型別', '类型'],
  ['定格動畫', '定格动画'],
  ['平臺', '平台'],
  ['後宮', '后宫'],
  ['德國', '德国'],
  ['惡搞', '恶搞'],
  ['愛奇藝', '爱奇艺'],
  ['愛情', '爱情'],
  ['愛爾蘭', '爱尔兰'],
  ['懸疑', '悬疑'],
  ['戀愛', '恋爱'],
  ['戰爭', '战争'],
  ['歐美', '欧美'],
  ['武俠', '武侠'],
  ['歷史', '历史'],
  ['治癒', '治愈'],
  ['法國', '法国'],
  ['泰國', '泰国'],
  ['湖南衛視', '湖南卫视'],
  ['澳大利亞', '澳大利亚'],
  ['災難', '灾难'],
  ['熱門', '热门'],
  ['短劇', '短剧'],
  ['紀錄片', '纪录片'],
  ['綜合排序', '综合排序'],
  ['綜藝', '综艺'],
  ['美國', '美国'],
  ['美國動畫', '美国动画'],
  ['義大利', '意大利'],
  ['脫口秀', '脱口秀'],
  ['英國', '英国'],
  ['華語', '华语'],
  ['近期熱度', '近期热度'],
  ['運動', '运动'],
  ['電視劇', '电视剧'],
  ['韓國', '韩国'],
  ['音樂', '音乐'],
  ['騰訊影片', '腾讯视频'],
  ['驚悚', '惊悚'],
  ['高分優先', '高分优先'],
]);

function toDoubanFilter(value: string): string;
function toDoubanFilter(value: string | undefined): string | undefined;
function toDoubanFilter(value: string | undefined) {
  return value === undefined ? undefined : doubanFilterValues.get(value) ?? value;
}

/**
 * 統一的豆瓣分類資料獲取函式，根據代理設定選擇使用服務端 API 或用戶端代理獲取
 */
export async function getDoubanCategories(
  filters: DoubanCategoriesParams
): Promise<DoubanResult> {
  const params = {
    ...filters,
    category: toDoubanFilter(filters.category),
    type: toDoubanFilter(filters.type),
  };
  const { kind, category, type, pageLimit = 20, pageStart = 0 } = params;
  const { proxyType, proxyUrl } = getDoubanProxyConfig();
  switch (proxyType) {
    case 'cors-proxy-zwei':
      return fetchDoubanCategories(params, 'https://ciao-cors.is-an.org/');
    case 'cmliussss-cdn-tencent':
      return fetchDoubanCategories(params, '', true, false);
    case 'cmliussss-cdn-ali':
      return fetchDoubanCategories(params, '', false, true);

    case 'custom':
      return fetchDoubanCategories(params, proxyUrl);
    case 'direct':
    default:
      const response = await fetch(
        `/api/douban/categories?kind=${kind}&category=${category}&type=${type}&limit=${pageLimit}&start=${pageStart}`
      );

      return response.json();
  }
}

interface DoubanListParams {
  tag: string;
  type: string;
  pageLimit?: number;
  pageStart?: number;
}

export async function getDoubanList(
  params: DoubanListParams
): Promise<DoubanResult> {
  const { tag, type, pageLimit = 20, pageStart = 0 } = params;
  const { proxyType, proxyUrl } = getDoubanProxyConfig();
  switch (proxyType) {
    case 'cors-proxy-zwei':
      return fetchDoubanList(params, 'https://ciao-cors.is-an.org/');
    case 'cmliussss-cdn-tencent':
      return fetchDoubanList(params, '', true, false);
    case 'cmliussss-cdn-ali':
      return fetchDoubanList(params, '', false, true);

    case 'custom':
      return fetchDoubanList(params, proxyUrl);
    case 'direct':
    default:
      const response = await fetch(
        `/api/douban?tag=${tag}&type=${type}&pageSize=${pageLimit}&pageStart=${pageStart}`
      );

      return response.json();
  }
}

export async function fetchDoubanList(
  params: DoubanListParams,
  proxyUrl: string,
  useTencentCDN = false,
  useAliCDN = false
): Promise<DoubanResult> {
  const { tag, type, pageLimit = 20, pageStart = 0 } = params;

  // 驗證引數
  if (!tag || !type) {
    throw new Error('tag 和 type 引數不能為空');
  }

  if (!['tv', 'movie'].includes(type)) {
    throw new Error('type 引數必須是 tv 或 movie');
  }

  if (pageLimit < 1 || pageLimit > 100) {
    throw new Error('pageLimit 必須在 1-100 之間');
  }

  if (pageStart < 0) {
    throw new Error('pageStart 不能小於 0');
  }

  const target = useTencentCDN
    ? `https://movie.douban.cmliussss.net/j/search_subjects?type=${type}&tag=${tag}&sort=recommend&page_limit=${pageLimit}&page_start=${pageStart}`
    : useAliCDN
    ? `https://movie.douban.cmliussss.com/j/search_subjects?type=${type}&tag=${tag}&sort=recommend&page_limit=${pageLimit}&page_start=${pageStart}`
    : `https://movie.douban.com/j/search_subjects?type=${type}&tag=${tag}&sort=recommend&page_limit=${pageLimit}&page_start=${pageStart}`;

  try {
    const response = await fetchWithTimeout(
      target,
      useTencentCDN || useAliCDN ? '' : proxyUrl
    );

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    const doubanData: DoubanListApiResponse = await response.json();

    // 轉換資料格式
    const list: DoubanItem[] = doubanData.subjects.map((item) => ({
      id: item.id,
      title: item.title,
      poster: item.cover,
      rate: item.rate,
      year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
    }));

    return {
      code: 200,
      message: '獲取成功',
      list: list,
    };
  } catch (error) {
    // 觸發全域性錯誤提示
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('globalError', {
          detail: { message: '獲取豆瓣列表資料失敗' },
        })
      );
    }
    throw new Error(`獲取豆瓣分類資料失敗: ${(error as Error).message}`);
  }
}

interface DoubanRecommendsParams {
  kind: 'tv' | 'movie';
  pageLimit?: number;
  pageStart?: number;
  category?: string;
  format?: string;
  label?: string;
  region?: string;
  year?: string;
  platform?: string;
  sort?: string;
}

export async function getDoubanRecommends(
  filters: DoubanRecommendsParams
): Promise<DoubanResult> {
  const params = {
    ...filters,
    category: toDoubanFilter(filters.category),
    format: toDoubanFilter(filters.format),
    label: toDoubanFilter(filters.label),
    region: toDoubanFilter(filters.region),
    year: toDoubanFilter(filters.year),
    platform: toDoubanFilter(filters.platform),
  };
  const {
    kind,
    pageLimit = 20,
    pageStart = 0,
    category,
    format,
    label,
    region,
    year,
    platform,
    sort,
  } = params;
  const { proxyType, proxyUrl } = getDoubanProxyConfig();
  switch (proxyType) {
    case 'cors-proxy-zwei':
      return fetchDoubanRecommends(params, 'https://ciao-cors.is-an.org/');
    case 'cmliussss-cdn-tencent':
      return fetchDoubanRecommends(params, '', true, false);
    case 'cmliussss-cdn-ali':
      return fetchDoubanRecommends(params, '', false, true);

    case 'custom':
      return fetchDoubanRecommends(params, proxyUrl);
    case 'direct':
    default:
      const response = await fetch(
        `/api/douban/recommends?kind=${kind}&limit=${pageLimit}&start=${pageStart}&category=${category}&format=${format}&region=${region}&year=${year}&platform=${platform}&sort=${sort}&label=${label}`
      );

      return response.json();
  }
}

async function fetchDoubanRecommends(
  params: DoubanRecommendsParams,
  proxyUrl: string,
  useTencentCDN = false,
  useAliCDN = false
): Promise<DoubanResult> {
  const { kind, pageLimit = 20, pageStart = 0 } = params;
  let { category, format, region, year, platform, sort, label } = params;
  if (category === 'all') {
    category = '';
  }
  if (format === 'all') {
    format = '';
  }
  if (label === 'all') {
    label = '';
  }
  if (region === 'all') {
    region = '';
  }
  if (year === 'all') {
    year = '';
  }
  if (platform === 'all') {
    platform = '';
  }
  if (sort === 'T') {
    sort = '';
  }

  const selectedCategories = { 类型: category } as any;
  if (format) {
    selectedCategories['形式'] = format;
  }
  if (region) {
    selectedCategories['地区'] = region;
  }

  const tags = [] as Array<string>;
  if (category) {
    tags.push(category);
  }
  if (!category && format) {
    tags.push(format);
  }
  if (label) {
    tags.push(label);
  }
  if (region) {
    tags.push(region);
  }
  if (year) {
    tags.push(year);
  }
  if (platform) {
    tags.push(platform);
  }

  const baseUrl = useTencentCDN
    ? `https://m.douban.cmliussss.net/rexxar/api/v2/${kind}/recommend`
    : useAliCDN
    ? `https://m.douban.cmliussss.com/rexxar/api/v2/${kind}/recommend`
    : `https://m.douban.com/rexxar/api/v2/${kind}/recommend`;
  const reqParams = new URLSearchParams();
  reqParams.append('refresh', '0');
  reqParams.append('start', pageStart.toString());
  reqParams.append('count', pageLimit.toString());
  reqParams.append('selected_categories', JSON.stringify(selectedCategories));
  reqParams.append('uncollect', 'false');
  reqParams.append('score_range', '0,10');
  reqParams.append('tags', tags.join(','));
  if (sort) {
    reqParams.append('sort', sort);
  }
  const target = `${baseUrl}?${reqParams.toString()}`;
  console.log(target);
  try {
    const response = await fetchWithTimeout(
      target,
      useTencentCDN || useAliCDN ? '' : proxyUrl
    );

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    const doubanData: DoubanRecommendApiResponse = await response.json();
    const list: DoubanItem[] = doubanData.items
      .filter((item) => item.type == 'movie' || item.type == 'tv')
      .map((item) => ({
        id: item.id,
        title: item.title,
        poster: item.pic?.normal || item.pic?.large || '',
        rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
        year: item.year,
      }));

    return {
      code: 200,
      message: '獲取成功',
      list: list,
    };
  } catch (error) {
    throw new Error(`獲取豆瓣推薦資料失敗: ${(error as Error).message}`);
  }
}

/**
 * 豆瓣榜單型別（subject_collection 主題合集）
 */
export type DoubanCollectionId =
  | 'movie_top250' // 豆瓣電影 Top250
  | 'movie_weekly_best'; // 每週口碑榜

interface DoubanCollectionItem {
  id: string;
  title: string;
  card_subtitle: string;
  cover_url?: string;
  pic?: { large?: string; normal?: string };
  rating?: { value: number } | null;
  rank?: number;
}

interface DoubanCollectionResponse {
  total: number;
  subject_collection_items: DoubanCollectionItem[];
}

/**
 * 獲取豆瓣榜單資料（Top250 / 每週口碑榜）。
 *
 * 資料來源：rexxar `subject_collection/<id>/items`，條目帶 rank（排名）、
 * cover_url/pic（海報）、rating.value（評分）、card_subtitle（含年份）。
 * 走與推薦介面一致的代理設定。
 */
export async function getDoubanCollection(
  collectionId: DoubanCollectionId,
  pageStart = 0,
  pageLimit = 25
): Promise<DoubanResult> {
  const { proxyType, proxyUrl } = getDoubanProxyConfig();

  const useTencentCDN = proxyType === 'cmliussss-cdn-tencent';
  const useAliCDN = proxyType === 'cmliussss-cdn-ali';
  const baseUrl = useTencentCDN
    ? `https://m.douban.cmliussss.net/rexxar/api/v2/subject_collection/${collectionId}/items`
    : useAliCDN
    ? `https://m.douban.cmliussss.com/rexxar/api/v2/subject_collection/${collectionId}/items`
    : `https://m.douban.com/rexxar/api/v2/subject_collection/${collectionId}/items`;

  const proxy =
    proxyType === 'cors-proxy-zwei'
      ? 'https://ciao-cors.is-an.org/'
      : proxyType === 'custom'
      ? proxyUrl
      : '';

  try {
    const response = await fetchWithTimeout(
      `${baseUrl}?start=${pageStart}&count=${pageLimit}`,
      useTencentCDN || useAliCDN ? '' : proxy
    );
    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    const data = (await response.json()) as DoubanCollectionResponse;
    const list: DoubanItem[] = (data.subject_collection_items || []).map(
      (item) => ({
        id: item.id,
        title: item.title,
        poster: item.cover_url || item.pic?.large || item.pic?.normal || '',
        rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
        year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
      })
    );

    return { code: 200, message: '獲取成功', list };
  } catch (error) {
    throw new Error(`獲取豆瓣榜單失敗: ${(error as Error).message}`);
  }
}

/**
 * 獲取豆瓣條目簡介。
 * 根據代理設定選擇服務端介面或用戶端代理。
 */
async function requestDoubanIntro(id: string): Promise<string> {
  const { proxyType, proxyUrl } = getDoubanProxyConfig();
  const target = `https://m.douban.com/rexxar/api/v2/subject/${encodeURIComponent(
    id
  )}`;

  let response: Response;
  switch (proxyType) {
    case 'cmliussss-cdn-tencent':
      response = await fetchWithTimeout(
        `https://m.douban.cmliussss.net/rexxar/api/v2/subject/${encodeURIComponent(
          id
        )}`,
        ''
      );
      break;
    case 'cmliussss-cdn-ali':
      response = await fetchWithTimeout(
        `https://m.douban.cmliussss.com/rexxar/api/v2/subject/${encodeURIComponent(
          id
        )}`,
        ''
      );
      break;
    case 'cors-proxy-zwei':
      response = await fetchWithTimeout(target, 'https://ciao-cors.is-an.org/');
      break;
    case 'custom':
      response = await fetchWithTimeout(target, proxyUrl);
      break;
    case 'direct':
    default:
      response = await fetch(
        `/api/detail?provider=douban&id=${encodeURIComponent(id)}&fields=desc`
      );
      break;
  }

  if (!response.ok) {
    throw new Error(`獲取豆瓣簡介失敗: ${response.status}`);
  }

  // 直連模式返回 { desc }，代理模式返回豆瓣條目原始結構
  const data = (await response.json()) as {
    intro?: unknown;
    desc?: unknown;
  };
  if (typeof data.intro === 'string') {
    return data.intro;
  }
  return typeof data.desc === 'string' ? data.desc : '';
}

export const getDoubanIntro = memoizeAsync(
  (id: string) => id,
  requestDoubanIntro
);
