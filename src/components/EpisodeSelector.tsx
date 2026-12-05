/* eslint-disable @next/next/no-img-element */

import { useRouter } from 'next/navigation';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { SearchResult } from '@/lib/types';
import { getVideoResolutionFromM3u8, processImageUrl } from '@/lib/utils';

// 定義影片資訊型別
interface VideoInfo {
  quality: string;
  loadSpeed: string;
  pingTime: number;
  hasError?: boolean; // 新增錯誤狀態標識
}

interface EpisodeSelectorProps {
  /** 總集數 */
  totalEpisodes: number;
  /** 影集標題 */
  episodes_titles: string[];
  /** 每頁顯示多少集，預設 50 */
  episodesPerPage?: number;
  /** 當前選中的集數（1 開始） */
  value?: number;
  /** 使用者點擊選集後的回撥 */
  onChange?: (episodeNumber: number) => void;
  /** 換源相關 */
  onSourceChange?: (source: string, id: string, title: string) => void;
  currentSource?: string;
  currentId?: string;
  videoTitle?: string;
  videoYear?: string;
  availableSources?: SearchResult[];
  sourceSearchLoading?: boolean;
  sourceSearchError?: string | null;
  /** 預計算的測速結果，避免重複測速 */
  precomputedVideoInfo?: Map<string, VideoInfo>;
  /** 優選播放源相關 */
  preferBestSource?: (
    sources: SearchResult[],
    isCancelled?: () => boolean
  ) => Promise<SearchResult>;
  setLoading: (loading: boolean) => void;
  /** 設定影片是否正在載入中的狀態 */
  setIsVideoLoading: (loading: boolean) => void;
  /** 設定影片載入階段的狀態 */
  setVideoLoadingStage: (
    stage: 'initing' | 'sourceChanging' | 'optimizing'
  ) => void;
  /**
   * 共同觀影室內容。傳入後在「換源」右側顯示「一起看」分段；
   * 不傳時元件行為與上游完全一致（其他呼叫方不受影響）。
   */
  watchRoomSlot?: React.ReactNode;
}

/**
 * 選集元件，支援分頁、自動滾動聚焦當前分頁標籤，以及換源功能。
 */
const EpisodeSelector: React.FC<EpisodeSelectorProps> = ({
  totalEpisodes,
  episodes_titles,
  episodesPerPage = 50,
  value = 1,
  onChange,
  onSourceChange,
  currentSource,
  currentId,
  videoTitle,
  availableSources = [],
  sourceSearchLoading = false,
  sourceSearchError = null,
  precomputedVideoInfo,
  preferBestSource,
  setLoading,
  setIsVideoLoading: _setIsVideoLoading,
  setVideoLoadingStage: _setVideoLoadingStage,
  watchRoomSlot,
}) => {
  const router = useRouter();
  const pageCount = Math.ceil(totalEpisodes / episodesPerPage);

  // 儲存每個源的影片資訊
  const [videoInfoMap, setVideoInfoMap] = useState<Map<string, VideoInfo>>(
    new Map()
  );
  const [attemptedSources, setAttemptedSources] = useState<Set<string>>(
    new Set()
  );

  // 使用 ref 來避免閉包問題
  const attemptedSourcesRef = useRef<Set<string>>(new Set());
  const videoInfoMapRef = useRef<Map<string, VideoInfo>>(new Map());

  // 同步狀態到 ref
  useEffect(() => {
    attemptedSourcesRef.current = attemptedSources;
  }, [attemptedSources]);

  useEffect(() => {
    videoInfoMapRef.current = videoInfoMap;
  }, [videoInfoMap]);

  // 主要的 tab 狀態：'episodes' / 'sources' / 'watchroom'
  // 當只有一集時預設展示 "換源"，並隱藏 "選集" 標籤
  const [activeTab, setActiveTab] = useState<
    'episodes' | 'sources' | 'watchroom'
  >(totalEpisodes > 1 ? 'episodes' : 'sources');

  // 邀請連結（URL 帶 ?room=）開啟時自動落到「一起看」Tab。
  // 用 effect 而非 useState 初始化，避免 SSR / hydration 時兩端計算不一致；
  // 用 ref 保證只判一次——slot 是 React element，每次 render 引用都會變，
  // 否則會把使用者手動切走的 Tab 反覆拉回來。
  const autoSwitchedRef = useRef(false);
  useEffect(() => {
    if (!watchRoomSlot || autoSwitchedRef.current) return;
    autoSwitchedRef.current = true;
    if (typeof window === 'undefined') return;
    if (!new URLSearchParams(window.location.search).has('room')) return;
    setActiveTab('watchroom');
  }, [watchRoomSlot]);

  // 當前分頁索引（0 開始）
  const initialPage = Math.floor((value - 1) / episodesPerPage);
  const [currentPage, setCurrentPage] = useState<number>(initialPage);

  // 是否倒序顯示
  const [descending, setDescending] = useState<boolean>(false);
  // 優選播放源載入狀態
  const [isOptimizing, setIsOptimizing] = useState<boolean>(false);
  // 取消優選標誌
  const cancelOptimizationRef = useRef<boolean>(false);

  // 根據 descending 狀態計算實際顯示的分頁索引
  const displayPage = useMemo(() => {
    if (descending) {
      return pageCount - 1 - currentPage;
    }
    return currentPage;
  }, [currentPage, descending, pageCount]);

  // 獲取影片資訊的函式 - 移除 attemptedSources 依賴避免不必要的重新建立
  const getVideoInfo = useCallback(async (source: SearchResult) => {
    const sourceKey = `${source.source}-${source.id}`;

    // 使用 ref 獲取最新的狀態，避免閉包問題
    if (attemptedSourcesRef.current.has(sourceKey)) {
      return;
    }

    // 獲取第一集的URL
    if (!source.episodes || source.episodes.length === 0) {
      return;
    }
    const episodeUrl =
      source.episodes.length > 1 ? source.episodes[1] : source.episodes[0];

    // 標記為已嘗試
    setAttemptedSources((prev) => new Set(prev).add(sourceKey));

    try {
      const info = await getVideoResolutionFromM3u8(episodeUrl);
      setVideoInfoMap((prev) => new Map(prev).set(sourceKey, info));
    } catch (error) {
      // 失敗時儲存錯誤狀態
      setVideoInfoMap((prev) =>
        new Map(prev).set(sourceKey, {
          quality: '錯誤',
          loadSpeed: '未知',
          pingTime: 0,
          hasError: true,
        })
      );
    }
  }, []);

  // 當有預計算結果時，先合併到videoInfoMap中
  useEffect(() => {
    if (precomputedVideoInfo && precomputedVideoInfo.size > 0) {
      // 原子性地更新兩個狀態，避免時序問題
      setVideoInfoMap((prev) => {
        const newMap = new Map(prev);
        precomputedVideoInfo.forEach((value, key) => {
          newMap.set(key, value);
        });
        return newMap;
      });

      setAttemptedSources((prev) => {
        const newSet = new Set(prev);
        precomputedVideoInfo.forEach((info, key) => {
          if (!info.hasError) {
            newSet.add(key);
          }
        });
        return newSet;
      });

      // 同步更新 ref，確保 getVideoInfo 能立即看到更新
      precomputedVideoInfo.forEach((info, key) => {
        if (!info.hasError) {
          attemptedSourcesRef.current.add(key);
        }
      });
    }
  }, [precomputedVideoInfo]);

  // 讀取本地“優選和測速”開關，預設開啟
  const [optimizationEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('enableOptimization');
      if (saved !== null) {
        try {
          return JSON.parse(saved);
        } catch {
          /* ignore */
        }
      }
    }
    return true;
  });

  // 當切換到換源tab並且有源資料時，非同步獲取影片資訊 - 移除 attemptedSources 依賴避免迴圈觸發
  useEffect(() => {
    const fetchVideoInfosInBatches = async () => {
      if (
        !optimizationEnabled || // 若關閉測速則直接退出
        activeTab !== 'sources' ||
        availableSources.length === 0
      )
        return;

      // 篩選出尚未測速的播放源
      const pendingSources = availableSources.filter((source) => {
        const sourceKey = `${source.source}-${source.id}`;
        return !attemptedSourcesRef.current.has(sourceKey);
      });

      if (pendingSources.length === 0) return;

      const batchSize = Math.ceil(pendingSources.length / 2);

      for (let start = 0; start < pendingSources.length; start += batchSize) {
        const batch = pendingSources.slice(start, start + batchSize);
        await Promise.all(batch.map(getVideoInfo));
      }
    };

    fetchVideoInfosInBatches();
    // 依賴項保持與之前一致
  }, [activeTab, availableSources, getVideoInfo, optimizationEnabled]);

  // 升序分頁標籤
  const categoriesAsc = useMemo(() => {
    return Array.from({ length: pageCount }, (_, i) => {
      const start = i * episodesPerPage + 1;
      const end = Math.min(start + episodesPerPage - 1, totalEpisodes);
      return { start, end };
    });
  }, [pageCount, episodesPerPage, totalEpisodes]);

  // 根據 descending 狀態決定分頁標籤的排序和內容
  const categories = useMemo(() => {
    if (descending) {
      // 倒序時，label 也倒序顯示
      return [...categoriesAsc]
        .reverse()
        .map(({ start, end }) => `${end}-${start}`);
    }
    return categoriesAsc.map(({ start, end }) => `${start}-${end}`);
  }, [categoriesAsc, descending]);

  const categoryContainerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // 當分頁切換時，將啟用的分頁標籤滾動到視口中間
  useEffect(() => {
    const btn = buttonRefs.current[displayPage];
    const container = categoryContainerRef.current;
    if (btn && container) {
      // 手動計算滾動位置，只滾動分頁標籤容器
      const containerRect = container.getBoundingClientRect();
      const btnRect = btn.getBoundingClientRect();
      const scrollLeft = container.scrollLeft;

      // 計算按鈕相對於容器的位置
      const btnLeft = btnRect.left - containerRect.left + scrollLeft;
      const btnWidth = btnRect.width;
      const containerWidth = containerRect.width;

      // 計算目標滾動位置，使按鈕居中
      const targetScrollLeft = btnLeft - (containerWidth - btnWidth) / 2;

      // 平滑滾動到目標位置
      container.scrollTo({
        left: targetScrollLeft,
        behavior: 'smooth',
      });
    }
  }, [displayPage, pageCount]);

  // 處理換源tab點擊，只在點擊時才搜尋
  const handleSourceTabClick = () => {
    setActiveTab('sources');
  };

  const handleCategoryClick = useCallback(
    (index: number) => {
      if (descending) {
        // 在倒序時，需要將顯示索引轉換為實際索引
        setCurrentPage(pageCount - 1 - index);
      } else {
        setCurrentPage(index);
      }
    },
    [descending, pageCount]
  );

  const handleEpisodeClick = useCallback(
    (episodeNumber: number) => {
      onChange?.(episodeNumber);
    },
    [onChange]
  );

  const handleSourceClick = useCallback(
    (source: SearchResult) => {
      if (!source || !source.source || !source.id) return;
      // 確保傳遞完整的引數
      onSourceChange?.(
        source.source,
        source.id,
        source.title || source.source_name || ''
      );
    },
    [onSourceChange]
  );

  const currentStart = currentPage * episodesPerPage + 1;
  const currentEnd = Math.min(
    currentStart + episodesPerPage - 1,
    totalEpisodes
  );

  // 分段控制元件式 Tab 樣式：選中態為白色膠囊，未選中態保持透明
  const tabClass = (active: boolean) =>
    `flex-1 cursor-pointer rounded-lg py-2 text-center text-sm font-medium transition-all duration-200 ${
      active
        ? 'bg-white text-green-600 shadow-sm dark:bg-white/15 dark:text-green-400'
        : 'text-gray-600 hover:text-green-600 dark:text-gray-300 dark:hover:text-green-400'
    }`;

  return (
    <div className='flex h-full flex-col overflow-hidden bg-black/[0.03] px-3 py-3 dark:bg-white/[0.04]'>
      {/* 主要的 Tab 切換 - 分段控制元件 */}
      <div className='mb-3 flex flex-shrink-0 gap-1 rounded-xl bg-black/5 p-1 dark:bg-white/10'>
        {totalEpisodes > 1 && (
          <div
            onClick={() => setActiveTab('episodes')}
            className={tabClass(activeTab === 'episodes')}
          >
            選集
          </div>
        )}
        <div
          onClick={handleSourceTabClick}
          className={`${tabClass(
            activeTab === 'sources'
          )} flex items-center justify-center
          `.trim()}
        >
          <span>換源</span>
          {preferBestSource &&
            availableSources &&
            availableSources.length > 0 && (
              <div
                onClick={(e) => {
                  e.stopPropagation();
                  if (isOptimizing) return; // 防止重複點擊
                  if (!availableSources || availableSources.length === 0)
                    return;
                  // 重置取消標誌
                  cancelOptimizationRef.current = false;
                  setIsOptimizing(true);
                  preferBestSource(
                    availableSources,
                    () => cancelOptimizationRef.current
                  )
                    .then((bestSource) => {
                      // 如果已取消，則忽略結果
                      if (cancelOptimizationRef.current) return;
                      // 確保bestSource有效
                      if (
                        bestSource &&
                        (bestSource.source !== currentSource ||
                          bestSource.id !== currentId)
                      ) {
                        // 切換到最佳播放源
                        handleSourceClick(bestSource);
                      }
                    })
                    .catch((_err: Error) => {
                      // 靜默處理錯誤，因為已經有UI提示
                    })
                    .finally(() => {
                      if (!cancelOptimizationRef.current) {
                        setIsOptimizing(false);
                        if (setLoading) setLoading(false);
                      }
                      // 重置取消標誌
                      cancelOptimizationRef.current = false;
                    });
                }}
                className={`ml-2 bg-blue-500 text-white text-xs font-bold w-6 h-6 rounded-full flex items-center justify-center shadow-md transition-all duration-300 ease-out ${
                  isOptimizing
                    ? 'opacity-50 cursor-not-allowed'
                    : 'hover:bg-blue-600 hover:scale-110 cursor-pointer'
                }`}
                title={isOptimizing ? '優選進行中...' : '優選播放源'}
              >
                <svg
                  className='w-3.5 h-3.5'
                  viewBox='0 0 24 24'
                  fill='none'
                  stroke='currentColor'
                  strokeWidth='2'
                  strokeLinecap='round'
                  strokeLinejoin='round'
                >
                  <path d='M13 2L3 14h9l-1 8 10-12h-9l1-8z' />
                </svg>
              </div>
            )}
        </div>
        {watchRoomSlot && (
          <div
            onClick={() => setActiveTab('watchroom')}
            className={`${tabClass(
              activeTab === 'watchroom'
            )} flex items-center justify-center gap-1 whitespace-nowrap`}
            title='共同觀影室'
          >
            <span>一起看</span>
          </div>
        )}
      </div>

      {/* 選集 Tab 內容 */}
      {activeTab === 'episodes' && (
        <>
          {/* 分類標籤 */}
          <div className='mb-2 flex flex-shrink-0 items-center gap-2 border-b border-black/5 pb-1 dark:border-white/10'>
            <div
              className='flex-1 overflow-x-auto scrollbar-hide'
              ref={categoryContainerRef}
            >
              <div className='flex gap-2 min-w-max'>
                {categories.map((label, idx) => {
                  const isActive = idx === displayPage;
                  return (
                    <button
                      key={label}
                      ref={(el) => {
                        buttonRefs.current[idx] = el;
                      }}
                      onClick={() => handleCategoryClick(idx)}
                      className={`w-20 relative py-2 text-sm font-medium transition-colors whitespace-nowrap flex-shrink-0 text-center 
                        ${
                          isActive
                            ? 'text-green-500 dark:text-green-400'
                            : 'text-gray-700 hover:text-green-600 dark:text-gray-300 dark:hover:text-green-400'
                        }
                      `.trim()}
                    >
                      {label}
                      {isActive && (
                        <div className='absolute bottom-0 left-0 right-0 h-0.5 bg-green-500 dark:bg-green-400' />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
            {/* 向上/向下按鈕 */}
            <button
              className='flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-gray-600 transition-colors hover:bg-black/5 hover:text-green-600 dark:text-gray-300 dark:hover:bg-white/10 dark:hover:text-green-400'
              onClick={() => {
                // 切換集數排序（正序/倒序）
                setDescending((prev) => !prev);
              }}
            >
              <svg
                className='w-4 h-4'
                fill='none'
                stroke='currentColor'
                viewBox='0 0 24 24'
              >
                <path
                  strokeLinecap='round'
                  strokeLinejoin='round'
                  strokeWidth='2'
                  d='M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4'
                />
              </svg>
            </button>
          </div>

          {/* 集數網格 */}
          <div className='scrollbar-hide flex-1 overflow-y-auto pb-1'>
            <div className='grid grid-cols-3 gap-2 sm:grid-cols-4'>
              {(() => {
                const len = currentEnd - currentStart + 1;
                const episodes = Array.from({ length: len }, (_, i) =>
                  descending ? currentEnd - i : currentStart + i
                );
                return episodes;
              })().map((episodeNumber) => {
                const isActive = episodeNumber === value;
                return (
                  <button
                    key={episodeNumber}
                    onClick={() => handleEpisodeClick(episodeNumber - 1)}
                    className={`flex h-9 items-center justify-center whitespace-nowrap rounded-lg px-1 py-1 font-mono text-xs font-medium transition-all duration-200
                      ${
                        isActive
                          ? 'bg-green-500 text-white shadow-sm shadow-green-500/25 dark:bg-green-600'
                          : 'bg-black/5 text-gray-700 hover:bg-black/10 dark:bg-white/10 dark:text-gray-300 dark:hover:bg-white/20'
                      }`.trim()}
                  >
                    {(() => {
                      const title = episodes_titles?.[episodeNumber - 1];
                      if (!title) {
                        return episodeNumber;
                      }
                      // 如果匹配"第X集"格式，提取中間的數字
                      const match = title.match(/第(\d+)集/);
                      if (match) {
                        return match[1];
                      }
                      return title;
                    })()}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}

      {/* 換源 Tab 內容 */}
      {activeTab === 'sources' && (
        <div className='flex h-full flex-col pt-1'>
          {sourceSearchLoading && (
            <div className='flex items-center justify-center py-8'>
              <div className='animate-spin rounded-full h-8 w-8 border-b-2 border-green-500'></div>
              <span className='ml-2 text-sm text-gray-600 dark:text-gray-300'>
                搜尋中...
              </span>
            </div>
          )}

          {isOptimizing && (
            <div className='flex items-center justify-center py-3'>
              <div className='flex items-center'>
                <div className='animate-spin rounded-full h-6 w-6 border-b-2 border-blue-500'></div>
                <span className='ml-2 text-sm text-gray-600 dark:text-gray-300'>
                  優選播放源中...
                </span>
              </div>
              <button
                onClick={() => {
                  cancelOptimizationRef.current = true;
                  setIsOptimizing(false);
                  if (setLoading) setLoading(false);
                }}
                className='ml-4 text-xs text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 px-2 py-1 rounded border border-red-300 dark:border-red-700 hover:bg-red-50 dark:hover:bg-red-900/30 transition-colors'
              >
                取消
              </button>
            </div>
          )}

          {sourceSearchError && (
            <div className='flex items-center justify-center py-8'>
              <div className='text-center'>
                <div className='text-red-500 text-2xl mb-2'>⚠️</div>
                <p className='text-sm text-red-600 dark:text-red-400'>
                  {sourceSearchError}
                </p>
              </div>
            </div>
          )}

          {!sourceSearchLoading &&
            !sourceSearchError &&
            availableSources.length === 0 && (
              <div className='flex items-center justify-center py-8'>
                <div className='text-center'>
                  <div className='text-gray-400 text-2xl mb-2'>📺</div>
                  <p className='text-sm text-gray-600 dark:text-gray-300'>
                    暫無可用的換源
                  </p>
                </div>
              </div>
            )}

          {!sourceSearchLoading &&
            !sourceSearchError &&
            availableSources.length > 0 && (
              <div className='scrollbar-hide flex-1 space-y-1.5 overflow-y-auto pb-2'>
                {availableSources
                  .sort((a, b) => {
                    const aIsCurrent =
                      a.source?.toString() === currentSource?.toString() &&
                      a.id?.toString() === currentId?.toString();
                    const bIsCurrent =
                      b.source?.toString() === currentSource?.toString() &&
                      b.id?.toString() === currentId?.toString();
                    if (aIsCurrent && !bIsCurrent) return -1;
                    if (!aIsCurrent && bIsCurrent) return 1;
                    return 0;
                  })
                  .map((source, index) => {
                    const isCurrentSource =
                      source.source?.toString() === currentSource?.toString() &&
                      source.id?.toString() === currentId?.toString();
                    return (
                      <div
                        key={`${source.source}-${source.id}`}
                        onClick={() =>
                          !isCurrentSource && handleSourceClick(source)
                        }
                        className={`flex items-start gap-3 px-2 py-3 rounded-lg transition-all select-none duration-200 relative
                      ${
                        isCurrentSource
                          ? 'bg-green-500/10 dark:bg-green-500/20 border-green-500/30 border'
                          : 'hover:bg-gray-200/50 dark:hover:bg-white/10 hover:scale-[1.02] cursor-pointer'
                      }`.trim()}
                      >
                        {/* 封面 */}
                        <div className='flex-shrink-0 w-12 h-20 bg-gray-300 dark:bg-gray-600 rounded overflow-hidden'>
                          {source.episodes && source.episodes.length > 0 && (
                            <img
                              src={processImageUrl(source.poster)}
                              alt={source.title}
                              className='w-full h-full object-cover'
                              onError={(e) => {
                                const target = e.target as HTMLImageElement;
                                target.style.display = 'none';
                              }}
                            />
                          )}
                        </div>

                        {/* 資訊區域 */}
                        <div className='flex-1 min-w-0 flex flex-col justify-between h-20'>
                          {/* 標題和解析度 - 頂部 */}
                          <div className='flex items-start justify-between gap-3 h-6'>
                            <div className='flex-1 min-w-0 relative group/title'>
                              <h3 className='font-medium text-base truncate text-gray-900 dark:text-gray-100 leading-none'>
                                {source.title}
                              </h3>
                              {/* 標題級別的 tooltip - 第一個元素不顯示 */}
                              {index !== 0 && (
                                <div className='absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-3 py-1 bg-gray-800 text-white text-xs rounded-md shadow-lg opacity-0 invisible group-hover/title:opacity-100 group-hover/title:visible transition-all duration-200 ease-out delay-100 whitespace-nowrap z-[500] pointer-events-none'>
                                  {source.title}
                                  <div className='absolute top-full left-1/2 transform -translate-x-1/2 w-0 h-0 border-l-4 border-r-4 border-t-4 border-transparent border-t-gray-800'></div>
                                </div>
                              )}
                            </div>
                            {(() => {
                              const sourceKey = `${source.source}-${source.id}`;
                              const videoInfo = videoInfoMap.get(sourceKey);

                              if (videoInfo && videoInfo.quality !== '未知') {
                                if (videoInfo.hasError) {
                                  return (
                                    <div className='bg-gray-500/10 dark:bg-gray-400/20 text-red-600 dark:text-red-400 px-1.5 py-0 rounded text-xs flex-shrink-0 min-w-[50px] text-center'>
                                      檢測失敗
                                    </div>
                                  );
                                } else {
                                  // 根據解析度設定不同顏色：2K、4K為紫色，1080p、720p為綠色，其他為黃色
                                  const isUltraHigh = ['4K', '2K'].includes(
                                    videoInfo.quality
                                  );
                                  const isHigh = ['1080p', '720p'].includes(
                                    videoInfo.quality
                                  );
                                  const textColorClasses = isUltraHigh
                                    ? 'text-purple-600 dark:text-purple-400'
                                    : isHigh
                                    ? 'text-green-600 dark:text-green-400'
                                    : 'text-yellow-600 dark:text-yellow-400';

                                  return (
                                    <div
                                      className={`bg-gray-500/10 dark:bg-gray-400/20 ${textColorClasses} px-1.5 py-0 rounded text-xs flex-shrink-0 min-w-[50px] text-center`}
                                    >
                                      {videoInfo.quality}
                                    </div>
                                  );
                                }
                              }

                              return null;
                            })()}
                          </div>

                          {/* 源名稱和集數資訊 - 垂直居中 */}
                          <div className='flex items-center justify-between'>
                            <span className='text-xs px-2 py-1 border border-gray-500/60 rounded text-gray-700 dark:text-gray-300'>
                              {source.source_name}
                            </span>
                            {source.episodes.length > 1 && (
                              <span className='text-xs text-gray-500 dark:text-gray-400 font-medium'>
                                {source.episodes.length} 集
                              </span>
                            )}
                          </div>

                          {/* 網路資訊 - 底部 */}
                          <div className='flex items-end h-6'>
                            {(() => {
                              const sourceKey = `${source.source}-${source.id}`;
                              const videoInfo = videoInfoMap.get(sourceKey);
                              if (videoInfo) {
                                if (!videoInfo.hasError) {
                                  return (
                                    <div className='flex items-end gap-3 text-xs'>
                                      <div className='text-green-600 dark:text-green-400 font-medium text-xs'>
                                        {videoInfo.loadSpeed}
                                      </div>
                                      <div className='text-orange-600 dark:text-orange-400 font-medium text-xs'>
                                        {videoInfo.pingTime}ms
                                      </div>
                                    </div>
                                  );
                                } else {
                                  return (
                                    <div className='text-red-500/90 dark:text-red-400 font-medium text-xs'>
                                      無測速資料
                                    </div>
                                  ); // 佔位div
                                }
                              }
                            })()}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                <div className='mt-auto flex-shrink-0 border-t border-black/5 pt-2 dark:border-white/10'>
                  <button
                    onClick={() => {
                      if (videoTitle) {
                        router.push(
                          `/search?q=${encodeURIComponent(videoTitle)}`
                        );
                      }
                    }}
                    className='w-full text-center text-xs text-gray-500 dark:text-gray-400 hover:text-green-500 dark:hover:text-green-400 transition-colors py-2'
                  >
                    影片匹配有誤？點擊去搜尋
                  </button>
                </div>
              </div>
            )}
        </div>
      )}

      {/* 共同觀影室 Tab 內容：由播放頁注入，元件本身不感知房間邏輯。
          這裡用 CSS 顯隱而非條件掛載：即使停在「選集 / 換源」Tab，觀影室
          也必須保持掛載，否則帶 ?room= 的邀請連結開啟後不會自動入房、不會同步。 */}
      {watchRoomSlot && (
        <div
          className={`min-h-0 flex-1 flex-col overflow-hidden ${
            activeTab === 'watchroom' ? 'flex' : 'hidden'
          }`}
        >
          {watchRoomSlot}
        </div>
      )}
    </div>
  );
};

export default EpisodeSelector;
