/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/ban-types */

/**
 * 官方外掛在 config({ fontSize }) 時會 reset()，把正在飛的彈幕全部清掉重排。
 * 這裡跳過 reset，已上屏彈幕保持原樣；新彈幕用新字號。
 * 字號僅在停止拖動（pointerup）時應用到彈幕並寫入本地；拖動過程中滑條數字仍會變。
 * 不透明度拖動時仍即時生效，寫入本地延遲 160ms。
 *
 * 官方 getDanmuTop 在找不到等高空隙時，會把新彈幕塞進舊彈幕的 top。
 * 字號變大後軌道實際變高，仍用舊 top 就會壓到下一行。因此攔截 postMessage，
 * 按當前彈幕高度重算軌道數，只有整條軌道空閒（或滾動彈幕同軌且不會追上）才佔用。
 */

import { createDanmakuDensityThrottle } from './play-utils';
import { pushPlayerNotice } from './player-notice';

type VisibleDanmu = {
  top: number;
  height: number;
  right: number;
  speed: number;
  distance: number;
  time: number;
  mode: number;
};

type DanmuTopTarget = {
  mode: number;
  height: number;
  speed: number;
};

function isDanmukuInstance(value: unknown): value is Record<string, any> {
  if (!value || typeof value !== 'object') return false;
  const inst = value as Record<string, any>;
  return (
    Array.isArray(inst.queue) &&
    inst.states &&
    inst.$danmuku &&
    typeof inst.config === 'function' &&
    typeof inst.makeWait === 'function' &&
    typeof inst.filter === 'function'
  );
}

function verticalOverlap(
  top: number,
  height: number,
  item: VisibleDanmu
): boolean {
  return item.top < top + height && item.top + item.height > top;
}

/** 與官方一致：滾動彈幕同軌時，判斷後發的會不會追上前面的 */
function canShareScrollLane(
  target: DanmuTopTarget,
  item: VisibleDanmu,
  clientWidth: number
): boolean {
  // 前一條還沒完全進入畫面時，後發從同一右邊緣起步會直接壓上去
  if (clientWidth < item.distance) return false;
  if (target.speed < item.speed) return true;
  const speedDiff = target.speed - item.speed;
  if (speedDiff <= 0) return true;
  return item.right / speedDiff > item.time;
}

type LaneState = 'free' | 'shareable' | 'blocked';

/**
 * 判斷候選軌道與已上屏彈幕的關係。
 *
 * - free：整條軌道沒有同型別彈幕，優先使用；
 * - shareable：僅滾動彈幕同軌且不會追尾（或關閉了防重疊），可作為次選；
 * - blocked：已有彈幕佔用且不能共享。
 */
function getLaneState(
  top: number,
  target: DanmuTopTarget,
  visibles: VisibleDanmu[],
  clientWidth: number,
  antiOverlap: boolean
): LaneState {
  let shareable = false;

  for (let i = 0; i < visibles.length; i += 1) {
    const item = visibles[i];
    if (item.mode !== target.mode) continue;
    if (!verticalOverlap(top, target.height, item)) continue;

    // 不同起點的彈幕落在新軌道高度內：一定縱向重疊，不能佔用
    const sameRow = Math.abs(item.top - top) < 1;
    if (!sameRow) return 'blocked';

    if (target.mode !== 0) return 'blocked';
    if (antiOverlap && !canShareScrollLane(target, item, clientWidth)) {
      return 'blocked';
    }

    shareable = true;
  }

  return shareable ? 'shareable' : 'free';
}

/**
 * 從候選軌道中隨機選擇。
 *
 * 官方邏輯總是選最上方的可用軌道，彈幕稀疏時全部堆在頂部。隨機落位可以讓
 * 透過限流的彈幕均勻鋪滿所有開放軌道；候選軌道之間互不重疊，因此不會出現
 * 兩條彈幕壓在同一軌道上。
 */
function pickLane(tops: number[]): number {
  if (tops.length === 1) return tops[0];
  return tops[Math.floor(Math.random() * tops.length)];
}

/**
 * 計算新彈幕應當落位的軌道頂部座標。
 *
 * 優先選擇完全沒有彈幕的軌道（候選軌道中隨機落位），只有在所有軌道都已被
 * 佔用時才複用可共享的滾動軌道，避免彈幕密集時全部堆在第一條軌道右側排隊。
 */
export function computeDanmuTop(payload: {
  target: DanmuTopTarget;
  visibles?: VisibleDanmu[];
  antiOverlap?: boolean;
  clientWidth: number;
  clientHeight: number;
  marginBottom: number;
  marginTop: number;
}): number | undefined {
  const {
    target,
    visibles = [],
    antiOverlap = true,
    clientWidth,
    clientHeight,
    marginBottom,
    marginTop,
  } = payload;

  const height = Math.max(1, Number(target.height) || 0);
  const minTop = Math.max(0, marginTop);
  const maxBottom = Math.max(minTop, clientHeight - marginBottom);
  const usable = maxBottom - minTop;

  if (height > usable) {
    const top = target.mode === 2 ? maxBottom - height : minTop;
    return getLaneState(top, target, visibles, clientWidth, antiOverlap) ===
      'blocked'
      ? undefined
      : top;
  }

  const laneCount = Math.max(1, Math.floor(usable / height));
  const freeTops: number[] = [];
  const shareableTops: number[] = [];

  for (let i = 0; i < laneCount; i += 1) {
    const top =
      target.mode === 2 ? maxBottom - height * (i + 1) : minTop + i * height;

    if (target.mode === 2) {
      if (top < minTop) continue;
    } else if (top + height > maxBottom + 0.5) {
      continue;
    }

    const state = getLaneState(top, target, visibles, clientWidth, antiOverlap);
    if (state === 'free') {
      freeTops.push(top);
    } else if (state === 'shareable') {
      shareableTops.push(top);
    }
  }

  // 先鋪滿完全空閒的軌道；只有所有軌道都已在用時，才複用可共享的軌道。
  if (freeTops.length > 0) return pickLane(freeTops);
  if (shareableTops.length > 0) return pickLane(shareableTops);
  return undefined;
}

/**
 * 當前可用軌道數，與 computeDanmuTop 的 laneCount 保持一致。
 *
 * 密度節流器用它把「每軌每秒條數」換算成實際放行速率：螢幕越高、字號越小，
 * 軌道越多，允許的上屏速率也越高。
 */
function countDanmuLanes(
  payload: {
    target?: { height?: number };
    clientHeight?: number;
    marginTop?: number;
    marginBottom?: number;
  },
  laneHeight?: number
): number {
  const height = Math.max(
    1,
    Number(laneHeight) || Number(payload.target?.height) || 0
  );
  const minTop = Math.max(0, Number(payload.marginTop) || 0);
  const maxBottom = Math.max(
    minTop,
    (Number(payload.clientHeight) || 0) - (Number(payload.marginBottom) || 0)
  );

  return Math.max(1, Math.floor((maxBottom - minTop) / height));
}

/**
 * 解析嗶哩嗶哩 XML 彈幕（與官方 bilibili 解析器輸出格式一致）。
 *
 * 官方解析器內部用 `new Promise(async ...)` 包裝 fetch：請求失敗時異常不會
 * 傳給外層 Promise，而是變成 unhandled rejection，同時 load() 永遠 pending。
 * 因此這裡自己請求並解析，讓失敗變成可控的 Promise rejection。
 */
function parseBilibiliDanmakuXml(xml: string): any[] {
  const result: any[] = [];
  const regex = /<d[^>]*?p="([^"]+)"[^>]*>([\s\S]*?)<\/d>/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(xml))) {
    const parts = match[1].split(',');
    if (parts.length < 8) continue;

    const rawMode = Number(parts[1]);
    const mode = rawMode === 4 ? 2 : rawMode === 5 ? 1 : 0;

    result.push({
      text: match[2]
        .trim()
        .replaceAll('&' + 'quot;', '"')
        .replaceAll('&' + 'apos;', String.fromCharCode(39))
        .replaceAll('&' + 'lt;', '<')
        .replaceAll('&' + 'gt;', '>')
        .replaceAll('&' + 'amp;', '&'),
      time: Number(parts[0]),
      mode,
      fontSize: Number(parts[2]),
      color: `#${Number(parts[3]).toString(16)}`,
      timestamp: Number(parts[4]),
      pool: Number(parts[5]),
      userID: parts[6],
      rowID: Number(parts[7]),
    });
  }

  return result;
}

function patchDanmukuConfig(danmuku: Record<string, any>) {
  if (danmuku.__moontvLiveFontSizePatched) return;
  danmuku.__moontvLiveFontSizePatched = true;

  const originalConfig = danmuku.config.bind(danmuku);
  const originalPostMessage = danmuku.postMessage.bind(danmuku);
  const originalLoad = danmuku.load.bind(danmuku);
  const proto = Object.getPrototypeOf(danmuku);
  const originalFontSizeGet = Object.getOwnPropertyDescriptor(
    proto,
    'fontSize'
  )?.get;

  danmuku.load = async function patchedLoad(...args: any[]) {
    // 顯式傳入彈幕陣列時交給原實現（呼叫方自行決定是否清除舊佇列）
    if (args[0] !== undefined) return originalLoad(...args);

    const url = danmuku.option?.danmuku;
    if (typeof url !== 'string' || !url.trim()) return danmuku;

    let xml: string;
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`彈幕請求失敗：HTTP ${response.status}`);
      }
      xml = await response.text();
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : '彈幕載入失敗';

      danmuku.art?.emit('artplayerPluginDanmuku:error', error);
      // 全螢幕時頁面級提示不可見，播放器右上角再提示一次
      pushPlayerNotice(danmuku.art, message, {
        key: 'danmaku-load-error',
        // 停留 5 秒；durationMs <= 0 才是常駐
        durationMs: 5000,
      });
      throw error;
    }

    // 復刻官方 load() 的 reset 分支：傳陣列給原實現時它不會自動清除
    try {
      danmuku.reset?.();
    } catch (_) {
      // ignore
    }
    danmuku.queue = [];
    danmuku.states = { wait: [], ready: [], emit: [], stop: [] };
    danmuku.$refs = [];
    if (danmuku.$danmuku) danmuku.$danmuku.textContent = '';

    return originalLoad(parseBilibiliDanmakuXml(xml));
  };

  /** 例項級密度節流器：按當前擋位限制真正上屏的速率 */
  const densityThrottle = createDanmakuDensityThrottle();

  // 每幀最多送多少條 ready 彈幕進入軌道測量。密集擋會有一批彈幕因配額不足
  // 反覆回到 ready，若每幀全量處理，DOM 測量會把幀率拖到幾幀每秒，反而讓
  // 上屏速率掉到個位數。
  const READY_PER_FRAME = 10;
  let readyBudget = READY_PER_FRAME;
  let readyBudgetScheduled = false;

  const takeReadyBudget = () => {
    if (!readyBudgetScheduled && typeof requestAnimationFrame === 'function') {
      readyBudgetScheduled = true;
      requestAnimationFrame(() => {
        readyBudgetScheduled = false;
        readyBudget = READY_PER_FRAME;
      });
    }
    if (readyBudget <= 0) return false;
    readyBudget -= 1;
    return true;
  };

  // wait 彈幕同樣做每幀上限：同一時間戳的彈幕成簇時，單幀會有幾百條
  // 一起進入視窗，每條都要建立/測量 DOM。超出預算的會隨時間視窗滑出，
  // 相當於按密度丟棄，屬於預期行為。
  const WAIT_PER_FRAME = 60;
  let waitBudget = WAIT_PER_FRAME;
  let waitBudgetScheduled = false;

  const takeWaitBudget = () => {
    if (!waitBudgetScheduled && typeof requestAnimationFrame === 'function') {
      waitBudgetScheduled = true;
      requestAnimationFrame(() => {
        waitBudgetScheduled = false;
        waitBudget = WAIT_PER_FRAME;
      });
    }
    if (waitBudget <= 0) return false;
    waitBudget -= 1;
    return true;
  };

  const WRAPPED_FLAG = '__moontvDensityWrapped';
  const RAW_FLAG = '__moontvRawBeforeVisible';

  const wrapBeforeVisible = (original: any) => {
    if (typeof original !== 'function') return () => true;

    // 重建播放器時 option 裡可能已經是舊例項包裝過的函式：取最底層的原始
    // 實現重新包裝，避免舊閉包繼續拿舊例項的 currentTime / 預算做判斷
    const raw = original[WRAPPED_FLAG] ? original[RAW_FLAG] : original;

    const wrapped = (danmu: any, ...rest: any[]) => {
      if (danmu?.$state === 'ready') {
        // 積壓太久的彈幕顯示出來會與畫面嚴重脫節，直接從 ready 佇列丟棄。
        // 不能用 makeWait：它會重新塞回 wait 佇列，繼續增加每幀遍歷開銷
        const current = Number(danmuku.art?.currentTime);
        const time = Number(danmu.time);
        if (
          Number.isFinite(current) &&
          Number.isFinite(time) &&
          time < current - 5
        ) {
          const ready = danmuku.states.ready;
          const index = ready.indexOf(danmu);
          if (index >= 0) ready.splice(index, 1);
          danmu.$state = 'stop';
          return false;
        }

        // ready 彈幕被拒不會丟失（仍留在 ready 佇列），可以放心限流
        if (!takeReadyBudget()) return false;
      } else if (!takeWaitBudget()) {
        // wait 彈幕超出單幀預算：隨 ±0.1 秒視窗滑出後不再顯示
        return false;
      }
      return typeof raw === 'function' ? raw(danmu, ...rest) : true;
    };
    (wrapped as any)[WRAPPED_FLAG] = true;
    (wrapped as any)[RAW_FLAG] = raw;
    return wrapped;
  };

  if (typeof danmuku.option?.beforeVisible === 'function') {
    danmuku.option.beforeVisible = wrapBeforeVisible(
      danmuku.option.beforeVisible
    );
  }

  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingFontSize: unknown;
  let draggingFontSize = false;

  const flushPersist = () => {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (pendingFontSize !== undefined) {
      danmuku.option.fontSize = pendingFontSize;
      pendingFontSize = undefined;
    }
    draggingFontSize = false;
    danmuku.art?.emit('artplayerPluginDanmuku:config', danmuku.option);
  };

  const schedulePersist = () => {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(flushPersist, 160);
  };

  const onPointerUp = () => {
    if (pendingFontSize === undefined) return;
    flushPersist();
  };

  // 滑條 onChange 會讀 danmuku.fontSize。只返回已生效字號，避免拖動中 pending 被繪製進彈幕。
  // 數字字號不再讀 player.clientHeight，以免拖動時強制佈局。
  Object.defineProperty(danmuku, 'fontSize', {
    configurable: true,
    enumerable: false,
    get() {
      const raw = danmuku.option?.fontSize;
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        return Math.round(Math.min(120, Math.max(12, raw)));
      }
      return originalFontSizeGet ? originalFontSizeGet.call(danmuku) : 25;
    },
  });

  danmuku.config = function patchedConfig(option: any, isInit = false) {
    if (!option || typeof option !== 'object') {
      return originalConfig(option, isInit);
    }

    if (typeof option.beforeVisible === 'function') {
      option = {
        ...option,
        beforeVisible: wrapBeforeVisible(option.beforeVisible),
      };
    }

    if (isInit) {
      return originalConfig(option, isInit);
    }

    const hasFontSize = option.fontSize != null;
    const hasOpacity = typeof option.opacity === 'number';
    if (!hasFontSize && !hasOpacity) {
      return originalConfig(option, isInit);
    }

    const { fontSize, opacity, ...rest } = option;
    const hasRest = Object.keys(rest).length > 0;
    const result = hasRest ? originalConfig(rest, isInit) : danmuku;

    if (hasOpacity) {
      danmuku.option.opacity = Math.min(1, Math.max(0, opacity));
      schedulePersist();
    }

    if (hasFontSize) {
      pendingFontSize = fontSize;
      draggingFontSize = true;
    }

    return result;
  };

  danmuku.postMessage = function patchedPostMessage(message: any = {}) {
    if (message?.type === 'getDanmuTop' && message.target) {
      // 拖動字號時把軌道計算交回 Worker，避免和指標事件搶主執行緒
      if (draggingFontSize) {
        return originalPostMessage(message);
      }

      const top = computeDanmuTop(message);
      const id = message.id ?? Date.now();

      // 密度節流：沒有配額時返回 undefined，官方會把彈幕放回 ready 佇列，
      // 下一幀繼續重試，因此不會像 beforeVisible 拒絕那樣被時間視窗丟掉
      // 用當前字號換算的穩定行高統計軌道，避免個別彈幕 clientHeight 抖動
      // 導致軌道數/時間槽長度反覆變化，放行速率突增
      const laneHeight = Math.max(1, (Number(danmuku.fontSize) || 25) * 1.125);
      if (
        top === undefined ||
        !densityThrottle(countDanmuLanes(message, laneHeight))
      ) {
        return Promise.resolve({ id, result: undefined });
      }

      return Promise.resolve({ id, result: top });
    }
    return originalPostMessage(message);
  };

  // Setting 會在當前同步棧裡註冊 document:pointerup；推遲到其後，才能在滑條最後一次 onChange 之後應用字號
  queueMicrotask(() => {
    danmuku.art?.on('document:pointerup', onPointerUp);
    danmuku.art?.on('document:pointercancel', onPointerUp);
  });
}

/**
 * 包裝官方彈幕外掛：在 Danmuku 例項 bind 方法時立刻改寫 config / postMessage，
 * 才能攔住設定面板滑條裡的 fontSize / opacity。
 */
export function wrapArtplayerPluginDanmuku(factory: any) {
  if (typeof factory !== 'function') return factory;

  const wrapped = (option: any) => (art: any) => {
    // 官方建構函式會立即 load() 一次。初始 danmuku 為空字串時會請求
    // 空地址（必然失敗併產生 unhandled rejection），用空陣列跳過首次請求
    const safeOption =
      option && typeof option === 'object'
        ? { ...option, danmuku: option.danmuku || [] }
        : option;

    const originalBind = Function.prototype.bind;
    Function.prototype.bind = function patchedBind(
      this: Function,
      thisArg: any,
      ...boundArgs: any[]
    ) {
      if (isDanmukuInstance(thisArg)) {
        patchDanmukuConfig(thisArg);
      }
      return originalBind.apply(this, [thisArg, ...boundArgs] as [
        any,
        ...any[]
      ]);
    };

    try {
      return factory(safeOption)(art);
    } finally {
      Function.prototype.bind = originalBind;
    }
  };

  wrapped.icons = factory.icons;
  return wrapped;
}
