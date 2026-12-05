'use client';

import { memoizeAsync } from './async-cache';

export interface BangumiCalendarData {
  weekday: {
    en: string;
  };
  items: {
    id: number;
    name: string;
    name_cn: string;
    rating: {
      score: number;
    };
    air_date: string;
    images: {
      large: string;
      common: string;
      medium: string;
      small: string;
      grid: string;
    };
  }[];
}

/**
 * 校驗 /api/bangumi/calendar 返回的單條資料。
 * 上游（Bangumi 代理）返回結構不可信，髒資料會在渲染層觸發
 * `Cannot read properties of undefined` 之類的崩潰，因此在入口處過濾。
 */
function isBangumiCalendarEntry(value: unknown): value is BangumiCalendarData {
  if (!value || typeof value !== 'object') return false;
  const entry = value as { weekday?: unknown; items?: unknown };
  if (!entry.weekday || typeof entry.weekday !== 'object') return false;
  const weekday = entry.weekday as { en?: unknown };
  return typeof weekday.en === 'string' && Array.isArray(entry.items);
}

export async function GetBangumiCalendarData(): Promise<BangumiCalendarData[]> {
  try {
    const response = await fetch('/api/bangumi/calendar', {
      headers: {
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const data: unknown = await response.json();
    if (!Array.isArray(data)) return [];
    return data.filter(isBangumiCalendarEntry);
  } catch (error) {
    // 日曆屬於非關鍵資料，失敗時降級為空陣列，僅記錄日誌便於排查
    // eslint-disable-next-line no-console
    console.error('Bangumi 日曆請求失敗:', error);
    return [];
  }
}

async function requestSubjectIntro(id: string): Promise<string> {
  const response = await fetch(
    `/api/detail?provider=bangumi&id=${encodeURIComponent(id)}&fields=desc`,
    {
      headers: {
        Accept: 'application/json',
      },
    }
  );
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const data = (await response.json()) as { desc?: unknown };
  return typeof data.desc === 'string' ? data.desc : '';
}

/**
 * 獲取 Bangumi 條目簡介。
 * 透過服務端 /api/detail?provider=bangumi 獲取，複用站點設定的 Bangumi 代理。
 */
export const getBangumiSubjectIntro = memoizeAsync(
  (id: string) => id,
  requestSubjectIntro
);
