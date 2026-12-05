/* eslint-disable @typescript-eslint/no-explicit-any,no-console */
import he from 'he';
import Hls from 'hls.js';

function getDoubanImageProxyConfig(): {
  proxyType:
    | 'direct'
    | 'server'
    | 'img3'
    | 'cmliussss-cdn-tencent'
    | 'cmliussss-cdn-ali'
    | 'custom';
  proxyUrl: string;
} {
  const doubanImageProxyType =
    localStorage.getItem('doubanImageProxyType') ||
    (window as any).RUNTIME_CONFIG?.DOUBAN_IMAGE_PROXY_TYPE ||
    'direct';
  const doubanImageProxy =
    localStorage.getItem('doubanImageProxyUrl') ||
    (window as any).RUNTIME_CONFIG?.DOUBAN_IMAGE_PROXY ||
    '';
  return {
    proxyType: doubanImageProxyType,
    proxyUrl: doubanImageProxy,
  };
}

/**
 * 處理圖片 URL，如果設定了圖片代理則使用代理
 */
export function processImageUrl(originalUrl: string): string {
  if (!originalUrl) return originalUrl;

  const normalizedUrl = originalUrl.trim();

  // 已經是本地代理、內聯資源或本地資源時，直接返回
  if (
    normalizedUrl.startsWith('/api/image-proxy?url=') ||
    normalizedUrl.startsWith('data:') ||
    normalizedUrl.startsWith('blob:') ||
    normalizedUrl.startsWith('/')
  ) {
    return normalizedUrl;
  }

  // HTTPS 頁面下直接載入 http 圖片會觸發 Mixed Content，統一走服務端代理兜底
  if (normalizedUrl.startsWith('http://')) {
    return `/api/image-proxy?url=${encodeURIComponent(normalizedUrl)}`;
  }

  // 僅處理豆瓣圖片代理
  if (!normalizedUrl.includes('doubanio.com')) {
    return normalizedUrl;
  }

  const { proxyType, proxyUrl } = getDoubanImageProxyConfig();
  switch (proxyType) {
    case 'server':
      return `/api/image-proxy?url=${encodeURIComponent(normalizedUrl)}`;
    case 'img3':
      return normalizedUrl.replace(/img\d+\.doubanio\.com/g, 'img3.doubanio.com');
    case 'cmliussss-cdn-tencent':
      return normalizedUrl.replace(
        /img\d+\.doubanio\.com/g,
        'img.doubanio.cmliussss.net'
      );
    case 'cmliussss-cdn-ali':
      return normalizedUrl.replace(
        /img\d+\.doubanio\.com/g,
        'img.doubanio.cmliussss.com'
      );
    case 'custom':
      return `${proxyUrl}${encodeURIComponent(normalizedUrl)}`;
    case 'direct':
    default:
      return normalizedUrl;
  }
}

/**
 * 從m3u8地址獲取影片質量等級和網路資訊
 * @param m3u8Url m3u8播放列表的URL
 * @returns Promise<{quality: string, loadSpeed: string, pingTime: number}> 影片質量等級和網路資訊
 */
export async function getVideoResolutionFromM3u8(m3u8Url: string): Promise<{
  quality: string; // 如720p、1080p等
  loadSpeed: string; // 自動轉換為KB/s或MB/s
  pingTime: number; // 網路延遲（毫秒）
}> {
  try {
    // 直接使用m3u8 URL作為影片源，避免CORS問題
    return new Promise((resolve, reject) => {
      const video = document.createElement('video');
      video.muted = true;
      video.preload = 'metadata';

      // 測量網路延遲（ping時間） - 使用m3u8 URL而不是ts檔案
      const pingStart = performance.now();
      let pingTime = 0;

      // 測量ping時間（使用m3u8 URL）
      fetch(m3u8Url, { method: 'HEAD', mode: 'no-cors' })
        .then(() => {
          pingTime = performance.now() - pingStart;
        })
        .catch(() => {
          pingTime = performance.now() - pingStart; // 記錄到失敗為止的時間
        });

      // 固定使用hls.js載入
      const hls = new Hls();

      // 設定超時處理
      const timeout = setTimeout(() => {
        hls.destroy();
        video.remove();
        reject(new Error('Timeout loading video metadata'));
      }, 4000);

      video.onerror = () => {
        clearTimeout(timeout);
        hls.destroy();
        video.remove();
        reject(new Error('Failed to load video metadata'));
      };

      let actualLoadSpeed = '未知';
      let hasSpeedCalculated = false;
      let hasMetadataLoaded = false;

      let fragmentStartTime = 0;

      // 檢查是否可以返回結果
      const checkAndResolve = () => {
        if (
          hasMetadataLoaded &&
          (hasSpeedCalculated || actualLoadSpeed !== '未知')
        ) {
          clearTimeout(timeout);
          const width = video.videoWidth;
          const height = video.videoHeight;
          if ((width && width > 0) || (height && height > 0)) {
            hls.destroy();
            video.remove();

            // 優先按高度判定：採集站大量 1920x800 的裁邊片，只看寬度會被
            // 誤標成 1080p，實際只有 720p 級別；高度已知時不做寬度兜底，
            // 否則 1280x360 這類矮畫幅會被抬成 720p。
            const quality =
              height > 0
                ? height >= 2160
                  ? '4K'
                  : height >= 1440
                  ? '2K'
                  : height >= 1080
                  ? '1080p'
                  : height >= 720
                  ? '720p'
                  : height >= 480
                  ? '480p'
                  : 'SD'
                : width >= 3840
                ? '4K'
                : width >= 2560
                ? '2K'
                : width >= 1920
                ? '1080p'
                : width >= 1280
                ? '720p'
                : width >= 854
                ? '480p'
                : 'SD';

            resolve({
              quality,
              loadSpeed: actualLoadSpeed,
              pingTime: Math.round(pingTime),
            });
          } else {
            // webkit 無法獲取尺寸，直接返回
            resolve({
              quality: '未知',
              loadSpeed: actualLoadSpeed,
              pingTime: Math.round(pingTime),
            });
          }
        }
      };

      // 監聽片段載入開始
      hls.on(Hls.Events.FRAG_LOADING, () => {
        fragmentStartTime = performance.now();
      });

      // 監聽片段載入完成，只需首個分片即可計算速度
      hls.on(Hls.Events.FRAG_LOADED, (event: any, data: any) => {
        if (
          fragmentStartTime > 0 &&
          data &&
          data.payload &&
          !hasSpeedCalculated
        ) {
          const loadTime = performance.now() - fragmentStartTime;
          const size = data.payload.byteLength || 0;

          if (loadTime > 0 && size > 0) {
            const speedKBps = size / 1024 / (loadTime / 1000);

            // 立即計算速度，無需等待更多分片
            const avgSpeedKBps = speedKBps;

            if (avgSpeedKBps >= 1024) {
              actualLoadSpeed = `${(avgSpeedKBps / 1024).toFixed(1)} MB/s`;
            } else {
              actualLoadSpeed = `${avgSpeedKBps.toFixed(1)} KB/s`;
            }
            hasSpeedCalculated = true;
            checkAndResolve(); // 嘗試返回結果
          }
        }
      });

      hls.loadSource(m3u8Url);
      hls.attachMedia(video);

      // 監聽hls.js錯誤
      hls.on(Hls.Events.ERROR, (event: any, data: any) => {
        console.error('HLS錯誤:', data);
        if (data.fatal) {
          clearTimeout(timeout);
          hls.destroy();
          video.remove();
          reject(new Error(`HLS播放失敗: ${data.type}`));
        }
      });

      // 監聽影片後設資料載入完成
      video.onloadedmetadata = () => {
        hasMetadataLoaded = true;
        checkAndResolve(); // 嘗試返回結果
      };
    });
  } catch (error) {
    throw new Error(
      `Error getting video resolution: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

export function cleanHtmlTags(text: string): string {
  if (!text) return '';

  const cleanedText = text
    .replace(/<[^>]+>/g, '\n') // 將 HTML 標籤替換為換行
    .replace(/\n+/g, '\n') // 將多個連續換行合併為一個
    .replace(/[ \t]+/g, ' ') // 將多個連續空格和製表符合併為一個空格，但保留換行符
    .replace(/^\n+|\n+$/g, '') // 去掉首尾換行
    .trim(); // 去掉首尾空格

  // 使用 he 庫解碼 HTML 實體
  return he.decode(cleanedText);
}

/**
 * 獲取設定的超時時間（秒）
 * 從 localStorage 讀取，如果不存在或無效則返回預設值3秒
 */
export function getRequestTimeout(): number {
  if (typeof window === 'undefined') {
    return 30; // 伺服器端返回預設值
  }
  
  try {
    const savedTimeout = localStorage.getItem('requestTimeout');
    if (savedTimeout) {
      const timeoutSeconds = parseInt(savedTimeout, 10);
      if (!isNaN(timeoutSeconds) && timeoutSeconds >= 1 && timeoutSeconds <= 60) {
        return timeoutSeconds;
      }
    }
  } catch (error) {
    console.warn('Failed to read timeout from localStorage:', error);
  }
  
  return 30; // 預設30秒
}
