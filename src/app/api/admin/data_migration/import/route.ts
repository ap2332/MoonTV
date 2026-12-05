/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import { NextRequest, NextResponse } from 'next/server';
import { inflate } from 'pako';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { configSelfCheck, setCachedConfig } from '@/lib/config';
import { SimpleCrypto } from '@/lib/crypto';
import { db } from '@/lib/db';

export const runtime = 'edge';

// pako 的 gunzip 是同步的，不需要 promisify

// 分批並行執行寫入任務，控制併發度以提升匯入速度，同時避免一次性發起過多請求
// 每處理完一批就透過 onBatchDone 回撥推送一次進度
async function runInBatches<T>(
  items: T[],
  batchSize: number,
  task: (item: T) => Promise<void>,
  onBatchDone: (doneCount: number, totalCount: number) => void
): Promise<void> {
  let doneCount = 0;
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    await Promise.all(batch.map(task));
    doneCount += batch.length;
    onBatchDone(doneCount, items.length);
  }
}

// 將物件編碼為 SSE 事件文字
function encodeSSE(data: any): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

// 統計單個使用者需要匯入的資料記錄總數（用於按總記錄條數計算進度）
function countUserRecords(user: any): number {
  let count = 0;
  if (user.playRecords) {
    count += Object.keys(user.playRecords).length;
  }
  if (user.favorites) {
    count += Object.keys(user.favorites).length;
  }
  if (user.followings) {
    count += Object.keys(user.followings).filter((key) => {
      const [source, id] = key.split('+');
      return !!(source && id);
    }).length;
  }
  if (user.todayUpdated) {
    count += 1; // 今日更新整體算 1 條
  }
  if (user.searchHistory && Array.isArray(user.searchHistory)) {
    count += user.searchHistory.length;
  }
  if (user.skipConfigs) {
    count += Object.keys(user.skipConfigs).filter((key) => {
      const [source, id] = key.split('+');
      return !!(source && id);
    }).length;
  }
  return count;
}

export async function POST(req: NextRequest) {
  // 檢查儲存型別
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  if (storageType === 'localstorage') {
    return NextResponse.json(
      { error: '不支援本地儲存進行資料遷移' },
      { status: 400 }
    );
  }

  // 驗證身份和許可權
  const authInfo = getAuthInfoFromCookie(req);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: '未登入' }, { status: 401 });
  }

  // 檢查使用者許可權（只有站長可以匯入資料）
  if (authInfo.username !== process.env.USERNAME) {
    return NextResponse.json({ error: '許可權不足，只有站長可以匯入資料' }, { status: 401 });
  }

  // 解析表單資料
  const formData = await req.formData();
  const file = formData.get('file') as File;
  const password = formData.get('password') as string;

  if (!file) {
    return NextResponse.json({ error: '請選擇備份檔案' }, { status: 400 });
  }

  if (!password) {
    return NextResponse.json({ error: '請提供解密密碼' }, { status: 400 });
  }

  // 讀取檔案內容
  const encryptedData = await file.text();

  // 解密資料
  let decryptedData: string;
  try {
    decryptedData = SimpleCrypto.decrypt(encryptedData, password);
  } catch (error) {
    return NextResponse.json({ error: '解密失敗，請檢查密碼是否正確' }, { status: 400 });
  }

  // 解壓縮資料
  const compressedBuffer = Buffer.from(decryptedData, 'base64');
  const decompressedBuffer = inflate(compressedBuffer);
  const decompressedData = new TextDecoder().decode(decompressedBuffer);

  // 解析JSON資料
  let importData: any;
  try {
    importData = JSON.parse(decompressedData);
  } catch (error) {
    return NextResponse.json({ error: '備份檔案格式錯誤' }, { status: 400 });
  }

  // 驗證資料格式
  if (!importData.data || !importData.data.adminConfig || !importData.data.userData) {
    return NextResponse.json({ error: '備份檔案格式無效' }, { status: 400 });
  }

  const userData = importData.data.userData;
  const usernames = Object.keys(userData);
  const TOTAL_USERS = usernames.length;
  // 並行寫入的批次大小（控制併發度，兼顧速度與穩定性）
  const BATCH_SIZE = 50;

  // 預統計所有使用者所有型別的資料記錄總數（作為進度條分母）
  const totalRecords = usernames.reduce((sum, username) => {
    return sum + countUserRecords(userData[username]);
  }, 0);

  // 建立 SSE 流
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // 推送 SSE 事件
      const send = (data: any) => {
        try {
          controller.enqueue(encoder.encode(encodeSSE(data)));
        } catch (err) {
          // 用戶端斷開時忽略
        }
      };

      // 已處理的資料記錄數（作為進度條分子）
      let processedRecords = 0;

      // 根據已處理記錄數計算並推送全域性進度
      const sendProgress = (dataType: string, done: number, total: number) => {
        const percent =
          totalRecords > 0
            ? Math.min(100, Math.round(((processedRecords + done) / totalRecords) * 100))
            : 0;
        send({
          type: 'progress',
          dataType,
          done,
          total,
          percent,
          message: `${dataType} ${done}/${total}`,
        });
      };

      try {
        // 階段 1：清除現有資料
        send({ type: 'stage', message: '正在清除現有資料...', percent: 0 });
        await db.clearAllData();

        // 階段 2：匯入管理員設定
        send({ type: 'stage', message: '正在匯入管理員設定...', percent: 2 });
        importData.data.adminConfig = configSelfCheck(importData.data.adminConfig);
        await db.saveAdminConfig(importData.data.adminConfig);
        await setCachedConfig(importData.data.adminConfig);

        // 階段 3：逐使用者匯入
        let userIndex = 0;
        for (const username of usernames) {
          const user = userData[username];
          userIndex++;

          send({
            type: 'user',
            message: `正在處理使用者 ${userIndex}/${TOTAL_USERS}: ${username}`,
            username,
            userIndex,
            totalUsers: TOTAL_USERS,
          });

          // 重新註冊使用者（包含密碼）
          if (user.password) {
            send({ type: 'detail', message: `註冊使用者: ${username}` });
            await db.registerUser(username, String(user.password));
          }

          // 匯入播放紀錄（優先使用 D1 批次匯入，規避單次 invocation 的 subrequest 限制）
          if (user.playRecords) {
            const entries = Object.entries(user.playRecords);
            send({
              type: 'detail',
              message: `匯入播放紀錄 (${entries.length} 條)...`,
              dataType: '播放紀錄',
              total: entries.length,
            });
            const batched = await db.batchImportPlayRecords(
              username,
              entries as Array<[string, any]>,
              (done) => {
                sendProgress('播放紀錄', done, entries.length);
              }
            );
            if (!batched) {
              // 非 D1 儲存：分批並行逐條寫入
              await runInBatches(
                entries,
                BATCH_SIZE,
                async ([key, record]) => {
                  await (db as any).storage.setPlayRecord(username, key, record);
                },
                (done) => {
                  sendProgress('播放紀錄', done, entries.length);
                }
              );
            }
            processedRecords += entries.length;
          }

          // 匯入收藏（優先使用 D1 批次匯入）
          if (user.favorites) {
            const entries = Object.entries(user.favorites);
            send({
              type: 'detail',
              message: `匯入收藏 (${entries.length} 條)...`,
              dataType: '收藏',
              total: entries.length,
            });
            const batched = await db.batchImportFavorites(
              username,
              entries as Array<[string, any]>,
              (done) => {
                sendProgress('收藏', done, entries.length);
              }
            );
            if (!batched) {
              await runInBatches(
                entries,
                BATCH_SIZE,
                async ([key, favorite]) => {
                  await (db as any).storage.setFavorite(username, key, favorite);
                },
                (done) => {
                  sendProgress('收藏', done, entries.length);
                }
              );
            }
            processedRecords += entries.length;
          }

          // 匯入追蹤（優先使用 D1 批次匯入）
          if (user.followings) {
            const entries = Object.entries(user.followings).filter(([key]) => {
              const [source, id] = key.split('+');
              return !!(source && id);
            });
            send({
              type: 'detail',
              message: `匯入追蹤 (${entries.length} 條)...`,
              dataType: '追蹤',
              total: entries.length,
            });
            const batched = await db.batchImportFollowings(
              username,
              entries as Array<[string, any]>,
              (done) => {
                sendProgress('追蹤', done, entries.length);
              }
            );
            if (!batched) {
              await runInBatches(
                entries,
                BATCH_SIZE,
                async ([key, following]) => {
                  const [source, id] = key.split('+');
                  await db.saveFollowing(username, source, id, following as any);
                },
                (done) => {
                  sendProgress('追蹤', done, entries.length);
                }
              );
            }
            processedRecords += entries.length;
          }

          // 匯入今日更新
          if (user.todayUpdated) {
            const todayUpdated = user.todayUpdated as any;
            // 兜底處理：確保 date 欄位存在，避免 D1 的 NOT NULL 約束報錯
            if (!todayUpdated.date) {
              todayUpdated.date = new Date().toISOString().slice(0, 10);
            }
            send({ type: 'detail', message: `匯入今日更新 (date=${todayUpdated.date})...`, dataType: '今日更新' });
            const batched = await db.batchImportTodayUpdated(username, todayUpdated);
            if (!batched) {
              await db.setTodayUpdated(username, todayUpdated);
            }
            processedRecords += 1;
            sendProgress('今日更新', 1, 1);
          }

          // 匯入搜尋紀錄（優先使用 D1 批次匯入；非 D1 的 list 操作需保持順序，故序列）
          if (user.searchHistory && Array.isArray(user.searchHistory)) {
            const history = [...user.searchHistory];
            send({
              type: 'detail',
              message: `匯入搜尋紀錄 (${history.length} 條)...`,
              dataType: '搜尋紀錄',
              total: history.length,
            });
            const batched = await db.batchImportSearchHistory(
              username,
              history,
              (done) => {
                sendProgress('搜尋紀錄', done, history.length);
              }
            );
            if (!batched) {
              let historyDone = 0;
              for (const keyword of history.reverse()) { // 反轉以保持順序
                await db.addSearchHistory(username, keyword);
                historyDone++;
                sendProgress('搜尋紀錄', historyDone, history.length);
              }
            }
            processedRecords += history.length;
          }

          // 匯入跳過片頭片尾設定（優先使用 D1 批次匯入）
          if (user.skipConfigs) {
            const entries = Object.entries(user.skipConfigs).filter(([key]) => {
              const [source, id] = key.split('+');
              return !!(source && id);
            });
            send({
              type: 'detail',
              message: `匯入跳過設定 (${entries.length} 條)...`,
              dataType: '跳過設定',
              total: entries.length,
            });
            const batched = await db.batchImportSkipConfigs(
              username,
              entries as Array<[string, any]>,
              (done) => {
                sendProgress('跳過設定', done, entries.length);
              }
            );
            if (!batched) {
              await runInBatches(
                entries,
                BATCH_SIZE,
                async ([key, skipConfig]) => {
                  const [source, id] = key.split('+');
                  await db.setSkipConfig(username, source, id, skipConfig as any);
                },
                (done) => {
                  sendProgress('跳過設定', done, entries.length);
                }
              );
            }
            processedRecords += entries.length;
          }

          send({ type: 'detail', message: `使用者 ${username} 處理完成` });
        }

        // 完成
        send({
          type: 'done',
          message: '資料匯入成功',
          importedUsers: TOTAL_USERS,
          timestamp: importData.timestamp,
          serverVersion: typeof importData.serverVersion === 'string' ? importData.serverVersion : '未知版本',
          percent: 100,
        });
        controller.close();
      } catch (error) {
        console.error('資料匯入失敗:', error);
        const errMsg = error instanceof Error ? error.message : '匯入失敗';
        // 列印完整錯誤資訊（含堆疊），便於定位鍵約束等底層問題
        if (error instanceof Error) {
          console.error('錯誤名稱:', error.name);
          console.error('錯誤堆疊:', error.stack);
          const anyErr = error as any;
          if (anyErr.cause) {
            console.error('錯誤原因(cause):', anyErr.cause);
          }
        }
        send({ type: 'error', message: errMsg });
        controller.close();
      }
    },
  });

  return new NextResponse(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
