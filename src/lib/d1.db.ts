/* eslint-disable no-console, @typescript-eslint/no-explicit-any, @typescript-eslint/no-non-null-assertion */

import { AdminConfig } from './admin.types';
import {
  Favorite,
  Following,
  IStorage,
  PlayRecord,
  SkipConfig,
  TodayUpdatedRecord,
} from './types';

// 搜尋紀錄最大條數
const SEARCH_HISTORY_LIMIT = 20;

// D1 資料庫型別定義
interface D1Database {
  prepare(query: string): D1PreparedStatement;
  exec(query: string): Promise<D1Result>;
  // 批次執行多條語句（一次 API 請求內完成，用於規避單次 Worker invocation 的 subrequest 限制）
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
}

interface D1PreparedStatement {
  bind(...params: any[]): D1PreparedStatement;
  first<T = any>(): Promise<T | null>;
  all<T = any>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

interface D1Result<T = any> {
  success: boolean;
  results?: T[];
  meta?: any;
}

// 獲取 D1 資料庫繫結
function getD1Database(): D1Database {
  // 在 Cloudflare Pages 環境中，D1 資料庫透過環境變數繫結
  if (typeof process !== 'undefined' && process.env) {
    return (process.env as any).DB as D1Database;
  }

  // 在瀏覽器環境中，D1 不可用
  throw new Error(
    'D1 database is only available in Cloudflare Pages environment'
  );
}

export class D1Storage implements IStorage {
  private db: D1Database;

  constructor() {
    this.db = getD1Database();
  }

  // ---------- 使用者相關 ----------
  private async getUserId(username: string): Promise<number | null> {
    const result = await this.db
      .prepare('SELECT id FROM users WHERE username = ?')
      .bind(username)
      .first();

    return result ? (result.id as number) : null;
  }

  // 如果使用者不存在則自動建立（角色預設為 user）
  private async ensureUser(username: string): Promise<number> {
    let userId = await this.getUserId(username);
    if (userId) return userId;

    await this.db
      .prepare('INSERT INTO users (username, password, role) VALUES (?, ?, ?)')
      .bind(username, '', 'user')
      .run();

    userId = await this.getUserId(username);
    if (!userId) throw new Error('Failed to create user');
    return userId;
  }

  async registerUser(userName: string, password: string): Promise<void> {
    await this.db
      .prepare('INSERT INTO users (username, password) VALUES (?, ?)')
      .bind(userName, password)
      .run();
  }

  async verifyUser(userName: string, password: string): Promise<boolean> {
    const result = await this.db
      .prepare('SELECT id FROM users WHERE username = ? AND password = ?')
      .bind(userName, password)
      .first();

    return !!result;
  }

  async checkUserExist(userName: string): Promise<boolean> {
    const result = await this.db
      .prepare('SELECT id FROM users WHERE username = ?')
      .bind(userName)
      .first();

    return !!result;
  }

  async changePassword(userName: string, newPassword: string): Promise<void> {
    const userId = await this.getUserId(userName);
    if (!userId) throw new Error('User not found');

    await this.db
      .prepare('UPDATE users SET password = ? WHERE id = ?')
      .bind(newPassword, userId)
      .run();
  }

  async deleteUser(userName: string): Promise<void> {
    const userId = await this.getUserId(userName);
    if (!userId) return;

    // 刪除使用者的所有資料
    await this.db
      .prepare('DELETE FROM play_records WHERE user_id = ?')
      .bind(userId)
      .run();

    await this.db
      .prepare('DELETE FROM favorites WHERE user_id = ?')
      .bind(userId)
      .run();

    await this.db
      .prepare('DELETE FROM followings WHERE user_id = ?')
      .bind(userId)
      .run();

    await this.db
      .prepare('DELETE FROM search_history WHERE user_id = ?')
      .bind(userId)
      .run();

    await this.db
      .prepare('DELETE FROM skip_configs WHERE user_id = ?')
      .bind(userId)
      .run();

    await this.db
      .prepare('DELETE FROM today_updated WHERE user_id = ?')
      .bind(userId)
      .run();

    await this.db.prepare('DELETE FROM users WHERE id = ?').bind(userId).run();
  }

  // ---------- 播放紀錄 ----------
  async getPlayRecord(
    userName: string,
    key: string
  ): Promise<PlayRecord | null> {
    const [source, videoId] = key.split('+');
    if (!source || !videoId) {
      return null;
    }
    const userId = await this.getUserId(userName);
    if (!userId) return null;

    const result = await this.db
      .prepare(
        `
        SELECT * FROM play_records 
        WHERE user_id = ? AND source = ? AND video_id = ?
      `
      )
      .bind(userId, source, videoId)
      .first();

    if (!result) return null;

    return {
      title: result.title as string,
      source_name: result.source_name as string,
      year: result.year as string,
      cover: result.cover as string,
      index: result.episode_index as number,
      total_episodes: result.total_episodes as number,
      play_time: result.play_time as number,
      total_time: result.total_time as number,
      save_time: result.save_time as number,
      search_title: result.search_title as string,
    };
  }

  async setPlayRecord(
    userName: string,
    key: string,
    record: PlayRecord
  ): Promise<void> {
    const [source, videoId] = key.split('+');
    if (!source || !videoId) {
      throw new Error('Invalid key format for play record');
    }
    const userId = await this.ensureUser(userName);

    // 刪除同名的舊記錄
    if (record.title) {
      await this.db
        .prepare(
          `
          DELETE FROM play_records 
          WHERE user_id = ? AND title = ? AND NOT (source = ? AND video_id = ?)
        `
        )
        .bind(userId, record.title, source, videoId)
        .run();
    }

    await this.db
      .prepare(
        `
        INSERT INTO play_records 
        (user_id, source, video_id, title, source_name, year, cover, episode_index, 
         total_episodes, play_time, total_time, save_time, search_title)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, source, video_id) 
        DO UPDATE SET
          title = excluded.title,
          source_name = excluded.source_name,
          year = excluded.year,
          cover = excluded.cover,
          episode_index = excluded.episode_index,
          total_episodes = excluded.total_episodes,
          play_time = excluded.play_time,
          total_time = excluded.total_time,
          save_time = excluded.save_time,
          search_title = excluded.search_title,
          updated_at = CURRENT_TIMESTAMP
      `
      )
      .bind(
        userId,
        source,
        videoId,
        record.title || '',
        record.source_name || '',
        record.year || '',
        record.cover || '',
        record.index ?? 0,
        record.total_episodes ?? 0,
        record.play_time ?? 0,
        record.total_time ?? 0,
        record.save_time ?? Date.now(),
        record.search_title || ''
      )
      .run();
  }

  async getAllPlayRecords(
    userName: string
  ): Promise<Record<string, PlayRecord>> {
    const userId = await this.getUserId(userName);
    if (!userId) return {};

    const results = await this.db
      .prepare('SELECT * FROM play_records WHERE user_id = ?')
      .bind(userId)
      .all();

    const records: Record<string, PlayRecord> = {};
    for (const result of results.results || []) {
      const key = `${result.source}+${result.video_id}`;
      records[key] = {
        title: result.title as string,
        source_name: result.source_name as string,
        year: result.year as string,
        cover: result.cover as string,
        index: result.episode_index as number,
        total_episodes: result.total_episodes as number,
        play_time: result.play_time as number,
        total_time: result.total_time as number,
        save_time: result.save_time as number,
        search_title: result.search_title as string,
      };
    }

    return records;
  }

  async deletePlayRecord(userName: string, key: string): Promise<void> {
    const [source, videoId] = key.split('+');
    if (!source || !videoId) {
      return;
    }
    const userId = await this.getUserId(userName);
    if (!userId) return;

    await this.db
      .prepare(
        'DELETE FROM play_records WHERE user_id = ? AND source = ? AND video_id = ?'
      )
      .bind(userId, source, videoId)
      .run();
  }

  // ---------- 收藏 ----------
  async getFavorite(userName: string, key: string): Promise<Favorite | null> {
    const [source, videoId] = key.split('+');
    if (!source || !videoId) {
      return null;
    }
    const userId = await this.getUserId(userName);
    if (!userId) return null;

    const result = await this.db
      .prepare(
        'SELECT * FROM favorites WHERE user_id = ? AND source = ? AND video_id = ?'
      )
      .bind(userId, source, videoId)
      .first();

    if (!result) return null;

    return {
      title: result.title as string,
      source_name: result.source_name as string,
      year: result.year as string,
      cover: result.cover as string,
      total_episodes: result.total_episodes as number,
      save_time: result.save_time as number,
      search_title: result.search_title as string,
    };
  }

  async setFavorite(
    userName: string,
    key: string,
    favorite: Favorite
  ): Promise<void> {
    const [source, videoId] = key.split('+');
    if (!source || !videoId) {
      throw new Error('Invalid key format for favorite');
    }
    const userId = await this.ensureUser(userName);

    await this.db
      .prepare(
        `
        INSERT INTO favorites 
        (user_id, source, video_id, title, source_name, year, cover, total_episodes, save_time, search_title)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, source, video_id) 
        DO UPDATE SET
          title = excluded.title,
          source_name = excluded.source_name,
          year = excluded.year,
          cover = excluded.cover,
          total_episodes = excluded.total_episodes,
          save_time = excluded.save_time,
          search_title = excluded.search_title
      `
      )
      .bind(
        userId,
        source,
        videoId,
        favorite.title || '',
        favorite.source_name || '',
        favorite.year || '',
        favorite.cover || '',
        favorite.total_episodes ?? 0,
        favorite.save_time ?? Date.now(),
        favorite.search_title || ''
      )
      .run();
  }

  async getAllFavorites(userName: string): Promise<Record<string, Favorite>> {
    const userId = await this.getUserId(userName);
    if (!userId) return {};

    const results = await this.db
      .prepare('SELECT * FROM favorites WHERE user_id = ?')
      .bind(userId)
      .all();

    const favorites: Record<string, Favorite> = {};
    for (const result of results.results || []) {
      const key = `${result.source}+${result.video_id}`;
      favorites[key] = {
        title: result.title as string,
        source_name: result.source_name as string,
        year: result.year as string,
        cover: result.cover as string,
        total_episodes: result.total_episodes as number,
        save_time: result.save_time as number,
        search_title: result.search_title as string,
      };
    }

    return favorites;
  }

  async deleteFavorite(userName: string, key: string): Promise<void> {
    const [source, videoId] = key.split('+');
    if (!source || !videoId) {
      return;
    }
    const userId = await this.getUserId(userName);
    if (!userId) return;

    await this.db
      .prepare(
        'DELETE FROM favorites WHERE user_id = ? AND source = ? AND video_id = ?'
      )
      .bind(userId, source, videoId)
      .run();
  }

  // ---------- 追蹤 ----------
  async getFollowing(userName: string, key: string): Promise<Following | null> {
    const [source, videoId] = key.split('+');
    if (!source || !videoId) {
      return null;
    }
    const userId = await this.getUserId(userName);
    if (!userId) return null;

    const result = await this.db
      .prepare(
        'SELECT * FROM followings WHERE user_id = ? AND source = ? AND video_id = ?'
      )
      .bind(userId, source, videoId)
      .first();

    if (!result) return null;

    return {
      title: result.title as string,
      source_name: result.source_name as string,
      year: result.year as string,
      cover: result.cover as string,
      total_episodes: result.total_episodes as number,
      watched_episodes: result.watched_episodes as number,
      save_time: result.save_time as number,
      search_title: result.search_title as string,
    };
  }

  async setFollowing(
    userName: string,
    key: string,
    following: Following
  ): Promise<void> {
    const [source, videoId] = key.split('+');
    if (!source || !videoId) {
      throw new Error('Invalid key format for following');
    }
    const userId = await this.ensureUser(userName);

    await this.db
      .prepare(
        `
        INSERT INTO followings
        (user_id, source, video_id, title, source_name, year, cover, total_episodes, watched_episodes, save_time, search_title)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, source, video_id)
        DO UPDATE SET
          title = excluded.title,
          source_name = excluded.source_name,
          year = excluded.year,
          cover = excluded.cover,
          total_episodes = excluded.total_episodes,
          watched_episodes = excluded.watched_episodes,
          save_time = excluded.save_time,
          search_title = excluded.search_title,
          updated_at = CURRENT_TIMESTAMP
      `
      )
      .bind(
        userId,
        source,
        videoId,
        following.title || '',
        following.source_name || '',
        following.year || '',
        following.cover || '',
        following.total_episodes ?? 0,
        following.watched_episodes ?? 0,
        following.save_time ?? Date.now(),
        following.search_title || ''
      )
      .run();
  }

  async getAllFollowings(
    userName: string
  ): Promise<Record<string, Following>> {
    const userId = await this.getUserId(userName);
    if (!userId) return {};

    const results = await this.db
      .prepare('SELECT * FROM followings WHERE user_id = ?')
      .bind(userId)
      .all();

    const followings: Record<string, Following> = {};
    for (const result of results.results || []) {
      const key = `${result.source}+${result.video_id}`;
      followings[key] = {
        title: result.title as string,
        source_name: result.source_name as string,
        year: result.year as string,
        cover: result.cover as string,
        total_episodes: result.total_episodes as number,
        watched_episodes: result.watched_episodes as number,
        save_time: result.save_time as number,
        search_title: result.search_title as string,
      };
    }

    return followings;
  }

  async deleteFollowing(userName: string, key: string): Promise<void> {
    const [source, videoId] = key.split('+');
    if (!source || !videoId) {
      return;
    }
    const userId = await this.getUserId(userName);
    if (!userId) return;

    await this.db
      .prepare(
        'DELETE FROM followings WHERE user_id = ? AND source = ? AND video_id = ?'
      )
      .bind(userId, source, videoId)
      .run();
  }

  // ---------- 搜尋紀錄 ----------
  async getSearchHistory(userName: string): Promise<string[]> {
    const userId = await this.getUserId(userName);
    if (!userId) return [];

    const results = await this.db
      .prepare(
        `
        SELECT keyword FROM search_history 
        WHERE user_id = ? 
        ORDER BY created_at DESC 
        LIMIT ?
      `
      )
      .bind(userId, SEARCH_HISTORY_LIMIT)
      .all();

    return (results.results || []).map(
      (result: any) => result.keyword as string
    );
  }

  async addSearchHistory(userName: string, keyword: string): Promise<void> {
    const userId = await this.ensureUser(userName);

    // 先刪除已存在的相同關鍵詞
    await this.db
      .prepare('DELETE FROM search_history WHERE user_id = ? AND keyword = ?')
      .bind(userId, keyword)
      .run();

    // 插入新關鍵詞
    await this.db
      .prepare('INSERT INTO search_history (user_id, keyword) VALUES (?, ?)')
      .bind(userId, keyword)
      .run();

    // 保持搜尋紀錄不超過限制
    await this.db
      .prepare(
        `
        DELETE FROM search_history 
        WHERE user_id = ? AND id NOT IN (
          SELECT id FROM search_history 
          WHERE user_id = ? 
          ORDER BY created_at DESC 
          LIMIT ?
        )
      `
      )
      .bind(userId, userId, SEARCH_HISTORY_LIMIT)
      .run();
  }

  async deleteSearchHistory(userName: string, keyword?: string): Promise<void> {
    const userId = await this.getUserId(userName);
    if (!userId) return;

    if (keyword) {
      await this.db
        .prepare('DELETE FROM search_history WHERE user_id = ? AND keyword = ?')
        .bind(userId, keyword)
        .run();
    } else {
      await this.db
        .prepare('DELETE FROM search_history WHERE user_id = ?')
        .bind(userId)
        .run();
    }
  }

  // ---------- 獲取全部使用者 ----------
  async getAllUsers(): Promise<string[]> {
    const results = await this.db.prepare('SELECT username FROM users').all();

    return (results.results || []).map(
      (result: any) => result.username as string
    );
  }

  // ---------- 管理員設定 ----------
  async getAdminConfig(): Promise<AdminConfig | null> {
    try {
      const result = await this.db
        .prepare('SELECT config FROM admin_config WHERE id = 1')
        .first<{ config: string }>();

      if (!result) return null;

      return JSON.parse(result.config) as AdminConfig;
    } catch (err) {
      console.error('Failed to get admin config:', err);
      throw err;
    }
  }

  async setAdminConfig(config: AdminConfig): Promise<void> {
    try {
      await this.db
        .prepare(
          'INSERT OR REPLACE INTO admin_config (id, config) VALUES (1, ?)'
        )
        .bind(JSON.stringify(config))
        .run();
    } catch (err) {
      console.error('Failed to set admin config:', err);
      throw err;
    }
  }

  // ---------- 跳過片頭片尾設定 ----------
  async getSkipConfig(
    userName: string,
    source: string,
    id: string
  ): Promise<SkipConfig | null> {
    const userId = await this.getUserId(userName);
    if (!userId) return null;

    const result = await this.db
      .prepare(
        'SELECT * FROM skip_configs WHERE user_id = ? AND source = ? AND video_id = ?'
      )
      .bind(userId, source, id)
      .first();

    if (!result) return null;

    return {
      enable: Boolean(result.enable),
      intro_time: result.intro_time as number,
      outro_time: result.outro_time as number,
    };
  }

  async setSkipConfig(
    userName: string,
    source: string,
    id: string,
    config: SkipConfig
  ): Promise<void> {
    const userId = await this.ensureUser(userName);

    await this.db
      .prepare(
        `
        INSERT INTO skip_configs (user_id, source, video_id, enable, intro_time, outro_time)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, source, video_id)
        DO UPDATE SET
          enable = excluded.enable,
          intro_time = excluded.intro_time,
          outro_time = excluded.outro_time,
          updated_at = CURRENT_TIMESTAMP
      `
      )
      .bind(
        userId,
        source,
        id,
        config.enable ? 1 : 0,
        config.intro_time ?? 0,
        config.outro_time ?? 0
      )
      .run();
  }

  async deleteSkipConfig(
    userName: string,
    source: string,
    id: string
  ): Promise<void> {
    const userId = await this.getUserId(userName);
    if (!userId) return;

    await this.db
      .prepare(
        'DELETE FROM skip_configs WHERE user_id = ? AND source = ? AND video_id = ?'
      )
      .bind(userId, source, id)
      .run();
  }

  async getAllSkipConfigs(
    userName: string
  ): Promise<{ [key: string]: SkipConfig }> {
    const userId = await this.getUserId(userName);
    if (!userId) return {};

    const results = await this.db
      .prepare('SELECT * FROM skip_configs WHERE user_id = ?')
      .bind(userId)
      .all();

    const configs: { [key: string]: SkipConfig } = {};
    for (const result of results.results || []) {
      const key = `${result.source}+${result.video_id}`;
      configs[key] = {
        enable: Boolean(result.enable),
        intro_time: result.intro_time as number,
        outro_time: result.outro_time as number,
      };
    }

    return configs;
  }

  // ---------- “今日更新” ----------
  // 說明：D1 使用 today_updated 表，每個使用者一行，整份記錄以 JSON 文字儲存，
  // 與 redis/upstash 的“固定 key 存 JSON”語義保持一致。
  async getTodayUpdated(
    userName: string
  ): Promise<TodayUpdatedRecord | null> {
    const userId = await this.getUserId(userName);
    if (!userId) return null;

    const result = await this.db
      .prepare('SELECT data FROM today_updated WHERE user_id = ?')
      .bind(userId)
      .first();

    if (!result || !result.data) return null;

    try {
      return JSON.parse(result.data as string) as TodayUpdatedRecord;
    } catch (error) {
      console.error('解析“今日更新”記錄失敗:', error);
      return null;
    }
  }

  async setTodayUpdated(
    userName: string,
    record: TodayUpdatedRecord
  ): Promise<void> {
    const userId = await this.ensureUser(userName);

    await this.db
      .prepare(
        `
        INSERT INTO today_updated (user_id, date, data, updated_at)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id)
        DO UPDATE SET
          date = excluded.date,
          data = excluded.data,
          updated_at = CURRENT_TIMESTAMP
      `
      )
      .bind(userId, record.date, JSON.stringify(record))
      .run();
  }

  // 清除所有資料
  async clearAllData(): Promise<void> {
    // 刪除所有表的資料
    await this.db.prepare('DELETE FROM play_records').run();
    await this.db.prepare('DELETE FROM favorites').run();
    await this.db.prepare('DELETE FROM followings').run();
    await this.db.prepare('DELETE FROM search_history').run();
    await this.db.prepare('DELETE FROM skip_configs').run();
    await this.db.prepare('DELETE FROM today_updated').run();
    await this.db.prepare('DELETE FROM users').run();
    await this.db.prepare('DELETE FROM admin_config').run();
  }

  // ============================================================
  // 批次匯入（資料遷移專用）
  // 說明：Cloudflare 對單個 Worker invocation 的 subrequest（D1 API 請求）數量
  // 有限制。逐條寫入在匯入大量資料時會觸發
  // “Too many API requests by single Worker invocation”錯誤。
  // 這裡藉助 D1 的 batch() 將多條寫語句打包成一次 API 請求，從而大幅減少
  // subrequest 數量，規避該限制。
  // ============================================================

  // 將一批已構建好的語句按 D1 batch 上限（100 條/次）分批執行。
  // onProgress 每完成一批迴調一次（done 為已執行的語句條數，total 為語句總數），
  // 用於讓上層按批次推送進度，避免進度條長時間停滯。
  private async runBatch(
    statements: D1PreparedStatement[],
    onProgress?: (done: number, total: number) => void
  ): Promise<void> {
    const BATCH_LIMIT = 100;
    let done = 0;
    for (let i = 0; i < statements.length; i += BATCH_LIMIT) {
      const chunk = statements.slice(i, i + BATCH_LIMIT);
      await this.db.batch(chunk);
      done += chunk.length;
      if (onProgress) onProgress(done, statements.length);
    }
  }

  // 批次匯入播放紀錄（entries: [key, record][]，key 形如 "source+videoId"）
  async batchImportPlayRecords(
    username: string,
    entries: Array<[string, PlayRecord]>,
    onProgress?: (done: number, total: number) => void
  ): Promise<void> {
    const userId = await this.ensureUser(username);
    const statements: D1PreparedStatement[] = [];
    for (const [key, record] of entries) {
      const [source, videoId] = key.split('+');
      if (!source || !videoId) continue;
      statements.push(
        this.db
          .prepare(
            `
            INSERT INTO play_records
            (user_id, source, video_id, title, source_name, year, cover, episode_index,
             total_episodes, play_time, total_time, save_time, search_title)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, source, video_id)
            DO UPDATE SET
              title = excluded.title,
              source_name = excluded.source_name,
              year = excluded.year,
              cover = excluded.cover,
              episode_index = excluded.episode_index,
              total_episodes = excluded.total_episodes,
              play_time = excluded.play_time,
              total_time = excluded.total_time,
              save_time = excluded.save_time,
              search_title = excluded.search_title,
              updated_at = CURRENT_TIMESTAMP
            `
          )
          .bind(
            userId,
            source,
            videoId,
            record.title || '',
            record.source_name || '',
            record.year || '',
            record.cover || '',
            record.index ?? 0,
            record.total_episodes ?? 0,
            record.play_time ?? 0,
            record.total_time ?? 0,
            record.save_time ?? Date.now(),
            record.search_title || ''
          )
      );
    }
    await this.runBatch(statements, onProgress);
  }

  // 批次匯入收藏（entries: [key, favorite][]）
  async batchImportFavorites(
    username: string,
    entries: Array<[string, Favorite]>,
    onProgress?: (done: number, total: number) => void
  ): Promise<void> {
    const userId = await this.ensureUser(username);
    const statements: D1PreparedStatement[] = [];
    for (const [key, favorite] of entries) {
      const [source, videoId] = key.split('+');
      if (!source || !videoId) continue;
      statements.push(
        this.db
          .prepare(
            `
            INSERT INTO favorites
            (user_id, source, video_id, title, source_name, year, cover, total_episodes, save_time, search_title)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, source, video_id)
            DO UPDATE SET
              title = excluded.title,
              source_name = excluded.source_name,
              year = excluded.year,
              cover = excluded.cover,
              total_episodes = excluded.total_episodes,
              save_time = excluded.save_time,
              search_title = excluded.search_title
            `
          )
          .bind(
            userId,
            source,
            videoId,
            favorite.title || '',
            favorite.source_name || '',
            favorite.year || '',
            favorite.cover || '',
            favorite.total_episodes ?? 0,
            favorite.save_time ?? Date.now(),
            favorite.search_title || ''
          )
      );
    }
    await this.runBatch(statements, onProgress);
  }

  // 批次匯入追蹤（entries: [key, following][]）
  async batchImportFollowings(
    username: string,
    entries: Array<[string, Following]>,
    onProgress?: (done: number, total: number) => void
  ): Promise<void> {
    const userId = await this.ensureUser(username);
    const statements: D1PreparedStatement[] = [];
    for (const [key, following] of entries) {
      const [source, videoId] = key.split('+');
      if (!source || !videoId) continue;
      statements.push(
        this.db
          .prepare(
            `
            INSERT INTO followings
            (user_id, source, video_id, title, source_name, year, cover, total_episodes, watched_episodes, save_time, search_title)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, source, video_id)
            DO UPDATE SET
              title = excluded.title,
              source_name = excluded.source_name,
              year = excluded.year,
              cover = excluded.cover,
              total_episodes = excluded.total_episodes,
              watched_episodes = excluded.watched_episodes,
              save_time = excluded.save_time,
              search_title = excluded.search_title,
              updated_at = CURRENT_TIMESTAMP
            `
          )
          .bind(
            userId,
            source,
            videoId,
            following.title || '',
            following.source_name || '',
            following.year || '',
            following.cover || '',
            following.total_episodes ?? 0,
            following.watched_episodes ?? 0,
            following.save_time ?? Date.now(),
            following.search_title || ''
          )
      );
    }
    await this.runBatch(statements, onProgress);
  }

  // 批次匯入跳過片頭片尾設定（entries: [key, skipConfig][]）
  async batchImportSkipConfigs(
    username: string,
    entries: Array<[string, SkipConfig]>,
    onProgress?: (done: number, total: number) => void
  ): Promise<void> {
    const userId = await this.ensureUser(username);
    const statements: D1PreparedStatement[] = [];
    for (const [key, config] of entries) {
      const [source, videoId] = key.split('+');
      if (!source || !videoId) continue;
      statements.push(
        this.db
          .prepare(
            `
            INSERT INTO skip_configs (user_id, source, video_id, enable, intro_time, outro_time)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, source, video_id)
            DO UPDATE SET
              enable = excluded.enable,
              intro_time = excluded.intro_time,
              outro_time = excluded.outro_time,
              updated_at = CURRENT_TIMESTAMP
            `
          )
          .bind(
            userId,
            source,
            videoId,
            config.enable ? 1 : 0,
            config.intro_time ?? 0,
            config.outro_time ?? 0
          )
      );
    }
    await this.runBatch(statements, onProgress);
  }

  // 批次匯入搜尋紀錄（keywords 需保持原有順序）
  // 說明：getSearchHistory 按 created_at DESC 返回，故 keywords 為“從新到舊”。
  // 批次插入時若所有 created_at 相同則無法保證順序，這裡為每條顯式寫入遞減的
  // created_at（最新一條時間最大），從而在批次匯入後仍能按原順序正確展示。
  async batchImportSearchHistory(
    username: string,
    keywords: string[],
    onProgress?: (done: number, total: number) => void
  ): Promise<void> {
    const userId = await this.ensureUser(username);
    const statements: D1PreparedStatement[] = [];
    // 基準時間（毫秒），最新一條（索引 0）時間最大，後續每條遞減 1 秒
    const baseTime = Date.now();
    for (let i = 0; i < keywords.length; i++) {
      const keyword = keywords[i];
      if (!keyword) continue;
      // 格式化為 SQLite 可比較的 UTC 時間字串 YYYY-MM-DD HH:MM:SS
      const created = new Date(baseTime - i * 1000)
        .toISOString()
        .replace('T', ' ')
        .slice(0, 19);
      statements.push(
        this.db
          .prepare(
            'INSERT INTO search_history (user_id, keyword, created_at) VALUES (?, ?, ?)'
          )
          .bind(userId, keyword, created)
      );
    }
    await this.runBatch(statements, onProgress);
  }

  // 批次匯入“今日更新”（每個使用者僅一行，直接寫入即可）
  async batchImportTodayUpdated(
    username: string,
    record: TodayUpdatedRecord
  ): Promise<void> {
    const userId = await this.ensureUser(username);
    await this.db
      .prepare(
        `
        INSERT INTO today_updated (user_id, date, data, updated_at)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id)
        DO UPDATE SET
          date = excluded.date,
          data = excluded.data,
          updated_at = CURRENT_TIMESTAMP
        `
      )
      .bind(userId, record.date, JSON.stringify(record))
      .run();
  }
}
