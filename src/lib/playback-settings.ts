/**
 * 播放進度自動儲存間隔（秒）相關預設值與建議範圍。
 *
 * 原始實現按儲存型別硬編碼：Upstash 20 秒（按量計費，拉長間隔以降低寫入），
 * 其餘儲存 5 秒。此處統一提供預設值與取值範圍，供服務端設定建立、
 * layout 執行時注入、播放引擎兜底以及管理面板預設展示共用。
 */

/** 非 Upstash 儲存的預設儲存間隔（秒） */
export const PLAYBACK_SAVE_DEFAULT_SECONDS = 5;
/** Upstash 儲存的預設儲存間隔（秒） */
export const PLAYBACK_SAVE_UPSTASH_SECONDS = 20;

/** 建議範圍下限（秒） */
export const PLAYBACK_SAVE_RECOMMEND_MIN = 5;
/** 建議範圍上限（秒） */
export const PLAYBACK_SAVE_RECOMMEND_MAX = 60;

/** 服務端允許的最小值（秒） */
export const PLAYBACK_SAVE_ALLOWED_MIN = 1;
/** 服務端允許的最大值（秒） */
export const PLAYBACK_SAVE_ALLOWED_MAX = 3600;

/**
 * 根據儲存型別返回播放進度儲存間隔的預設值（秒）。
 * @param storageType 儲存型別，如 'upstash' / 'redis' / 'd1' / 'localstorage'
 */
export function getDefaultPlaybackSaveInterval(
  storageType?: string | null
): number {
  return storageType === 'upstash'
    ? PLAYBACK_SAVE_UPSTASH_SECONDS
    : PLAYBACK_SAVE_DEFAULT_SECONDS;
}
