import type { AuthClientInfo } from '@app/common';

/** Bazadagi ustun o‘lchamlari (migratsiya 1800000010250). */
const USER_AGENT_MAX = 512;
const IP_MAX = 64;

export interface ClientInfo {
  ip: string | null;
  userAgent: string | null;
}

/**
 * BE-25 (FE-15 §7): gateway uzatgan qurilma ma’lumoti — RPC yuklamasi tekshirilmaydi (microservice’da ValidationPipe
 * yo‘q), shuning uchun shu yerda tozalanadi: IP faqat raqam, nuqta va ikki nuqtadan (IPv4-mapped `::ffff:` olib
 * tashlanadi), User-Agent boshqaruv belgilarisiz va 512 belgigacha. Yaroqsiz yoki yo‘q — null.
 */
export function normalizeClient(raw: unknown): ClientInfo {
  const value = (raw ?? {}) as AuthClientInfo;
  let ip = typeof value.ip === 'string' ? value.ip.trim() : '';
  if (ip.toLowerCase().startsWith('::ffff:') && ip.includes('.'))
    ip = ip.slice(7);
  const userAgent =
    typeof value.userAgent === 'string'
      ? // eslint-disable-next-line no-control-regex
        value.userAgent.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
      : '';
  return {
    ip: ip && ip.length <= IP_MAX && /^[0-9a-fA-F:.]+$/.test(ip) ? ip : null,
    userAgent: userAgent ? userAgent.slice(0, USER_AGENT_MAX) : null,
  };
}

const BROWSERS: ReadonlyArray<[RegExp, string]> = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\bOPR\/|\bOpera\b/, 'Opera'],
  [/\bYaBrowser\//, 'Yandex'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\bFirefox\/|\bFxiOS\//, 'Firefox'],
  [/\bCriOS\/|\bChrome\/|\bChromium\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
];

/** Tartib muhim: iPhone UA da «Mac OS X», Android UA da «Linux» ham bor. */
const SYSTEMS: ReadonlyArray<[RegExp, string]> = [
  [/\bWindows\b/, 'Windows'],
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS'],
  [/\bLinux\b/, 'Linux'],
];

/**
 * User-Agent dan qisqa nom: «Chrome · Windows» (FE kartasi shunday ko‘rsatadi, versiyasiz). Kutubxona qo‘shilmadi —
 * kartaga faqat brauzer va tizim oilasi kerak. Aniqlanmasa — bo‘sh qator.
 */
export function describeAgent(userAgent: string | null | undefined): {
  browser: string;
  os: string;
} {
  const ua = String(userAgent ?? '');
  return {
    browser: BROWSERS.find(([re]) => re.test(ua))?.[1] ?? '',
    os: SYSTEMS.find(([re]) => re.test(ua))?.[1] ?? '',
  };
}
