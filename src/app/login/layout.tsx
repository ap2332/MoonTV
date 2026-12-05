import type { Metadata } from 'next';
import type { ReactNode } from 'react';

// 提供空白圖示，避免瀏覽器回退到網站的 favicon.ico。
const blankIcon =
  'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 1 1%22/%3E';

export const metadata: Metadata = {
  title: '登入',
  description: null,
  manifest: null,
  icons: { icon: blankIcon },
};

export default function LoginLayout({ children }: { children: ReactNode }) {
  return children;
}
