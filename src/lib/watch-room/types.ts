/**
 * 共同觀影室：用戶端與服務端共享的協議型別與常量。
 *
 * 本檔案不依賴任何執行時 API（瀏覽器 / Node / Edge 均可安全引入）。
 */

/** 房間號為 6 位大寫字母數字，方便口頭傳達與手動輸入 */
export const ROOM_ID_LENGTH = 6;

/** 臨時觀影室最長保留 6 小時；持久房間不設定過期時間 */
export const ROOM_TTL_SECONDS = 6 * 60 * 60;

/** 成員超過 20 秒未 sync 視為離開 */
export const MEMBER_TIMEOUT_MS = 20_000;

/** 每個房間最多保留的事件條數（聊天 + 系統提示） */
export const EVENT_LIMIT = 100;

/** 單條聊天訊息最大長度 */
export const MAX_MESSAGE_LENGTH = 200;

/** 暱稱最大長度 */
export const MAX_NAME_LENGTH = 20;

/** 用戶端輪詢間隔（毫秒）。調大可降低 Upstash 命令消耗 */
export const POLL_INTERVAL_MS = 1500;

/** 成員空閒時的輪詢間隔（毫秒）。非房主在房間無新事件時逐步退避到這裡 */
export const POLL_IDLE_INTERVAL_MS = 3000;

/** 標籤頁隱藏 / 面板不可見時的輪詢間隔（毫秒） */
export const POLL_HIDDEN_INTERVAL_MS = 15_000;

/** 輪詢抖動比例：把同一房間 N 個用戶端的請求打散，避免整點驚群 */
export const POLL_JITTER = 0.25;

/**
 * 單次響應最多攜帶的成員明細條數。
 * 大房間只回傳這個上限的預覽名單 + 精確總人數，不再把整份名單推給每個人。
 */
export const MEMBER_PREVIEW_LIMIT = 20;

/** 同一成員的聊天冷卻（毫秒），防止大房間訊息風暴打爆事件流 */
export const CHAT_COOLDOWN_MS = 900;

/** 成員後設資料 / 線上標記的兜底 TTL（秒），略大於離線判定視窗即可 */
export const MEMBER_META_TTL_SECONDS = 60;

/** 事件批次寫入時單次響應的上限 */
export const EVENT_RESPONSE_LIMIT = EVENT_LIMIT;

/** 建立觀影室時允許設定的最小 / 最大 / 預設人數上限 */
export const MIN_ROOM_CAPACITY = 1;
export const MAX_ROOM_CAPACITY = 100;
export const DEFAULT_ROOM_CAPACITY = 20;

/**
 * 讀取 / 校驗口徑：把房間物件裡存的 maxMembers 轉成有效上限。
 *
 * 返回 undefined 表示「不限制」。這個語義必須保留：升級前建立的房間沒有
 * maxMembers 欄位，若把它也解釋成預設上限，歷史房間會被憑空限流。
 * 列表展示、容量校驗都用這個函式。
 */
export function normalizeCapacity(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const rounded = Math.floor(n);
  if (rounded < MIN_ROOM_CAPACITY) return undefined;
  return Math.min(rounded, MAX_ROOM_CAPACITY);
}

/**
 * 建立口徑：輸入框留空 / 0 / 非數字一律落到預設上限，填了有效數字則
 * 收斂到 [MIN, MAX]。始終返回具體數字，保證新建房間一定帶 maxMembers。
 *
 * 與 normalizeCapacity 分開是為了讓「歷史房間不限制」和「新房間預設 20 人」
 * 兩件事互不干擾：前者是讀舊資料，後者是寫新資料。
 */
export function resolveCreateCapacity(value: unknown): number {
  return normalizeCapacity(value) ?? DEFAULT_ROOM_CAPACITY;
}

export interface RoomMember {
  id: string;
  name: string;
  joinedAt: number;
  lastSeen: number;
  syncMode: RoomSyncMode;
  /** 內部欄位：上次發言時間，用於服務端聊天限流；不參與 UI 展示 */
  lastChatAt?: number;
}

/** 由房主持續上報的權威播放狀態 */
export interface RoomPlayState {
  playing: boolean;
  /** 秒 */
  time: number;
  /** 該狀態對應的服務端時間戳 */
  updatedAt: number;
}

export interface WatchRoom {
  id: string;
  hostId: string;
  hostName: string;
  /** 建立者賬號；存在時房間不會因成員離開或 TTL 自動刪除 */
  owner?: string;
  persistent?: boolean;
  /** 是否啟用，關閉後不再接收心跳；重新開啟後繼續使用 */
  enabled?: boolean;
  /**
   * 是否公開：公開後房間會出現在「觀影室」頁面的公開列表裡，
   * 任何登入使用者都能看到並加入。
   */
  isPublic?: boolean;
  /** 首次公開的時間，用於公開列表排序與展示 */
  publicizedAt?: number;
  /** 自定義房間名，顯示在導航與房間列表頭；預設為影片名 */
  title: string;
  /** 是否使用者顯式自定義了房間名稱；如果是，則不隨影片切換而改寫 */
  customName?: boolean;
  /** 當前播放影片標題，用於展示與切集提示，不覆蓋房間名 */
  videoTitle?: string;
  /**
   * 房主當前播放頁路徑（含 source / id / ep 等查詢引數，不含 room）。
   * 邀請連結基於它生成，保證成員與房主處於同一片源、同一集。
   */
  playPath: string;
  /** 1 基集數 */
  episode: number;
  /** 房主設定的預設同步模式；成員可自行覆蓋自己的同步模式 */
  defaultSyncMode: RoomSyncMode;
  state: RoomPlayState;
  /**
   * 成員明細預覽（最多 MEMBER_PREVIEW_LIMIT 條）。
   * 大房間下持久化層不再儲存全量名單，真實名單由 presence 層按成員粒度維護。
   */
  members: RoomMember[];
  /** 活躍成員精確總數，由 presence 層實時統計 */
  memberCount?: number;
  /**
   * 房主建立時設定的線上人數上限。新建房間必定帶此欄位（預設 20 人）；
   * 欄位缺失表示升級前建立的歷史房間，按「不限制」處理。
   */
  maxMembers?: number;
  /** 最近一次事件序號，僅作參考；用戶端以收到的事件 seq 為準 */
  seq: number;
  /**
   * 房間核心版本號，僅在核心狀態（播放狀態 / 影片 / 房主 / 設定）變化時遞增。
   * 用戶端帶上它後可以跳過無變化的心跳響應。
   */
  rev?: number;
  createdAt: number;
  lastActiveAt: number;
}

export type RoomEventType = 'system' | 'chat' | 'control';

export interface RoomEvent {
  seq: number;
  type: RoomEventType;
  actorId: string;
  actorName: string;
  text: string;
  at: number;
}

/** 待寫入事件：seq 由儲存層批次、原子分配 */
export type EventDraft = Omit<RoomEvent, 'seq'>;

export type ControlKind = 'play' | 'pause' | 'seek' | 'episode';
export type RoomSyncMode = 'auto' | 'manual';

export type RoomRequest =
  | {
      action: 'create';
      name: string;
      title: string;
      roomName?: string;
      playPath: string;
      episode: number;
      persistent?: boolean;
      /** 建立時直接公開到觀影室頁面 */
      isPublic?: boolean;
      /** 線上人數上限；留空 / 0 由服務端落到預設 20 人，最大 100 */
      maxMembers?: number;
    }
  /**
   * 我的房間列表。
   * fresh=true 時跳過服務端列表快取，並按實時線上狀態重新統計人數，
   * 供「觀影室」頁面的重新整理按鈕使用。
   */
  | { action: 'myRooms'; fresh?: boolean }
  /** 公開列表：所有已公開且未關閉的房間，任何人可加入 */
  | { action: 'publicRooms'; fresh?: boolean }
  | { action: 'setPublic'; roomId: string; public: boolean }
  | { action: 'close'; roomId: string }
  | { action: 'delete'; roomId: string }
  | { action: 'enterOwned'; roomId: string; name: string }
  | { action: 'activateOwned'; roomId: string }
  | { action: 'hasPersistentRoom' }
  | { action: 'join'; roomId: string; name: string }
  | {
      action: 'sync';
      roomId: string;
      memberId: string;
      since: number;
      /** 用於房間重啟後自愈重入 */
      name?: string;
      /** 房主上報當前播放頁，成員據此判斷是否需要換集 */
      playPath?: string;
      /** 房主當前播放影片名稱 */
      title?: string;
      episode?: number;
      /** 房主上報本地播放狀態作為心跳 */
      local?: { time: number; playing: boolean };
      /** 用戶端已持有的核心版本號，用於跳過無變化響應 */
      rev?: number;
      /** 用戶端已持有的線上人數，用於判斷名單是否需要重新整理 */
      memberCount?: number;
    }
  | {
      action: 'setSyncMode';
      roomId: string;
      memberId: string;
      syncMode: RoomSyncMode;
    }
  | {
      action: 'control';
      roomId: string;
      memberId: string;
      kind: ControlKind;
      time: number;
      playing: boolean;
    }
  | { action: 'chat'; roomId: string; memberId: string; text: string }
  | { action: 'leave'; roomId: string; memberId: string };

export interface RoomResponse {
  ok: boolean;
  rooms?: WatchRoom[];
  error?: string;
  room?: WatchRoom;
  events?: RoomEvent[];
  /** 服務端確認 / 重新分配的成員 id */
  memberId?: string;
  /** 當前呼叫者是否為房主，由服務端判定 */
  isHost?: boolean;
  serverTime?: number;
  /** 'upstash' / 'd1' 表示狀態跨例項共享；'memory' 表示僅當前程序可用 */
  storeKind?: 'upstash' | 'd1' | 'memory';
  /** 活躍成員精確總數 */
  memberCount?: number;
  /** 呼叫者自己的同步模式（即使名單被裁剪也能拿到） */
  mySyncMode?: RoomSyncMode;
  /** 當前房間核心版本號 */
  rev?: number;
  /** 為 true 時 room 省略，用戶端可完全跳過狀態更新 */
  unchanged?: boolean;
}

export function isRoomId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    new RegExp(`^[A-Z0-9]{${ROOM_ID_LENGTH}}$`).test(value)
  );
}

/** 清洗使用者可控文字：去掉控制字元、壓縮空白、限長 */
export function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  // 避免 no-control-regex：透過字元碼過濾控制字元
  const sanitized = Array.from(value)
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join('');
  return sanitized.trim().slice(0, maxLength);
}

export function currentPlayPath(): string {
  if (typeof window === 'undefined') return '/play';
  const url = new URL(window.location.href);
  url.searchParams.delete('room');
  return `${url.pathname}${url.search}`;
}
