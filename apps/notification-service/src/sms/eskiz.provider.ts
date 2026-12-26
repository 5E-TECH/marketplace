import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { redactText } from '@app/common';
import {
  AdapterMessage,
  DeliveryReceipt,
} from '../adapters/notification-adapter';
import { envValue, SmsProvider, SmsProviderError } from './sms-provider';
import { toGsmText } from './sms-text';

export const ESKIZ_PROVIDER = 'eskiz';
export const ESKIZ_API_DEFAULT_URL = 'https://notify.eskiz.uz/api';
/** Eskizning umumiy qisqa raqami — alpha-name tasdiqlanguncha shundan yuboriladi (EQ-03). */
export const ESKIZ_DEFAULT_FROM = '4546';

const TIMEOUT_MS = 10_000;
const TOKEN_TTL_MS = 29 * 24 * 60 * 60 * 1000;
const TOKEN_MARGIN_MS = 5 * 60 * 1000;
/** Login yoki parol rad etilsa navbatdagi har SMS yana login qilmasin — hisob bloklanib qolmasin [taklif]. */
const LOGIN_PAUSE_MS = 30_000;
/** Hisobda pul tugagan: 400 bo‘lsa ham xabar aybdor emas — qayta uriniladi (~13 daqiqa ichida to‘ldirilsa ketadi) [taklif]. */
const BALANCE = /balan[cs]|funds|баланс|средств|денег|mablag|\bpul\b/i;

export interface EskizConfig {
  apiUrl: string;
  email: string;
  password: string;
  from: string;
  /** Yetkazish holati keladigan to‘liq manzil (oxirida sir); null — holat so‘ralmaydi. */
  callbackUrl: string | null;
}

/** Sozlamalar va muammolar ro‘yxati (faqat nomlar, qiymatsiz). `errors` bor — provayder ishlay olmaydi. */
export function readEskizConfig(config: ConfigService): {
  value: EskizConfig;
  errors: string[];
  warnings: string[];
} {
  const url =
    envValue(config, 'NODE_ENV') === 'production'
      ? /^https:\/\/[^\s?#]+$/
      : /^https?:\/\/[^\s?#]+$/;
  const base = (key: string) => envValue(config, key).replace(/\/+$/, '');
  const apiUrl = base('ESKIZ_API_URL') || ESKIZ_API_DEFAULT_URL;
  const email = envValue(config, 'ESKIZ_EMAIL');
  const password = envValue(config, 'ESKIZ_PASSWORD');
  const from = envValue(config, 'ESKIZ_FROM') || ESKIZ_DEFAULT_FROM;
  const callback = base('ESKIZ_CALLBACK_URL');
  const secret = envValue(config, 'ESKIZ_CALLBACK_SECRET');

  const errors: string[] = [];
  if (!url.test(apiUrl)) errors.push('ESKIZ_API_URL');
  if (!email) errors.push('ESKIZ_EMAIL');
  if (!password) errors.push('ESKIZ_PASSWORD');
  // alpha-name — ko‘pi bilan 11 belgi (GSM), qisqa raqam ham shu shaklga tushadi
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,10}$/.test(from))
    errors.push('ESKIZ_FROM');

  const warnings: string[] = [];
  if (!url.test(callback)) warnings.push('ESKIZ_CALLBACK_URL');
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(secret))
    warnings.push('ESKIZ_CALLBACK_SECRET');
  return {
    value: {
      apiUrl,
      email,
      password,
      from,
      callbackUrl: warnings.length ? null : `${callback}/${secret}`,
    },
    errors,
    warnings,
  };
}

const SEND_PATH = '/message/sms/send';

type EskizBody = Record<string, unknown> | null;
interface EskizResponse {
  status: number;
  body: EskizBody;
}

/**
 * BE-71 (EQ-03): Eskiz SMS shlyuzi. `POST /auth/login` → 30 kunlik token (xotirada), `POST /message/sms/send`.
 * Token muddati tugasa yoki 401 kelsa — bir marta qayta login va o‘sha SMS bir marta qayta yuboriladi. Bir vaqtdagi SMS
 * lar bitta loginni kutadi.
 *
 * Xato matnida token, parol, callback manzili va telefon bo‘lmaydi.
 */
export class EskizSmsProvider implements SmsProvider {
  readonly name = ESKIZ_PROVIDER;
  private readonly logger = new Logger(EskizSmsProvider.name);
  private token: { value: string; expiresAt: number } | null = null;
  private loginInFlight: Promise<string> | null = null;
  private loginPausedUntil = 0;

  constructor(private readonly config: EskizConfig) {}

  describe(): string {
    return `eskiz, yuboruvchi ${this.config.from}, yetkazish holati ${this.config.callbackUrl ? 'callback bilan' : 'so‘ralmaydi'}`;
  }

  async send(message: AdapterMessage): Promise<DeliveryReceipt | void> {
    const phone = message.recipient.replace(/^\+/, '');
    if (!/^998\d{9}$/.test(phone))
      throw new SmsProviderError('eskiz: raqam +998 shaklida emas', false);
    const form: Record<string, string> = {
      mobile_phone: phone,
      message: toGsmText(message.body),
      from: this.config.from,
      ...(this.config.callbackUrl
        ? { callback_url: this.config.callbackUrl }
        : {}),
    };
    const token = await this.authorize();
    let response = await this.post(SEND_PATH, form, token);
    if (response.status === 401)
      response = await this.post(SEND_PATH, form, await this.authorize(token));
    return this.receipt(response);
  }

  /** Amaldagi token; `rejected` — Eskiz hozirgina rad etgani, u qayta ishlatilmaydi. */
  private async authorize(rejected?: string): Promise<string> {
    if (
      this.token &&
      this.token.value !== rejected &&
      this.token.expiresAt - TOKEN_MARGIN_MS > Date.now()
    )
      return this.token.value;
    this.loginInFlight ??= this.login().finally(() => {
      this.loginInFlight = null;
    });
    return this.loginInFlight;
  }

  private async login(): Promise<string> {
    if (this.loginPausedUntil > Date.now())
      throw new SmsProviderError(
        'eskiz: kirish hozirgina rad etilgan, biroz kutiladi',
        true,
      );
    const { status, body } = await this.post('/auth/login', {
      email: this.config.email,
      password: this.config.password,
    });
    const data = body?.data as { token?: unknown } | undefined;
    if (isOk(status) && typeof data?.token === 'string' && data.token) {
      this.token = { value: data.token, expiresAt: tokenExpiry(data.token) };
      return data.token;
    }
    if (status >= 400 && status < 500 && status !== 429) {
      this.loginPausedUntil = Date.now() + LOGIN_PAUSE_MS;
      this.logger.error(
        `Eskiz kirishni rad etdi (HTTP ${status}) — ESKIZ_EMAIL va ESKIZ_PASSWORD ni tekshiring`,
      );
    }
    // sozlama xatosi ham qayta uriniladi: xabarning o‘zi to‘g‘ri, kalit tuzatilgach ketadi
    throw new SmsProviderError(`eskiz: kirish xatosi, HTTP ${status}`, true);
  }

  private async post(
    path: string,
    fields: Record<string, string>,
    token?: string,
  ): Promise<EskizResponse> {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    try {
      const response = await fetch(`${this.config.apiUrl}${path}`, {
        method: 'POST',
        headers: {
          // busiz Laravel tokensiz so‘rovni 401 o‘rniga login sahifasiga yo‘naltiradi
          accept: 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: form,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body: unknown = await response.json().catch(() => null);
      return {
        status: response.status,
        body:
          body !== null && typeof body === 'object' && !Array.isArray(body)
            ? (body as Record<string, unknown>)
            : null,
      };
    } catch (error) {
      throw new SmsProviderError(
        `eskiz: tarmoq xatosi (${(error as Error)?.name ?? 'Error'})`,
        true,
        path === SEND_PATH,
      );
    }
  }

  /**
   * Eskiz xato javoblarini hujjatlamagan [taklif]: 400/422 (yoki 2xx ichida `status: error`) — xabar rad etildi, qayta
   * urinilmaydi; hisobda pul yo‘q, 401, 403, 429, 5xx va JSON bo‘lmagan javob — qayta.
   *
   * 2xx JSON, lekin `id` yo‘q — qabul qilingan deb olinadi: qayta urinish mijozga bir xil SMS ni 5 martagacha
   * yuborardi. Bunday SMS ning yetkazish holati bilinmaydi (logda ogohlantirish).
   */
  private receipt({ status, body }: EskizResponse): DeliveryReceipt | void {
    const failed = String(body?.status ?? '').toLowerCase() === 'error';
    if (isOk(status) && body && !failed) {
      const id =
        typeof body.id === 'string' || typeof body.id === 'number'
          ? String(body.id)
          : '';
      if (/^[\w-]{1,100}$/.test(id))
        return { provider: this.name, messageId: id };
      this.logger.warn(
        'Eskiz SMS ni qabul qildi, lekin ID bermadi — yetkazish holati bilinmaydi',
      );
      return;
    }
    const reason = reasonOf(body);
    const rejected =
      (status === 400 || status === 422 || (isOk(status) && failed)) &&
      !BALANCE.test(reason);
    throw new SmsProviderError(
      `eskiz HTTP ${status}${reason ? `: ${reason}` : ''}`,
      !rejected,
      status >= 500 || (isOk(status) && !failed),
    );
  }
}

const isOk = (status: number): boolean => status >= 200 && status < 300;

/** Provayder sababi — jurnalga (`last_error`) tushadi, shuning uchun telefon va kod niqoblanadi. */
function reasonOf(body: EskizBody): string {
  const message = body?.message;
  if (message === undefined || message === null) return '';
  return redactText(
    typeof message === 'string' ? message : JSON.stringify(message),
  ).slice(0, 300);
}

/** JWT `exp`; o‘qilmasa — 29 kun (Eskiz: token 30 kun). */
function tokenExpiry(token: string): number {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { exp?: unknown };
    if (typeof payload.exp === 'number') return payload.exp * 1000;
  } catch {
    // JWT emas
  }
  return Date.now() + TOKEN_TTL_MS;
}
