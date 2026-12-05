'use client';

import type { MouseEvent as ReactMouseEvent } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

/** 長按多久進入「調整順序」模式（ms） */
const LONG_PRESS_MS = 420;
/** 長按判定期間允許的抖動位移（px），超過則視為拖拽滾動 */
const MOVE_TOLERANCE_PX = 6;
/** 超過該位移才認為是拖拽滾動（px），否則視為點擊 */
const DRAG_THRESHOLD_PX = 5;
/** 拖拽/排序結束後遮蔽緊隨其後的 click（ms） */
const CLICK_SUPPRESS_MS = 300;
/** 排序時的邊緣自動滾動熱區（px） */
const EDGE_SCROLL_ZONE_PX = 28;
/** 排序時的邊緣自動滾動步進（px / 幀） */
const EDGE_SCROLL_STEP_PX = 10;
/** 排序時拖動幽靈的縮放比例 */
const GHOST_LIFT_SCALE = 1.06;

type Mode = 'idle' | 'pending' | 'scroll' | 'reorder';

interface InteractionState {
  mode: Mode;
  pointerId: number | null;
  startX: number;
  startY: number;
  lastX: number;
  startScrollLeft: number;
  timer: number | null;
  /** 長按命中的可排序元素 */
  source: HTMLElement | null;
  /** 跟隨指標的克隆幽靈 */
  ghost: HTMLElement | null;
  ghostRect: DOMRect | null;
  autoScrollDir: -1 | 0 | 1;
}

const createState = (): InteractionState => ({
  mode: 'idle',
  pointerId: null,
  startX: 0,
  startY: 0,
  lastX: 0,
  startScrollLeft: 0,
  timer: null,
  source: null,
  ghost: null,
  ghostRect: null,
  autoScrollDir: 0,
});

interface UseDragScrollOptions {
  /** 順序調整完成後回撥新的 key 順序 */
  onReorder?: (order: string[]) => void;
  /** 可排序項的屬性選擇器 */
  itemSelector?: string;
  /** 記錄順序用的 data 屬性名 */
  keyAttribute?: string;
}

/**
 * 導航選單橫向滾動容器的互動能力：
 *
 * 1. 滑鼠 / 觸控筆「按住拖動」→ 橫向滾動；
 * 2. 「長按選單項」→ 進入調整順序模式（不與滾動拖拽衝突：長按期間一旦明顯移動就轉為滾動）；
 * 3. 觸屏保留原生橫向滑動，長按同樣可排序；
 * 4. 暴露左右溢位狀態，供漸隱遮罩/箭頭提示"可以拖動"。
 */
export default function useDragScroll<T extends HTMLElement = HTMLDivElement>({
  onReorder,
  itemSelector = '[data-nav-key]',
  keyAttribute = 'data-nav-key',
}: UseDragScrollOptions = {}) {
  const containerRef = useRef<T | null>(null);
  const stateRef = useRef<InteractionState>(createState());
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const autoScrollTimerRef = useRef<number | null>(null);
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const [isDragging, setIsDragging] = useState(false);
  const [isReordering, setIsReordering] = useState(false);
  /** 長按計時中（已按住但還沒到長按時長），用於給使用者"繼續按住"的回饋 */
  const [isLongPressing, setIsLongPressing] = useState(false);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollState = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const { scrollLeft, clientWidth, scrollWidth } = el;
    const maxScroll = scrollWidth - clientWidth;
    const threshold = 1; // 容差，避免浮點誤差導致提示閃爍
    setCanScrollLeft(scrollLeft > threshold);
    setCanScrollRight(
      maxScroll > threshold && scrollLeft < maxScroll - threshold
    );
  }, []);

  /* ========== 溢位狀態監聽（尺寸 / 內容 / 滾動） ========== */
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let raf = 0;
    const scheduleUpdate = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        updateScrollState();
      });
    };

    scheduleUpdate();
    el.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate);

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(scheduleUpdate)
        : null;
    resizeObserver?.observe(el);
    // 內層內容寬度變化（選單項增減、字型載入完成）也要重新判斷
    const inner = el.firstElementChild as HTMLElement | null;
    if (inner) resizeObserver?.observe(inner);

    const mutationObserver =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(scheduleUpdate)
        : null;
    mutationObserver?.observe(el, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden'],
    });

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      el.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [updateScrollState]);

  /* ========== 指標互動 ========== */
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const state = stateRef.current;

    const queryItems = () =>
      Array.from(el.querySelectorAll<HTMLElement>(itemSelector));

    const clearLongPressTimer = () => {
      if (state.timer !== null) {
        window.clearTimeout(state.timer);
        state.timer = null;
      }
    };

    const clearSuppressTimer = () => {
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
    };

    const suppressNextClick = () => {
      suppressClickRef.current = true;
      clearSuppressTimer();
      suppressTimerRef.current = window.setTimeout(() => {
        suppressClickRef.current = false;
        suppressTimerRef.current = null;
      }, CLICK_SUPPRESS_MS);
    };

    /* ---------- 排序：幽靈 + 目標位移 ---------- */
    const createGhost = (source: HTMLElement) => {
      const rect = source.getBoundingClientRect();
      const ghost = source.cloneNode(true) as HTMLElement;
      ghost.removeAttribute('data-nav-key');
      ghost.removeAttribute('tabindex');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.classList.add('top-nav__reorder-ghost');
      ghost.style.width = `${rect.width}px`;
      ghost.style.height = `${rect.height}px`;
      ghost.style.left = `${rect.left}px`;
      ghost.style.top = `${rect.top}px`;
      document.body.appendChild(ghost);
      state.ghost = ghost;
      state.ghostRect = rect;
    };

    const removeGhost = () => {
      state.ghost?.remove();
      state.ghost = null;
      state.ghostRect = null;
    };

    const moveGhost = (clientX: number) => {
      const ghost = state.ghost;
      const rect = state.ghostRect;
      if (!ghost || !rect) return;
      const dx = clientX - state.startX;
      const maxLeft = window.innerWidth - rect.width - 4;
      const left = Math.min(Math.max(4, rect.left + dx), Math.max(4, maxLeft));
      ghost.style.transform = `translate3d(${
        left - rect.left
      }px, 0, 0) scale(${GHOST_LIFT_SCALE})`;
    };

    /** 依據指標位置把 source 插到合適的位置（帶 FLIP 過渡） */
    const updateReorderTarget = (clientX: number) => {
      const source = state.source;
      const parent = source?.parentElement;
      if (!source || !parent) return;

      const items = queryItems().filter(
        (item) => item.parentElement === parent
      );
      if (items.length < 2) return;

      let reference: HTMLElement | null = null;
      for (const item of items) {
        if (item === source) continue;
        const rect = item.getBoundingClientRect();
        if (clientX < rect.left + rect.width / 2) {
          reference = item;
          break;
        }
      }

      const nextSibling = reference ?? null;
      const currentNext = source.nextElementSibling as HTMLElement | null;
      if (nextSibling === currentNext) return;
      if (!nextSibling && !currentNext) return;
      if (nextSibling && currentNext === nextSibling) return;

      const beforeRects = new Map<HTMLElement, DOMRect>();
      items.forEach((item) => {
        if (item !== source)
          beforeRects.set(item, item.getBoundingClientRect());
      });

      if (nextSibling) {
        parent.insertBefore(source, nextSibling);
      } else {
        parent.appendChild(source);
      }

      // FLIP：讓兄弟項平滑讓位，避免生硬跳變
      beforeRects.forEach((before, item) => {
        const after = item.getBoundingClientRect();
        const dx = before.left - after.left;
        if (Math.abs(dx) < 1) return;
        if (typeof item.animate !== 'function') return;
        item.animate(
          [{ transform: `translateX(${dx}px)` }, { transform: 'none' }],
          { duration: 170, easing: 'cubic-bezier(0.2, 0, 0.2, 1)' }
        );
      });
    };

    /* ---------- 排序：邊緣自動滾動 ---------- */
    const stopAutoScroll = () => {
      if (autoScrollTimerRef.current !== null) {
        window.clearInterval(autoScrollTimerRef.current);
        autoScrollTimerRef.current = null;
      }
      state.autoScrollDir = 0;
    };

    const startAutoScroll = (dir: -1 | 1) => {
      if (state.autoScrollDir === dir) return;
      stopAutoScroll();
      state.autoScrollDir = dir;
      autoScrollTimerRef.current = window.setInterval(() => {
        const container = containerRef.current;
        if (!container) return;
        container.scrollLeft += dir * EDGE_SCROLL_STEP_PX;
        updateReorderTarget(state.lastX);
      }, 16);
    };

    const updateAutoScroll = (clientX: number) => {
      const rect = el.getBoundingClientRect();
      if (clientX < rect.left + EDGE_SCROLL_ZONE_PX) {
        startAutoScroll(-1);
      } else if (clientX > rect.right - EDGE_SCROLL_ZONE_PX) {
        startAutoScroll(1);
      } else {
        stopAutoScroll();
      }
    };

    /* ---------- 長按等待的視覺回饋 ---------- */
    const markPressed = (source: HTMLElement) => {
      source.classList.add('top-nav__longpress');
      setIsLongPressing(true);
    };

    const clearPressed = () => {
      state.source?.classList.remove('top-nav__longpress');
      // 兜底：清掉可能殘留的進度環
      containerRef.current
        ?.querySelectorAll('.top-nav__longpress')
        .forEach((node) => node.classList.remove('top-nav__longpress'));
      setIsLongPressing(false);
    };

    /* ---------- 進入排序模式 ---------- */
    const enterReorder = () => {
      const source = state.source;
      if (!source) return;
      state.mode = 'reorder';
      clearPressed();
      source.classList.add('top-nav__reorder-source');
      document.documentElement.classList.add('top-nav__is-reordering');
      createGhost(source);
      setIsReordering(true);
      updateScrollState();
      // 移動端輕微震動回饋，告訴使用者"已拿起"
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try {
          navigator.vibrate?.(12);
        } catch {
          /* 忽略不支援振動的環境 */
        }
      }
    };

    const finishInteraction = () => {
      clearLongPressTimer();
      clearPressed();
      stopAutoScroll();

      const wasReorder = state.mode === 'reorder';
      const wasScroll = state.mode === 'scroll';

      if (wasReorder) {
        state.source?.classList.remove('top-nav__reorder-source');
        document.documentElement.classList.remove('top-nav__is-reordering');
        removeGhost();
        setIsReordering(false);

        const keys = queryItems()
          .map((item) => item.getAttribute(keyAttribute))
          .filter((key): key is string => !!key);
        if (keys.length > 0) onReorderRef.current?.(keys);
        suppressNextClick();
      }

      if (wasScroll) {
        suppressNextClick();
        setIsDragging(false);
      }

      state.mode = 'idle';
      state.pointerId = null;
      state.source = null;
      updateScrollState();
    };

    /* ---------- 指標事件 ---------- */
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      stopAutoScroll();
      clearLongPressTimer();

      const target = event.target as HTMLElement | null;
      const itemEl = target?.closest<HTMLElement>(itemSelector) ?? null;
      const inside = itemEl && el.contains(itemEl) ? itemEl : null;

      const canScroll = el.scrollWidth - el.clientWidth > 1;
      if (!canScroll && !inside) return;

      state.mode = 'pending';
      state.pointerId = event.pointerId;
      state.startX = event.clientX;
      state.startY = event.clientY;
      state.lastX = event.clientX;
      state.startScrollLeft = el.scrollLeft;
      state.source = inside;

      if (inside) {
        // 長按 → 進入調整順序（觸屏與滑鼠一致）
        markPressed(inside);
        state.timer = window.setTimeout(() => {
          state.timer = null;
          if (state.mode !== 'pending') return;
          enterReorder();
        }, LONG_PRESS_MS);
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (state.mode === 'idle') return;
      if (state.pointerId !== null && event.pointerId !== state.pointerId)
        return;

      const dx = event.clientX - state.startX;
      const dy = event.clientY - state.startY;
      state.lastX = event.clientX;

      /* ---- 排序中 ---- */
      if (state.mode === 'reorder') {
        event.preventDefault();
        moveGhost(event.clientX);
        updateReorderTarget(event.clientX);
        updateAutoScroll(event.clientX);
        return;
      }

      /* ---- 長按等待中 ---- */
      if (state.mode === 'pending') {
        if (
          Math.abs(dx) < MOVE_TOLERANCE_PX &&
          Math.abs(dy) < MOVE_TOLERANCE_PX
        ) {
          return;
        }
        clearLongPressTimer();
        clearPressed();
        // 觸屏：交給瀏覽器原生橫向滑動，不接管
        if (event.pointerType === 'touch' || !state.source) {
          state.mode = 'idle';
          return;
        }
        if (Math.abs(dy) > Math.abs(dx)) {
          // 縱向手勢不是水平滾動的意圖
          state.mode = 'idle';
          return;
        }
        state.mode = 'scroll';
        setIsDragging(true);
      }

      /* ---- 拖動滾動 ---- */
      if (state.mode === 'scroll') {
        if (Math.abs(dx) < DRAG_THRESHOLD_PX) return;
        el.scrollLeft = state.startScrollLeft - dx;
        event.preventDefault();
      }
    };

    const onPointerUp = () => {
      if (state.mode === 'idle') return;
      finishInteraction();
    };

    const onPointerCancel = () => {
      if (state.mode === 'idle') return;
      finishInteraction();
    };

    // 觸屏：排序中阻止頁面/容器滾動，其餘情況保留原生滑動
    const onTouchMove = (event: TouchEvent) => {
      if (state.mode === 'reorder' && event.cancelable) {
        event.preventDefault();
      }
    };

    // 長按結束後瀏覽器可能彈出上下文選單，排序中需要遮蔽
    const onContextMenu = (event: Event) => {
      if (state.mode === 'reorder') event.preventDefault();
    };

    // 長按等待期間避免選中文字
    const onSelectStart = (event: Event) => {
      if (state.mode !== 'idle') event.preventDefault();
    };

    el.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('contextmenu', onContextMenu);
    el.addEventListener('selectstart', onSelectStart);

    return () => {
      clearLongPressTimer();
      clearPressed();
      clearSuppressTimer();
      stopAutoScroll();
      removeGhost();
      document.documentElement.classList.remove('top-nav__is-reordering');
      el.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('contextmenu', onContextMenu);
      el.removeEventListener('selectstart', onSelectStart);
    };
  }, [itemSelector, keyAttribute, updateScrollState]);

  /** 按距離平滑滾動（供左右提示按鈕使用） */
  const scrollBy = useCallback((distance: number) => {
    containerRef.current?.scrollBy({ left: distance, behavior: 'smooth' });
  }, []);

  /** 捕獲階段攔截"拖拽/排序結束後的點擊"，避免誤觸發連結跳轉 */
  const handleClickCapture = useCallback((event: ReactMouseEvent<T>) => {
    if (!suppressClickRef.current) return;
    suppressClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  return {
    containerRef,
    isDragging,
    isReordering,
    /** 已按住選單項、正在等待長按判定完成 */
    isLongPressing,
    canScrollLeft,
    canScrollRight,
    scrollBy,
    handleClickCapture,
    updateScrollState,
  };
}
