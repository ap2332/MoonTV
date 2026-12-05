/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import { NextRequest, NextResponse } from 'next/server';
import { deflate } from 'pako';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { SimpleCrypto } from '@/lib/crypto';
import { db } from '@/lib/db';
import { CURRENT_VERSION } from '@/lib/version';

export const runtime = 'edge';

// pako 的 gzip 是同步的，不需要 promisify

// 將物件編碼為 SSE 事件文字
function encodeSSE(data: any): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

export async function POST(req: NextRequest) {
  try {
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

    // 檢查使用者許可權（只有站長可以匯出資料）
    if (authInfo.username !== process.env.USERNAME) {
      return NextResponse.json({ error: '許可權不足，只有站長可以匯出資料' }, { status: 401 });
    }

    const config = await db.getAdminConfig();
    if (!config) {
      return NextResponse.json({ error: '無法獲取設定' }, { status: 500 });
    }

    // 解析請求體獲取密碼
    const { password } = await req.json();
    if (!password || typeof password !== 'string') {
      return NextResponse.json({ error: '請提供加密密碼' }, { status: 400 });
    }

    // 收集所有資料
    const exportData = {
      timestamp: new Date().toISOString(),
      serverVersion: CURRENT_VERSION,
      data: {
        // 管理員設定
        adminConfig: config,
        // 所有使用者資料
        userData: {} as { [username: string]: any }
      }
    };

    // 站長帳號（用於匯出其密碼等）
    const adminUsername = process.env.USERNAME as string;

    // 獲取所有使用者
    let allUsers = await db.getAllUsers();
    // 新增站長使用者
    allUsers.push(adminUsername);
    allUsers = Array.from(new Set(allUsers));
    const TOTAL_USERS = allUsers.length;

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

        try {
          // 階段 1：開始匯出
          send({ type: 'stage', message: '正在匯出管理員設定...', percent: 0 });

          // 階段 2：逐使用者收集資料
          let userIndex = 0;
          for (const username of allUsers) {
            userIndex++;
            // 使用者進度：5% ~ 90%
            const percent = Math.round(5 + (userIndex / TOTAL_USERS) * 85);

            send({
              type: 'user',
              message: `正在匯出使用者 ${userIndex}/${TOTAL_USERS}: ${username}`,
              username,
              userIndex,
              totalUsers: TOTAL_USERS,
              percent,
            });

            // 並行讀取各型別資料以提升匯出速度
            const [
              playRecords,
              favorites,
              followings,
              todayUpdated,
              searchHistory,
              skipConfigs,
              userPassword
            ] = await Promise.all([
              db.getAllPlayRecords(username),
              db.getAllFavorites(username),
              db.getAllFollowings(username),
              db.getTodayUpdated(username),
              db.getSearchHistory(username),
              db.getAllSkipConfigs(username),
              getUserPassword(username)
            ]);

            // 記錄各型別條數用於日誌展示
            const counts: string[] = [];
            const playCount = Object.keys(playRecords || {}).length;
            const favCount = Object.keys(favorites || {}).length;
            const folCount = Object.keys(followings || {}).length;
            const searchCount = Array.isArray(searchHistory) ? searchHistory.length : 0;
            const skipCount = Object.keys(skipConfigs || {}).length;
            if (playCount) counts.push(`播放紀錄${playCount}`);
            if (favCount) counts.push(`收藏${favCount}`);
            if (folCount) counts.push(`追蹤${folCount}`);
            if (todayUpdated) counts.push('今日更新');
            if (searchCount) counts.push(`搜尋紀錄${searchCount}`);
            if (skipCount) counts.push(`跳過設定${skipCount}`);
            send({
              type: 'detail',
              message: `使用者 ${username}: ${counts.length ? counts.join('、') : '無資料'}`,
              percent,
            });

            exportData.data.userData[username] = {
              // 播放紀錄
              playRecords,
              // 收藏
              favorites,
              // 追蹤
              followings,
              // 今日更新
              todayUpdated,
              // 搜尋紀錄
              searchHistory,
              // 跳過片頭片尾設定
              skipConfigs,
              // 使用者密碼
              password: userPassword
            };
          }

          // 覆蓋站長密碼
          exportData.data.userData[adminUsername].password = process.env.PASSWORD as string;

          // 階段 3：壓縮並加密
          send({ type: 'stage', message: '正在壓縮並加密資料...', percent: 92 });

          // 將資料轉換為JSON字串
          const jsonData = JSON.stringify(exportData);

          // 先壓縮資料
          const compressedData = deflate(jsonData);

          // 使用提供的密碼加密壓縮後的資料
          const compressedBase64 = Buffer.from(compressedData).toString('base64');
          const encryptedData = SimpleCrypto.encrypt(compressedBase64, password);

          // 生成檔名
          const now = new Date();
          const timestamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
          const filename = `moontv-backup-${timestamp}.dat`;

          // 階段 4：分塊推送加密後的檔案資料（base64 字串）
          send({ type: 'file_start', filename, percent: 95 });

          // 將加密資料分塊推送，避免單條 SSE 事件過大
          const CHUNK_SIZE = 64 * 1024; // 64KB
          for (let i = 0; i < encryptedData.length; i += CHUNK_SIZE) {
            send({
              type: 'chunk',
              data: encryptedData.slice(i, i + CHUNK_SIZE),
            });
          }

          send({ type: 'file_end', percent: 100 });
          send({
            type: 'done',
            message: '資料匯出成功',
            exportedUsers: TOTAL_USERS,
            filename,
            percent: 100,
          });
          controller.close();
        } catch (error) {
          console.error('資料匯出失敗:', error);
          const errMsg = error instanceof Error ? error.message : '匯出失敗';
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
  } catch (error) {
    console.error('資料匯出失敗:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '匯出失敗' },
      { status: 500 }
    );
  }
}

// 輔助函式：獲取使用者密碼（透過資料庫直接存取）
async function getUserPassword(username: string): Promise<string | null> {
  try {
    const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
    
    // D1 資料庫儲存
    if (storageType === 'd1') {
      const d1Db = (process.env as any).DB;
      if (d1Db) {
        const result = await d1Db
          .prepare('SELECT password FROM users WHERE username = ?')
          .bind(username)
          .first() as { password: string } | null;
        return result?.password || null;
      }
      return null;
    }
    
    // Redis/Upstash 儲存
    const storage = (db as any).storage;
    if (storage && typeof storage.client?.get === 'function') {
      const passwordKey = `u:${username}:pwd`;
      const password = await storage.client.get(passwordKey);
      return password;
    }
    
    return null;
  } catch (error) {
    console.error(`獲取使用者 ${username} 密碼失敗:`, error);
    return null;
  }
}
