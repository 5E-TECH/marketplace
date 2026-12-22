import { createHmac } from 'crypto';

/**
 * Shaxsiy ma’lumot niqobi (BE-127; TZ T8 «Shaxsiy ma’lumot», EQ-35) — lead va checkout bir xil qoida bilan niqoblaydi.
 *
 * Ism — `***`, manzil — NULL, telefon — `*` + HMAC ning 11 belgisi + oxirgi 4 raqam (16 belgi, `phone_e164` ga sig‘adi).
 * Telefon niqobi kalitli va barqaror: bir raqam hamma joyda bir xil belgiga aylanadi, shuning uchun «shu raqam avval ham
 * olganmi» kabi statistika to‘liq raqamsiz ham hisoblanadi, xilma-xil raqamlar esa qo‘shilib ketmaydi. Oddiy `****4567`
 * bunga yaramaydi (oxirgi 4 raqam minglab mijozda takrorlanadi), kalitsiz xesh ham (raqamlar kam — topib olinadi).
 */
export const PII_TEXT_MASK = '***';

const TOKEN_HASH_LENGTH = 11;
const TOKEN = /^\*[A-Za-z0-9_-]{11}\d{4}$/;
/** Migratsiyadagi CHECK bilan bir xil shakl. */
export const PII_PHONE_TOKEN_PATTERN = String.raw`^\*[A-Za-z0-9_-]{11}[0-9]{4}$`;

/** Telefon o‘rnidagi niqobmi. */
export function isPiiPhoneToken(value: unknown): boolean {
  return typeof value === 'string' && TOKEN.test(value);
}

/** Telefon niqobi; allaqachon niqoblangani o‘zgarmaydi. */
export function piiPhoneToken(phone: string, secret: string): string {
  if (isPiiPhoneToken(phone)) return phone;
  if (!secret) throw new Error('Telefon niqobi uchun kalit yo‘q');
  const hash = createHmac('sha256', secret)
    .update(`pii-phone:v1:${phone}`)
    .digest('base64url')
    .slice(0, TOKEN_HASH_LENGTH);
  const tail = phone.replace(/\D/g, '').slice(-4).padStart(4, '0');
  return `*${hash}${tail}`;
}

/**
 * Erkin matndagi (izoh, sabab) telefon raqami — PostgreSQL ifodasi: `+998 90 123 45 67`, `998901234567`, `90-123-45-67`,
 * `901234567`; atrofida boshqa raqam yo‘q (audit eksportidagi qoida bilan bir). Sana va summa bunga tushmaydi.
 */
const PHONE_IN_TEXT = String.raw`(?<![0-9])(?:\+?998[\s().-]*)?[0-9]{2}[\s().-]*[0-9]{3}[\s.-]*[0-9]{2}[\s.-]*[0-9]{2}(?![0-9])`;

/** SQL: matnda telefon raqami bormi. */
export function textHasPhoneSql(expression: string): string {
  return `${expression} ~ '${PHONE_IN_TEXT}'`;
}

/** SQL: matndagi telefon raqamlari `***` ga almashtirilgan. */
export function scrubPhonesSql(expression: string): string {
  return `regexp_replace(${expression}, '${PHONE_IN_TEXT}', '${PII_TEXT_MASK}', 'g')`;
}
