import { ConfigService } from '@nestjs/config';

/** Bot API manzili; `TELEGRAM_API_URL` — faqat sinov stub’i yoki o‘z Bot API serveri uchun. */
export const TELEGRAM_API_DEFAULT_URL = 'https://api.telegram.org';
const TIMEOUT_MS = 10_000;

/**
 * - BLOCKED — bu chatga endi yozib bo‘lmaydi (bot bloklangan, chat yo‘q): ulanish uziladi;
 * - RATE_LIMITED — `retryAfterSeconds` dan keyin qayta;
 * - REJECTED — so‘rov noto‘g‘ri (400), qayta urinish foydasiz;
 * - UNAVAILABLE — tarmoq, 5xx, noto‘g‘ri token (401/404) yoki Telegram javobi emas: keyinroq qayta.
 */
export type TelegramErrorKind =
  'BLOCKED' | 'RATE_LIMITED' | 'REJECTED' | 'UNAVAILABLE';

/** Xabar matnida token ham, so‘rov manzili ham bo‘lmaydi (manzilda token bor). */
export class TelegramApiError extends Error {
  constructor(
    readonly kind: TelegramErrorKind,
    message: string,
    readonly retryAfterSeconds = 0,
  ) {
    super(message);
    this.name = 'TelegramApiError';
  }
}

const value = (config: ConfigService, key: string) =>
  String(config.get<string>(key) ?? '').trim();

/**
 * Bot nima uchun o‘chiqligi: yo‘q yoki shakli noto‘g‘ri sozlamalar nomi (qiymatsiz). Bo‘sh ro‘yxat — bot yoqiq. Kalit —
 * `setWebhook` qabul qiladigan belgilar; webhook manzili — faqat https; prod’da Bot API manzili ham (unda token bor).
 */
export function telegramConfigProblems(config: ConfigService): string[] {
  const api = value(config, 'TELEGRAM_API_URL');
  const checks: Array<[string, boolean]> = [
    [
      'TELEGRAM_BOT_TOKEN',
      /^[A-Za-z0-9:_-]+$/.test(value(config, 'TELEGRAM_BOT_TOKEN')),
    ],
    [
      'TELEGRAM_WEBHOOK_URL',
      /^https:\/\/\S+$/.test(value(config, 'TELEGRAM_WEBHOOK_URL')),
    ],
    [
      'TELEGRAM_WEBHOOK_SECRET',
      /^[A-Za-z0-9_-]{32,256}$/.test(value(config, 'TELEGRAM_WEBHOOK_SECRET')),
    ],
    [
      'TELEGRAM_API_URL',
      !api ||
        (value(config, 'NODE_ENV') === 'production'
          ? /^https:\/\/\S+$/
          : /^https?:\/\/\S+$/
        ).test(api),
    ],
  ];
  return checks.filter(([, ok]) => !ok).map(([key]) => key);
}

/** Token, webhook manzili va kaliti to‘g‘ri berilganmi. Aks holda bot o‘chiq (sukut): havola ham, xabar ham yo‘q. */
export const telegramBotEnabled = (config: ConfigService): boolean =>
  telegramConfigProblems(config).length === 0;

interface TelegramResponse<T> {
  ok?: boolean;
  result?: T;
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number };
}

/** Bot API usulini chaqiradi; xato — `TelegramApiError`. */
export async function callTelegram<T = unknown>(
  config: ConfigService,
  method: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  const token = value(config, 'TELEGRAM_BOT_TOKEN');
  if (!token)
    throw new TelegramApiError('UNAVAILABLE', 'telegram adapter sozlanmagan');
  const base = (
    value(config, 'TELEGRAM_API_URL') || TELEGRAM_API_DEFAULT_URL
  ).replace(/\/+$/, '');
  let status: number;
  let body: TelegramResponse<T> | null;
  try {
    const response = await fetch(`${base}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = response.status;
    body = (await response.json().catch(() => null)) as typeof body;
  } catch (error) {
    // asl xato matniga manzil (demak token) tushishi mumkin — faqat turi yoziladi
    throw new TelegramApiError(
      'UNAVAILABLE',
      `telegram tarmoq xatosi (${(error as Error)?.name ?? 'Error'})`,
    );
  }
  if (body?.ok === true) return body.result as T;
  throw toError(status, body);
}

function toError(
  status: number,
  body: TelegramResponse<unknown> | null,
): TelegramApiError {
  // Telegram javobi emas (proksi sahifasi va h.k.) — 403 bo‘lsa ham chat bloklangan deb hisoblanmaydi
  if (body?.ok !== false)
    return new TelegramApiError(
      'UNAVAILABLE',
      `telegram provider HTTP ${status}`,
    );
  const code = Number(body.error_code ?? status);
  const description = String(body.description ?? '').slice(0, 300);
  const message = `telegram ${code}: ${description}`;
  if (
    code === 403 ||
    (code === 400 &&
      /chat not found|user not found|PEER_ID_INVALID/i.test(description))
  )
    return new TelegramApiError('BLOCKED', message);
  if (code === 429)
    return new TelegramApiError(
      'RATE_LIMITED',
      message,
      Math.max(1, Math.ceil(Number(body.parameters?.retry_after) || 1)),
    );
  if (code === 400) return new TelegramApiError('REJECTED', message);
  return new TelegramApiError('UNAVAILABLE', message);
}
