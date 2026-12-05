/* eslint-disable no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getConfig } from '@/lib/config';
import { db } from '@/lib/db';
import { fetchVideoDetail } from '@/lib/fetchVideoDetail';
import { Following } from '@/lib/types';

export const runtime = 'edge';

interface DetailResult {
  following: Following | null;
  reason?: string;
}

/**
 * POST /api/followings/refresh
 *
 * 批次重新整理當前使用者所有追蹤條目的最新集數，採用 SSE 流式返回：
 * 每成功獲取一個追蹤的集數，就立即推送一條 item_result 事件，
 * 用戶端可實時更新展示，無需等待全部完成。
 *
 * 請求體（可選）：
 *   { followings?: Record<string, Following> }
 *   - 若傳入 followings，則基於傳入的資料重新整理（key 為 source+id）。
 *   - 若不傳，則從資料庫讀取當前使用者全部追蹤進行重新整理。
 *
 * SSE 事件：
 *   data: { "type": "start", "total": number }
 *   data: { "type": "item_result", "key", "source", "id", "title", "total_episodes", "updated" }
 *   data: { "type": "item_failed", "key", "source", "id", "title", "reason" }
 *   data: { "type": "complete", "updatedCount", "failedCount", "successCount" }
 *
 * 說明：
 *   - 使用 fetchVideoDetail 獲取集數：內部會先透過流式搜尋精確匹配（能拿到集數），
 *     搜尋未命中時才回退到 detail 介面，從而解決部分源 detail 拿不到集數的問題。
 *   - 僅在集數真正變化時才寫回，避免無意義的寫入。
 */
export async function POST(request: NextRequest) {
  try {
    const authInfo = getAuthInfoFromCookie(request);
    if (!authInfo || !authInfo.username) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const username = authInfo.username;

    const config = await getConfig();
    if (config.UserConfig.Users) {
      const user = config.UserConfig.Users.find(
        (u) => u.username === username
      );
      if (user && user.banned) {
        return NextResponse.json({ error: '使用者已被封禁' }, { status: 401 });
      }
    }

    // 解析請求體（可選）
    let body: { followings?: Record<string, Following> } = {};
    try {
      body = await request.json();
    } catch {
      // 無 body 時忽略，從資料庫讀取
    }

    // 確定要重新整理的追蹤列表
    const allFollowings =
      body.followings && Object.keys(body.followings).length > 0
        ? body.followings
        : await db.getAllFollowings(username);

    const entries = Object.entries(allFollowings);

    // 函式級快取：key 為 `${source}+${id}`，避免同一詳情被重複請求
    const detailCache = new Map<string, Promise<DetailResult>>();

    const getDetail = (
      source: string,
      id: string,
      fallbackTitle: string
    ): Promise<DetailResult> => {
      const cacheKey = `${source}+${id}`;
      let promise = detailCache.get(cacheKey);
      if (!promise) {
        promise = fetchVideoDetail({
          source,
          id,
          fallbackTitle: fallbackTitle.trim(),
          timeout: 30000,
        })
          .then((detail) => {
            const episodeCount = detail.episodes?.length || 0;
            if (episodeCount <= 0) {
              return {
                following: null,
                reason: '介面返回 0 集（可能資源已下架或未收錄）',
              };
            }
            return {
              following: {
                title: detail.title || '',
                cover: detail.poster || '',
                source_name: detail.source_name || '',
                year: detail.year || 'unknown',
                total_episodes: episodeCount,
                search_title: detail.title || '',
              } as Following,
            };
          })
          .catch((err) => {
            console.error(`獲取影片詳情失敗 (${source}+${id}):`, err);
            const msg =
              err instanceof Error ? err.message : String(err || '');
            return {
              following: null,
              reason: msg || '獲取詳情失敗',
            };
          });
        detailCache.set(cacheKey, promise);
      }
      return promise;
    };

    let streamClosed = false;

    const stream = new ReadableStream({
      async start(controller) {
        const encoder = new TextEncoder();

        const safeEnqueue = (data: Uint8Array): boolean => {
          try {
            if (
              streamClosed ||
              (!controller.desiredSize && controller.desiredSize !== 0)
            ) {
              return false;
            }
            controller.enqueue(data);
            return true;
          } catch (error) {
            // 流已關閉或用戶端斷開，靜默處理，避免 uncaughtException
            streamClosed = true;
            return false;
          }
        };

        const send = (payload: Record<string, unknown>): boolean => {
          const event = `data: ${JSON.stringify(payload)}\n\n`;
          return safeEnqueue(encoder.encode(event));
        };

        // 安全關閉控制器（用戶端斷開後呼叫可能拋錯，需捕獲）
        const safeClose = () => {
          try {
            if (!streamClosed) {
              controller.close();
            }
          } catch {
            // 忽略關閉異常
          }
        };

        try {
          // 傳送開始事件
          if (!send({ type: 'start', total: entries.length })) {
            return;
          }

          let updatedCount = 0;
          let failedCount = 0;
          let successCount = 0;

          // 併發處理單個追蹤條目：獲取詳情、必要時寫回、實時推送結果
          const processEntry = async (key: string, item: Following) => {
            if (streamClosed) return;

            const [source, id] = key.split('+');
            if (!source || !id) {
              console.warn(`跳過無效的追蹤鍵: ${key}`);
              failedCount++;
              if (
                !send({
                  type: 'item_failed',
                  key,
                  source,
                  id,
                  title: item.title || '',
                  reason: '無效的追蹤鍵',
                })
              ) {
                streamClosed = true;
              }
              return;
            }

            const fallbackTitle = item.search_title || item.title || '';
            if (!fallbackTitle) {
              console.warn(`跳過缺少標題的追蹤: ${key}`);
              failedCount++;
              if (
                !send({
                  type: 'item_failed',
                  key,
                  source,
                  id,
                  title: item.title || '',
                  reason: '缺少標題',
                })
              ) {
                streamClosed = true;
              }
              return;
            }

            const { following: detail, reason } = await getDetail(
              source,
              id,
              fallbackTitle
            );
            if (streamClosed) return;

            if (!detail) {
              failedCount++;
              if (
                !send({
                  type: 'item_failed',
                  key,
                  source,
                  id,
                  title: item.title || '',
                  reason: reason || '獲取集數失敗',
                })
              ) {
                streamClosed = true;
              }
              return;
            }

            const episodeCount = detail.total_episodes;
            let updated = false;
            if (episodeCount > 0 && episodeCount !== item.total_episodes) {
              await db.saveFollowing(username, source, id, {
                ...item,
                title: detail.title || item.title,
                cover: detail.cover || item.cover,
                source_name: detail.source_name || item.source_name,
                year:
                  detail.year && detail.year !== 'unknown'
                    ? detail.year
                    : item.year,
                total_episodes: episodeCount,
                save_time: item.save_time,
                search_title:
                  item.search_title || detail.search_title || item.title,
              });
              updated = true;
              updatedCount++;
              console.log(
                `更新追蹤: ${item.title} (${item.total_episodes} -> ${episodeCount})`
              );
            }

            successCount++;
            if (
              !send({
                type: 'item_result',
                key,
                source,
                id,
                title: detail.title || item.title,
                total_episodes: episodeCount,
                updated,
              })
            ) {
              streamClosed = true;
            }
          };

          // 固定併發數的 worker 池：多個追蹤同時獲取詳情，顯著縮短整體耗時
          const CONCURRENCY = 5;
          let cursor = 0;
          const workerCount = Math.min(CONCURRENCY, entries.length);
          const workers = Array.from({ length: workerCount }, async () => {
            while (!streamClosed) {
              const idx = cursor++;
              if (idx >= entries.length) break;
              const [key, item] = entries[idx];
              await processEntry(key, item);
            }
          });
          await Promise.all(workers);

          // 傳送完成事件
          if (
            send({
              type: 'complete',
              updatedCount,
              failedCount,
              successCount,
              total: entries.length,
            })
          ) {
            safeClose();
          }
        } catch (error) {
          // 處理過程中任何異常都不應導致 uncaughtException
          console.warn('重新整理追蹤流處理異常:', error);
          safeClose();
        }
      },

      cancel() {
        streamClosed = true;
        console.log('Client disconnected, cancelling followings refresh stream');
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'Content-Type',
      },
    });
  } catch (err) {
    console.error('批次重新整理追蹤失敗', err);
    return NextResponse.json(
      { error: 'Internal Server Error' },
      { status: 500 }
    );
  }
}
