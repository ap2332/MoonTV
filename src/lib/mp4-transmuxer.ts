/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * MP4 轉碼工具
 * 使用 mux.js 將 TS 片段轉換為 MP4 格式
 * 基於 https://github.com/videojs/mux.js
 */

/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-expect-error - mux.js 沒有完整的 TypeScript 型別定義
import muxjs from 'mux.js';
/* eslint-enable @typescript-eslint/ban-ts-comment */

/**
 * TS 轉 MP4 轉碼器
 * 使用 mux.js 的 Transmuxer 進行轉碼
 */
export class TSToMP4Transmuxer {
  private transmuxer: any;
  private mp4Segments: Uint8Array[] = [];
  private isInitialized = false;
  private duration: number;

  constructor(duration?: number) {
    this.duration = duration || 0;
    this.transmuxer = new muxjs.mp4.Transmuxer({
      keepOriginalTimestamps: true,
      duration: this.duration,
    });

    // 監聽資料事件
    this.transmuxer.on('data', (segment: any) => {
      const data = new Uint8Array(segment.initSegment.byteLength + segment.data.byteLength);
      data.set(segment.initSegment, 0);
      data.set(segment.data, segment.initSegment.byteLength);
      this.mp4Segments.push(data);
    });

    // 監聽完成事件
    this.transmuxer.on('done', () => {
      this.isInitialized = true;
    });
  }

  /**
   * 推送 TS 資料進行轉碼
   * @param tsData - TS 格式的資料
   */
  push(tsData: Uint8Array): void {
    this.transmuxer.push(tsData);
  }

  /**
   * 重新整理轉碼器，完成轉碼
   */
  flush(): void {
    this.transmuxer.flush();
  }

  /**
   * 獲取轉碼後的 MP4 資料
   * @returns MP4 格式的 Blob
   */
  getMP4Blob(): Blob {
    if (this.mp4Segments.length === 0) {
      throw new Error('沒有可用的 MP4 資料');
    }

    // 合併所有 MP4 片段
    const totalLength = this.mp4Segments.reduce((acc, segment) => acc + segment.byteLength, 0);
    const mp4Data = new Uint8Array(totalLength);
    
    let offset = 0;
    for (const segment of this.mp4Segments) {
      mp4Data.set(segment, offset);
      offset += segment.byteLength;
    }

    return new Blob([mp4Data], { type: 'video/mp4' });
  }

  /**
   * 重置轉碼器
   */
  reset(): void {
    this.mp4Segments = [];
    this.isInitialized = false;
    // 建立新的 transmuxer 例項
    this.transmuxer = new muxjs.mp4.Transmuxer({
      keepOriginalTimestamps: true,
      duration: this.duration,
    });

    // 重新繫結事件
    this.transmuxer.on('data', (segment: any) => {
      const data = new Uint8Array(segment.initSegment.byteLength + segment.data.byteLength);
      data.set(segment.initSegment, 0);
      data.set(segment.data, segment.initSegment.byteLength);
      this.mp4Segments.push(data);
    });

    this.transmuxer.on('done', () => {
      this.isInitialized = true;
    });
  }

  /**
   * 檢查是否已初始化
   */
  isReady(): boolean {
    return this.isInitialized;
  }
}

/**
 * 批次轉碼 TS 片段為 MP4
 * @param tsSegments - TS 片段陣列
 * @param duration - 影片時長（秒）
 * @returns MP4 格式的 Blob
 */
/**
 * 批次轉碼 TS 片段為 MP4
 * @param tsSegments - TS 片段陣列
 * @param duration - 影片總時長（秒，可選）
 * @returns MP4 格式的 Blob
 */
export function transmuxTSToMP4(tsSegments: ArrayBuffer[], duration?: number): Blob {
  const transmuxer = new TSToMP4Transmuxer(duration);

  // 推送所有 TS 片段
  for (const segment of tsSegments) {
    transmuxer.push(new Uint8Array(segment));
  }

  // 完成轉碼
  transmuxer.flush();

  // 返回 MP4 資料
  return transmuxer.getMP4Blob();
}

/**
 * 流式轉碼器（用於邊下邊存場景）
 * 支援增量轉碼，適合大檔案下載
 */
export class StreamingTransmuxer {
  private transmuxer: any;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private segmentCount = 0;
  private isFirstSegment = true;
  private duration: number;
  private writeError: Error | null = null; // 跟蹤寫入錯誤
  private pendingWrites: Promise<void>[] = []; // 跟蹤待完成的寫入操作

  constructor(writer?: WritableStreamDefaultWriter<Uint8Array>, duration?: number) {
    this.writer = writer || null;
    this.duration = duration || 0;
    this.transmuxer = new muxjs.mp4.Transmuxer({
      keepOriginalTimestamps: true,
      duration: this.duration,
    });

    // 監聽資料事件 - 直接寫入流
    this.transmuxer.on('data', async (segment: any) => {
      // 如果已經有寫入錯誤，不再處理新的資料
      if (this.writeError) {
        return;
      }

      try {
        // 對於第一個片段，需要寫入初始化段
        if (this.isFirstSegment && segment.initSegment) {
          if (this.writer) {
            await this.writer.write(new Uint8Array(segment.initSegment));
          }
          this.isFirstSegment = false;
        }

        // 寫入資料段
        if (segment.data && this.writer) {
          await this.writer.write(new Uint8Array(segment.data));
        }

        this.segmentCount++;
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error('寫入 MP4 資料失敗:', error);
        this.writeError = error instanceof Error ? error : new Error(String(error));
        throw error;
      }
    });
  }

  /**
   * 設定寫入流
   */
  setWriter(writer: WritableStreamDefaultWriter<Uint8Array>): void {
    this.writer = writer;
  }

  /**
   * 推送 TS 資料並立即轉碼
   */
  async pushAndTransmux(tsData: Uint8Array): Promise<void> {
    // 如果已經有寫入錯誤，立即丟擲
    if (this.writeError) {
      throw this.writeError;
    }

    this.transmuxer.push(tsData);
    this.transmuxer.flush();
    
    // 等待一小段時間，讓 data 事件有機會執行並捕獲錯誤
    // 注意：這是一個折中方案，因為 muxjs 的 data 事件是非同步的
    await new Promise(resolve => setTimeout(resolve, 0));
    
    // 再次檢查是否有寫入錯誤
    if (this.writeError) {
      throw this.writeError;
    }
  }

  /**
   * 完成轉碼並關閉流
   */
  async finish(): Promise<void> {
    this.transmuxer.flush();
    
    if (this.writer) {
      try {
        await this.writer.close();
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error('關閉寫入流失敗:', error);
      }
    }
  }

  /**
   * 獲取已轉碼的片段數量
   */
  getSegmentCount(): number {
    return this.segmentCount;
  }

  /**
   * 重置轉碼器
   */
  reset(): void {
    this.segmentCount = 0;
    this.isFirstSegment = true;
    this.transmuxer = new muxjs.mp4.Transmuxer({
      keepOriginalTimestamps: true,
      duration: this.duration,
    });

    // 重新繫結事件
    this.transmuxer.on('data', async (segment: any) => {
      try {
        if (this.isFirstSegment && segment.initSegment) {
          if (this.writer) {
            await this.writer.write(new Uint8Array(segment.initSegment));
          }
          this.isFirstSegment = false;
        }

        if (segment.data && this.writer) {
          await this.writer.write(new Uint8Array(segment.data));
        }

        this.segmentCount++;
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error('寫入 MP4 資料失敗:', error);
        throw error;
      }
    });
  }
}

/**
 * 檢測資料是否為 TS 格式
 * @param data - 待檢測的資料
 * @returns 是否為 TS 格式
 */
export function isTSFormat(data: Uint8Array): boolean {
  // TS 檔案以 0x47 (sync byte) 開頭
  // 通常每 188 位元組有一個 sync byte
  if (data.length < 188) {
    return false;
  }

  // 檢查前幾個 sync byte
  return data[0] === 0x47 && (data.length < 188 || data[188] === 0x47);
}

/**
 * 估算轉碼後的 MP4 檔案大小
 * @param tsSize - TS 檔案大小（位元組）
 * @returns 預估的 MP4 檔案大小（位元組）
 */
export function estimateMP4Size(tsSize: number): number {
  // MP4 容器通常比 TS 容器稍小（TS 有額外的包頭開銷）
  // 經驗值：MP4 約為 TS 的 95-98%
  return Math.round(tsSize * 0.96);
}
