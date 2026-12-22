import { maskPhone } from '../identity/mask-phone';
import { REDACTED, redactUrl } from '../security/redact-url';

/**
 * BE-73 (TZ T8 «Shaxsiy ma’lumot»): log niqobi. `AppLogger` har qatorni shu yerdan o‘tkazadi, shuning uchun xato matni
 * (tashqi API javobi, baza xatosi) ichidagi telefon, kod yoki token ham logga to‘liq tushmaydi.
 *
 * Qoidalar ikki xil: qiymatning o‘zi tanilgani (telefon, JWT, Telegram tokeni, 32 baytli havola tokeni, karta, JShShIR)
 * va nomi bo‘yicha (`password=`, `"phone":"…"`). Prefikssiz 9 xonali raqam (`901234567`) faqat nomi bilan taniladi —
 * u summa yoki ID dan farq qilmaydi.
 */

/**
 * Regexlar tashqi matnda (so‘rov manzili — 16 KB gacha) ham chiziqli bo‘lishi shart: `[\w-]*` bilan boshlangan yoki
 * tugagan nom uzun so‘zda kvadratik qidiradi va event loop’ni ushlab turadi. Shuning uchun nom bo‘laklari chegarali.
 */
const PART = String.raw`[\w-]{0,40}`;
/** Qiymat: qo‘shtirnoqda (JSON ichidagi `\"` ham), apostrofda yoki ajratuvchigacha; niqoblangani — butunligicha. */
const QUOTED = String.raw`\\?"(?:[^"\\]|\\[^"])*\\?"|'[^']*'`;
const VALUE = String.raw`(?:\[yashirildi\]|${QUOTED}|[^\s,;&"'}\])]+)`;
const NAME_START = String.raw`(?:^|[^\w-])\\?["']?`;
const NAME_END = String.raw`\\?["']?\s{0,5}[:=]\s{0,5}`;

// Boshidagi `(?<!…)` lar: so‘z o‘rtasidan qayta boshlanmasin (yuqoridagi sabab)
const URL_CREDENTIALS =
  /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s/@"']*:[^\s/"']*@/gi;
const AUTH_SCHEME = /\b(Bearer|Basic)\s+[A-Za-z0-9+/=._~-]{6,}/gi;
const COOKIE = new RegExp(
  String.raw`(${NAME_START}(?:set-)?cookie${NAME_END})[^\r\n]+`,
  'gi',
);
/** Sxemasi bilan birga: `Authorization: Token abc`, `ApiKey abc`, `Digest a="b"`. */
const AUTHORIZATION = new RegExp(
  String.raw`(${NAME_START}(?:proxy-)?authorization${NAME_END})(?:${QUOTED}|[^\r\n,;&"'}\]]+)`,
  'gi',
);
const NAMED_SECRET = new RegExp(
  String.raw`(${NAME_START}(?:${PART}(?:api|access|private|encryption|signing)[-_ ]?key|${PART}passw(?:or)?d${PART}|parol|${PART}secret${PART}|${PART}token|${PART}signature|${PART}cipher|pinfl|jshshir|card[-_]?number)${NAME_END})${VALUE}`,
  'gi',
);
/** Mijoz ismi va manzili — faqat JSON maydoni sifatida (oddiy gapdagi «address: …» ga tegmaydi). */
const NAMED_PERSON =
  /(\\?"(?:(?:customer|client|receiver|full|first|last)[-_]?name|address(?:[-_]?line)?)\\?"\s*:\s*)\\?"(?:[^"\\]|\\[^"])*\\?"/gi;
const PHONE_NAME = String.raw`${NAME_START}(?:${PART}phone${PART}|tel|telefon|msisdn|recipient)${NAME_END}`;
const PHONE_DIGITS = /\+?\d[\d ().-]{5,20}\d/g;
const NAMED_PHONE = new RegExp(
  String.raw`(${PHONE_NAME}\\?["']?)(${PHONE_DIGITS.source})`,
  'gi',
);
/** `"phones":["901234567","935554433"]` */
const NAMED_PHONE_LIST = new RegExp(
  String.raw`(${PHONE_NAME}\[)([^\]\n]{0,2000})`,
  'gi',
);
/** Joi: `"X_KEY" with value "…" fails to match…` — noto‘g‘ri yozilgan kalitning o‘zi chiqadi. */
const JOI_VALUE = /( with value )"[^\n]{0,500}?"(?= (?:fails|matches))/g;
const JWT = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?/g;
const TELEGRAM_TOKEN = /\d{6,12}:[A-Za-z0-9_-]{30,}/g;
/** `randomBytes(32).toString('base64url')` — SMS tasdiq havolasi va shunga o‘xshash bir martalik tokenlar. */
const TOKEN_32_BYTES =
  /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]{0,42}[A-Z])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g;
/** Sotuvchi API kaliti (BE-43). */
const API_KEY = /\belk_[A-Za-z0-9]{8,}/g;
/** SMS va 2FA kodi — 6 xona (`kodi: …`, `otpCode=…`). Postgres (5) va HTTP (3) kodlariga tegmaydi. */
const NAMED_OTP =
  /((?<![\w-])(?:kod\w{0,6}|[\w-]{0,20}(?:code|otp))\\?["']?\s{0,5}[:=]?\s{0,5}\\?["']?)\d{6}(?!\d)/gi;
/** SMS matni: «305918 — ro‘yxatdan o‘tish kodi…» (`otpText`). */
const OTP_TEXT = /(?<!\d)\d{6}(?=\s+[—–-]\s[^\n]{0,60}\bkodi?\b)/gi;
const CARD_NUMBER =
  /(?<!\d)(?:8600|5614|9860|4\d{3}|5[1-5]\d{2}|62\d{2})([ -]?)\d{4}\1\d{4}\1(\d{4})(?!\d)/g;
/** JShShIR (PINFL): 14 xona, birinchi raqam 3–6 (asr va jins). Vaqt belgisi `2026…` ga tegmaydi. */
const PINFL = /(?<!\d)[3-6]\d{9}(\d{4})(?!\d)/g;
/** Postgres: NOT NULL yoki CHECK xatosida butun qator (ism, manzil, telefon) chiqadi. */
const PG_FAILING_ROW = /(Failing row contains )\([^\n]*/g;
/** Ajratuvchi: bo‘shliq, qavs, tire — URL da kodlangani (`%20`, `+`) ham. */
const PHONE_UZ =
  /(?<!\d)(?:\+|%2B|00)?998(?:(?:[ \t\u00A0().+-]|%2[089]){0,3}\d){9}(?!\d)/gi;
const PHONE_E164 = /(?<![\w+])\+\d{10,15}(?!\d)/g;
/** Mahalliy yozuv: `90 123 45 67`, `(90) 123-45-67`. */
const PHONE_LOCAL =
  /(?<![\d.])(?:\(\d{2}\)|\d{2})[ -]\d{3}[ -]\d{2}[ -]\d{2}(?!\d)/g;
const EMAIL =
  /(?<![\w.+-])([A-Za-z0-9])[\w.+-]*@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;

const lastFour = (phone: string): string =>
  maskPhone(phone.replace(/%2[089B]/gi, '').replace(/\D/g, '')) ?? REDACTED;

/** Juda uzun matn (butun HTTP javobi) niqoblashdan oldin kesiladi — logger yakunda bundan ancha qisqa qoldiradi. */
const MAX_INPUT = 16 * 1024;

/** Matndagi telefon — oxirgi 4 raqam; kod, token, kalit va parol — `[yashirildi]`. Takror qo‘llash natijani o‘zgartirmaydi. */
export function redactText(input: string): string {
  const text = input.length > MAX_INPUT ? input.slice(0, MAX_INPUT) : input;
  return (redactUrl(text) as string)
    .replace(URL_CREDENTIALS, `$1${REDACTED}@`)
    .replace(AUTH_SCHEME, `$1 ${REDACTED}`)
    .replace(COOKIE, `$1${REDACTED}`)
    .replace(AUTHORIZATION, `$1${REDACTED}`)
    .replace(NAMED_SECRET, `$1${REDACTED}`)
    .replace(NAMED_PERSON, `$1"${REDACTED}"`)
    .replace(
      NAMED_PHONE,
      (_match, name: string, phone: string) => `${name}${lastFour(phone)}`,
    )
    .replace(
      NAMED_PHONE_LIST,
      (_match, name: string, list: string) =>
        `${name}${list.replace(PHONE_DIGITS, lastFour)}`,
    )
    .replace(JOI_VALUE, `$1"${REDACTED}"`)
    .replace(JWT, REDACTED)
    .replace(TELEGRAM_TOKEN, REDACTED)
    .replace(TOKEN_32_BYTES, REDACTED)
    .replace(API_KEY, `elk_${REDACTED}`)
    .replace(NAMED_OTP, '$1******')
    .replace(OTP_TEXT, '******')
    .replace(CARD_NUMBER, '****$2')
    .replace(PINFL, '****$1')
    .replace(PG_FAILING_ROW, `$1(${REDACTED})`)
    .replace(PHONE_UZ, lastFour)
    .replace(PHONE_E164, lastFour)
    .replace(PHONE_LOCAL, lastFour)
    .replace(EMAIL, '$1***@$2');
}

const SECRET_KEY =
  /authorization|cookie|passw(or)?d|parol|secret|token|signature|(api|access|private|encryption|signing)[-_]?key|cipher|pinfl|jshshir|card[-_]?number|^otp$/i;
const PHONE_KEY = /phone|^tel$|telefon|msisdn|^recipient$/i;
const PERSON_KEY =
  /^((customer|client|receiver|full|first|last)[-_]?name|address([-_]?line)?)$/i;
const CODE_KEY = /(code|otp)$|^kod/i;

const MAX_DEPTH = 6;
const MAX_ITEMS = 50;

/** Obyekt logga berilsa: maydon nomi va qiymati bo‘yicha niqoblangan nusxa (asl obyekt o‘zgarmaydi). */
export function redactValue(value: unknown): unknown {
  return redactNode(value, 0, new WeakSet());
}

function redactNode(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'number' || typeof value === 'bigint') {
    const text = String(value);
    const safe = redactText(text);
    return safe === text && typeof value === 'number' ? value : safe;
  }
  if (typeof value === 'symbol') return String(value);
  if (typeof value === 'function')
    return `[Function ${value.name || 'anonim'}]`;
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Error) return describeError(value);
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  if (ArrayBuffer.isView(value)) return `[Buffer ${value.byteLength} bayt]`;
  if (seen.has(value)) return '[takror]';
  if (depth >= MAX_DEPTH) return '[…]';
  seen.add(value);
  if (value instanceof Map)
    value = Object.fromEntries(
      [...value].map(([key, item]) => [
        typeof key === 'object' ? '[obyekt]' : String(key),
        item,
      ]),
    );
  else if (value instanceof Set) value = [...value];
  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ITEMS)
      .map((item) => redactNode(item, depth + 1, seen));
    return value.length > MAX_ITEMS
      ? [...items, `… yana ${value.length - MAX_ITEMS}`]
      : items;
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as object)) {
    let field: unknown;
    try {
      field = (value as Record<string, unknown>)[key];
    } catch {
      field = '[o‘qilmadi]';
    }
    // Kalitning o‘zi ham raqam bo‘lishi mumkin: `{'+998901234567': 1}`
    out[redactText(key)] = redactField(key, field, depth, seen);
  }
  return out;
}

function redactField(
  key: string,
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  const scalar = ['string', 'number', 'bigint'].includes(typeof value);
  if (value !== null && value !== undefined && typeof value !== 'boolean') {
    if (SECRET_KEY.test(key)) return REDACTED;
    if (scalar && PHONE_KEY.test(key)) return maskPhone(String(value));
    if (Array.isArray(value) && PHONE_KEY.test(key))
      return value
        .slice(0, MAX_ITEMS)
        .map((item) =>
          typeof item === 'string' || typeof item === 'number'
            ? maskPhone(String(item))
            : redactNode(item, depth + 1, seen),
        );
    if (scalar && PERSON_KEY.test(key)) return REDACTED;
    if (scalar && CODE_KEY.test(key) && /^\d{6}$/.test(String(value)))
      return '******';
  }
  return redactNode(value, depth + 1, seen);
}

export interface LoggedError {
  name: string;
  message: string;
  stack?: string;
  /** Sababni topishga yetadigan texnik maydonlar (SQLSTATE, cheklov nomi, HTTP status). */
  details?: Record<string, string | number>;
}

const ERROR_FIELDS = [
  'code',
  'errno',
  'syscall',
  'constraint',
  'table',
  'column',
  'status',
  'statusCode',
  'errorCode',
] as const;

/**
 * Xato obyekti: faqat nomi, matni, stack va texnik maydonlar. Qolgani ataylab tashlanadi — TypeORM `QueryFailedError`
 * da `parameters` (telefon, ism, manzil) va `detail` («Key (phone)=(+998…)») bor.
 */
export function describeError(error: Error): LoggedError {
  const source = error as unknown as Record<string, unknown>;
  const driver = (source.driverError ?? {}) as Record<string, unknown>;
  const details: Record<string, string | number> = {};
  for (const field of ERROR_FIELDS) {
    const value = source[field] ?? driver[field];
    if (typeof value === 'number') details[field] = value;
    else if (typeof value === 'string' && value)
      details[field] = redactText(value);
  }
  const message = redactText(messageOf(error));
  const stack = stackOf(error);
  return {
    name: error.name,
    message,
    ...(stack ? { stack } : {}),
    ...(Object.keys(details).length ? { details } : {}),
  };
}

/** `AggregateError` (IPv4 va IPv6 ulanish xatosi) matni bo‘sh bo‘ladi — ichidagilar yig‘iladi. */
function messageOf(error: Error): string {
  // `message` ni kutubxona obyekt qilib qo‘yishi mumkin
  if (error.message)
    return typeof error.message === 'string'
      ? error.message
      : JSON.stringify(redactValue(error.message));
  const inner = (error as { errors?: unknown }).errors;
  return Array.isArray(inner)
    ? inner
        .map((item) => String((item as Error)?.message ?? item))
        .filter(Boolean)
        .join('; ')
    : '';
}

/** `fetch failed` kabi xatoda asl sabab `cause` da. */
function stackOf(error: Error): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let i = 0; i < 4 && current instanceof Error; i += 1) {
    parts.push(
      `${i ? 'sabab: ' : ''}${current.stack || `${current.name}: ${messageOf(current)}`}`,
    );
    current = (current as { cause?: unknown }).cause;
  }
  return redactText(parts.join('\n'));
}
