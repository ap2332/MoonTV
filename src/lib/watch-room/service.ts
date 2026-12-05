/* eslint-disable @typescript-eslint/no-explicit-any */

import { getRoomStore, getStoreKind, PresenceView, RoomStore } from './store';
import {
  CHAT_COOLDOWN_MS,
  cleanText,
  EVENT_LIMIT,
  EventDraft,
  isRoomId,
  MAX_MESSAGE_LENGTH,
  MAX_NAME_LENGTH,
  MEMBER_PREVIEW_LIMIT,
  MEMBER_TIMEOUT_MS,
  normalizeCapacity,
  resolveCreateCapacity,
  ROOM_TTL_SECONDS,
  RoomEvent,
  RoomMember,
  RoomRequest,
  RoomResponse,
  RoomSyncMode,
  WatchRoom,
} from './types';

const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** 房間列表的全表掃描結果快取 4 秒，避免大廳頁面反覆 SCAN / 全表 SELECT */
const ROOMS_CACHE_MS = 4_000;
let roomsCache: { at: number; rooms: WatchRoom[] } | null = null;

/** 非房主例項最多每 5 秒幫忙重新整理一次持久化的人數，防止大廳人數長期失真 */
const COUNT_REFRESH_MS = 5_000;
const lastCountRefresh = new Map<string, number>();

function invalidateRoomsCache(): void {
  roomsCache = null;
}

async function cachedListRooms(store: RoomStore): Promise<WatchRoom[]> {
  const now = Date.now();
  if (roomsCache && now - roomsCache.at < ROOMS_CACHE_MS)
    return roomsCache.rooms;
  return freshListRooms(store, now);
}

/** 重新整理列表：繞開 4 秒快取直接讀儲存，並順手把快取更新為最新快照 */
async function freshListRooms(
  store: RoomStore,
  now: number
): Promise<WatchRoom[]> {
  const rooms = await store.listRooms();
  roomsCache = { at: now, rooms };
  return rooms;
}

/**
 * 按 presence 層實時統計每個房間「已進入且保持心跳連線」的人數。
 *
 * 房間核心裡的 memberCount 是房主心跳非同步回寫的快照，加上列表快取後，
 * 觀眾離開 / 加入時大廳頁面可能長期顯示舊值。這裡改用成員線上標記
 * （超過 MEMBER_TIMEOUT_MS 未 sync 即視為斷開）逐個房間精確計數。
 * limit=0 只取人數、不拉成員明細，避免重新整理列表放大儲存讀取。
 */
async function liveCountsFor(
  store: RoomStore,
  rooms: WatchRoom[]
): Promise<number[]> {
  if (!rooms.length) return [];
  return Promise.all(
    rooms.map(async (room) => {
      const presence = await store.getPresence(room.id, MEMBER_TIMEOUT_MS, 0);
      return Math.max(0, Number(presence.count) || 0);
    })
  );
}

/**
 * 校驗房間是否還能再進人。
 *
 * 人數以 presence 層的實時活躍數為準（與列表展示口徑一致），而不是核心裡
 * 非同步回寫的 memberCount 快照。selfId 是呼叫者自己持有的成員 id：若他本來
 * 就算線上，重連時不應把自己當成新佔用一個名額，否則滿員房間裡的線上成員
 * 重新整理一下頁面就會被自己擠出去。
 *
 * 返回 null 表示可進入，否則返回可直接下發的錯誤響應。
 */
async function capacityBlock(
  store: RoomStore,
  room: WatchRoom,
  now: number,
  selfId?: string
): Promise<RoomResponse | null> {
  const cap = normalizeCapacity(room.maxMembers);
  if (!cap) return null;

  const presence = await store.getPresence(room.id, MEMBER_TIMEOUT_MS, 0);
  let occupied = Math.max(0, Number(presence.count) || 0);
  if (selfId) {
    const self = await store.getMember(room.id, selfId);
    const lastSeen = Number(self?.lastSeen) || 0;
    if (lastSeen > 0 && now - lastSeen <= MEMBER_TIMEOUT_MS) {
      occupied = Math.max(0, occupied - 1);
    }
  }
  if (occupied >= cap) {
    return fail(`觀影室人數已滿（上限 ${cap} 人）`);
  }
  return null;
}

function allowCountRefresh(roomId: string, now: number): boolean {
  const last = lastCountRefresh.get(roomId) || 0;
  if (now - last < COUNT_REFRESH_MS) return false;
  lastCountRefresh.set(roomId, now);
  if (lastCountRefresh.size > 512) {
    // 簡單容量保護，避免長期執行後 Map 無限增長
    // Array.from 生成快照：既相容低 target，也避免遍歷中 delete 影響迭代器
    for (const [id, at] of Array.from(lastCountRefresh.entries())) {
      if (now - at > COUNT_REFRESH_MS * 10) lastCountRefresh.delete(id);
    }
  }
  return true;
}

function normalizeSyncMode(value: unknown): RoomSyncMode {
  return value === 'manual' ? 'manual' : 'auto';
}

function randomString(length: number, alphabet = ID_ALPHABET): string {
  const bytes = new Uint8Array(length);
  const cryptoApi =
    globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function'
      ? globalThis.crypto
      : null;

  if (cryptoApi) {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function makeMemberId(): string {
  return `m_${randomString(12, '0123456789abcdef')}`;
}

function safeTime(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, 7 * 24 * 3600);
}

function fail(error: string): RoomResponse {
  return { ok: false, error, storeKind: getStoreKind() };
}

function ttlOf(room: WatchRoom): number {
  return room.persistent ? 0 : ROOM_TTL_SECONDS;
}

async function makeRoomId(store: RoomStore): Promise<string> {
  for (let i = 0; i < 8; i++) {
    const id = randomString(6);
    if (!(await store.getRoom(id))) return id;
  }
  // 極小機率碰撞，追加一位便於排查
  return randomString(7);
}

function resolveName(identityName: string, fallback: unknown): string {
  return (
    cleanText(identityName, MAX_NAME_LENGTH) ||
    cleanText(fallback, MAX_NAME_LENGTH) ||
    '觀眾'
  );
}

function makeDraft(
  type: RoomEvent['type'],
  actorId: string,
  actorName: string,
  text: string
): EventDraft {
  return { type, actorId, actorName, text, at: Date.now() };
}

/** 所有房間核心寫入統一走這裡：遞增版本號，供用戶端判斷是否需要重新整理 */
async function saveCore(store: RoomStore, room: WatchRoom): Promise<void> {
  room.rev = (Number.isFinite(room.rev) ? Number(room.rev) : 0) + 1;
  room.lastActiveAt = Date.now();
  await store.saveRoom(room);
}

/** 響應裡永遠只帶裁剪後的名單預覽 + 精確人數，不再推全量成員 */
function toView(
  room: WatchRoom,
  presence: PresenceView,
  seq: number
): WatchRoom {
  return {
    ...room,
    members: presence.members,
    memberCount: presence.count,
    seq,
  };
}

async function readEvents(
  store: RoomStore,
  roomId: string,
  since: number
): Promise<{ events: RoomEvent[]; latest: number }> {
  const latest = await store.getSeq(roomId);
  // 絕大多數心跳沒有新事件：一次輕量 GET/SELECT 即可完全跳過列表讀取
  if (latest <= since) return { events: [], latest };
  const limit = Math.min(EVENT_LIMIT, Math.max(1, latest - since));
  const events = await store.listEvents(roomId, since, limit);
  return { events, latest };
}

function presenceFor(
  store: RoomStore,
  room: WatchRoom,
  extraIds: string[] = []
): Promise<PresenceView> {
  return store.getPresence(room.id, MEMBER_TIMEOUT_MS, MEMBER_PREVIEW_LIMIT, [
    room.hostId,
    ...extraIds,
  ]);
}

/** 批次、原子分配 seq，一次寫完所有事件；大房間批次離線不再逐條往返 */
async function emitDrafts(
  store: RoomStore,
  room: WatchRoom,
  drafts: EventDraft[]
): Promise<void> {
  if (!drafts.length) return;
  await store.appendEvents(room.id, drafts, ttlOf(room));
}

/** 臨時房間房主離線時，把控制權交給最早加入的活躍成員 */
async function transferHostIfNeeded(
  store: RoomStore,
  room: WatchRoom,
  presence: PresenceView,
  drafts: EventDraft[]
): Promise<boolean> {
  if (room.persistent) return false;
  // presenceFor 會把 hostId 放進 preferIds，仍線上就一定出現在預覽裡
  if (presence.members.some((m) => m.id === room.hostId)) return false;
  const next = await store.pickOldestActiveMember(room.id, MEMBER_TIMEOUT_MS);
  if (!next) return false;
  room.hostId = next.id;
  room.hostName = next.name;
  drafts.push(
    makeDraft('system', next.id, next.name, `${next.name} 成為新房主`)
  );
  return true;
}

export async function handleRoomAction(
  input: RoomRequest,
  identity: { name: string; owner?: string }
): Promise<RoomResponse> {
  const store = getRoomStore();
  const storeKind = getStoreKind();
  const now = Date.now();
  const action = input?.action;
  const common = { serverTime: now, storeKind };

  if (!action) return fail('缺少 action');

  // ---------------------------------------------------------------- create
  if (action === 'create') {
    const name = resolveName(identity.name, input.name);
    if (input.persistent && !identity.owner) {
      return fail('請登入後建立長期觀影室');
    }
    if (input.persistent && identity.owner) {
      const existing = (await cachedListRooms(store)).find(
        (item) => item.owner === identity.owner
      );
      if (existing) {
        return fail('你已經建立過觀影室了，不能重複建立');
      }
    }
    const playPath = cleanText(input.playPath, 1000);
    if (!playPath.startsWith('/play')) return fail('播放頁地址無效');

    const id = await makeRoomId(store);
    const memberId = makeMemberId();
    const videoTitle = cleanText(input.title, 100) || '一起看片';
    const customNameValue = cleanText(input.roomName, 100);
    const roomName = customNameValue || videoTitle;
    // 只有登入建立的持久房間才可以公開（臨時房間無法在列表中持久展示）
    const publicAtCreate = input.persistent === true && input.isPublic === true;
    // 建立房間只落核心狀態，不預置線上成員：房主 / 成員真正開啟播放頁並完成
    // 第一次 sync 心跳後才計入線上人數，避免「房間剛建好、沒人連線」卻顯示 1 人。
    const room: WatchRoom = {
      id,
      hostId: memberId,
      hostName: name,
      owner: input.persistent ? identity.owner : undefined,
      persistent: input.persistent === true,
      enabled: true,
      isPublic: publicAtCreate,
      publicizedAt: publicAtCreate ? now : undefined,
      title: roomName,
      customName: !!customNameValue,
      videoTitle,
      playPath,
      episode: Number.isFinite(input.episode) ? Number(input.episode) : 1,
      defaultSyncMode: 'auto',
      state: { playing: false, time: 0, updatedAt: now },
      members: [],
      memberCount: 0,
      // 老用戶端不傳 maxMembers 時由服務端兜底，保證新房間預設就有上限
      maxMembers: resolveCreateCapacity(input.maxMembers),
      seq: 0,
      rev: 1,
      createdAt: now,
      lastActiveAt: now,
    };

    await store.saveRoom(room);
    await emitDrafts(store, room, [
      makeDraft('system', memberId, name, `${name} 建立了房間，等待夥伴加入`),
    ]);
    invalidateRoomsCache();

    const presence = await presenceFor(store, room);
    const { events, latest } = await readEvents(store, id, 0);
    return {
      ok: true,
      room: toView(room, presence, latest),
      events,
      memberId,
      isHost: true,
      memberCount: presence.count,
      mySyncMode: 'auto',
      rev: room.rev,
      ...common,
    };
  }

  if (action === 'hasPersistentRoom') {
    if (!identity.owner) return { ok: true, ...common };
    const rooms = await cachedListRooms(store);
    const room = rooms.find((item) => item.owner === identity.owner);
    if (!room) return { ok: true, ...common };
    // 房間核心裡的 memberCount 只是房主心跳非同步回寫的快照：上次連線斷開後
    // 沒人再心跳，它不會自動歸零，可能永遠停在 1。播放頁的「我的觀影室」
    // 卡片只讀這個介面，若直接透傳快照就會出現「沒加入卻顯示 1 人線上」。
    // 這裡按 presence 實時統計覆蓋，口徑與 myRooms / publicRooms 一致。
    const [count] = await liveCountsFor(store, [room]);
    return {
      ok: true,
      room: { ...room, memberCount: count },
      ...common,
    };
  }

  if (action === 'myRooms') {
    if (!identity.owner) return fail('請登入後檢視自己的觀影室');
    const source =
      input.fresh === true
        ? await freshListRooms(store, now)
        : await cachedListRooms(store);
    const rooms = source.filter((room) => room.owner === identity.owner);
    const counts = await liveCountsFor(store, rooms);
    return {
      ok: true,
      rooms: rooms.map((room, index) => ({
        ...room,
        memberCount: counts[index],
      })),
      ...common,
    };
  }

  // 公開大廳：只返回展示所需欄位，不暴露 owner、事件序號、成員明細。
  // 線上人數按 presence 實時統計（已進入房間且心跳未超時的連線數），
  // 不再依賴核心裡由房主心跳非同步回寫的快照，保證重新整理後拿到真實人數。
  if (action === 'publicRooms') {
    const source =
      input.fresh === true
        ? await freshListRooms(store, now)
        : await cachedListRooms(store);
    const listed = source
      .filter((room) => room.isPublic === true && room.enabled !== false)
      .sort((a, b) => (b.publicizedAt || 0) - (a.publicizedAt || 0));
    const counts = await liveCountsFor(store, listed);
    const rooms = listed.map(
      (room, index): WatchRoom => ({
        id: room.id,
        hostId: '',
        hostName: room.hostName,
        persistent: true,
        enabled: true,
        isPublic: true,
        publicizedAt: room.publicizedAt,
        title: room.title,
        customName: room.customName,
        videoTitle: room.videoTitle,
        playPath: room.playPath,
        episode: room.episode,
        defaultSyncMode: room.defaultSyncMode,
        state: {
          playing: false,
          time: 0,
          updatedAt: room.state?.updatedAt || now,
        },
        members: [],
        memberCount: counts[index],
        maxMembers: normalizeCapacity(room.maxMembers),
        seq: 0,
        rev: room.rev,
        createdAt: room.createdAt,
        lastActiveAt: room.lastActiveAt,
      })
    );
    return { ok: true, rooms, ...common };
  }

  // 公開 / 取消公開：僅建立者可以操作，且僅限持久觀影室。
  if (action === 'setPublic') {
    if (!identity.owner) return fail('請登入後設定觀影室公開狀態');
    if (!isRoomId(input.roomId)) return fail('房間號無效');
    const room = await store.getRoom(input.roomId);
    if (!room) return fail('房間不存在或已刪除');
    if (!room.persistent || room.owner !== identity.owner) {
      return fail('只有建立者可以設定此觀影室');
    }
    const nextPublic = input.public === true;
    if (nextPublic && room.enabled === false) {
      return fail('請先開啟觀影室再公開');
    }
    room.isPublic = nextPublic;
    room.publicizedAt = nextPublic ? now : undefined;
    await saveCore(store, room);
    invalidateRoomsCache();

    const presence = await presenceFor(store, room);
    const latest = await store.getSeq(room.id);
    return {
      ok: true,
      room: toView(room, presence, latest),
      memberCount: presence.count,
      rev: room.rev,
      ...common,
    };
  }

  if (action === 'close') {
    if (!identity.owner) return fail('請登入後關閉觀影室');
    if (!isRoomId(input.roomId)) return fail('房間號無效');
    const room = await store.getRoom(input.roomId);
    if (!room) return fail('房間不存在或已刪除');
    if (!room.persistent || room.owner !== identity.owner) {
      return fail('只有建立者可以關閉此觀影室');
    }
    room.enabled = false;
    room.isPublic = false;
    room.publicizedAt = undefined;
    await saveCore(store, room);
    invalidateRoomsCache();
    return { ok: true, room, ...common };
  }

  if (action === 'delete') {
    if (!identity.owner) return fail('請登入後刪除觀影室');
    if (!isRoomId(input.roomId)) return fail('房間號無效');
    const room = await store.getRoom(input.roomId);
    if (!room) return fail('房間不存在或已刪除');
    if (!room.persistent || room.owner !== identity.owner) {
      return fail('只有建立者可以刪除此觀影室');
    }
    invalidateRoomsCache();
    await store.deleteRoom(room.id);
    return { ok: true, ...common };
  }

  if (action === 'enterOwned' || action === 'activateOwned') {
    if (!identity.owner) return fail('請登入後進入自己的觀影室');
    if (!isRoomId(input.roomId)) return fail('房間號無效');
    const room = await store.getRoom(input.roomId);
    if (!room?.persistent || room.owner !== identity.owner) {
      return fail('觀影室不存在或不屬於當前賬號');
    }
    const name = resolveName(
      identity.name,
      action === 'enterOwned' ? input.name : room.hostName
    );
    // 房主回到自己的房間不受人數上限限制：滿員時也應能重新接管，
    // 否則房主會被自己設定的容量擋在門外。
    let member = await store.getMember(room.id, room.hostId);
    let memberId: string;
    const drafts: EventDraft[] = [];

    if (!member) {
      memberId = makeMemberId();
      member = {
        id: memberId,
        name,
        joinedAt: now,
        lastSeen: now,
        syncMode: normalizeSyncMode(room.defaultSyncMode || 'auto'),
      };
      room.hostId = memberId;
      room.hostName = name;
      drafts.push(
        makeDraft('system', memberId, name, `${name} 作為房主重新進入觀影室`)
      );
    } else {
      memberId = member.id;
      member.name = name;
      member.lastSeen = now;
      member.syncMode = normalizeSyncMode(
        member.syncMode ?? room.defaultSyncMode ?? 'auto'
      );
      room.hostName = name;
    }
    await store.putMember(room.id, member, ttlOf(room));
    room.enabled = true;
    await saveCore(store, room);
    await emitDrafts(store, room, drafts);
    invalidateRoomsCache();

    const presence = await presenceFor(store, room, [memberId]);
    const { events, latest } = await readEvents(store, room.id, 0);
    return {
      ok: true,
      room: toView(room, presence, latest),
      events,
      memberId,
      isHost: true,
      memberCount: presence.count,
      mySyncMode: member.syncMode,
      rev: room.rev,
      ...common,
    };
  }

  // ------------------------------------------------------------------ join
  if (action === 'join') {
    if (!isRoomId(input.roomId)) return fail('房間號無效');
    const room = await store.getRoom(input.roomId);
    if (!room) return fail('房間不存在或已解散');
    if (room.enabled === false) {
      return fail('觀影室已關閉，重新開啟後才可繼續使用');
    }
    // 房主手動輸自己的房間號也會走 join。以前這裡一律新建普通成員：既會
    // 被人數上限擋在門外，又會在下一輪 sync 觸發重接管、留下佔名額的殭屍記錄。
    // 現在識別建立者賬號，直接複用 hostId 並豁免容量校驗。
    const isOwner = !!(
      room.persistent &&
      room.owner &&
      identity.owner === room.owner
    );
    if (!isOwner) {
      // 新建成員前先按實時線上人數卡上限，滿了直接拒絕，不寫入任何 presence
      const blocked = await capacityBlock(store, room, now);
      if (blocked) return blocked;
    }

    const name = resolveName(identity.name, input.name);
    const memberId = isOwner && room.hostId ? room.hostId : makeMemberId();
    // 正常房間建立時 hostId 一定非空；這裡只為異常/遷移資料兜底，避免
    // 房主進房後 isHost 判定與後續 sync 的 hostId 對不上。
    if (isOwner && !room.hostId) {
      room.hostId = memberId;
      room.hostName = name;
    }
    const existing = isOwner ? await store.getMember(room.id, memberId) : null;
    const member: RoomMember = {
      id: memberId,
      name,
      joinedAt: Number(existing?.joinedAt) || now,
      lastSeen: now,
      syncMode: normalizeSyncMode(
        existing?.syncMode ?? room.defaultSyncMode ?? 'auto'
      ),
    };
    await store.putMember(room.id, member, ttlOf(room));
    await emitDrafts(store, room, [
      makeDraft(
        'system',
        memberId,
        name,
        isOwner ? `${name} 作為房主進入觀影室` : `${name} 加入了房間`
      ),
    ]);
    const presence = await presenceFor(store, room, [memberId]);
    room.memberCount = presence.count;
    await saveCore(store, room);
    invalidateRoomsCache();

    const { events, latest } = await readEvents(store, room.id, 0);
    return {
      ok: true,
      room: toView(room, presence, latest),
      events,
      memberId,
      isHost: isOwner,
      memberCount: presence.count,
      mySyncMode: member.syncMode,
      rev: room.rev,
      ...common,
    };
  }

  // -------------------------------------------------------------- 公共校驗
  if (!isRoomId((input as any).roomId)) return fail('房間號無效');
  const roomId = (input as any).roomId as string;
  const room = await store.getRoom(roomId);
  if (!room) return fail('房間不存在或已解散');
  // 關閉 / 刪除 / 重新開啟 / 公開設定均在前面的分支處理並直接 return，
  // 走到這裡的只可能是成員側動作，因此關閉的房間一律拒絕。
  if (room.enabled === false) {
    return fail('觀影室已關閉，重新開啟後才可繼續使用');
  }

  // ---------------------------------------------------------------- sync
  if (action === 'sync') {
    const drafts: EventDraft[] = [];
    let memberId = cleanText(input.memberId, 64);
    let member = memberId ? await store.getMember(roomId, memberId) : null;
    // 後設資料 key 的 TTL 比離線判定寬，線上標記已清掉時要當作未入房處理
    if (member && now - (member.lastSeen || 0) > MEMBER_TIMEOUT_MS * 2) {
      member = null;
    }
    let rejoined = false;
    // 提前宣告：房主重接管會改 hostId / hostName，必須能在這裡標髒。否則剛進
    // 播放頁、播放器尚未 ready（無 local 上報）且人數沒變的前幾輪根本不落盤，
    // 下一輪讀到的還是舊 hostId，於是每輪都重接管、事件刷屏。
    let coreChanged = false;

    // 持久房間建立者重新接管房主身份。
    // 同一賬號的多標籤頁 / 多裝置互相讀不到對方的 memberId（sessionStorage
    // 按標籤頁隔離），若一上來就無條件搶佔 hostId，兩個連線會按輪詢節奏
    // 交替互踢。因此只有「舊房主確認離線」才真正接管；仍線上時直接複用
    // 當前 hostId，讓多個連線共用同一房主席位。
    if (room.persistent && room.owner && identity.owner === room.owner) {
      if (!member || member.id !== room.hostId) {
        const hostMember = room.hostId
          ? await store.getMember(roomId, room.hostId)
          : null;
        const hostLastSeen = Number(hostMember?.lastSeen) || 0;
        const hostOnline =
          !!hostMember &&
          hostLastSeen > 0 &&
          now - hostLastSeen <= MEMBER_TIMEOUT_MS;

        if (hostOnline && room.hostId && hostMember) {
          // 複用房主席位：不刪線上記錄、不改 hostId、不刷「加入了房間」。
          // 兩個連線共用同一 memberId 時 presence 只算 1 人，任一方心跳續期。
          const staleId = cleanText(input.memberId, 64);
          if (staleId && staleId !== room.hostId) {
            // 本次連線已放棄這個舊 id，直接清掉，避免它白佔一個名額 20 秒。
            // 共用同一舊 id 的其他連線下一輪同樣會複用 hostId，刪除是安全的。
            await store.removeMember(roomId, staleId);
          }
          memberId = room.hostId;
          member = hostMember;
          member.name = resolveName(identity.name, input.name);
        } else {
          // 舊房主確認離線（或記錄已失效）才接管
          const oldHostId = room.hostId;
          memberId = makeMemberId();
          member = {
            id: memberId,
            name: resolveName(identity.name, input.name),
            joinedAt: now,
            lastSeen: now,
            syncMode: normalizeSyncMode(room.defaultSyncMode ?? 'auto'),
          };
          if (oldHostId && oldHostId !== memberId) {
            await store.removeMember(roomId, oldHostId);
          }
          room.hostId = memberId;
          room.hostName = member.name;
          coreChanged = true;
          rejoined = true;
        }
      }
    } else if (room.persistent && room.owner) {
      // 只能由持久房間建立賬號掌控房主身份，普通成員不能繼承離線房主許可權。
      if (memberId === room.hostId && !member) memberId = '';
    }

    // 自愈：房間重啟 / 儲存換例項後，舊的 memberId 可能已失效。
    // 邀請連結自動入房走的也是這條路徑，所以必須在重新分配成員 id 之前
    // 卡一次容量，否則被拒絕的使用者下一輪心跳又會悄悄擠進房間。
    // 前面「持久房間建立者重新接管房主身份」的分支不受此限制，房主永遠
    // 能回到自己的房間。
    if (!member) {
      const blocked = await capacityBlock(
        store,
        room,
        now,
        memberId || undefined
      );
      if (blocked) return blocked;
      memberId = makeMemberId();
      member = {
        id: memberId,
        name: resolveName(identity.name, input.name),
        joinedAt: now,
        lastSeen: now,
        syncMode: normalizeSyncMode(room.defaultSyncMode ?? 'auto'),
      };
      rejoined = true;
    }

    member.lastSeen = now;
    member.syncMode = normalizeSyncMode(
      member.syncMode ?? room.defaultSyncMode ?? 'auto'
    );
    // 每個成員只寫自己那一條小記錄，不再重寫整份房間物件
    await store.putMember(roomId, member, ttlOf(room));

    // 一次讀取完成：超時清掃 + 精確人數 + 裁剪後的名單預覽
    const presence = await presenceFor(store, room, [memberId]);

    const normalizedDefault = normalizeSyncMode(room.defaultSyncMode ?? 'auto');
    if (room.defaultSyncMode !== normalizedDefault) {
      room.defaultSyncMode = normalizedDefault;
      coreChanged = true;
    }

    // 臨時房間房主離線時移交控制權
    if (await transferHostIfNeeded(store, room, presence, drafts)) {
      coreChanged = true;
    }
    const isHost = room.hostId === memberId;

    // 人數變化主要由房主心跳持久化，其他例項低頻兜底，避免 N 個成員同時搶寫核心
    if (
      presence.count !== (Number(room.memberCount) || 0) &&
      (isHost || allowCountRefresh(room.id, now))
    ) {
      room.memberCount = presence.count;
      coreChanged = true;
    }

    if (rejoined) {
      drafts.push(
        makeDraft('system', memberId, member.name, `${member.name} 加入了房間`)
      );
    }

    // 超時離開聚合為一條系統提示；大房間散場時不會生成 N 條事件。
    // 只讓房主上報，避免多例項併發清掃產生重複提示。
    if (presence.removed > 0 && isHost) {
      drafts.push(
        makeDraft(
          'system',
          '',
          '',
          presence.removed === 1
            ? '有 1 位觀眾離開了房間'
            : `有 ${presence.removed} 位觀眾離開了房間`
        )
      );
    }

    if (isHost) {
      // 房主心跳：以房主播放器為準，成員不做權威上報
      if (input.local) {
        room.state = {
          time: safeTime(input.local.time),
          playing: !!input.local.playing,
          updatedAt: now,
        };
        coreChanged = true;
      }
      const playPath = cleanText(input.playPath, 1000);
      const nextVideoTitle = cleanText(input.title, 100);
      const pathChanged =
        playPath.startsWith('/play') && playPath !== room.playPath;
      if (pathChanged) {
        room.playPath = playPath;
        coreChanged = true;
      }
      if (nextVideoTitle && nextVideoTitle !== room.videoTitle) {
        room.videoTitle = nextVideoTitle;
        if (room.customName !== true) room.title = nextVideoTitle;
        coreChanged = true;
      }
      if (pathChanged && Number.isFinite(input.episode)) {
        room.episode = Number(input.episode);
        drafts.push(
          makeDraft(
            'control',
            memberId,
            member.name,
            `房主切換了影片《${room.videoTitle || room.title}》第 ${
              room.episode
            } 集`
          )
        );
      }
    }

    if (coreChanged) await saveCore(store, room);
    await emitDrafts(store, room, drafts);

    const since = Number.isFinite(input.since)
      ? Math.max(0, Math.floor(input.since))
      : 0;
    const { events, latest } = await readEvents(store, roomId, since);

    const currentRev = Number.isFinite(room.rev) ? Number(room.rev) : 0;
    // 用 typeof 收窄成 number（Number.isFinite 不做型別收窄），既避免非空斷言，
    // 也順手擋掉字串等非法輸入。
    const rawRev = input.rev;
    const rawCount = input.memberCount;
    const clientRev =
      typeof rawRev === 'number' && Number.isFinite(rawRev)
        ? Math.max(0, Math.floor(rawRev))
        : -1;
    const clientCount =
      typeof rawCount === 'number' && Number.isFinite(rawCount)
        ? Math.max(0, Math.floor(rawCount))
        : -1;
    // 老用戶端不帶 rev / memberCount，一律返回完整（但仍是裁剪過的）快照
    const unchanged =
      clientRev >= 0 &&
      clientRev === currentRev &&
      clientCount === presence.count &&
      events.length === 0;

    if (unchanged) {
      return {
        ok: true,
        events: [],
        memberId,
        isHost,
        memberCount: presence.count,
        mySyncMode: member.syncMode,
        rev: currentRev,
        unchanged: true,
        ...common,
      };
    }

    return {
      ok: true,
      room: toView(room, presence, latest),
      events,
      memberId,
      isHost,
      memberCount: presence.count,
      mySyncMode: member.syncMode,
      rev: currentRev,
      ...common,
    };
  }

  // -------------------------------------------------------------- setSyncMode
  if (action === 'setSyncMode') {
    const member = await store.getMember(roomId, cleanText(input.memberId, 64));
    if (!member) return fail('請先加入房間');

    const nextMode = normalizeSyncMode(input.syncMode);
    member.syncMode = nextMode;
    member.lastSeen = now;
    await store.putMember(roomId, member, ttlOf(room));

    const drafts: EventDraft[] = [];
    let coreChanged = false;
    if (room.hostId === member.id) {
      if (room.defaultSyncMode !== nextMode) {
        room.defaultSyncMode = nextMode;
        coreChanged = true;
      }
      drafts.push(
        makeDraft(
          'control',
          member.id,
          member.name,
          `房主將預設同步模式切換為${
            nextMode === 'manual' ? '手動同步' : '自動同步'
          }`
        )
      );
    } else {
      drafts.push(
        makeDraft(
          'control',
          member.id,
          member.name,
          `${member.name} 將自己的同步模式切換為${
            nextMode === 'manual' ? '手動同步' : '自動同步'
          }`
        )
      );
    }
    if (coreChanged) await saveCore(store, room);
    await emitDrafts(store, room, drafts);

    const presence = await presenceFor(store, room, [member.id]);
    const latest = await store.getSeq(roomId);
    return {
      ok: true,
      room: toView(room, presence, latest),
      events: [],
      isHost: room.hostId === member.id,
      memberCount: presence.count,
      mySyncMode: nextMode,
      rev: Number(room.rev) || 0,
      ...common,
    };
  }

  // --------------------------------------------------------------- control
  if (action === 'control') {
    const member = await store.getMember(roomId, cleanText(input.memberId, 64));
    if (!member) return fail('請先加入房間');
    if (room.hostId !== member.id) return fail('僅房主可以控制播放');

    room.state = {
      time: safeTime(input.time),
      playing: !!input.playing,
      updatedAt: now,
    };
    await saveCore(store, room);

    const verb: Record<string, string> = {
      play: '開始播放',
      pause: '暫停了播放',
      seek: '拖動了進度',
      episode: '切換了影集',
    };
    await emitDrafts(store, room, [
      makeDraft(
        'control',
        member.id,
        member.name,
        `${member.name} ${verb[input.kind] || '調整了播放'}`
      ),
    ]);

    // 控制動作不需要回傳房間快照，下一次 sync 自然會帶上最新狀態
    return {
      ok: true,
      events: [],
      isHost: true,
      rev: Number(room.rev) || 0,
      ...common,
    };
  }

  // ------------------------------------------------------------------ chat
  if (action === 'chat') {
    const member = await store.getMember(roomId, cleanText(input.memberId, 64));
    if (!member) return fail('請先加入房間');
    const text = cleanText(input.text, MAX_MESSAGE_LENGTH);
    if (!text) return fail('訊息不能為空');
    // 大房間的訊息風暴保護：同一成員短時間內只允許一條
    if (member.lastChatAt && now - member.lastChatAt < CHAT_COOLDOWN_MS) {
      return fail('傳送太快了，請稍後再試');
    }

    member.lastChatAt = now;
    member.lastSeen = now;
    await store.putMember(roomId, member, ttlOf(room));
    await emitDrafts(store, room, [
      makeDraft('chat', member.id, member.name, text),
    ]);

    return {
      ok: true,
      events: [],
      isHost: room.hostId === member.id,
      ...common,
    };
  }

  // ----------------------------------------------------------------- leave
  if (action === 'leave') {
    const member = await store.getMember(roomId, cleanText(input.memberId, 64));
    if (!member) return { ok: true, ...common };

    // 房主可能與同一賬號的其他標籤頁 / 裝置共用 hostId（見 sync 的席位複用）。
    // 服務端無從判斷還有幾個連線在用這個 id，因此房主主動離開時保留線上記錄，
    // 讓它隨心跳超時自然清掃，避免關掉一個標籤頁把其他連線一起登出。
    if (room.persistent && member.id === room.hostId) {
      const presence = await presenceFor(store, room);
      room.memberCount = presence.count;
      await saveCore(store, room);
      return { ok: true, ...common };
    }

    await store.removeMember(roomId, member.id);
    const presence = await presenceFor(store, room);

    if (presence.count === 0) {
      if (room.persistent) {
        room.memberCount = 0;
        await saveCore(store, room);
      } else {
        invalidateRoomsCache();
        await store.deleteRoom(roomId);
      }
      return { ok: true, ...common };
    }

    const drafts: EventDraft[] = [
      makeDraft('system', member.id, member.name, `${member.name} 離開了房間`),
    ];
    await transferHostIfNeeded(store, room, presence, drafts);
    room.memberCount = presence.count;
    await emitDrafts(store, room, drafts);
    await saveCore(store, room);

    return { ok: true, ...common };
  }

  return fail('未知的 action');
}
