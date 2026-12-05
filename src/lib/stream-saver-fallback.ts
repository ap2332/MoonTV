/* eslint-disable @typescript-eslint/no-explicit-any, no-console */
/**
 * StreamSaver 降級方案
 * 在不支援 Service Worker 的環境中使用
 * 優先使用 File System Access API，其次使用 Blob 降級
 */

/** 檔案系統目錄控制代碼的最小結構，避免依賴額外的 TS 型別包 */
export interface DirectoryHandleLike {
  name: string;
  getFileHandle: (
    name: string,
    options?: { create?: boolean }
  ) => Promise<{
    createWritable: () => Promise<{
      write: (data: Uint8Array) => Promise<void>;
      close: () => Promise<void>;
      abort?: (reason?: unknown) => Promise<void>;
    }>;
  }>;
  queryPermission?: (descriptor?: {
    mode?: 'read' | 'readwrite';
  }) => Promise<PermissionState>;
  requestPermission?: (descriptor?: {
    mode?: 'read' | 'readwrite';
  }) => Promise<PermissionState>;
}

/**
 * 檢查是否支援 File System Access API。
 *
 * 批次下載統一使用「選擇一次資料夾 → 每集在該目錄建立檔案」的方式，
 * 因此同時要求 showSaveFilePicker 與 showDirectoryPicker 可用。
 */
export function supportsFileSystemAccess(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as any).showSaveFilePicker === 'function' &&
    typeof (window as any).showDirectoryPicker === 'function'
  );
}

/** 清理檔名中 Windows / macOS / Linux 都不允許的字元 */
export function sanitizeFileName(filename: string): string {
  const cleaned = Array.from(filename)
    .map((ch) => (ch.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(ch) ? '_' : ch))
    .join('')
    .replace(/[. ]+$/g, '')
    .trim();
  return cleaned || 'download';
}

/**
 * 透過已選中的目錄控制代碼建立寫入流。
 *
 * `getFileHandle/createWritable` 不要求使用者手勢，因此批次任務的後續集數
 * 可以在解析完成後直接寫入同一個目錄。
 */
export async function createDirectoryFileWriteStream(
  directoryHandle: DirectoryHandleLike,
  filename: string
): Promise<WritableStream<Uint8Array>> {
  if (!directoryHandle || typeof directoryHandle.getFileHandle !== 'function') {
    throw new Error('儲存資料夾不可用，請重新選擇');
  }

  const fileHandle = await directoryHandle.getFileHandle(
    sanitizeFileName(filename),
    { create: true }
  );
  const writable = await fileHandle.createWritable();

  return new WritableStream<Uint8Array>({
    async write(chunk: Uint8Array) {
      await writable.write(chunk);
    },
    async close() {
      await writable.close();
    },
    async abort(reason: unknown) {
      if (writable.abort) await writable.abort(reason);
    },
  });
}

/**
 * 使用 File System Access API 建立寫入流
 */
export async function createFileSystemWriteStream(
  filename: string,
  _fileSize?: number
): Promise<WritableStream<Uint8Array> | null> {
  if (!supportsFileSystemAccess()) {
    return null;
  }

  try {
    // 根據檔名字尾動態設定 accept 型別，避免移動端總是 .m3u8
    let acceptExt = '.ts';
    if (filename.toLowerCase().endsWith('.mp4')) acceptExt = '.mp4';
    else if (filename.toLowerCase().endsWith('.ts')) acceptExt = '.ts';
    const options: any = {
      suggestedName: filename,
      types: [
        {
          description: 'Video files',
          accept: {
            'video/*': [acceptExt],
          },
        },
      ],
    };

    // 請求使用者選擇儲存位置
    const fileHandle = await (window as any).showSaveFilePicker(options);
    const writable = await fileHandle.createWritable();

    return new WritableStream({
      async write(chunk: Uint8Array) {
        await writable.write(chunk);
      },
      async close() {
        await writable.close();
      },
      async abort(reason: any) {
        await writable.abort(reason);
      },
    });
  } catch (err: any) {
    if (err.name === 'AbortError') {
      console.log('使用者取消了檔案儲存');
      return null;
    }
    console.error('File System Access API 錯誤:', err);
    return null;
  }
}

/**
 * Blob 降級方案 - 將資料收集到記憶體後一次性下載
 * 注意：大檔案可能導致記憶體溢位
 */
export function createBlobWriteStream(
  filename: string,
  maxSize: number = 500 * 1024 * 1024 // 預設最大 500MB
): WritableStream<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let totalSize = 0;

  return new WritableStream({
    write(chunk: Uint8Array) {
      totalSize += chunk.length;

      if (totalSize > maxSize) {
        throw new Error(
          `檔案大小超過限制 (${Math.round(maxSize / 1024 / 1024)}MB)，` +
            '請使用支援 Service Worker 或 File System Access API 的瀏覽器'
        );
      }

      chunks.push(chunk);
    },
    close() {
      // 建立 Blob 並觸發下載
      const blob = new Blob(chunks as BlobPart[], {
        type: 'application/octet-stream',
      });
      const url = URL.createObjectURL(blob);

      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();

      // 清理
      setTimeout(() => {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }, 100);

      // 清除記憶體
      chunks.length = 0;
    },
    abort(reason: any) {
      console.error('下載被中止:', reason);
      chunks.length = 0;
    },
  });
}

/**
 * 智慧選擇最佳的寫入流方案
 */
export async function createAdaptiveWriteStream(
  filename: string,
  estimatedSize?: number
): Promise<WritableStream<Uint8Array>> {
  // 1. 優先嚐試 File System Access API（Chrome/Edge）
  if (supportsFileSystemAccess()) {
    console.log('使用 File System Access API');
    const stream = await createFileSystemWriteStream(filename, estimatedSize);
    if (stream) return stream;
  }

  // 2. 檢查 Service Worker 是否可用
  if (
    'serviceWorker' in navigator &&
    navigator.serviceWorker.controller &&
    window.isSecureContext
  ) {
    console.log('Service Worker 可用，嘗試使用流式下載');
    // 這裡返回 null，讓呼叫方使用原始的 stream-saver 實現
    throw new Error('USE_SERVICE_WORKER');
  }

  // 3. 降級到 Blob 方案（有大小限制）
  console.warn('當前環境不支援流式下載，使用 Blob 降級方案（可能有記憶體限制）');

  // 如果檔案太大，警告使用者
  if (estimatedSize && estimatedSize > 500 * 1024 * 1024) {
    const confirmDownload = confirm(
      '檔案較大，可能導致記憶體不足。建議使用 Chrome/Edge 瀏覽器或本地部署版本。\n\n是否繼續下載？'
    );

    if (!confirmDownload) {
      throw new Error('使用者取消下載');
    }
  }

  return createBlobWriteStream(filename);
}

/**
 * 檢測當前平臺是否支援邊下邊存
 */
export function detectStreamingCapability(): {
  supported: boolean;
  method: 'service-worker' | 'file-system-access' | 'blob' | 'none';
  limitation?: string;
} {
  // 檢測是否在雲平臺
  const isCloudPlatform =
    typeof window !== 'undefined' &&
    (window.location.hostname.includes('pages.dev') ||
      window.location.hostname.includes('.workers.dev') ||
      window.location.hostname.includes('.vercel.app') ||
      window.location.hostname.includes('.netlify.app'));

  // 1. File System Access API
  if (supportsFileSystemAccess()) {
    return {
      supported: true,
      method: 'file-system-access',
    };
  }

  // 2. Service Worker
  if (
    'serviceWorker' in navigator &&
    window.isSecureContext &&
    !isCloudPlatform
  ) {
    return {
      supported: true,
      method: 'service-worker',
    };
  }

  // 3. Blob 降級
  return {
    supported: true,
    method: 'blob',
    limitation: '檔案大小限制約 500MB，不支援超大檔案',
  };
}
