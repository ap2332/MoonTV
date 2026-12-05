/* eslint-disable @typescript-eslint/no-explicit-any */
'use client';
import {
  Cat,
  Clapperboard,
  Clover,
  Compass,
  Download,
  Film,
  GripVertical,
  History,
  Home,
  Search,
  Trash2,
  Trophy,
  Tv,
  UsersRound,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { memo, useEffect, useRef, useState } from 'react';

import {
  addSearchHistory,
  clearSearchHistory,
  deleteSearchHistory,
  getSearchHistory,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import {
  applyNavMenuOrder,
  loadNavMenuOrder,
  NAV_ORDER_UPDATED_EVENT,
  saveNavMenuOrder,
} from '@/lib/nav-settings';

import { useNavigationLoading } from './NavigationLoadingProvider';
import NavScrollContainer from './NavScrollContainer';
import SearchSuggestions from './SearchSuggestions';
import { useSite } from './SiteProvider';
import SourceSelector from './SourceSelector';
import { ThemeToggle } from './ThemeToggle';
import useNavAutoHide from './useNavAutoHide';
import { UserMenu } from './UserMenu';
interface TopNavProps {
  activePath?: string;
}
const TopNav = ({ activePath }: TopNavProps) => {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { siteName } = useSite();
  const { startLoading } = useNavigationLoading();
  const [active, setActive] = useState(activePath || '/');
  const [searchQuery, setSearchQuery] = useState('');
  const [showSuggestions, setShowSuggestions] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [searchSources, setSearchSources] = useState<string[]>([]);
  const [openFilter, setOpenFilter] = useState<string | null>(null);
  const [searchHistory, setSearchHistory] = useState<string[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const historyPopupRef = useRef<HTMLDivElement>(null);
  const [showSearchBar, setShowSearchBar] = useState(false);
  const searchBarRef = useRef<HTMLDivElement>(null);
  const [downloadTaskCount, setDownloadTaskCount] = useState(0);
  const [simpleMode, setSimpleMode] = useState(false);
  const [isClient, setIsClient] = useState(false);
  // 使用者自定義的選單順序（長按拖動調整後持久化到 localStorage）
  const [menuOrder, setMenuOrder] = useState<string[]>([]);
  // 自動隱藏導航欄（僅桌面端）：預設收起，指標移到螢幕頂部邊緣時展開
  const {
    enabled: autoHideNav,
    hidden: autoHideNavHidden,
    navRef,
  } = useNavAutoHide();
  useEffect(() => {
    const updateTaskCount = () => {
      if (typeof window === 'undefined') return;
      const saved = localStorage.getItem('downloadTasks');
      if (!saved) {
        setDownloadTaskCount(0);
        return;
      }
      try {
        const tasks = JSON.parse(saved) as { status: string }[];
        setDownloadTaskCount(
          tasks.filter(
            (t) =>
              t.status === 'downloading' ||
              t.status === 'paused' ||
              t.status === 'waiting' ||
              t.status === 'error'
          ).length
        );
      } catch {
        setDownloadTaskCount(0);
      }
    };
    updateTaskCount();
    const handler = () => updateTaskCount();
    window.addEventListener('storage', handler);
    window.addEventListener('downloadTasksUpdated', handler as EventListener);
    return () => {
      window.removeEventListener('storage', handler);
      window.removeEventListener(
        'downloadTasksUpdated',
        handler as EventListener
      );
    };
  }, []);
  useEffect(() => {
    setIsClient(true);
    if (typeof window !== 'undefined') {
      const s = localStorage.getItem('simpleMode');
      if (s !== null) setSimpleMode(JSON.parse(s));
    }
    // 讀取自定義選單順序，並訂閱同標籤頁內的排序變更
    setMenuOrder(loadNavMenuOrder());
    const onOrderUpdated = () => setMenuOrder(loadNavMenuOrder());
    window.addEventListener(NAV_ORDER_UPDATED_EVENT, onOrderUpdated);
    getSearchHistory().then(setSearchHistory);
    const unsubscribe = subscribeToDataUpdates(
      'searchHistoryUpdated',
      setSearchHistory
    );
    return () => {
      window.removeEventListener(NAV_ORDER_UPDATED_EVENT, onOrderUpdated);
      unsubscribe();
    };
  }, []);
  useEffect(() => {
    if (activePath) {
      setActive(activePath);
    } else {
      const qs = searchParams.toString();
      setActive(qs ? `${pathname}?${qs}` : pathname);
    }
  }, [activePath, pathname, searchParams]);
  useEffect(() => {
    if (pathname === '/search') {
      const q = searchParams.get('q');
      setSearchQuery(q ? decodeURIComponent(q) : '');
      const src = searchParams.get('sources');
      if (src) setSearchSources(src.split(','));
    }
  }, [pathname, searchParams]);
  /* ★ 導航左側選單：含「首頁」，key 用於長按拖動排序後的順序持久化 */
  const allMenuItems = [
    { icon: Home, label: '首頁', href: '/', isHome: true },
    { icon: Film, label: '電影', href: '/douban?type=movie', isHome: false },
    { icon: Tv, label: '影集', href: '/douban?type=tv', isHome: false },
    {
      icon: Clapperboard,
      label: '短劇',
      href: '/douban?type=short',
      isHome: false,
    },
    { icon: Compass, label: '紀錄片', href: '/douban?type=doc', isHome: false },
    { icon: Cat, label: '動畫', href: '/douban?type=anime', isHome: false },
    { icon: Clover, label: '綜藝', href: '/douban?type=show', isHome: false },
    { icon: Trophy, label: '榜單', href: '/ranking', isHome: false },
    { icon: UsersRound, label: '觀影室', href: '/watch-room', isHome: false },
  ];
  /* 簡潔模式：僅保留首頁與觀影室 */
  const visibleMenuItems = allMenuItems.filter((item) =>
    item.isHome ? !simpleMode : !simpleMode || item.href === '/watch-room'
  );
  /* 套用使用者自定義順序（未記錄順序的項保持原始相對順序排在後面） */
  const orderedMenuItems = applyNavMenuOrder(
    visibleMenuItems,
    (item) => item.href,
    menuOrder
  );
  /* 長按拖動結束後儲存新順序 */
  const handleMenuReorder = (order: string[]) => {
    setMenuOrder(order);
    saveNavMenuOrder(order);
  };
  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;
    addSearchHistory(q);
    if (pathname !== '/search') startLoading();
    const p = new URLSearchParams();
    p.set('q', q);
    if (searchSources.length > 0) p.set('sources', searchSources.join(','));
    router.push(`/search?${p.toString()}`);
    setShowSuggestions(false);
    setShowHistory(false);
  };
  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
    setShowSuggestions(e.target.value.trim().length > 0);
    setShowHistory(false);
  };
  const handleSuggestionSelect = (s: string) => {
    setSearchQuery(s);
    setShowSuggestions(false);
    setShowHistory(false);
    addSearchHistory(s);
    if (pathname !== '/search') startLoading();
    const p = new URLSearchParams();
    p.set('q', s);
    if (searchSources.length > 0) p.set('sources', searchSources.join(','));
    router.push(`/search?${p.toString()}`);
  };
  const handleInputFocus = () => {
    if (searchQuery.trim().length > 0) setShowSuggestions(true);
    setShowHistory(false);
  };
  const clearSearch = () => {
    setSearchQuery('');
    setShowSuggestions(false);
    searchInputRef.current?.focus();
  };
  const handleHistoryClick = (item: string) => {
    setSearchQuery(item);
    setShowHistory(false);
    addSearchHistory(item);
    if (pathname !== '/search') startLoading();
    const p = new URLSearchParams();
    p.set('q', item);
    if (searchSources.length > 0) p.set('sources', searchSources.join(','));
    router.push(`/search?${p.toString()}`);
  };
  const handleDeleteHistory = async (item: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await deleteSearchHistory(item);
  };
  const handleClearAllHistory = async () => {
    await clearSearchHistory();
    setShowHistory(false);
  };
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      // 搜尋源設定彈出視窗透過 Portal 掛在 body 上，點擊其內部不應關閉搜尋欄
      const target = e.target as Element | null;
      if (target?.closest?.('[data-source-settings-modal]')) return;
      if (
        showSearchBar &&
        searchBarRef.current &&
        !searchBarRef.current.contains(e.target as Node)
      ) {
        setShowSearchBar(false);
        setOpenFilter(null);
        setShowHistory(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showSearchBar, openFilter, showHistory]);
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (
        showHistory &&
        historyPopupRef.current &&
        historyButtonRef.current &&
        !historyPopupRef.current.contains(e.target as Node) &&
        !historyButtonRef.current.contains(e.target as Node)
      ) {
        setShowHistory(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showHistory]);
  /* ★ 搜尋欄：items-stretch 讓源選擇器與輸入框等高，不再各自決定高度 */
  const searchBarContent = (
    <div
      className='top-nav__search flex items-stretch'
      ref={searchBarRef}
      style={{ width: 'var(--nav-search-w)' }}
    >
      <div className='flex-shrink-0 h-full flex items-center'>
        <SourceSelector
          selectedSources={searchSources}
          onChange={setSearchSources}
          openFilter={openFilter}
          setOpenFilter={setOpenFilter}
          size='compact'
        />
      </div>
      <div className='relative flex-1'>
        <form onSubmit={handleSearch} className='relative h-full'>
          <Search className='top-nav__search-icon absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500' />
          <input
            ref={searchInputRef}
            type='text'
            value={searchQuery}
            onChange={handleInputChange}
            onFocus={handleInputFocus}
            placeholder='搜尋電影、電視劇...'
            className='top-nav__searchbox w-full h-full rounded-r-lg rounded-l-none bg-gray-100/80 py-2 pl-9 pr-9 text-gray-700 focus:outline-none focus:ring-2 focus:ring-green-400 focus:bg-white transition-all duration-200 border border-gray-200/50 border-l-0 dark:bg-gray-800 dark:text-gray-300 dark:focus:bg-gray-700 dark:border-gray-700'
          />
          <div className='absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1 h-full justify-end'>
            {searchQuery && (
              <button
                type='button'
                onClick={clearSearch}
                className='text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors flex-shrink-0'
              >
                <X className='top-nav__icon' />
              </button>
            )}
            <button
              ref={historyButtonRef}
              type='button'
              onClick={() => setShowHistory((v) => !v)}
              className='text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors relative flex-shrink-0'
              title='搜尋紀錄'
            >
              <History className='top-nav__icon' />
              {searchHistory.length > 0 && (
                <span className='top-nav__badge w-2 h-2 bg-green-500 rounded-full' />
              )}
            </button>
          </div>
          <SearchSuggestions
            query={searchQuery}
            isVisible={showSuggestions}
            onSelect={handleSuggestionSelect}
            onClose={() => setShowSuggestions(false)}
          />
        </form>
        {showHistory && searchHistory.length > 0 && (
          <div
            ref={historyPopupRef}
            className='absolute top-full right-0 mt-2 w-full min-w-[280px] max-w-[420px] bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg max-h-96 overflow-y-auto z-50'
          >
            <div className='p-3 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between'>
              <h3 className='text-sm font-semibold text-gray-700 dark:text-gray-300'>
                搜尋紀錄
              </h3>
              <button
                onClick={handleClearAllHistory}
                className='text-xs text-gray-500 hover:text-red-500 dark:text-gray-400 dark:hover:text-red-500 transition-colors'
              >
                清除全部
              </button>
            </div>
            <div className='p-2'>
              {searchHistory.map((item, i) => (
                <div
                  key={`history-${item}-${i}`}
                  className='group flex items-center justify-between px-3 py-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors cursor-pointer'
                  onClick={() => handleHistoryClick(item)}
                >
                  <span className='text-sm text-gray-700 dark:text-gray-300 truncate flex-1'>
                    {item}
                  </span>
                  <button
                    onClick={(e) => handleDeleteHistory(item, e)}
                    className='ml-2 text-gray-400 hover:text-red-500 dark:text-gray-500 dark:hover:text-red-500 transition-colors'
                    title='刪除'
                  >
                    <Trash2 className='h-3 w-3' />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
  /* ★ 搜尋觸發按鈕：使用剛性尺寸，展開/收起不影響佈局 */
  const searchButton = (
    <button
      onClick={() => {
        setShowSearchBar(true);
        setTimeout(() => searchInputRef.current?.focus(), 300);
      }}
      className='top-nav__search-trigger text-gray-700 hover:bg-gray-100/50 hover:text-green-600 rounded-lg transition-colors duration-200 dark:text-gray-300 dark:hover:text-green-400 dark:hover:bg-gray-700/50 flex-shrink-0'
      title='搜尋'
    >
      <Search className='top-nav__icon' />
    </button>
  );
  return (
    <>
      <header
        ref={(element) => {
          navRef.current = element;
        }}
        className={`top-nav hidden md:block z-50 w-full bg-white border-b border-gray-300 dark:bg-gray-900 dark:border-gray-700 ${
          autoHideNav
            ? 'fixed left-0 right-0 top-0 transition-[transform,opacity] duration-300 ease-out will-change-transform'
            : 'sticky top-0'
        } ${
          autoHideNav && autoHideNavHidden
            ? '-translate-y-full opacity-0 pointer-events-none'
            : 'translate-y-0 opacity-100'
        }`}
      >
        <div className='top-nav__inner mx-auto h-full flex items-center'>
          {simpleMode ? (
            <div className='absolute left-1/2 transform -translate-x-1/2'>
              <Link
                href='/'
                className='flex items-center justify-center select-none hover:opacity-80 transition-opacity duration-200'
                onClick={() => {
                  if (active !== '/') startLoading();
                }}
              >
                <span className='top-nav__logo font-bold text-slate-800 dark:text-slate-100'>
                  {siteName}
                </span>
              </Link>
            </div>
          ) : (
            <Link
              href='/'
              className='flex items-center justify-center select-none hover:opacity-80 transition-opacity duration-200 flex-shrink-0'
              onClick={() => {
                if (active !== '/') startLoading();
              }}
            >
              <span className='top-nav__logo font-bold text-slate-800 dark:text-slate-100'>
                {siteName}
              </span>
            </Link>
          )}
          {/* ★ 左側選單統一放進固定最大寬度的橫向滾動容器：
              超出部分隱藏並可拖拽 / 滑動檢視，長按選單項還能拖動調整順序 */}
          <NavScrollContainer
            className='top-nav__menu-scroll'
            activeKey={active}
            scrollIntoViewSelector='[data-active="true"]'
            onReorder={handleMenuReorder}
          >
            <nav className='flex items-center gap-1'>
              {isClient &&
                orderedMenuItems.map((item) => {
                  const typeMatch = item.href.match(/type=([^&]+)/)?.[1];
                  const decodedActive = decodeURIComponent(active);
                  const decodedHref = decodeURIComponent(item.href);
                  const isActive = item.isHome
                    ? decodedActive === '/'
                    : decodedActive === decodedHref ||
                      (item.href === '/watch-room' &&
                        decodedActive.startsWith('/watch-room')) ||
                      (!!typeMatch &&
                        decodedActive.startsWith('/douban') &&
                        decodedActive.includes(`type=${typeMatch}`));
                  const Icon = item.icon;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      data-nav-key={item.href}
                      onClick={() => {
                        if (!isActive) startLoading();
                        setActive(item.href);
                      }}
                      data-active={isActive}
                      title='長按可拖動調整位置'
                      className='top-nav__link top-nav__link--sortable group relative flex items-center gap-2 border-b-2 border-transparent text-gray-700 hover:bg-gray-100 hover:text-blue-800 data-[active=true]:border-blue-700 data-[active=true]:text-blue-800 font-medium transition-colors duration-200 dark:text-gray-300 dark:hover:text-blue-200 dark:hover:bg-gray-800 dark:data-[active=true]:border-blue-300 dark:data-[active=true]:text-blue-200'
                    >
                      <Icon className='top-nav__icon' />
                      <span className='top-nav__text'>{item.label}</span>
                      {/* 拖動把手：懸停選單欄時浮現，暗示可以長按拖動排序 */}
                      <GripVertical
                        aria-hidden
                        className='top-nav__drag-handle h-3 w-3 absolute -right-0.5 top-1/2 -translate-y-1/2'
                      />
                    </Link>
                  );
                })}
            </nav>
          </NavScrollContainer>
          <div className='ml-auto flex items-center justify-end flex-shrink-0'>
            {showSearchBar && searchBarContent}
            {!showSearchBar && searchButton}
          </div>
          {/* ========== 【已修復區域】 ========== */}
          <div className='flex items-center gap-1 flex-shrink-0 ml-2'>
            <button
              onClick={() => {
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new Event('showDownloadManager'));
                }
              }}
              className='top-nav__btn-rigid text-gray-700 hover:bg-gray-100/50 hover:text-green-600 rounded-lg transition-colors duration-200 dark:text-gray-300 dark:hover:text-green-400 dark:hover:bg-gray-700/50'
              title='下載管理器'
            >
              <Download className='top-nav__icon' />
              {downloadTaskCount > 0 && (
                <span className='top-nav__badge bg-red-500 text-white text-[10px] font-bold rounded-full h-4 w-4 flex items-center justify-center'>
                  {downloadTaskCount > 99 ? '99+' : downloadTaskCount}
                </span>
              )}
            </button>
            {/* 外層改為div，移除onClick，ThemeToggle自帶button與切換邏輯 */}
            <div className='top-nav__btn-rigid' title='切換主題'>
              <ThemeToggle />
            </div>
            <div className='top-nav__btn-rigid'>
              <UserMenu />
            </div>
          </div>
          {/* ==================================== */}
        </div>
      </header>
      {/* 自動隱藏時導航欄脫離檔案流，用佔位高度跟隨顯隱，讓頁面內容一起上移 / 下移 */}
      {autoHideNav && (
        <div
          aria-hidden
          className='hidden md:block overflow-hidden transition-[height] duration-300 ease-out'
          style={{ height: autoHideNavHidden ? 0 : 'var(--nav-h)' }}
        />
      )}
    </>
  );
};
export default memo(TopNav);
