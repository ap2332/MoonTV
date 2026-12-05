/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 主播放列表選檔迴歸測試。
 *
 * 覆蓋 P1-6（畫質切換）與片段預快取之間的耦合點：預取器解析主播放列表時
 * 必須按"使用者當前選擇的高度"取子播放列表，否則使用者切到 480p 後快取的仍是
 * 1080p 分片，快取命中率會直接掉到 0。
 */

import { parseM3U8 } from '../m3u8-downloader';

const MASTER = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=5200000,RESOLUTION=1920x1080',
  'v1080/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720',
  'v720/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=1100000,RESOLUTION=854x480',
  'v480/index.m3u8',
].join('\n');

const MEDIA = (tag: string) =>
  [
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:10',
    `#EXTINF:10.0,${tag}`,
    `${tag}-0.ts`,
    `#EXTINF:10.0,${tag}`,
    `${tag}-1.ts`,
    '#EXT-X-ENDLIST',
  ].join('\n');

beforeEach(() => {
  (global as any).fetch = jest.fn(async (input: any) => {
    const url = String(input);
    const body = url.endsWith('master.m3u8')
      ? MASTER
      : MEDIA(url.split('/').slice(-2)[0] || 'seg');
    return { ok: true, text: async () => body };
  });
});

describe('主播放列表選檔（P1-6 × 片段預快取）', () => {
  it('不傳偏好時取最高頻寬（保持歷史行為）', async () => {
    const task = await parseM3U8('http://cdn.test/master.m3u8');
    expect(task.url).toBe('http://cdn.test/v1080/index.m3u8');
  });

  it('傳 height=720 時命中同高度檔位', async () => {
    const task = await parseM3U8('http://cdn.test/master.m3u8', 0, {
      height: 720,
    });
    expect(task.url).toBe('http://cdn.test/v720/index.m3u8');
  });

  it('沒有同高度時取最近的更高檔，而不是回退到最高頻寬', async () => {
    const task = await parseM3U8('http://cdn.test/master.m3u8', 0, {
      height: 600,
    });
    expect(task.url).toBe('http://cdn.test/v720/index.m3u8');
  });

  it('目標是最高檔時命中 1080', async () => {
    const task = await parseM3U8('http://cdn.test/master.m3u8', 0, {
      height: 2000,
    });
    expect(task.url).toBe('http://cdn.test/v1080/index.m3u8');
  });

  it('height 為 null 時等價於不傳', async () => {
    const task = await parseM3U8('http://cdn.test/master.m3u8', 0, {
      height: null,
    });
    expect(task.url).toBe('http://cdn.test/v1080/index.m3u8');
  });

  it('子播放列表可被正常解析出分片', async () => {
    const task = await parseM3U8('http://cdn.test/master.m3u8', 0, {
      height: 480,
    });
    expect(task.url).toBe('http://cdn.test/v480/index.m3u8');
    expect(task.tsUrlList).toEqual([
      'http://cdn.test/v480/v480-0.ts',
      'http://cdn.test/v480/v480-1.ts',
    ]);
  });

  it('主播放列表沒有 RESOLUTION 時按頻寬推斷高度選檔', async () => {
    (global as any).fetch = jest.fn(async (input: any) => {
      const url = String(input);
      const body = url.endsWith('master.m3u8')
        ? [
            '#EXTM3U',
            '#EXT-X-STREAM-INF:BANDWIDTH=5200000',
            'v1080/index.m3u8',
            '#EXT-X-STREAM-INF:BANDWIDTH=1100000',
            'v480/index.m3u8',
          ].join('\n')
        : MEDIA('x');
      return { ok: true, text: async () => body };
    });

    // 5200000bps → 推斷 1080；1100000bps → 推斷 480。
    // 這條與播放側 resolveLevelHeight 共用同一套階梯，兩邊必須一致，
    // 否則預取的檔位和使用者選中的檔位會錯開。
    const sd = await parseM3U8('http://cdn.test/master.m3u8', 0, {
      height: 480,
    });
    expect(sd.url).toBe('http://cdn.test/v480/index.m3u8');

    const hd = await parseM3U8('http://cdn.test/master.m3u8', 0, {
      height: 1080,
    });
    expect(hd.url).toBe('http://cdn.test/v1080/index.m3u8');
  });
});
