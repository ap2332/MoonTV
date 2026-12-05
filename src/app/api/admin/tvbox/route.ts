/* eslint-disable @typescript-eslint/no-explicit-any */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getConfig } from '@/lib/config';
import { getStorage } from '@/lib/db';
import { getRequestOrigin } from '@/lib/request-origin';

export const runtime = 'edge';

function buildTvboxConfigUrl(request: NextRequest) {
  const origin = getRequestOrigin(request);
  return `${origin}/api/tvbox/config`;
}

export async function GET(request: NextRequest) {
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  const adminConfig = await getConfig();

  // 本地模式：不強制要求登入，用環境變數返回只讀資訊
  if (storageType === 'localstorage') {
    const baseUrl = buildTvboxConfigUrl(request);
    return NextResponse.json({
      enabled:
        (process.env.TVBOX_ENABLED == null || String(process.env.TVBOX_ENABLED).trim() === '')
          ? true
          : String(process.env.TVBOX_ENABLED).toLowerCase() === 'true',
      password: process.env.PASSWORD || '',
      url: baseUrl,
      localMode: true,
    });
  }

  // 非本地模式：需要已登入使用者
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // 生成介面 URL（基於請求 URL 推導）
  const baseUrl = buildTvboxConfigUrl(request);
  // 為生成的訂閱 URL 新增加密後的 un 查詢引數
  const un = Buffer.from(authInfo.username, 'utf8').toString('base64');
  const url = `${baseUrl}?un=${encodeURIComponent(un)}`;

  const payload = {
    enabled:
      adminConfig.SiteConfig.TVBoxEnabled === true,
    password: adminConfig.SiteConfig.TVBoxPassword || '',
    url,
    localMode: false,
  } as any;

  return NextResponse.json(payload);
}

export async function POST(request: NextRequest) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const adminConfig = await getConfig();
  const username = authInfo.username;
  if (username !== process.env.USERNAME) {
    const user = adminConfig.UserConfig.Users.find((u) => u.username === username);
    if (!user || user.role !== 'admin' || user.banned) {
      return NextResponse.json({ error: '許可權不足' }, { status: 403 });
    }
  }

  const body = await request.json();
  const { enabled, password, mode } = body as {
    enabled?: boolean;
    password?: string;
    mode?: 'custom' | 'random' | 'keep';
  };

  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';

  // localstorage 模式：開關由環境變數控制，這裡只允許返回提示，不修改
  if (storageType === 'localstorage') {
    return NextResponse.json(
      { error: '本地模式下由環境變數 TVBOX_ENABLED 控制開關，口令=PASSWORD' },
      { status: 400 }
    );
  }

  // 非本地模式：允許修改設定並持久化
  if (typeof enabled === 'boolean') {
    (adminConfig.SiteConfig as any).TVBoxEnabled = enabled;
  }

  let finalPassword = (adminConfig.SiteConfig as any).TVBoxPassword || '';
  if (mode === 'random') {
    // 簡單隨機口令
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    finalPassword = Array.from({ length: 16 })
      .map(() => alphabet[Math.floor(Math.random() * alphabet.length)])
      .join('');
  } else if (mode === 'custom' && typeof password === 'string') {
    finalPassword = password;
  }

  (adminConfig.SiteConfig as any).TVBoxPassword = finalPassword;

  const storage = getStorage();
  if (storage && typeof (storage as any).setAdminConfig === 'function') {
    await (storage as any).setAdminConfig(adminConfig);
  }

  const baseUrl = buildTvboxConfigUrl(request);

  return NextResponse.json({
    enabled: (adminConfig.SiteConfig as any).TVBoxEnabled === true,
    password: (adminConfig.SiteConfig as any).TVBoxPassword || '',
    url: (() => {
      const un = Buffer.from(username, 'utf8').toString('base64');
      return `${baseUrl}?un=${encodeURIComponent(un)}`;
    })(),
  });
}


