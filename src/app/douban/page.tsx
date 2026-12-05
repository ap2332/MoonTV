/* eslint-disable no-console,react-hooks/exhaustive-deps,@typescript-eslint/no-explicit-any */

'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { GetBangumiCalendarData } from '@/lib/bangumi.client';
import {
  getDoubanCategories,
  getDoubanRecommends,
} from '@/lib/douban.client';
import { DoubanItem, DoubanResult } from '@/lib/types';

import DoubanCardSkeleton from '@/components/DoubanCardSkeleton';
import DoubanSelector from '@/components/DoubanSelector';
import PageLayout from '@/components/PageLayout';
import VideoCard from '@/components/VideoCard';

function DoubanPageClient() {
  const searchParams = useSearchParams();
  const [doubanData, setDoubanData] = useState<DoubanItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [currentPage, setCurrentPage] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [selectorsReady, setSelectorsReady] = useState(false);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const loadingRef = useRef<HTMLDivElement>(null);
  const debounceTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // 用於儲存最新引數值的 refs
  const currentParamsRef = useRef({
    type: '',
    primarySelection: '',
    secondarySelection: '',
    multiLevelSelection: {} as Record<string, string>,
    selectedWeekday: '',
    currentPage: 0,
  });

  const type = searchParams.get('type') || 'movie';

  // 標籤頁（短劇/紀錄片）：豆瓣 rexxar「型別=固定標籤」+ 排序，結構與彼此一致
  const isTagPage = type === 'short' || type === 'doc';
  const TAG_PAGE_CATEGORY: Record<'short' | 'doc', string> = {
    short: '短劇',
    doc: '紀錄片',
  };

  // 選擇器狀態 - 完全獨立，不依賴URL引數
  const [primarySelection, setPrimarySelection] = useState<string>(() => {
    if (type === 'movie') return '熱門';
    if (type === 'tv' || type === 'show') return '最近熱門';
    if (type === 'anime') return '每日播出';
    if (isTagPage) return '熱門';
    return '';
  });
  const [secondarySelection, setSecondarySelection] = useState<string>(() => {
    if (type === 'movie') return '全部';
    if (type === 'tv') return 'tv';
    if (type === 'show') return 'show';
    return '全部';
  });

  // MultiLevelSelector 狀態
  const [multiLevelValues, setMultiLevelValues] = useState<
    Record<string, string>
  >({
    type: 'all',
    region: 'all',
    year: 'all',
    platform: 'all',
    label: 'all',
    sort: 'T',
  });

  // 星期選擇器狀態
  const [selectedWeekday, setSelectedWeekday] = useState<string>('');

  // 同步最新引數值到 ref
  useEffect(() => {
    currentParamsRef.current = {
      type,
      primarySelection,
      secondarySelection,
      multiLevelSelection: multiLevelValues,
      selectedWeekday,
      currentPage,
    };
  }, [
    type,
    primarySelection,
    secondarySelection,
    multiLevelValues,
    selectedWeekday,
    currentPage,
  ]);

  // 初始化時標記選擇器為準備好狀態
  useEffect(() => {
    // 短暫延遲確保初始狀態設定完成
    const timer = setTimeout(() => {
      setSelectorsReady(true);
    }, 50);

    return () => clearTimeout(timer);
  }, []); // 只在元件掛載時執行一次

  // type變化時立即重置selectorsReady（最高優先順序）
  useEffect(() => {
    setSelectorsReady(false);
    setLoading(true); // 立即顯示loading狀態
  }, [type]);

  // 當type變化時重置選擇器狀態
  useEffect(() => {
    if (type === 'movie') {
      setPrimarySelection('熱門');
      setSecondarySelection('全部');
    } else if (type === 'tv') {
      setPrimarySelection('最近熱門');
      setSecondarySelection('tv');
    } else if (type === 'show') {
      setPrimarySelection('最近熱門');
      setSecondarySelection('show');
    } else if (type === 'anime') {
      setPrimarySelection('每日播出');
      setSecondarySelection('全部');
    } else if (isTagPage) {
      setPrimarySelection('熱門');
      setSecondarySelection('全部');
    } else {
      setPrimarySelection('');
      setSecondarySelection('全部');
    }

    // 清除 MultiLevelSelector 狀態
    setMultiLevelValues({
      type: 'all',
      region: 'all',
      year: 'all',
      platform: 'all',
      label: 'all',
      sort: 'T',
    });

    // 使用短暫延遲確保狀態更新完成後標記選擇器準備好
    const timer = setTimeout(() => {
      setSelectorsReady(true);
    }, 50);

    return () => clearTimeout(timer);
  }, [type, isTagPage]);

  // 生成骨架屏資料
  const skeletonData = Array.from({ length: 25 }, (_, index) => index);

  // 引數快照比較函式
  const isSnapshotEqual = useCallback(
    (
      snapshot1: {
        type: string;
        primarySelection: string;
        secondarySelection: string;
        multiLevelSelection: Record<string, string>;
        selectedWeekday: string;
        currentPage: number;
      },
      snapshot2: {
        type: string;
        primarySelection: string;
        secondarySelection: string;
        multiLevelSelection: Record<string, string>;
        selectedWeekday: string;
        currentPage: number;
      }
    ) => {
      return (
        snapshot1.type === snapshot2.type &&
        snapshot1.primarySelection === snapshot2.primarySelection &&
        snapshot1.secondarySelection === snapshot2.secondarySelection &&
        snapshot1.selectedWeekday === snapshot2.selectedWeekday &&
        snapshot1.currentPage === snapshot2.currentPage &&
        JSON.stringify(snapshot1.multiLevelSelection) ===
        JSON.stringify(snapshot2.multiLevelSelection)
      );
    },
    []
  );

  // 生成API請求引數的輔助函式
  const getRequestParams = useCallback(
    (pageStart: number) => {
      // 當type為tv或show時，kind統一為'tv'，category使用type本身
      if (type === 'tv' || type === 'show') {
        return {
          kind: 'tv' as const,
          category: type,
          type: secondarySelection,
          pageLimit: 25,
          pageStart,
        };
      }

      // 電影型別保持原邏輯
      return {
        kind: type as 'tv' | 'movie',
        category: primarySelection,
        type: secondarySelection,
        pageLimit: 25,
        pageStart,
      };
    },
    [type, primarySelection, secondarySelection]
  );

  // 標籤頁（短劇/紀錄片）：豆瓣 rexxar「型別=固定標籤」的推薦介面（實測均有 500+ 條目，
  // 自帶海報/評分/年份）。排序由一級分類決定：熱門=T(綜合)、高分=S、最新=R(首播時間)。
  const getTagPageData = useCallback(
    (pageStart: number) =>
      getDoubanRecommends({
        kind: 'tv',
        pageLimit: 25,
        pageStart,
        category: TAG_PAGE_CATEGORY[type as 'short' | 'doc'],
        format: '',
        region: multiLevelValues.region
          ? (multiLevelValues.region as string)
          : '',
        year: multiLevelValues.year ? (multiLevelValues.year as string) : '',
        platform: multiLevelValues.platform
          ? (multiLevelValues.platform as string)
          : '',
        sort:
          primarySelection === '高分'
            ? 'S'
            : primarySelection === '最新'
              ? 'R'
              : '',
        label: multiLevelValues.label ? (multiLevelValues.label as string) : '',
      }),
    [type, multiLevelValues, primarySelection]
  );

  // 防抖的資料載入函式
  const loadInitialData = useCallback(async () => {
    // 建立當前引數的快照
    const requestSnapshot = {
      type,
      primarySelection,
      secondarySelection,
      multiLevelSelection: multiLevelValues,
      selectedWeekday,
      currentPage: 0,
    };

    try {
      setLoading(true);
      // 確保在載入初始資料時重置頁面狀態
      setDoubanData([]);
      setCurrentPage(0);
      setHasMore(true);
      setIsLoadingMore(false);

      let data: DoubanResult;

      if (isTagPage) {
        // 標籤頁（短劇/紀錄片）：豆瓣 rexxar「型別=固定標籤」
        data = await getTagPageData(0);
      } else if (type === 'anime' && primarySelection === '每日播出') {
        const calendarData = await GetBangumiCalendarData();
        const weekdayData = calendarData.find(
          (item) => item.weekday.en === selectedWeekday
        );
        if (weekdayData) {
          data = {
            code: 200,
            message: 'success',
            list: weekdayData.items.map((item) => ({
              id: item.id?.toString() || '',
              title: item.name_cn || item.name,
              poster:
                item.images?.large ||
                item.images?.common ||
                item.images?.medium ||
                item.images?.small ||
                item.images?.grid ||
                '',
              rate: item.rating?.score?.toString() || '',
              year: item.air_date?.split('-')?.[0] || '',
            })),
          };
        } else {
          throw new Error('沒有找到對應的日期');
        }
      } else if (type === 'anime') {
        data = await getDoubanRecommends({
          kind: primarySelection === '動畫影集' ? 'tv' : 'movie',
          pageLimit: 25,
          pageStart: 0,
          category: '動畫',
          format: primarySelection === '動畫影集' ? '電視劇' : '',
          region: multiLevelValues.region
            ? (multiLevelValues.region as string)
            : '',
          year: multiLevelValues.year ? (multiLevelValues.year as string) : '',
          platform: multiLevelValues.platform
            ? (multiLevelValues.platform as string)
            : '',
          sort: multiLevelValues.sort ? (multiLevelValues.sort as string) : '',
          label: multiLevelValues.label
            ? (multiLevelValues.label as string)
            : '',
        });
      } else if (primarySelection === '全部') {
        data = await getDoubanRecommends({
          kind: type === 'show' ? 'tv' : (type as 'tv' | 'movie'),
          pageLimit: 25,
          pageStart: 0, // 初始資料載入始終從第一頁開始
          category: multiLevelValues.type
            ? (multiLevelValues.type as string)
            : '',
          format: type === 'show' ? '綜藝' : type === 'tv' ? '電視劇' : '',
          region: multiLevelValues.region
            ? (multiLevelValues.region as string)
            : '',
          year: multiLevelValues.year ? (multiLevelValues.year as string) : '',
          platform: multiLevelValues.platform
            ? (multiLevelValues.platform as string)
            : '',
          sort: multiLevelValues.sort ? (multiLevelValues.sort as string) : '',
          label: multiLevelValues.label
            ? (multiLevelValues.label as string)
            : '',
        });
      } else {
        data = await getDoubanCategories(getRequestParams(0));
      }

      if (data.code === 200) {
        // 檢查引數是否仍然一致，如果一致才設定資料
        // 使用 ref 獲取最新的當前值
        const currentSnapshot = { ...currentParamsRef.current };

        if (isSnapshotEqual(requestSnapshot, currentSnapshot)) {
          setDoubanData(data.list);
          setHasMore(data.list.length !== 0);
          setLoading(false);
        } else {
          console.log('引數不一致，不執行任何操作，避免設定過期資料');
        }
        // 如果引數不一致，不執行任何操作，避免設定過期資料
      } else {
        throw new Error(data.message || '獲取資料失敗');
      }
    } catch (err) {
      console.error(err);
      setLoading(false); // 發生錯誤時總是停止loading狀態
    }
  }, [
    type,
    primarySelection,
    secondarySelection,
    multiLevelValues,
    selectedWeekday,
    getRequestParams,
    getTagPageData,
  ]);

  // 只在選擇器準備好後才載入資料
  useEffect(() => {
    // 只有在選擇器準備好時才開始載入
    if (!selectorsReady) {
      return;
    }

    // 清除之前的防抖定時器
    if (debounceTimeoutRef.current) {
      clearTimeout(debounceTimeoutRef.current);
    }

    // 使用防抖機制載入資料，避免連續狀態更新觸發多次請求
    debounceTimeoutRef.current = setTimeout(() => {
      loadInitialData();
    }, 100); // 100ms 防抖延遲

    // 清理函式
    return () => {
      if (debounceTimeoutRef.current) {
        clearTimeout(debounceTimeoutRef.current);
      }
    };
  }, [
    selectorsReady,
    type,
    primarySelection,
    secondarySelection,
    multiLevelValues,
    selectedWeekday,
    loadInitialData,
  ]);

  // 單獨處理 currentPage 變化（載入更多）
  useEffect(() => {
    if (currentPage > 0) {
      const fetchMoreData = async () => {
        // 建立當前引數的快照
        const requestSnapshot = {
          type,
          primarySelection,
          secondarySelection,
          multiLevelSelection: multiLevelValues,
          selectedWeekday,
          currentPage,
        };

        try {
          setIsLoadingMore(true);

          let data: DoubanResult;
          if (isTagPage) {
            // 標籤頁（短劇/紀錄片）
            data = await getTagPageData(currentPage * 25);
          } else if (type === 'anime' && primarySelection === '每日播出') {
            // 每日播出模式下，不進行資料請求，返回空資料
            data = {
              code: 200,
              message: 'success',
              list: [],
            };
          } else if (type === 'anime') {
            data = await getDoubanRecommends({
              kind: primarySelection === '動畫影集' ? 'tv' : 'movie',
              pageLimit: 25,
              pageStart: currentPage * 25,
              category: '動畫',
              format: primarySelection === '動畫影集' ? '電視劇' : '',
              region: multiLevelValues.region
                ? (multiLevelValues.region as string)
                : '',
              year: multiLevelValues.year
                ? (multiLevelValues.year as string)
                : '',
              platform: multiLevelValues.platform
                ? (multiLevelValues.platform as string)
                : '',
              sort: multiLevelValues.sort
                ? (multiLevelValues.sort as string)
                : '',
              label: multiLevelValues.label
                ? (multiLevelValues.label as string)
                : '',
            });
          } else if (type === 'short') {
            data = await getTagPageData(currentPage * 25);
          } else if (primarySelection === '全部') {
            data = await getDoubanRecommends({
              kind: type === 'show' ? 'tv' : (type as 'tv' | 'movie'),
              pageLimit: 25,
              pageStart: currentPage * 25,
              category: multiLevelValues.type
                ? (multiLevelValues.type as string)
                : '',
              format: type === 'show' ? '綜藝' : type === 'tv' ? '電視劇' : '',
              region: multiLevelValues.region
                ? (multiLevelValues.region as string)
                : '',
              year: multiLevelValues.year
                ? (multiLevelValues.year as string)
                : '',
              platform: multiLevelValues.platform
                ? (multiLevelValues.platform as string)
                : '',
              sort: multiLevelValues.sort
                ? (multiLevelValues.sort as string)
                : '',
              label: multiLevelValues.label
                ? (multiLevelValues.label as string)
                : '',
            });
          } else {
            data = await getDoubanCategories(
              getRequestParams(currentPage * 25)
            );
          }

          if (data.code === 200) {
            // 檢查引數是否仍然一致，如果一致才設定資料
            // 使用 ref 獲取最新的當前值
            const currentSnapshot = { ...currentParamsRef.current };

            if (isSnapshotEqual(requestSnapshot, currentSnapshot)) {
              setDoubanData((prev) => [...prev, ...data.list]);
              setHasMore(data.list.length !== 0);
            } else {
              console.log('引數不一致，不執行任何操作，避免設定過期資料');
            }
          } else {
            throw new Error(data.message || '獲取資料失敗');
          }
        } catch (err) {
          console.error(err);
        } finally {
          setIsLoadingMore(false);
        }
      };

      fetchMoreData();
    }
  }, [
    currentPage,
    type,
    primarySelection,
    secondarySelection,
    multiLevelValues,
    selectedWeekday,
    getTagPageData,
  ]);

  // 設定滾動監聽
  useEffect(() => {
    // 如果沒有更多資料或正在載入，則不設定監聽
    if (!hasMore || isLoadingMore || loading) {
      return;
    }

    // 確保 loadingRef 存在
    if (!loadingRef.current) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasMore && !isLoadingMore) {
          setCurrentPage((prev) => prev + 1);
        }
      },
      { threshold: 0.1 }
    );

    observer.observe(loadingRef.current);
    observerRef.current = observer;

    return () => {
      if (observerRef.current) {
        observerRef.current.disconnect();
      }
    };
  }, [hasMore, isLoadingMore, loading]);

  // 處理選擇器變化
  const handlePrimaryChange = useCallback(
    (value: string) => {
      // 只有當值真正改變時才設定loading狀態
      if (value !== primarySelection) {
        setLoading(true);
        // 立即重置頁面狀態，防止基於舊狀態的請求
        setCurrentPage(0);
        setDoubanData([]);
        setHasMore(true);
        setIsLoadingMore(false);

        // 清除 MultiLevelSelector 狀態
        setMultiLevelValues({
          type: 'all',
          region: 'all',
          year: 'all',
          platform: 'all',
          label: 'all',
          sort: 'T',
        });

        // 電視劇和綜藝切換到"最近熱門"時，重置二級分類為第一個選項
        if ((type === 'tv' || type === 'show') && value === '最近熱門') {
          setPrimarySelection(value);
          if (type === 'tv') {
            setSecondarySelection('tv');
          } else if (type === 'show') {
            setSecondarySelection('show');
          }
        } else {
          setPrimarySelection(value);
        }
      }
    },
    [primarySelection, type]
  );

  const handleSecondaryChange = useCallback(
    (value: string) => {
      // 只有當值真正改變時才設定loading狀態
      if (value !== secondarySelection) {
        setLoading(true);
        // 立即重置頁面狀態，防止基於舊狀態的請求
        setCurrentPage(0);
        setDoubanData([]);
        setHasMore(true);
        setIsLoadingMore(false);
        setSecondarySelection(value);
      }
    },
    [secondarySelection]
  );

  const handleMultiLevelChange = useCallback(
    (values: Record<string, string>) => {
      // 比較兩個物件是否相同，忽略順序
      const isEqual = (
        obj1: Record<string, string>,
        obj2: Record<string, string>
      ) => {
        const keys1 = Object.keys(obj1).sort();
        const keys2 = Object.keys(obj2).sort();

        if (keys1.length !== keys2.length) return false;

        return keys1.every((key) => obj1[key] === obj2[key]);
      };

      // 如果相同，則不設定loading狀態
      if (isEqual(values, multiLevelValues)) {
        return;
      }

      setLoading(true);
      // 立即重置頁面狀態，防止基於舊狀態的請求
      setCurrentPage(0);
      setDoubanData([]);
      setHasMore(true);
      setIsLoadingMore(false);
      setMultiLevelValues(values);
    },
    [multiLevelValues]
  );

  const handleWeekdayChange = useCallback((weekday: string) => {
    setSelectedWeekday(weekday);
  }, []);

  const getPageTitle = () => {
    // 根據 type 生成標題
    return type === 'movie'
      ? '電影'
      : type === 'tv'
        ? '電視劇'
        : type === 'anime'
          ? '動畫'
          : type === 'show'
            ? '綜藝'
            : type === 'short'
              ? '短劇'
              : type === 'doc'
                ? '紀錄片'
                : '自定義';
  };

  const getPageDescription = () => {
    if (type === 'anime' && primarySelection === '每日播出') {
      return '來自 Bangumi 番組計劃的精選內容';
    }
    if (type === 'short') {
      return '來自豆瓣的精選短劇內容';
    }
    if (type === 'doc') {
      return '來自豆瓣的精選紀錄片內容';
    }
    return '來自豆瓣的精選內容';
  };

  const getActivePath = () => {
    const params = new URLSearchParams();
    if (type) params.set('type', type);

    const queryString = params.toString();
    const activePath = `/douban${queryString ? `?${queryString}` : ''}`;
    return activePath;
  };

  return (
    <PageLayout activePath={getActivePath()}>
      <div className='px-4 sm:px-10 py-4 sm:py-8 overflow-visible'>
        {/* 頁面標題和選擇器 */}
        <div className='mb-6 sm:mb-8 space-y-4 sm:space-y-6'>
          {/* 頁面標題 */}
          <div>
            <h1 className='text-2xl sm:text-3xl font-bold text-gray-800 mb-1 sm:mb-2 dark:text-gray-200'>
              {getPageTitle()}
            </h1>
            <p className='text-sm sm:text-base text-gray-600 dark:text-gray-400'>
              {getPageDescription()}
            </p>
          </div>

          {/* 選擇器元件 */}
          <div className='rounded border border-gray-300 bg-white p-4 dark:border-gray-700 dark:bg-gray-900 sm:p-6'>
            <DoubanSelector
              type={
                type as 'movie' | 'tv' | 'show' | 'anime' | 'short' | 'doc'
              }
              primarySelection={primarySelection}
              secondarySelection={secondarySelection}
              onPrimaryChange={handlePrimaryChange}
              onSecondaryChange={handleSecondaryChange}
              onMultiLevelChange={handleMultiLevelChange}
              onWeekdayChange={handleWeekdayChange}
            />
          </div>
        </div>

        {/* 內容展示區域 */}
        <div className='max-w-[95%] mx-auto mt-8 overflow-visible'>
          {/* 內容網格 */}
          <div className='justify-start grid grid-cols-3 gap-x-2 gap-y-12 px-0 sm:px-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] sm:gap-x-8 sm:gap-y-20'>
            {loading || !selectorsReady
              ? // 顯示骨架屏
              skeletonData.map((index) => <DoubanCardSkeleton key={index} />)
              : // 顯示實際資料
              doubanData.map((item, index) => (
                <div key={`${item.title}-${index}`} className='w-full'>
                  <VideoCard
                    from='douban'
                    title={item.title}
                    poster={item.poster}
                    douban_id={Number(item.id)}
                    rate={item.rate}
                    year={item.year}
                    type={type === 'movie' ? 'movie' : ''} // 電影型別嚴格控制，tv 不控
                    isBangumi={
                      type === 'anime' && primarySelection === '每日播出'
                    }
                  />
                </div>
              ))}
          </div>

          {/* 載入更多指示器 */}
          {hasMore && !loading && (
            <div
              ref={(el) => {
                if (el && el.offsetParent !== null) {
                  (
                    loadingRef as React.MutableRefObject<HTMLDivElement | null>
                  ).current = el;
                }
              }}
              className='flex justify-center mt-12 py-8'
            >
              {isLoadingMore && (
                <div className='flex items-center gap-2'>
                  <div className='animate-spin rounded-full h-6 w-6 border-b-2 border-green-500'></div>
                  <span className='text-gray-600'>載入中...</span>
                </div>
              )}
            </div>
          )}

          {/* 沒有更多資料提示 */}
          {!hasMore && doubanData.length > 0 && (
            <div className='text-center text-gray-500 py-8'>已載入全部內容</div>
          )}

          {/* 空狀態 */}
          {!loading && doubanData.length === 0 && (
            <div className='text-center text-gray-500 py-8'>暫無相關內容</div>
          )}
        </div>
      </div>
    </PageLayout>
  );
}

export default function DoubanPage() {
  return (
    <Suspense>
      <DoubanPageClient />
    </Suspense>
  );
}
