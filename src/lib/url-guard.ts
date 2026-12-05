/**
 * 外部媒體地址安全校驗。
 *
 * `/api/m3u8` 是一個把使用者傳入的 URL 直接回源的代理介面，若不校驗就等於開放
 * SSRF 通道（`?url=http://169.254.169.254/...` 可直取雲後設資料）。這裡做三層防護：
 *
 *  1. 協議白名單：僅允許 http / https
 *  2. 內網網段黑名單：loopback / 私有段 / 鏈路本地 / 雲後設資料地址
 *  3. 可選主機白名單：透過環境變數 `M3U8_PROXY_ALLOW_HOSTS` 設定（逗號分隔，
 *     支援 `*.example.com` 通配）。未設定時不做主機限制，保持向後相容。
 *
 * 純函式、無執行時依賴，可用於 edge runtime。
 */

/** loopback / 私有 / 鏈路本地 / 保留網段 */
const PRIVATE_HOST_PATTERNS: RegExp[] = [
  /^localhost$/i,
  /^0\.0\.0\.0$/,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./, // 含 169.254.169.254 雲後設資料地址
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // 運營商級 NAT (100.64/10)
  /^::1$/,
  /^fc00:/i,
  /^fe80:/i,
  /^\[::1\]$/,
];

/** 十進位制 / 十六進位制混淆寫法（如 2130706433 表示 127.0.0.1） */
function isDecimalIpv4(hostname: string): boolean {
  return /^\d{1,10}$/.test(hostname);
}

export function isBlockedHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (!host) return true;
  if (host.includes(':')) {
    // WHATWG URL normalizes IPv4-mapped IPv6 into hexadecimal groups.
    if (/^::ffff:/i.test(host)) return true;
    if (/^f[cd][0-9a-f]{2}:|^fe[89ab][0-9a-f]:/i.test(host)) return true;
    if (host === '::' || host === '::1') return true;
  }
  if (host.endsWith('.localhost')) return true;
  if (isDecimalIpv4(host)) return true;
  return PRIVATE_HOST_PATTERNS.some((pattern) => pattern.test(host));
}

function readAllowHosts(): string[] {
  const raw =
    typeof process !== 'undefined'
      ? process.env?.M3U8_PROXY_ALLOW_HOSTS || ''
      : '';
  return raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function matchesAllowList(hostname: string, allowHosts: string[]): boolean {
  const host = hostname.toLowerCase();
  return allowHosts.some((pattern) => {
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(1); // 保留前導點，避免 evil-example.com 誤判
      return host.endsWith(suffix);
    }
    return host === pattern;
  });
}

export interface UrlGuardResult {
  ok: boolean;
  reason?: string;
}

/**
 * 校驗一個待代理的媒體地址是否允許存取。
 *
 * @param raw 使用者傳入的原始地址
 * @param extraAllowHosts 額外允許的主機（如從站點設定讀取的源站域名）
 */
export function validateMediaUrl(
  raw: unknown,
  extraAllowHosts?: Iterable<string>
): UrlGuardResult {
  if (typeof raw !== 'string' || raw.length === 0) {
    return { ok: false, reason: '缺少 URL 引數' };
  }
  if (raw.length > 4096) {
    return { ok: false, reason: 'URL 過長' };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: 'URL 格式非法' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: '僅支援 http/https 協議' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: '不允許 URL 包含認證資訊' };
  }

  if (isBlockedHost(parsed.hostname)) {
    return { ok: false, reason: '不允許存取該地址' };
  }

  const allowHosts = readAllowHosts();
  const extra = extraAllowHosts ? Array.from(extraAllowHosts) : [];
  const effectiveAllow = allowHosts.concat(
    extra.map((item) => item.trim().toLowerCase()).filter(Boolean)
  );

  if (
    effectiveAllow.length > 0 &&
    !matchesAllowList(parsed.hostname, effectiveAllow)
  ) {
    return { ok: false, reason: '該域名不在允許列表中' };
  }

  return { ok: true };
}

/** Validate each redirect target before sending another upstream request. */
export async function fetchMediaUrl(
  raw: string,
  options: RequestInit = {}
): Promise<Response> {
  let url = raw;
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    const guard = validateMediaUrl(url);
    if (!guard.ok) throw new Error(guard.reason || 'Media URL blocked');
    const response = await fetch(url, { ...options, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const target = response.headers.get('Location');
    await response.body?.cancel();
    if (!target) throw new Error('Redirect location missing');
    url = new URL(target, url).href;
  }
  throw new Error('Too many media redirects');
}
