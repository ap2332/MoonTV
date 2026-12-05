'use client';

import { memo, useEffect, useState } from 'react';

import DownloadManager from './DownloadManager';

/**
 * 全域性下載管理器元件
 * 在根佈局中渲染一次，被所有導航欄元件共享
 * 透過自定義事件進行通訊
 */
const GlobalDownloadManager = () => {
  const [showDownloadManager, setShowDownloadManager] = useState(false);

  // 監聽顯示下載管理器的事件（從 TopNav 或 MobileHeader 觸發）
  useEffect(() => {
    const handleShowEvent = () => setShowDownloadManager(true);
    
    if (typeof window !== 'undefined') {
      window.addEventListener('showDownloadManager', handleShowEvent);
    }

    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('showDownloadManager', handleShowEvent);
      }
    };
  }, []);

  return (
    <DownloadManager
      isOpen={showDownloadManager}
      onClose={() => setShowDownloadManager(false)}
    />
  );
};

// 使用 React.memo 最佳化
export default memo(GlobalDownloadManager);
