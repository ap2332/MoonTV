/* eslint-disable @typescript-eslint/no-explicit-any */

'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';

function LoginPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [shouldAskUsername, setShouldAskUsername] = useState(false);
  const [enableRegister, setEnableRegister] = useState(false);

  // 在用戶端掛載後設定設定
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const storageType = (window as any).RUNTIME_CONFIG?.STORAGE_TYPE;
      setShouldAskUsername(storageType && storageType !== 'localstorage');
      setEnableRegister(
        Boolean((window as any).RUNTIME_CONFIG?.ENABLE_REGISTER)
      );
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    if (loading || !password || (shouldAskUsername && !username)) return;

    try {
      setLoading(true);
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password,
          ...(shouldAskUsername ? { username } : {}),
        }),
      });

      if (res.ok) {
        const redirect = searchParams.get('redirect') || '/';
        router.replace(redirect);
      } else if (res.status === 401) {
        setError('密碼錯誤');
      } else {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? '伺服器錯誤');
      }
    } catch (error) {
      setError('網路錯誤，請稍後重試');
    } finally {
      setLoading(false);
    }
  };

  // 處理註冊邏輯
  const handleRegister = async () => {
    setError(null);
    if (loading || !password || !username) return;

    try {
      setLoading(true);
      const res = await fetch('/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });

      if (res.ok) {
        const redirect = searchParams.get('redirect') || '/';
        router.replace(redirect);
      } else {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? '伺服器錯誤');
      }
    } catch (error) {
      setError('網路錯誤，請稍後重試');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className='fixed inset-0 grid place-items-center overflow-y-auto px-4 py-6'>
      <form
        onSubmit={handleSubmit}
        aria-busy={loading}
        className='w-full max-w-xs space-y-3'
      >
        {shouldAskUsername && (
          <div>
            <label
              htmlFor='username'
              className='mb-1 block text-sm font-medium'
            >
              帳號
            </label>
            <input
              id='username'
              type='text'
              autoComplete='username'
              className='block w-full rounded border border-gray-300 dark:border-gray-600 py-3 px-4 text-gray-900 dark:text-gray-100  placeholder:text-gray-500 dark:placeholder:text-gray-400 focus:ring-2 focus:ring-blue-600 focus:outline-none sm:text-base bg-white dark:bg-gray-800'
              placeholder='輸入帳號'
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>
        )}

        <input
          id='password'
          type='password'
          autoComplete='current-password'
          enterKeyHint='go'
          aria-label='密碼'
          aria-invalid={Boolean(error)}
          aria-describedby={error ? 'login-error' : undefined}
          className='block w-full rounded border border-gray-300 bg-white px-4 py-3 text-base focus:border-blue-600 focus:outline-none focus:ring-1 focus:ring-blue-600 dark:border-gray-600 dark:bg-gray-800'
          placeholder='輸入密碼'
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setError(null);
          }}
        />

        {error && (
          <p
            id='login-error'
            role='alert'
            className='text-sm text-red-600 dark:text-red-400'
          >
            {error}
          </p>
        )}

        {/* 登入 / 註冊按鈕 */}
        {shouldAskUsername && enableRegister ? (
          <div className='flex gap-4'>
            <button
              type='button'
              onClick={handleRegister}
              disabled={!password || !username || loading}
              className='flex-1 inline-flex justify-center rounded bg-slate-600 py-3 text-base font-semibold text-white transition-colors hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50'
            >
              {loading ? '註冊中...' : '註冊'}
            </button>
            <button
              type='submit'
              disabled={
                !password || loading || (shouldAskUsername && !username)
              }
              className='flex-1 inline-flex justify-center rounded bg-blue-700 py-3 text-base font-semibold text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50'
            >
              {loading ? '登入中...' : '登入'}
            </button>
          </div>
        ) : shouldAskUsername ? (
          <button
            type='submit'
            disabled={!password || loading || (shouldAskUsername && !username)}
            className='inline-flex w-full justify-center rounded bg-blue-700 py-3 text-base font-semibold text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50'
          >
            {loading ? '登入中...' : '登入'}
          </button>
        ) : (
          <button type='submit' hidden />
        )}
      </form>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginPageClient />
    </Suspense>
  );
}
