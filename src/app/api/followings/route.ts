/* eslint-disable no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getConfig } from '@/lib/config';
import { db } from '@/lib/db';
import { Following } from '@/lib/types';

export const runtime = 'edge';

/**
 * GET /api/followings
 *
 * 支援兩種呼叫方式：
 * 1. 不帶 query，返回全部追蹤列表（Record<string, Following>）。
 * 2. 帶 key=source+id，返回單條追蹤（Following | null）。
 */
export async function GET(request: NextRequest) {
  try {
    const authInfo = getAuthInfoFromCookie(request);
    if (!authInfo || !authInfo.username) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const config = await getConfig();
    if (config.UserConfig.Users) {
      const user = config.UserConfig.Users.find(
        (u) => u.username === authInfo.username
      );
      if (user && user.banned) {
        return NextResponse.json({ error: '使用者已被封禁' }, { status: 401 });
      }
    }

    const { searchParams } = new URL(request.url);
    const key = searchParams.get('key');

    if (key) {
      const [source, id] = key.split('+');
      if (!source || !id) {
        return NextResponse.json(
          { error: 'Invalid key format' },
          { status: 400 }
        );
      }
      const following = await db.getFollowing(authInfo.username, source, id);
      return NextResponse.json(following, { status: 200 });
    }

    const followings = await db.getAllFollowings(authInfo.username);
    return NextResponse.json(followings, { status: 200 });
  } catch (err) {
    console.error('獲取追蹤失敗', err);
    return NextResponse.json(
      { error: 'Internal Server Error' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/followings
 * body: { key: string; following: Following }
 */
export async function POST(request: NextRequest) {
  try {
    const authInfo = getAuthInfoFromCookie(request);
    if (!authInfo || !authInfo.username) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const config = await getConfig();
    if (config.UserConfig.Users) {
      const user = config.UserConfig.Users.find(
        (u) => u.username === authInfo.username
      );
      if (user && user.banned) {
        return NextResponse.json({ error: '使用者已被封禁' }, { status: 401 });
      }
    }

    const body = await request.json();
    const { key, following }: { key: string; following: Following } = body;

    if (!key || !following) {
      return NextResponse.json(
        { error: 'Missing key or following' },
        { status: 400 }
      );
    }

    if (!following.title || !following.source_name) {
      return NextResponse.json(
        { error: 'Invalid following data' },
        { status: 400 }
      );
    }

    const [source, id] = key.split('+');
    if (!source || !id) {
      return NextResponse.json(
        { error: 'Invalid key format' },
        { status: 400 }
      );
    }

    const finalFollowing = {
      ...following,
      save_time: following.save_time ?? Date.now(),
    } as Following;

    await db.saveFollowing(authInfo.username, source, id, finalFollowing);

    return NextResponse.json({ success: true }, { status: 200 });
  } catch (err) {
    console.error('儲存追蹤失敗', err);
    return NextResponse.json(
      { error: 'Internal Server Error' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/followings
 *
 * 1. 不帶 query -> 清除全部追蹤
 * 2. 帶 key=source+id -> 刪除單條追蹤
 */
export async function DELETE(request: NextRequest) {
  try {
    const authInfo = getAuthInfoFromCookie(request);
    if (!authInfo || !authInfo.username) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const config = await getConfig();
    if (config.UserConfig.Users) {
      const user = config.UserConfig.Users.find(
        (u) => u.username === authInfo.username
      );
      if (user && user.banned) {
        return NextResponse.json({ error: '使用者已被封禁' }, { status: 401 });
      }
    }

    const username = authInfo.username;
    const { searchParams } = new URL(request.url);
    const key = searchParams.get('key');

    if (key) {
      const [source, id] = key.split('+');
      if (!source || !id) {
        return NextResponse.json(
          { error: 'Invalid key format' },
          { status: 400 }
        );
      }
      await db.deleteFollowing(username, source, id);
    } else {
      const all = await db.getAllFollowings(username);
      await Promise.all(
        Object.keys(all).map(async (k) => {
          const [s, i] = k.split('+');
          if (s && i) await db.deleteFollowing(username, s, i);
        })
      );
    }

    return NextResponse.json({ success: true }, { status: 200 });
  } catch (err) {
    console.error('刪除追蹤失敗', err);
    return NextResponse.json(
      { error: 'Internal Server Error' },
      { status: 500 }
    );
  }
}
