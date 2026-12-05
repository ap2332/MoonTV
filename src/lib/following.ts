import { PlayRecord } from './types';

export interface UnwatchedEpisodesInput {
  totalEpisodes: number;
  watchedEpisodes: number;
}

export function computeUnwatchedEpisodes({
  totalEpisodes,
  watchedEpisodes,
}: UnwatchedEpisodesInput): number {
  const safeTotal = Number.isFinite(totalEpisodes)
    ? Math.max(0, Math.floor(totalEpisodes))
    : 0;
  const safeWatched = Number.isFinite(watchedEpisodes)
    ? Math.max(0, Math.floor(watchedEpisodes))
    : 0;

  if (safeTotal <= 0) {
    return 0;
  }

  return Math.max(0, safeTotal - Math.min(safeWatched, safeTotal));
}

/**
 * 構建“標題 → 最新播放紀錄”的索引。
 *
 * 播放紀錄在寫入時會刪除同名的舊記錄（同一部劇無論從哪個片源觀看，同一時刻
 * 僅保留最近寫入的一條），這裡再從全量記錄中挑選同一標題下 save_time 最新的一條。
 *
 * 追蹤頁用該索引按標題回填“當前播放集數/總集數”，避免因使用者換片源觀看導致
 * 追蹤 key(source+id) 與播放紀錄 key 對不上而取不到記錄；標題未命中時仍可回退
 * 到按 source+id 直查。
 */
export function buildPlayRecordTitleIndex(
  allPlayRecords: Record<string, PlayRecord>
): Map<string, PlayRecord> {
  const index = new Map<string, PlayRecord>();
  for (const record of Object.values(allPlayRecords)) {
    if (!record?.title) continue;
    const existing = index.get(record.title);
    if (!existing || (record.save_time ?? 0) >= (existing.save_time ?? 0)) {
      index.set(record.title, record);
    }
  }
  return index;
}
