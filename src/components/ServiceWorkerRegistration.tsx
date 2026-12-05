'use client';

import { useEffect } from 'react';

import { detectStreamingCapability } from '@/lib/stream-saver-fallback';

/**
 * Service Worker 註冊元件
 * 用於支援邊下邊存功能的流式下載
 * 
 * 注意：在 Cloudflare Pages/Vercel/Netlify 等平臺上，
 * Service Worker 可能因為構建輸出方式不同而無法正常工作。
 * 會自動降級到 File System Access API 或 Blob 方案。
 */
export default function ServiceWorkerRegistration() {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    // 檢測流式下載能力
    const cap = detectStreamingCapability();

    // 如果支援 Service Worker，嘗試註冊
    if (cap.method === 'service-worker') {
      // 先檢查 sw.js 是否存在
      fetch('/sw.js', { method: 'HEAD' })
        .then((response) => {
          if (!response.ok) {
            throw new Error('Service Worker 檔案不存在');
          }
          
          return navigator.serviceWorker.register('/sw.js', { 
            scope: '/',
            updateViaCache: 'none'
          });
        })
        .then((reg) => {
          // eslint-disable-next-line no-console
          console.log('✅ Service Worker 註冊成功，支援完整的邊下邊存功能');
          
          reg.addEventListener('updatefound', () => {
            // eslint-disable-next-line no-console
            console.log('Service Worker 發現更新');
          });
        })
        .catch((err) => {
          // eslint-disable-next-line no-console
          console.warn('⚠️ Service Worker 註冊失敗，將使用降級方案:', err.message);
        });
    } else if (cap.method === 'file-system-access') {
      // eslint-disable-next-line no-console
      console.log('✅ 支援 File System Access API，可以使用邊下邊存功能（Chrome/Edge）');
    } else if (cap.method === 'blob') {
      // eslint-disable-next-line no-console
      console.warn(
        '⚠️ 當前環境使用 Blob 降級方案\n' +
        `限制: ${cap.limitation}\n` +
        '建議：使用 Chrome/Edge 瀏覽器或本地部署版本以獲得更好的下載體驗'
      );
    }
  }, []);

  return null;
}
