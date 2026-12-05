/* eslint-disable @typescript-eslint/no-explicit-any */

'use client';

import {
  Cat,
  Clapperboard,
  Clover,
  Compass,
  Film,
  GripVertical,
  Home,
  Search,
  Trophy,
  Tv,
  UsersRound,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { memo, useEffect, useMemo, useRef, useState } from 'react';

import {
  applyNavMenuOrder,
  loadNavMenuOrder,
  NAV_ORDER_UPDATED_EVENT,
  saveNavMenuOrder,
} from '@/lib/nav-settings';

import { useNavigationLoading } from './NavigationLoadingProvider';
import useDragScroll from './useDragScroll';

interface MobileBottomNavProps {
  /**
   * 主動指定當前啟用的路徑。當未提供時，自動使用 usePathname() 獲取的路徑。
   */
  activePath?: string;
}

const MobileBottomNav = ({ activePath }: MobileBottomNavProps) => {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { startLoading } = useNavigationLoading();

  // 當前啟用路徑：優先使用傳入的 activePath，否則使用「路徑 + 查詢引數」。
  // 必須帶上查詢引數，否則 /douban?type=xxx 這類導航項永遠無法匹配到啟用狀態。
  const searchQuery = searchParams?.toString() ?? '';
  const currentActive =
    activePath ?? (searchQuery ? `${pathname}?${searchQuery}` : pathname);

  const [navItems] = useState([
    { icon: Home, label: '首頁', href: '/' },
    { icon: Search, label: '搜尋', href: '/search' },
    {
      icon: Film,
      label: '電影',
      href: '/douban?type=movie',
    },
    {
      icon: Tv,
      label: '影集',
      href: '/douban?type=tv',
    },
    {
      icon: Clapperboard,
      label: '短劇',
      href: '/douban?type=short',
    },
    {
      icon: Compass,
      label: '紀錄片',
      href: '/douban?type=doc',
    },
    {
      icon: Cat,
      label: '動畫',
      href: '/douban?type=anime',
    },
    {
      icon: Clover,
      label: '綜藝',
      href: '/douban?type=show',
    },
    {
      icon: Trophy,
      label: '榜單',
      href: '/ranking',
    },
    {
      icon: UsersRound,
      label: '觀影室',
      href: '/watch-room',
    },
  ]);

  // 檢查是否啟用簡潔模式 - 使用狀態管理
  const [simpleMode, setSimpleMode] = useState(false);
  const [isClient, setIsClient] = useState(false);
  // 使用者自定義的底部導航順序（長按拖動調整後持久化）
  const [menuOrder, setMenuOrder] = useState<string[]>([]);

  // 橫向滾動容器 + 長按拖動排序
  const [showHint, setShowHint] = useState(false);
  const hintTimerRef = useRef<number | null>(null);

  const {
    containerRef,
    isReordering,
    isLongPressing,
    handleClickCapture,
    updateScrollState,
  } = useDragScroll<HTMLUListElement>({
    onReorder: (order) => {
      setMenuOrder(order);
      // 與桌面端共用同一份順序（儲存時自動合併兩端獨有的選單項）
      saveNavMenuOrder(order);
    },
  });

  useEffect(() => {
    setIsClient(true);
    if (typeof window !== 'undefined') {
      const savedSimpleMode = localStorage.getItem('simpleMode');
      if (savedSimpleMode !== null) {
        setSimpleMode(JSON.parse(savedSimpleMode));
      }
    }
    setMenuOrder(loadNavMenuOrder());
    const onOrderUpdated = () => setMenuOrder(loadNavMenuOrder());
    window.addEventListener(NAV_ORDER_UPDATED_EVENT, onOrderUpdated);
    return () =>
      window.removeEventListener(NAV_ORDER_UPDATED_EVENT, onOrderUpdated);
  }, []);

  // 簡潔模式下只保留首頁 / 搜尋 / 觀影室，再套用自定義順序
  const visibleItems = useMemo(
    () =>
      applyNavMenuOrder(
        navItems.filter(
          (item) =>
            !simpleMode || ['/', '/search', '/watch-room'].includes(item.href)
        ),
        (item) => item.href,
        menuOrder
      ),
    [navItems, simpleMode, menuOrder]
  );

  // 排序前後項數變化時重新整理溢位提示狀態
  useEffect(() => {
    updateScrollState();
  }, [visibleItems.length, updateScrollState]);

  // 首次進入時給一次「長按可調整順序」的引導（觸屏沒有 hover，必須主動提示）
  useEffect(() => {
    if (!isClient || menuOrder.length > 0) return;
    if (typeof window === 'undefined') return;

    const seenKey = 'navBottomReorderHintSeen';
    if (window.sessionStorage.getItem(seenKey) === 'true') return;

    setShowHint(true);
    hintTimerRef.current = window.setTimeout(() => {
      setShowHint(false);
      try {
        window.sessionStorage.setItem(seenKey, 'true');
      } catch {
        /* 忽略儲存異常 */
      }
    }, 5200);

    return () => {
      if (hintTimerRef.current !== null) {
        window.clearTimeout(hintTimerRef.current);
        hintTimerRef.current = null;
      }
    };
  }, [isClient, menuOrder.length]);

  // 一旦開始長按或排序，就不再顯示引導
  useEffect(() => {
    if (isLongPressing || isReordering) {
      setShowHint(false);
      try {
        window.sessionStorage.setItem('navBottomReorderHintSeen', 'true');
      } catch {
        /* 忽略儲存異常 */
      }
    }
  }, [isLongPressing, isReordering]);

  const isActive = (href: string) => {
    // 解碼URL以進行正確的比較
    const decodedActive = decodeURIComponent(currentActive);
    const decodedItemHref = decodeURIComponent(href);

    const [itemPath, itemQuery = ''] = decodedItemHref.split('?');
    const [activePath, activeQuery = ''] = decodedActive.split('?');

    // 帶查詢引數的導航項（如 /douban?type=movie）：先看完全匹配，
    // 再看路徑一致且 type 一致（查詢引數順序可能不同）
    if (itemQuery) {
      if (decodedActive === decodedItemHref) return true;
      if (activePath !== itemPath) return false;
      const itemType = itemQuery.match(/type=([^&]+)/)?.[1] ?? '';
      const activeType =
        activeQuery.match(/type=([^&]+)/)?.[1] ??
        // /douban 未攜帶 type 時，頁面預設展示電影
        (itemPath === '/douban' ? 'movie' : '');
      return itemType !== '' && itemType === activeType;
    }

    // 不帶查詢引數的導航項（如 /、/search、/ranking）：路徑一致即視為啟用
    return activePath === itemPath;
  };

  return (
    <nav
      className='mobile-bottom-nav md:hidden fixed left-0 right-0 z-[600] bg-white border-t border-gray-300 dark:bg-gray-900 dark:border-gray-700 overflow-hidden'
      style={{
        /* 緊貼視口底部，同時在內部留出安全區高度 */
        bottom: 0,
        paddingBottom: 'env(safe-area-inset-bottom)',
        minHeight: 'calc(3.5rem + env(safe-area-inset-bottom))',
      }}
    >
      <ul
        ref={containerRef}
        className={`mobile-bottom-nav__list flex items-center overflow-x-auto scrollbar-hide${
          isReordering ? ' is-reordering' : ''
        }`}
        onClickCapture={handleClickCapture}
        onDragStart={(event) => event.preventDefault()}
        data-reordering={isReordering}
      >
        {visibleItems.map((item) => {
          const active = isActive(item.href);

          // 簡潔模式下只顯示首頁和搜尋，但在伺服器端渲染時先不渲染
          if (!isClient) {
            return null; // 伺服器端渲染時不顯示任何內容，避免閃爍
          }

          return (
            <li
              key={item.href}
              data-nav-key={item.href}
              className='flex-shrink-0'
              style={{
                width: simpleMode ? '50vw' : '20vw',
                minWidth: simpleMode ? '50vw' : '20vw',
              }}
            >
              <Link
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className='mobile-bottom-nav__link relative flex flex-col items-center justify-center w-full h-14 gap-1 text-xs'
                onClick={() => {
                  // 如果不是當前啟用的連結，則觸發載入動畫
                  if (!active) {
                    startLoading();
                  }
                }}
              >
                {/* 拖動把手：觸屏沒有 hover，常顯淡色提示可以長按拖動排序 */}
                <GripVertical
                  aria-hidden
                  className='top-nav__drag-handle h-2.5 w-2.5 absolute top-0.5 right-1'
                />
                <item.icon
                  className={`h-6 w-6 ${
                    active
                      ? 'text-blue-800 dark:text-blue-200'
                      : 'text-gray-500 dark:text-gray-400'
                  }`}
                />
                <span
                  className={
                    active
                      ? 'text-blue-800 dark:text-blue-200'
                      : 'text-gray-600 dark:text-gray-300'
                  }
                >
                  {item.label}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>

      {/* 首次進入的引導：長按可拖動調整順序 */}
      {showHint && !isReordering && (
        <div className='top-nav__scroll-hint' role='status'>
          <span>
            <b>長按選單</b>可拖動調整順序
          </span>
        </div>
      )}

      {/* 長按等待中：提示繼續按住 */}
      {isLongPressing && !isReordering && (
        <div
          className='top-nav__reorder-tip top-nav__reorder-tip--pressing'
          role='status'
        >
          繼續按住，可拖動調整順序
        </div>
      )}

      {/* 排序中的狀態提示 */}
      {isReordering && (
        <div className='top-nav__reorder-tip' role='status'>
          拖到目標位置後鬆開，即可儲存
        </div>
      )}
    </nav>
  );
};

// 使用 React.memo 最佳化，避免父元件更新時導致不必要的重新渲染
export default memo(MobileBottomNav);
