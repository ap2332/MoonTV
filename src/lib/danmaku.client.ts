/* eslint-disable @typescript-eslint/no-explicit-any */

import { DanmakuItem, DanmakuResponse } from './types';

/**
 * 彈幕格式型別
 */
export type DanmakuFormat = 'json' | 'xml';

/**
 * 獲取彈幕 API 基礎 URL
 * 從環境變數或設定中獲取，預設為空（使用相對路徑）
 */
function getDanmakuApiBaseUrl(): string {
  if (typeof window === 'undefined') return '';

  const baseUrl =
    (window as any).RUNTIME_CONFIG?.DANMU_API_BASE_URL ||
    process.env.NEXT_PUBLIC_DANMU_API_BASE_URL ||
    '';

  return baseUrl;
}

/**
 * 獲取彈幕格式設定
 * 固定為 xml 格式（允許透過查詢引數臨時覆蓋）
 */
function getDanmakuFormat(format?: string): DanmakuFormat {
  // 查詢引數優先順序最高（允許臨時覆蓋）
  if (format === 'xml' || format === 'json') {
    return format;
  }

  // 預設固定為 xml
  return 'xml';
}

/**
 * 解析 JSON 格式的彈幕資料（實際 API 格式）
 */
function parseJsonDanmaku(json: DanmakuResponse): DanmakuItem[] {
  const danmakuList: DanmakuItem[] = [];

  // 處理實際格式：{ count, comments: [{ cid, p, m, t }] }
  if (json.comments && Array.isArray(json.comments)) {
    for (const comment of json.comments) {
      if (!comment.m) continue; // 沒有文字內容，跳過

      // 解析 p 欄位：格式為 "時間,型別,顏色,作者"
      // 例如："0.45,5,16777215,[bilibili1]"
      const pParts = comment.p ? comment.p.split(',') : [];

      // 優先使用 t 欄位作為時間，如果沒有則從 p 解析
      const time =
        comment.t !== undefined
          ? comment.t
          : pParts[0]
          ? parseFloat(pParts[0])
          : 0;
      const type = pParts[1] ? parseInt(pParts[1]) : 1; // 預設滾動彈幕
      const color = pParts[2] ? parseInt(pParts[2]) : 16777215; // 預設白色
      const size = 25; // 預設大小
      const pool = pParts.length > 4 ? parseInt(pParts[4]) : 0;

      danmakuList.push({
        time,
        type,
        color,
        text: comment.m,
        size,
        pool,
      });
    }
  }

  // 相容舊格式：{ data: [...] } 或 { comments: DanmakuItem[] }
  if (json.data && Array.isArray(json.data)) {
    danmakuList.push(...json.data);
  }

  return danmakuList;
}

/**
 * 解析 XML 格式的彈幕資料
 */
function parseXmlDanmaku(xmlText: string): DanmakuItem[] {
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlText, 'text/xml');
  const danmakuList: DanmakuItem[] = [];

  const danmakuElements = xmlDoc.getElementsByTagName('d');

  for (let i = 0; i < danmakuElements.length; i++) {
    const element = danmakuElements[i];
    const p = element.getAttribute('p') || '';
    const text = element.textContent || '';

    if (!p || !text) continue;

    const parts = p.split(',');
    if (parts.length < 4) continue;

    const time = parseFloat(parts[0]) || 0;
    const type = parseInt(parts[1]) || 1;
    const size = parseInt(parts[2]) || 25;
    const color = parseInt(parts[3]) || 16777215; // 預設白色
    const pool = parts.length > 4 ? parseInt(parts[4]) : 0;

    danmakuList.push({
      time,
      type,
      color,
      text,
      size,
      pool,
    });
  }

  return danmakuList;
}

/**
 * 透過評論 ID 獲取彈幕
 * @param commentId 評論 ID
 * @param format 彈幕格式（json 或 xml）
 */
export async function getDanmakuByCommentId(
  commentId: string,
  format?: string
): Promise<DanmakuItem[]> {
  if (!commentId) {
    throw new Error('評論 ID 不能為空');
  }

  const baseUrl = getDanmakuApiBaseUrl();
  const danmakuFormat = getDanmakuFormat(format);
  const url = `${baseUrl}/api/v2/comment/${commentId}?format=${danmakuFormat}`;

  try {
    const response = await fetch(url);

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    if (danmakuFormat === 'xml') {
      const xmlText = await response.text();
      return parseXmlDanmaku(xmlText);
    } else {
      const json: DanmakuResponse = await response.json();
      return parseJsonDanmaku(json);
    }
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('獲取彈幕失敗:', error);
    throw new Error(`獲取彈幕失敗: ${(error as Error).message}`);
  }
}

/**
 * 搜尋動畫介面響應
 */
interface AnimeSearchResult {
  code?: number;
  message?: string;
  data?: Array<{
    id: string;
    name: string;
    name_cn?: string;
    [key: string]: any;
  }>;
  list?: Array<{
    id: string;
    name: string;
    name_cn?: string;
    [key: string]: any;
  }>;
}

/**
 * 影集資訊介面響應（實際 API 格式）
 */
export interface EpisodeSearchResult {
  errorCode: number;
  success: boolean;
  errorMessage: string;
  animes: Array<{
    animeId: number;
    animeTitle: string;
    type: string;
    typeDescription: string;
    episodes: Array<{
      episodeId: number;
      episodeTitle: string;
    }>;
  }>;
}

/**
 * 動畫選項（用於使用者選擇）
 */
export interface AnimeOption {
  animeId: number;
  animeTitle: string;
  type: string;
  typeDescription: string;
  episodeCount: number;
  episodes: Array<{
    episodeId: number;
    episodeTitle: string;
  }>;
}

/**
 * 動畫詳情介面響應
 */
interface BangumiDetailResult {
  code?: number;
  message?: string;
  data?: {
    id: string;
    name: string;
    name_cn?: string;
    episodes?: Array<{
      id: string;
      name: string;
      episode: number;
      comment_id?: string;
      [key: string]: any;
    }>;
    [key: string]: any;
  };
}

/**
 * 根據關鍵字搜尋動畫
 * @param keyword 搜尋關鍵字（通常是影片標題）
 */
export async function searchAnime(
  keyword: string
): Promise<AnimeSearchResult['data']> {
  if (!keyword) {
    throw new Error('搜尋關鍵字不能為空');
  }

  const baseUrl = getDanmakuApiBaseUrl();
  const url = `${baseUrl}/api/v2/search/anime?keyword=${encodeURIComponent(
    keyword
  )}`;

  try {
    const response = await fetch(url);

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    const json: AnimeSearchResult = await response.json();
    return json.data || json.list || [];
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('搜尋動畫失敗:', error);
    throw new Error(`搜尋動畫失敗: ${(error as Error).message}`);
  }
}

/**
 * 根據關鍵詞搜尋所有匹配的影集資訊
 * @param animeTitle 動畫標題（搜尋關鍵字）
 */

export async function matchAnime(fileName: string, signal?: AbortSignal) {
  if (!fileName) {
    throw new Error('fileName 不能為空');
  }

  const baseUrl = getDanmakuApiBaseUrl();

  try {
    const response = await fetch(`${baseUrl}/api/v2/match`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fileName }),
      signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status = ${response.status}`);
    }

    const json = await response.json();

    // 直接返回 matches
    return json.matches || [];
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('matchAnime 失敗:', err);
    throw err;
  }
}

/**
 * 根據關鍵詞搜尋所有匹配的影集資訊
 * @param animeTitle 動畫標題（搜尋關鍵字）
 */
export async function searchEpisodes(
  animeTitle: string
): Promise<AnimeOption[]> {
  if (!animeTitle) {
    throw new Error('搜尋關鍵字不能為空');
  }

  const baseUrl = getDanmakuApiBaseUrl();
  const url = `${baseUrl}/api/v2/search/episodes?anime=${encodeURIComponent(
    animeTitle
  )}`;

  try {
    const response = await fetch(url);

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    const json: EpisodeSearchResult = await response.json();

    if (!json.success || json.errorCode !== 0) {
      throw new Error(json.errorMessage || '搜尋失敗');
    }

    // 轉換為選項格式
    return (json.animes || []).map((anime) => ({
      animeId: anime.animeId,
      animeTitle: anime.animeTitle,
      type: anime.type,
      typeDescription: anime.typeDescription,
      episodeCount: anime.episodes?.length || 0,
      episodes: anime.episodes || [],
    }));
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('搜尋影集失敗:', error);
    throw new Error(`搜尋影集失敗: ${(error as Error).message}`);
  }
}

/**
 * 獲取指定動畫的詳細資訊
 * @param animeId 動畫 ID
 */
export async function getBangumiDetail(
  animeId: string
): Promise<BangumiDetailResult['data'] | undefined> {
  if (!animeId) {
    throw new Error('動畫 ID 不能為空');
  }

  const baseUrl = getDanmakuApiBaseUrl();
  const url = `${baseUrl}/api/v2/bangumi/${animeId}`;

  try {
    const response = await fetch(url);

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    const json: BangumiDetailResult = await response.json();
    return json.data;
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('獲取動畫詳情失敗:', error);
    throw new Error(`獲取動畫詳情失敗: ${(error as Error).message}`);
  }
}

/**
 * 根據影片資訊獲取彈幕
 * @param videoInfo 影片資訊
 * @param format 彈幕格式（json 或 xml）
 */
export interface VideoInfo {
  title: string;
  year?: string;
  episode?: number; // 集數（從1開始）
  type?: 'tv' | 'movie'; // 型別：電視劇或電影
}

/**
 * 解析中文數字（支援 一 ~ 九十九 與「兩」），無法解析時返回 null。
 *
 * 彈幕源返回的標題普遍寫作「好兆頭第二季」「雙城之戰：第二季」這類**中文數字**
 * 季數，上一版只認 `\d+`，導致「第二季」被判成第 1 季，自動匹配請求就變成
 * `好兆頭第二季 S1E1 @平臺`，永遠只能拿到第一季第一集的彈幕。
 */
function parseChineseNumber(text: string): number | null {
  if (!text) return null;
  if (/^\d+$/.test(text)) return parseInt(text, 10);

  const digits: Record<string, number> = {
    零: 0,
    一: 1,
    二: 2,
    兩: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };

  const tenIndex = text.indexOf('十');
  if (tenIndex === -1) {
    // 純個位序列（相容「二二」這類寫法，通常只有一位）
    let value = 0;
    for (const ch of text) {
      const digit = digits[ch];
      if (digit === undefined) return null;
      value = value * 10 + digit;
    }
    return value;
  }

  // 十 / 十X / X十 / X十Y
  const head = text.slice(0, tenIndex);
  const tail = text.slice(tenIndex + 1);
  const tens = head ? digits[head] : 1;
  if (tens === undefined) return null;

  let ones = 0;
  if (tail) {
    if (tail.length !== 1 || digits[tail] === undefined) return null;
    ones = digits[tail];
  }
  return tens * 10 + ones;
}

/**
 * 從標題中提取季數（Season）
 *
 * 支援「第二季 / 第2季 / 第 2 期」「Season 2 / S02 / S2」「2nd Season」等寫法，
 * 沒有季數資訊時才回退到第 1 季。
 *
 * @param title 動畫標題
 * @returns 季數（從 1 開始），如果無法提取則返回 1
 */
export function extractSeasonFromTitle(title: string): number {
  if (!title) return 1;

  const text = title.toLowerCase();

  // 1. 中文「第X季 / 第X期 / 第X部」，X 同時支援阿拉伯數字與中文數字
  const cnSeason = text.match(
    /第\s*([0-9]+|[零一二兩两三四五六七八九十]+)\s*[季期部]/
  );
  const cnNumber = cnSeason ? parseChineseNumber(cnSeason[1]) : null;
  if (cnNumber !== null && cnNumber >= 1 && cnNumber <= 99) {
    return cnNumber;
  }

  // 2. 英文序數：2nd Season / 3rd season
  const ordinalMatch = text.match(/(\d{1,2})\s*(?:st|nd|rd|th)\s*season/);
  if (ordinalMatch && ordinalMatch[1]) {
    return Number(ordinalMatch[1]);
  }

  // 3. Season 1、Season01（season 前不能緊跟字母，避免誤傷單詞）
  const seasonMatch = text.match(/(?:^|[^a-z])season\s*(\d{1,2})/);
  if (seasonMatch && seasonMatch[1]) {
    return Number(seasonMatch[1]);
  }

  // 4. S01、S1、S 2（要求前面不是字母、後面不接數字/字母）
  const shortMatch = text.match(/(?:^|[^a-z])s\s*(\d{1,2})(?![0-9a-z])/);
  if (shortMatch && shortMatch[1]) {
    return Number(shortMatch[1]);
  }

  // 預設季別
  return 1;
}

/**
 * 從集數標題中提取集數
 * @param episodeTitle 集數標題
 * @returns 集數（從1開始），如果無法提取則返回 null
 */
export function extractEpisodeNumber(episodeTitle: string): number | null {
  if (!episodeTitle) return null;

  // 1. "第X集" 或 "第X話"
  let match = episodeTitle.match(/第(\d+)[集話话]/);
  if (match) {
    return parseInt(match[1]);
  }

  // 2. 匹配所有數字，優先選擇較大的數字（通常是集數）
  // 支援格式如: "[youku] 166", "166", "EP166", "第166話" 等
  const allNumbers = episodeTitle.match(/\d+/g);
  if (allNumbers && allNumbers.length > 0) {
    // 如果有多個數字，選擇最大的（通常是集數）
    const numbers = allNumbers
      .map((n) => parseInt(n))
      .filter((n) => n >= 1 && n <= 10000);
    if (numbers.length > 0) {
      // 優先選擇較大的數字（通常是集數），但也要考慮合理性
      const maxNum = Math.max(...numbers);
      // 如果最大數字在合理範圍內，使用它
      if (maxNum >= 1 && maxNum <= 10000) {
        return maxNum;
      }
    }
  }

  // 3. 舊的正則匹配（作為備選）
  match = episodeTitle.match(/(?:^|[^0-9])(\d+)(?:[集話话]|$)/);
  if (match) {
    const num = parseInt(match[1]);
    // 如果數字在合理範圍內（1-10000），認為是集數
    if (num >= 1 && num <= 10000) {
      return num;
    }
  }

  return null;
}

/**
 * 根據選中的動畫和集數獲取彈幕 URL 地址
 * @param selectedAnime 選中的動畫選項
 * @param episodeNumber 集數（從1開始，基於彈幕選擇器中選擇的集數）
 * @param format 彈幕格式（json 或 xml）
 */
export async function getDanmakuBySelectedAnime(
  selectedAnime: AnimeOption,
  episodeNumber: number,
  format?: string
): Promise<string> {
  if (!selectedAnime) {
    throw new Error('未選擇動畫');
  }

  const danmakuFormat = getDanmakuFormat(format);

  // 直接使用集數索引（episodeNumber 是從彈幕選擇器中選擇的，已經是正確的索引）
  if (episodeNumber < 1 || episodeNumber > selectedAnime.episodes.length) {
    throw new Error(
      `集數 ${episodeNumber} 超出範圍（共 ${selectedAnime.episodes.length} 集）`
    );
  }

  const targetEpisode = selectedAnime.episodes[episodeNumber - 1];

  if (!targetEpisode) {
    throw new Error(`未找到第 ${episodeNumber} 集的彈幕`);
  }

  const baseUrl = getDanmakuApiBaseUrl();
  const url = `${baseUrl}/api/v2/comment/${targetEpisode.episodeId.toString()}?format=${danmakuFormat}`;
  return url;
}
