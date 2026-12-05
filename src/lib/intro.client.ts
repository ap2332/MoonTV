'use client';

import { memoizeAsync } from './async-cache';
import { getBangumiSubjectIntro } from './bangumi.client';
import { getDoubanIntro } from './douban.client';
import { getVideoDesc } from './video-detail.client';

export interface IntroTarget {
  /** Bangumi 條目 ID（每日播出） */
  bangumiId?: number;
  /** 豆瓣條目 ID */
  doubanId?: number;
  /** 播放源 key（播放紀錄 / 收藏 / 搜尋） */
  source?: string;
  /** 播放源條目 ID */
  id?: string;
  /** 播放源標題，用於按標題搜尋簡介 */
  title: string;
}

async function loadIntro(target: IntroTarget): Promise<string> {
  const { bangumiId, doubanId, source, id, title } = target;

  if (bangumiId) {
    return getBangumiSubjectIntro(String(bangumiId));
  }

  if (doubanId) {
    try {
      const intro = await getDoubanIntro(String(doubanId));
      if (intro) {
        return intro;
      }
    } catch (error) {
      // 沒有播放源可回退時把錯誤拋給呼叫方，避免把失敗快取成空簡介
      if (!source || !id) {
        throw error;
      }
    }
  }

  if (source && id) {
    return getVideoDesc(source, id, title);
  }

  return '';
}

function introKey(target: IntroTarget): string {
  if (target.bangumiId) return `bangumi:${target.bangumiId}`;
  if (target.doubanId) return `douban:${target.doubanId}`;
  return `vod:${target.source}:${target.id}`;
}

/**
 * 統一獲取卡片簡介。
 * - 每日播出 → Bangumi
 * - 有豆瓣 ID → 豆瓣（失敗或無簡介時回退播放源）
 * - 其他 → 播放源搜尋結果
 */
export const getIntro = memoizeAsync(introKey, loadIntro);
