/**
 * 導航欄本地設定。
 *
 * 目前僅有「自動隱藏導航欄」一項：開啟後導航欄預設收起，
 * 指標移到對應螢幕邊緣（桌面為頂部、移動端為底部）時再自動彈出，
 * 效果類似作業系統工作列的自動隱藏。
 */

/** localStorage 中儲存自動隱藏開關的鍵名 */
export const NAV_AUTO_HIDE_STORAGE_KEY = 'autoHideNav';

/** localStorage 中儲存「導航選單自定義順序」的鍵名 */
export const NAV_ORDER_STORAGE_KEY = 'navMenuOrder';

/** 設定變更時派發的自定義事件名（同一標籤頁內即時生效） */
export const NAV_SETTINGS_UPDATED_EVENT = 'navSettingsUpdated';

/** 選單順序變更時派發的自定義事件名 */
export const NAV_ORDER_UPDATED_EVENT = 'navMenuOrderUpdated';

export interface NavSettings {
  /** 是否啟用導航欄自動隱藏 */
  autoHideNav: boolean;
}

const DEFAULT_NAV_SETTINGS: NavSettings = {
  autoHideNav: false,
};

/** 讀取導航欄設定（SSR 或儲存不可用時返回預設值） */
export function loadNavSettings(): NavSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_NAV_SETTINGS };

  try {
    return {
      autoHideNav:
        window.localStorage.getItem(NAV_AUTO_HIDE_STORAGE_KEY) === 'true',
    };
  } catch {
    return { ...DEFAULT_NAV_SETTINGS };
  }
}

/**
 * 儲存導航欄設定，並通知同一標籤頁內的導航欄元件立即響應。
 * @param patch 需要更新的欄位
 * @returns 合併後的完整設定
 */
export function saveNavSettings(patch: Partial<NavSettings>): NavSettings {
  const next = { ...loadNavSettings(), ...patch };

  if (typeof window === 'undefined') return next;

  try {
    window.localStorage.setItem(
      NAV_AUTO_HIDE_STORAGE_KEY,
      String(next.autoHideNav)
    );
  } catch {
    // 隱私模式等場景寫入失敗時，本次會話內仍然保持記憶體狀態生效
  }

  window.dispatchEvent(new Event(NAV_SETTINGS_UPDATED_EVENT));
  return next;
}

/**
 * 讀取使用者自定義的選單順序（未設定或儲存不可用時返回空陣列）。
 *
 * 桌面頂部導航與移動端底部導航共用同一份順序，這樣在手機瀏覽器裡
 * 切換到"桌面版網頁"後，剛才調整的順序依然保留。
 */
export function loadNavMenuOrder(): string[] {
  if (typeof window === 'undefined') return [];

  try {
    const raw = window.localStorage.getItem(NAV_ORDER_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((key): key is string => typeof key === 'string');
  } catch {
    return [];
  }
}

/**
 * 把「當前可見項的排序結果」合併進已有順序。
 *
 * 桌面與移動端的選單集合並不完全相同（移動端多一個"搜尋"），
 * 若直接用新順序覆蓋，另一端的獨有項會丟失位置。
 * 這裡把未出現在新順序裡的舊項，插到它在舊順序中最近的相鄰項旁邊。
 */
function mergeNavOrder(nextOrder: string[], previous: string[]): string[] {
  if (previous.length === 0) return nextOrder;

  const included = new Set(nextOrder);
  const result = [...nextOrder];

  previous.forEach((key, index) => {
    if (included.has(key)) return;

    // 優先插到舊順序中"後一個已存在項"之前
    let anchor = -1;
    for (let i = index + 1; i < previous.length; i += 1) {
      const pos = result.indexOf(previous[i]);
      if (pos !== -1) {
        anchor = pos;
        break;
      }
    }
    if (anchor !== -1) {
      result.splice(anchor, 0, key);
      return;
    }

    // 否則插到"前一個已存在項"之後
    let prevAnchor = -1;
    for (let i = index - 1; i >= 0; i -= 1) {
      const pos = result.indexOf(previous[i]);
      if (pos !== -1) {
        prevAnchor = pos;
        break;
      }
    }
    if (prevAnchor === -1) result.push(key);
    else result.splice(prevAnchor + 1, 0, key);
  });

  return result;
}

/** 儲存選單順序並通知同頁導航欄立即應用 */
export function saveNavMenuOrder(order: string[]): void {
  if (typeof window === 'undefined') return;

  const merged = mergeNavOrder(order, loadNavMenuOrder());

  try {
    window.localStorage.setItem(NAV_ORDER_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // 隱私模式等寫入失敗場景：本次會話內仍可透過事件即時生效
  }

  window.dispatchEvent(new Event(NAV_ORDER_UPDATED_EVENT));
}

/** 按使用者自定義順序重排列表；未記錄的項保持原有相對順序排在末尾 */
export function applyNavMenuOrder<T>(
  items: T[],
  getKey: (item: T) => string,
  order: string[]
): T[] {
  if (order.length === 0) return items;

  const indexMap = new Map<string, number>();
  order.forEach((key, index) => indexMap.set(key, index));

  const ordered = [...items].sort((a, b) => {
    const ai = indexMap.get(getKey(a));
    const bi = indexMap.get(getKey(b));
    if (ai === undefined && bi === undefined) return 0;
    if (ai === undefined) return 1;
    if (bi === undefined) return -1;
    return ai - bi;
  });

  return ordered;
}
