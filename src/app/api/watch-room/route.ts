/* eslint-disable no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { handleRoomAction } from '@/lib/watch-room/service';
import {
  cleanText,
  MAX_NAME_LENGTH,
  RoomRequest,
} from '@/lib/watch-room/types';

// 與專案其餘 API 保持一致：Edge runtime 下 Upstash REST 可用，無需 Node 依賴
export const runtime = 'edge';

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };
/** 大房間下心跳請求體必須保持很小，超限直接拒絕，避免畸形請求拖慢服務 */
const MAX_BODY_BYTES = 8 * 1024;

export async function POST(request: NextRequest) {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return NextResponse.json(
      { ok: false, error: '請求體過大' },
      { status: 413, headers: NO_STORE }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: '請求體不是合法 JSON' },
      { status: 400, headers: NO_STORE }
    );
  }

  // middleware 已完成站點級認證；owner 只能使用服務端認證資訊
  const auth = getAuthInfoFromCookie(request);
  const identity = {
    name: cleanText(auth?.username, MAX_NAME_LENGTH),
    owner: cleanText(auth?.username, 100) || undefined,
  };

  try {
    const result = await handleRoomAction(body as RoomRequest, identity);
    return NextResponse.json(result, {
      status: result.ok ? 200 : 400,
      headers: NO_STORE,
    });
  } catch (err) {
    console.error('[watch-room] 處理房間請求失敗', err);
    return NextResponse.json(
      { ok: false, error: '房間服務暫時不可用' },
      { status: 500, headers: NO_STORE }
    );
  }
}
