/* eslint-disable no-console, @typescript-eslint/no-explicit-any, @typescript-eslint/no-non-null-assertion */
'use client';

import { useEffect } from 'react';

import { getAuthInfoFromBrowserCookie } from '@/lib/auth';

/**
 * 使用者線上心跳元件
 * 頁面載入時記錄一次使用者的線上時間
 * 僅執行一次（元件掛載時）
 * 僅在使用者登入狀態下執行
 */
export default function UserOnlineUpdate() {
  useEffect(() => {
    const updateOnline = async () => {
      try {
        // 檢查使用者是否已登入
        const authInfo = getAuthInfoFromBrowserCookie();
        if (!authInfo?.username) {
          // 使用者未登入，跳過線上時間更新
          return;
        }
        const response = await fetch('/api/user/online', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
          cache: 'no-store',
        });

        if (!response.ok) {
          const body = await response.text().catch(() => '');
          console.error('更新使用者線上時間失敗', {
            status: response.status,
            statusText: response.statusText,
            body,
          });
        }
      } catch (error) {
        console.error('呼叫更新使用者線上時間介面出錯', error);
      }
    };
    updateOnline();
  }, []);

  return null;
}
