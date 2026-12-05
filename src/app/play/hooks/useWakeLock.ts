/* eslint-disable @typescript-eslint/ban-ts-comment, @typescript-eslint/no-explicit-any, react-hooks/exhaustive-deps, no-console, @next/next/no-img-element */

'use client';

import { useRef } from 'react';

// Wake Lock API 型別宣告
interface WakeLockSentinel {
  released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
  removeEventListener(type: 'release', listener: () => void): void;
}

/**
 * 封裝螢幕常亮（Wake Lock）能力。
 *
 * 返回 requestWakeLock / releaseWakeLock，供播放器在播放/暫停、
 * 頁面可見性變化時呼叫。
 */
export function useWakeLock() {
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  const requestWakeLock = async () => {
    try {
      // 檢查頁面是否可見
      if (document.hidden) {
        console.log('頁面不可見，跳過 Wake Lock 請求');
        return;
      }

      if ('wakeLock' in navigator) {
        wakeLockRef.current = await (navigator as any).wakeLock.request(
          'screen'
        );
        console.log('Wake Lock 已啟用');
      }
    } catch (err) {
      console.warn('Wake Lock 請求失敗:', err);
    }
  };

  const releaseWakeLock = async () => {
    try {
      if (wakeLockRef.current) {
        await wakeLockRef.current.release();
        wakeLockRef.current = null;
        console.log('Wake Lock 已釋放');
      }
    } catch (err) {
      console.warn('Wake Lock 釋放失敗:', err);
    }
  };

  return { requestWakeLock, releaseWakeLock };
}
