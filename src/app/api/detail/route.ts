import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { fetchBangumiSubjectDetail } from '@/lib/bangumi';
import { getAvailableApiSites, getCacheTime } from '@/lib/config';
import { fetchDoubanData } from '@/lib/douban';
import { getDetailFromApi, searchFromApiStream } from '@/lib/downstream';

export const runtime = 'edge';

function buildCacheHeaders(cacheTime: number) {
  return {
    'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
    'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
    'Vercel-CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
    'Netlify-Vary': 'query',
  };
}

/**
 * 獲取影片詳情。
 *
 * - 預設：返回完整詳情（含影集列表）。
 * - `fields=desc`：僅返回劇情簡介。
 *   - `provider=vod`（預設）：簡介來自搜尋結果的 `vod_content`
 *     （見 mapItemToResult），先按標題搜尋匹配 source+id，失敗後再回退詳情介面。
 *   - `provider=douban`：返回豆瓣條目簡介。
 *   - `provider=bangumi`：返回 Bangumi 條目簡介。
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  const sourceCode = searchParams.get('source');
  const fields = searchParams.get('fields');
  const title = (searchParams.get('title') || '').trim();
  const provider = searchParams.get('provider') || 'vod';
  const descOnly = fields === 'desc';

  if (descOnly && provider === 'douban') {
    if (!id || !/^\d+$/.test(id)) {
      return NextResponse.json({ error: '無效的豆瓣ID' }, { status: 400 });
    }
    try {
      const doubanData = await fetchDoubanData<{ intro?: string }>(
        `https://m.douban.com/rexxar/api/v2/subject/${id}`
      );
      const cacheTime = await getCacheTime();
      return NextResponse.json(
        { desc: doubanData?.intro || '' },
        { headers: buildCacheHeaders(cacheTime) }
      );
    } catch {
      // 返回 502 讓用戶端下次重試，避免把暫態失敗快取成空簡介
      return NextResponse.json({ error: '獲取豆瓣簡介失敗' }, { status: 502 });
    }
  }

  if (descOnly && provider === 'bangumi') {
    if (!id || !/^\d+$/.test(id)) {
      return NextResponse.json({ error: '無效的 Bangumi ID' }, { status: 400 });
    }
    try {
      const bangumiData = await fetchBangumiSubjectDetail(id);
      const cacheTime = await getCacheTime();
      return NextResponse.json(
        { desc: bangumiData.summary },
        { headers: buildCacheHeaders(cacheTime) }
      );
    } catch {
      // 返回 502 讓用戶端下次重試，避免把暫態失敗快取成空簡介
      return NextResponse.json(
        { error: '獲取 Bangumi 簡介失敗' },
        {
          status: 502,
        }
      );
    }
  }

  if (!id || !sourceCode) {
    return NextResponse.json({ error: '缺少必要引數' }, { status: 400 });
  }

  if (!/^[\w-]+$/.test(id)) {
    return NextResponse.json({ error: '無效的影片ID格式' }, { status: 400 });
  }

  // fields=desc 會觸發搜尋，非本地儲存模式下要求登入（與 /api/search/one 一致）
  let username: string | undefined;
  if (descOnly) {
    const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
    if (storageType !== 'localstorage') {
      const auth = getAuthInfoFromCookie(request);
      if (!auth || !auth.username) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
      username = auth.username;
    }
  }

  try {
    const apiSites = await getAvailableApiSites(username);
    const apiSite = apiSites.find((site) => site.key === sourceCode);

    if (!apiSite) {
      return NextResponse.json({ error: '無效的API來源' }, { status: 400 });
    }

    const cacheTime = await getCacheTime();

    if (descOnly) {
      let desc = '';
      let searchMatched = false;

      if (title) {
        try {
          for await (const batch of searchFromApiStream(
            apiSite,
            title,
            true,
            12000
          )) {
            const match = batch.find((item) => String(item.id) === String(id));
            if (match) {
              searchMatched = true;
              if (match.desc) {
                desc = match.desc;
                break;
              }
            }
          }
        } catch {
          // 搜尋失敗時繼續回退詳情介面
        }
      }

      if (!desc) {
        try {
          const detail = await getDetailFromApi(apiSite, id);
          desc = detail.desc || '';
        } catch {
          // 搜尋未命中且詳情也失敗時返回 502，讓用戶端下次重試
          if (!searchMatched) {
            return NextResponse.json(
              { error: '獲取簡介失敗' },
              { status: 502 }
            );
          }
        }
      }

      return NextResponse.json(
        { desc },
        { headers: buildCacheHeaders(cacheTime) }
      );
    }

    const result = await getDetailFromApi(apiSite, id);
    return NextResponse.json(result, {
      headers: buildCacheHeaders(cacheTime),
    });
  } catch (error) {
    return NextResponse.json(
      { error: (error as Error).message },
      { status: 500 }
    );
  }
}
