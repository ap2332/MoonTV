/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import { NextRequest } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { clampSearchConcurrency, mapWithConcurrency } from '@/lib/concurrency';
import {
  ApiSite,
  getAvailableApiSites,
  getCacheTime,
  getConfig,
} from '@/lib/config';
import { searchFromApiStream } from '@/lib/downstream';
import { yellowWords } from '@/lib/yellow';

export const runtime = 'edge';

export async function GET(request: NextRequest) {
  // 檢查是否為本地儲存模式
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  const isLocalStorage = storageType === 'localstorage';

  let authInfo = null;
  if (!isLocalStorage) {
    // 非本地儲存模式才需要認證
    authInfo = getAuthInfoFromCookie(request);
    if (!authInfo || !authInfo.username) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  const { searchParams } = new URL(request.url);
  const query = searchParams.get('q');
  const streamParam = searchParams.get('stream');
  const enableStream = streamParam ? streamParam !== '0' : false; // 無該引數關閉流式
  const timeoutParam = searchParams.get('timeout');
  const timeout = timeoutParam ? parseInt(timeoutParam, 10) * 1000 : undefined; // 轉換為毫秒

  // 單次搜尋同時查詢的上游源數量，由前端搜尋設定傳入。
  // 服務端再做一次收斂，避免被構造請求放大到不受控的併發。
  const searchConcurrency = clampSearchConcurrency(
    searchParams.get('concurrency')
  );

  if (!query) {
    // 空查詢無需讀取設定，也無需建立流，明確不快取
    return new Response(JSON.stringify({ results: [] }), {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        Pragma: 'no-cache',
        Expires: '0',
      },
    });
  }

  const config = await getConfig();

  // 獲取使用者可用的搜尋源
  let apiSites = await getAvailableApiSites(authInfo?.username);

  // 如果指定了搜尋源，只使用選中的搜尋源
  const selectedSourcesParam = searchParams.get('sources');
  if (selectedSourcesParam) {
    const selectedSources = selectedSourcesParam.split(',');
    apiSites = apiSites.filter((site) => selectedSources.includes(site.key));
  }

  // -------------------------
  // 非流式：併發
  // -------------------------
  if (!enableStream) {
    const searchSite = async (site: ApiSite) => {
      const siteResults: any[] = [];
      let hasResults = false;
      try {
        const generator = searchFromApiStream(
          site,
          query,
          true,
          timeout,
          request.signal
        );
        for await (const pageResults of generator) {
          let filteredResults = pageResults;
          if (filteredResults.length !== 0) {
            hasResults = true;
          }
          if (!config.SiteConfig.DisableYellowFilter) {
            filteredResults = pageResults.filter((result) => {
              const typeName = result.type_name || '';
              return !yellowWords.some((word) => typeName.includes(word));
            });
          }
          if (hasResults && filteredResults.length === 0) {
            throw new Error('結果被過濾');
          }
          siteResults.push(...filteredResults);
        }
        if (!hasResults) {
          throw new Error('無搜尋結果');
        }
        return { siteResults, failed: null };
      } catch (err: any) {
        let errorMessage = err.message || '未知的錯誤';

        // 根據錯誤型別提供更具體的錯誤資訊
        if (err.message === '請求超時') {
          errorMessage = '請求超時';
        } else if (err.message === '請求失敗') {
          errorMessage = '請求失敗';
        } else if (err.message?.includes('網路錯誤')) {
          errorMessage = '網路錯誤';
        }

        return {
          siteResults: [],
          failed: { name: site.name, key: site.key, error: errorMessage },
        };
      }
    };

    const results = await mapWithConcurrency(
      apiSites,
      searchConcurrency,
      searchSite
    );
    const aggregatedResults = results.flatMap((r) => r.siteResults);
    const failedSources = results.filter((r) => r.failed).map((r) => r.failed);

    if (aggregatedResults.length === 0) {
      const body = { results: [], failedSources };
      return new Response(JSON.stringify(body), {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          Pragma: 'no-cache',
          Expires: '0',
        },
      });
    } else {
      const cacheTime = await getCacheTime();
      const body = { results: aggregatedResults, failedSources };
      return new Response(JSON.stringify(body), {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': `private, max-age=${cacheTime}`,
        },
      });
    }
  }

  // -------------------------
  // 流式：併發
  // -------------------------
  // 只有流式響應才需要建立 TransformStream 與 writer
  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();

  // 安全寫入與斷連處理
  let shouldStop = false;
  const abortSignal = (request as any).signal as AbortSignal | undefined;
  abortSignal?.addEventListener('abort', () => {
    shouldStop = true;
    void writer.abort().catch(() => undefined);
  });

  const safeWrite = async (obj: unknown) => {
    if (shouldStop || abortSignal?.aborted) return false;
    try {
      await writer.write(encoder.encode(JSON.stringify(obj) + '\n'));
      return true;
    } catch {
      shouldStop = true;
      return false;
    }
  };

  (async () => {
    const failedSources: { name: string; key: string; error: string }[] = [];

    const searchSite = async (site: ApiSite) => {
      try {
        const generator = searchFromApiStream(
          site,
          query,
          true,
          timeout,
          request.signal
        );
        let hasResults = false;

        for await (const pageResults of generator) {
          let filteredResults = pageResults;
          if (filteredResults.length !== 0) {
            hasResults = true;
          }
          if (!config.SiteConfig.DisableYellowFilter) {
            filteredResults = pageResults.filter((result) => {
              const typeName = result.type_name || '';
              return !yellowWords.some((word) => typeName.includes(word));
            });
          }

          if (hasResults && filteredResults.length === 0) {
            failedSources.push({
              name: site.name,
              key: site.key,
              error: '結果被過濾',
            });
            await safeWrite({ failedSources });
            return;
          }

          if (
            !(await safeWrite({ site: site.key, pageResults: filteredResults }))
          ) {
            return;
          }
        }

        if (!hasResults) {
          failedSources.push({
            name: site.name,
            key: site.key,
            error: '無搜尋結果',
          });
          await safeWrite({ failedSources });
        }
      } catch (err: any) {
        console.warn(`搜尋失敗 ${site.name}:`, err.message);
        let errorMessage = err.message || '未知的錯誤';

        // 根據錯誤型別提供更具體的錯誤資訊
        if (err.message === '請求超時') {
          errorMessage = '請求超時';
        } else if (err.message === '請求失敗') {
          errorMessage = '請求失敗';
        } else if (err.message.includes('網路錯誤')) {
          errorMessage = '網路錯誤';
        }

        failedSources.push({
          name: site.name,
          key: site.key,
          error: errorMessage,
        });
        await safeWrite({ failedSources });
      }
    };

    // 等所有 site 跑完（受併發上限約束）
    await mapWithConcurrency(apiSites, searchConcurrency, searchSite);

    if (failedSources.length > 0) {
      await safeWrite({ failedSources });
    }

    try {
      await writer.close();
    } catch {
      // ignore
    }
  })();

  const cacheTime = await getCacheTime();
  return new Response(readable, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `private, max-age=${cacheTime}`,
    },
  });
}
