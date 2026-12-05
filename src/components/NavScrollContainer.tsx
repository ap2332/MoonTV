'use client';

import { ChevronLeft, ChevronRight, MousePointer2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import useDragScroll from './useDragScroll';

interface NavScrollContainerProps {
  children: React.ReactNode;
  className?: string;
  /** 路由/啟用項變化時，自動把啟用項滾動到可視區域 */
  activeKey?: string;
  /** 啟用項選擇器，配合 activeKey 使用 */
  scrollIntoViewSelector?: string;
  /** 順序調整完成後的回撥（傳入新的 key 順序） */
  onReorder?: (order: string[]) => void;
}

/** 每次點擊箭頭滾動的距離 */
const SCROLL_STEP = 240;
/** 讓啟用項兩側留出的呼吸空間 */
const EDGE_PADDING = 8;
/** 首次提示的展示時長（ms） */
const HINT_DURATION_MS = 5200;

/**
 * 導航選單橫向滾動容器
 *
 * - 固定最大寬度，超出部分隱藏並可橫向滾動檢視；
 * - 滑鼠按住拖拽 = 滾動；長按選單項 = 拿起並調整順序；
 * - 觸屏原生橫滑 + 長按排序；
 * - 多重可發現性提示：左右漸隱、懸停箭頭、拖動把手、長按進度環、操作氣泡。
 */
export default function NavScrollContainer({
  children,
  className = '',
  activeKey,
  scrollIntoViewSelector,
  onReorder,
}: NavScrollContainerProps) {
  const {
    containerRef,
    isDragging,
    isReordering,
    isLongPressing,
    canScrollLeft,
    canScrollRight,
    scrollBy,
    handleClickCapture,
  } = useDragScroll({ onReorder });

  const [showHint, setShowHint] = useState(false);
  const [hintDismissed, setHintDismissed] = useState(true);
  const firstRunRef = useRef(true);

  // 首次出現溢位時展示一次操作提示；使用者一旦拖動即永久收起
  useEffect(() => {
    if (isReordering) {
      setShowHint(false);
      return;
    }
    if (!canScrollRight || !firstRunRef.current) return;
    if (typeof window === 'undefined') return;

    const seenKey = 'navScrollHintSeen.v2';
    if (window.sessionStorage.getItem(seenKey) === 'true') {
      firstRunRef.current = false;
      return;
    }

    firstRunRef.current = false;
    setHintDismissed(false);
    setShowHint(true);
    const timer = window.setTimeout(() => {
      setShowHint(false);
      try {
        window.sessionStorage.setItem(seenKey, 'true');
      } catch {
        /* 忽略儲存異常 */
      }
    }, HINT_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [canScrollRight, isReordering]);

  // 開始拖動 / 排序後立刻收起提示
  useEffect(() => {
    if (isDragging || isReordering) setShowHint(false);
  }, [isDragging, isReordering]);

  // 啟用項自動滾入可視區域（例如直接存取 /douban?type=show）
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !scrollIntoViewSelector || isReordering) return;
    const target = el.querySelector<HTMLElement>(scrollIntoViewSelector);
    if (!target) return;

    const elRect = el.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();

    if (targetRect.left < elRect.left + EDGE_PADDING) {
      el.scrollTo({
        left: el.scrollLeft - (elRect.left - targetRect.left) - EDGE_PADDING,
        behavior: 'smooth',
      });
    } else if (targetRect.right > elRect.right - EDGE_PADDING) {
      el.scrollTo({
        left: el.scrollLeft + (targetRect.right - elRect.right) + EDGE_PADDING,
        behavior: 'smooth',
      });
    }
  }, [activeKey, scrollIntoViewSelector, containerRef, isReordering]);

  return (
    <div
      className={`top-nav__scroll-wrap ${className}`.trim()}
      data-reordering={isReordering}
      data-long-pressing={isLongPressing}
    >
      <div
        ref={containerRef}
        className={`top-nav__scroll scrollbar-hide${
          isDragging ? ' is-dragging' : ''
        }${isReordering ? ' is-reordering' : ''}`}
        onClickCapture={handleClickCapture}
        // 阻止瀏覽器把選單項當成可拖拽的連結（否則會拖出連結幽靈圖並觸發跳轉）
        onDragStart={(event) => event.preventDefault()}
        title='拖動可橫向檢視，長按選單可調整順序'
        // 溢位時才給內容加漸隱（mask 實現，不會蓋住半透明導航的底色）
        data-fade-left={canScrollLeft && !isReordering}
        data-fade-right={canScrollRight && !isReordering}
      >
        {children}
      </div>

      {/* 懸停時出現的滾動箭頭：進一步降低"看不出可拖動"的困惑 */}
      <button
        type='button'
        aria-label='向左滾動選單'
        tabIndex={-1}
        data-visible={canScrollLeft && !isReordering}
        className='top-nav__scroll-btn top-nav__scroll-btn--left'
        onClick={() => scrollBy(-SCROLL_STEP)}
      >
        <ChevronLeft className='h-3.5 w-3.5' />
      </button>
      <button
        type='button'
        aria-label='向右滾動選單'
        tabIndex={-1}
        data-visible={canScrollRight && !isReordering}
        className='top-nav__scroll-btn top-nav__scroll-btn--right'
        onClick={() => scrollBy(SCROLL_STEP)}
      >
        <ChevronRight className='h-3.5 w-3.5' />
      </button>

      {/* 首次溢位的操作提示（拖動檢視 + 長按排序） */}
      {showHint && !hintDismissed && (
        <div className='top-nav__scroll-hint' role='status'>
          <MousePointer2 className='h-3 w-3' />
          <span>
            <b>拖動</b>橫向檢視 · <b>長按選單</b>調整順序
          </span>
          <button
            type='button'
            className='top-nav__scroll-hint-close'
            aria-label='知道了'
            onClick={() => {
              setShowHint(false);
              setHintDismissed(true);
              try {
                window.sessionStorage.setItem('navScrollHintSeen.v2', 'true');
              } catch {
                /* 忽略儲存異常 */
              }
            }}
          >
            知道了
          </button>
        </div>
      )}

      {/* 長按等待中：提示"繼續按住即可調整順序" */}
      {isLongPressing && !isReordering && (
        <div
          className='top-nav__reorder-tip top-nav__reorder-tip--pressing'
          role='status'
        >
          繼續按住，可拖動調整順序
        </div>
      )}

      {/* 排序進行中的狀態條 */}
      {isReordering && (
        <div className='top-nav__reorder-tip' role='status'>
          拖到目標位置後鬆開，即可儲存
        </div>
      )}
    </div>
  );
}
