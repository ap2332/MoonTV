import { AdminConfig } from './admin.types';

// 播放紀錄資料結構
export interface PlayRecord {
  title: string;
  source_name: string;
  cover: string;
  year: string;
  index: number; // 第幾集
  total_episodes: number; // 總集數
  play_time: number; // 播放進度（秒）
  total_time: number; // 總進度（秒）
  save_time: number; // 記錄儲存時間（時間戳）
  search_title: string; // 搜尋時使用的標題
}

// 收藏資料結構
export interface Favorite {
  source_name: string;
  total_episodes: number; // 總集數
  title: string;
  year: string;
  cover: string;
  save_time: number; // 記錄儲存時間（時間戳）
  search_title: string; // 搜尋時使用的標題
}

// 追蹤資料結構
export interface Following {
  source_name: string;
  total_episodes: number;
  watched_episodes: number;
  title: string;
  year: string;
  cover: string;
  save_time: number;
  search_title: string;
  source?: string;
  id?: string;
}

// 儲存介面
export interface IStorage {
  // 播放紀錄相關
  getPlayRecord(userName: string, key: string): Promise<PlayRecord | null>;
  setPlayRecord(
    userName: string,
    key: string,
    record: PlayRecord
  ): Promise<void>;
  getAllPlayRecords(userName: string): Promise<{ [key: string]: PlayRecord }>;
  deletePlayRecord(userName: string, key: string): Promise<void>;

  // 收藏相關
  getFavorite(userName: string, key: string): Promise<Favorite | null>;
  setFavorite(userName: string, key: string, favorite: Favorite): Promise<void>;
  getAllFavorites(userName: string): Promise<{ [key: string]: Favorite }>;
  deleteFavorite(userName: string, key: string): Promise<void>;

  // 追蹤相關
  getFollowing(userName: string, key: string): Promise<Following | null>;
  setFollowing(
    userName: string,
    key: string,
    following: Following
  ): Promise<void>;
  getAllFollowings(userName: string): Promise<{ [key: string]: Following }>;
  deleteFollowing(userName: string, key: string): Promise<void>;

  // 使用者相關
  registerUser(userName: string, password: string): Promise<void>;
  verifyUser(userName: string, password: string): Promise<boolean>;
  // 檢查使用者是否存在（無需密碼）
  checkUserExist(userName: string): Promise<boolean>;
  // 修改使用者密碼
  changePassword(userName: string, newPassword: string): Promise<void>;
  // 刪除使用者（包括密碼、搜尋紀錄、播放紀錄、收藏）
  deleteUser(userName: string): Promise<void>;

  // 搜尋紀錄相關
  getSearchHistory(userName: string): Promise<string[]>;
  addSearchHistory(userName: string, keyword: string): Promise<void>;
  deleteSearchHistory(userName: string, keyword?: string): Promise<void>;

  // 使用者列表
  getAllUsers(): Promise<string[]>;

  // 管理員設定相關
  getAdminConfig(): Promise<AdminConfig | null>;
  setAdminConfig(config: AdminConfig): Promise<void>;

  // 跳過片頭片尾設定相關
  getSkipConfig(
    userName: string,
    source: string,
    id: string
  ): Promise<SkipConfig | null>;
  setSkipConfig(
    userName: string,
    source: string,
    id: string,
    config: SkipConfig
  ): Promise<void>;
  deleteSkipConfig(userName: string, source: string, id: string): Promise<void>;
  getAllSkipConfigs(userName: string): Promise<{ [key: string]: SkipConfig }>;

  // “今日更新”相關（保留一天、跟隨賬號跨裝置）
  getTodayUpdated(userName: string): Promise<TodayUpdatedRecord | null>;
  setTodayUpdated(
    userName: string,
    record: TodayUpdatedRecord
  ): Promise<void>;

  // 資料清理
  clearAllData(): Promise<void>;
}

// 搜尋結果資料結構
export interface SearchResult {
  id: string;
  title: string;
  poster: string;
  episodes: string[];
  episodes_titles: string[];
  source: string;
  source_name: string;
  class?: string;
  year: string;
  desc?: string;
  type_name?: string;
  douban_id?: number;
}

// 豆瓣資料結構
export interface DoubanItem {
  id: string;
  title: string;
  poster: string;
  rate: string;
  year: string;
}

export interface DoubanResult {
  code: number;
  message: string;
  list: DoubanItem[];
}

// 跳過片頭片尾設定資料結構
export interface SkipConfig {
  enable: boolean; // 是否啟用跳過片頭片尾
  intro_time: number; // 片頭時間（秒）
  outro_time: number; // 片尾時間（秒）
}

// “今日更新”條目資料結構（追蹤頁當天檢測到有新集數更新的影片）
export interface TodayUpdatedItem {
  source: string;
  id: string;
  title: string;
  poster: string;
  episodes: number;
  watchedEpisodes: number;
  unwatchedEpisodes: number;
  source_name: string;
  year: string;
  save_time: number;
  oldEpisodes: number;
  newEpisodes: number;
}

// “今日更新”記錄：按日期（YYYY-MM-DD）儲存當天條目，跨天自動清除
export interface TodayUpdatedRecord {
  date: string; // YYYY-MM-DD
  items: TodayUpdatedItem[];
}

// 彈幕資料結構
export interface DanmakuItem {
  time: number; // 彈幕出現時間（秒）
  type: number; // 彈幕型別：1-滾動，2-頂部，3-底部
  color: number; // 彈幕顏色（十進位制）
  text: string; // 彈幕文字
  size?: number; // 字型大小（可選）
  pool?: number; // 彈幕池（可選）
}

// 彈幕 API 響應資料結構（實際格式）
export interface DanmakuComment {
  cid: number;
  p: string; // 屬性字串，格式: "時間,型別,顏色,作者"
  m: string; // 彈幕文字內容
  t: number; // 時間（秒）
}

export interface DanmakuResponse {
  count?: number;
  comments?: DanmakuComment[]; // 實際的彈幕陣列
  // 相容其他格式
  code?: number;
  message?: string;
  data?: DanmakuItem[];
}
