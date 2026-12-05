/* eslint-disable no-console,@typescript-eslint/no-explicit-any */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getConfig } from '@/lib/config';
import { getStorage } from '@/lib/db';

export const runtime = 'edge';

export async function POST(request: NextRequest) {
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  if (storageType === 'localstorage') {
    return NextResponse.json(
      {
        error: '不支援本地儲存進行管理員設定',
      },
      { status: 400 }
    );
  }

  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const username = authInfo.username;

  try {
    // 檢查使用者許可權
    const adminConfig = await getConfig();
    const storage = getStorage();

    if (username !== process.env.USERNAME) {
      const user = adminConfig.UserConfig.Users.find((u) => u.username === username);
      if (!user || user.role !== 'admin' || user.banned) {
        return NextResponse.json(
          { error: '許可權不足，只有管理員可以修改設定檔案' },
          { status: 403 }
        );
      }
    }

    // 獲取請求體
    const body = await request.json();
    const { configFile } = body;

    if (!configFile || typeof configFile !== 'string') {
      return NextResponse.json(
        { error: '設定檔案內容不能為空' },
        { status: 400 }
      );
    }

    // 驗證 JSON 格式
    try {
      JSON.parse(configFile);
    } catch (e) {
      return NextResponse.json(
        { error: '設定檔案格式錯誤，請檢查 JSON 語法' },
        { status: 400 }
      );
    }

    // 更新設定檔案
    adminConfig.ConfigFile = configFile;
    
    if (storage && typeof (storage as any).setAdminConfig === 'function') {
      await (storage as any).setAdminConfig(adminConfig);

      return NextResponse.json({
        success: true,
        message: '設定檔案更新成功',
      });
    } else {
      return NextResponse.json(
        { error: '儲存服務不可用' },
        { status: 500 }
      );
    }
  } catch (error) {
    console.error('更新設定檔案失敗:', error);
    return NextResponse.json(
      {
        error: '更新設定檔案失敗',
        details: (error as Error).message,
      },
      { status: 500 }
    );
  }
}
