import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import { EntityManager } from 'typeorm';
import {
  MARKETING_CONSENT_CURRENT_VERSION,
  MARKETING_CONSENT_TEXTS,
  MarketingConsentSource,
  MarketingConsentStatus,
} from '@app/common';
import { MarketingConsentEvent } from './entities';

/**
 * BE-108 (SAYT-4): reklama roziligini yozish va bekor qilish — lid qabuli (BE-12, BE-34) shu funksiyalarni o‘z
 * tranzaksiyasida chaqiradi (lid yozilsa rozilik ham yoziladi, aks holda hech biri). Har amal tarixga ham (TC4).
 */

/** Imzo kaliti shundan qisqa bo‘lsa — havola berilmaydi (taxmin qilinadigan kalit bilan imzo yo‘q). */
export const UNSUBSCRIBE_SECRET_MIN_LENGTH = 32;
const TOKEN = /^([1-9]\d{0,18})\.([A-Za-z0-9_-]{32})$/;

/**
 * Formadagi ixtiyoriy rozilik: belgilanmagan — null (yozilmaydi, avvalgi xatti-harakat). Versiya berilmasa — joriy;
 * noma’lum versiya — 400 (mikroservisda ValidationPipe yo‘q, gateway tekshirgan bo‘lsa ham shu yerda qayta).
 */
export function formMarketingConsentVersion(dto: {
  marketingConsent?: unknown;
  marketingConsentVersion?: unknown;
}): string | null {
  if (dto?.marketingConsent !== true) return null;
  const raw = dto.marketingConsentVersion;
  const version =
    raw === undefined || raw === null || raw === ''
      ? MARKETING_CONSENT_CURRENT_VERSION
      : String(raw);
  if (!Object.prototype.hasOwnProperty.call(MARKETING_CONSENT_TEXTS, version))
    throw new BadRequestException({
      message: ['marketingConsentVersion noma’lum rozilik matni versiyasi'],
    });
  return version;
}

/** Rozilik berish (qayta berish ham): joriy holat `GRANTED`, versiya va vaqt yangilanadi; tarixga qator. */
export async function grantMarketingConsent(
  manager: EntityManager,
  input: {
    phone: string;
    source: MarketingConsentSource;
    textVersion: string;
    leadId?: string | null;
    actorId?: string | null;
    now: Date;
  },
): Promise<void> {
  await manager.query(
    `INSERT INTO lead.marketing_consent (phone_e164, status, source, text_version, granted_at)
     VALUES ($1, 'GRANTED', $2, $3, $4)
     ON CONFLICT (phone_e164) DO UPDATE
        SET status = 'GRANTED', source = EXCLUDED.source, text_version = EXCLUDED.text_version,
            granted_at = EXCLUDED.granted_at, revoked_at = NULL, revoke_source = NULL, updated_at = now()`,
    [input.phone, input.source, input.textVersion, input.now],
  );
  await manager.getRepository(MarketingConsentEvent).insert({
    phoneE164: input.phone,
    status: MarketingConsentStatus.GRANTED,
    source: input.source,
    textVersion: input.textVersion,
    leadId: input.leadId ?? null,
    actorId: input.actorId ?? null,
    note: null,
    createdAt: input.now,
  });
}

/**
 * Rozilikni bekor qilish. Faqat `GRANTED` qator o‘zgaradi: takror bosish yoki roziligi yo‘q raqam — false (tarixga
 * yozilmaydi). Bekor qilingan raqam keyingi kampaniyaga kirmaydi (TC2).
 */
export async function revokeMarketingConsent(
  manager: EntityManager,
  input: {
    phone: string;
    source: MarketingConsentSource;
    actorId?: string | null;
    note?: string | null;
    now: Date;
  },
): Promise<boolean> {
  const [rows] = (await manager.query(
    `UPDATE lead.marketing_consent
        SET status = 'REVOKED', revoked_at = $2, revoke_source = $3, updated_at = now()
      WHERE phone_e164 = $1 AND status = 'GRANTED'
      RETURNING id`,
    [input.phone, input.now, input.source],
  )) as [Array<{ id: string }>, number];
  if (!rows.length) return false;
  await manager.getRepository(MarketingConsentEvent).insert({
    phoneE164: input.phone,
    status: MarketingConsentStatus.REVOKED,
    source: input.source,
    textVersion: null,
    leadId: null,
    actorId: input.actorId ?? null,
    note: input.note?.slice(0, 500) || null,
    createdAt: input.now,
  });
  return true;
}

/** Imzo kaliti (`MARKETING_UNSUBSCRIBE_SECRET`); yo‘q yoki qisqa — null. BE-109 shaxsiy havolasi ham shu kalit bilan. */
export function unsubscribeSecret(
  config: Pick<ConfigService, 'get'>,
): string | null {
  const secret = (
    config.get<string>('MARKETING_UNSUBSCRIBE_SECRET') ?? ''
  ).trim();
  return secret.length >= UNSUBSCRIBE_SECRET_MIN_LENGTH ? secret : null;
}

/** `MARKETING_UNSUBSCRIBE_URL` (https) + kalit — havola; biri yo‘q bo‘lsa null. */
export function unsubscribeLinkBuilder(
  config: Pick<ConfigService, 'get'>,
): ((consentId: string) => string) | null {
  const secret = unsubscribeSecret(config);
  const base = (config.get<string>('MARKETING_UNSUBSCRIBE_URL') ?? '')
    .trim()
    .replace(/\/+$/, '');
  if (!secret || !/^https:\/\/\S+$/.test(base)) return null;
  return (consentId) => `${base}/${unsubscribeToken(consentId, secret)}`;
}

function signature(consentId: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`be108-unsubscribe:${consentId}`)
    .digest('base64url')
    .slice(0, 32);
}

/**
 * Obunadan chiqish tokeni: `<rozilik id>.<HMAC-SHA256 imzo, 32 belgi>`. Bazada saqlanmaydi — har SMS uchun qayta
 * hisoblanadi; raqam tokenga kirmaydi. Bitta raqamning tokeni qayta rozilikdan keyin ham amal qiladi.
 */
export function unsubscribeToken(consentId: string, secret: string): string {
  return `${consentId}.${signature(consentId, secret)}`;
}

/** Imzo to‘g‘ri bo‘lsa — rozilik id si, aks holda null (vaqt bo‘yicha taqqoslash doimiy). */
export function verifyUnsubscribeToken(
  token: string,
  secret: string,
): string | null {
  const match = TOKEN.exec(token);
  if (!match) return null;
  const expected = Buffer.from(signature(match[1], secret));
  const given = Buffer.from(match[2]);
  return expected.length === given.length && timingSafeEqual(expected, given)
    ? match[1]
    : null;
}

/**
 * STOP javobi [taklif]: matnning birinchi so‘zi STOP yoki СТОП (katta-kichik harf, tinish belgisi farqsiz). Boshqa
 * matn — obunadan chiqarmaydi (mijoz savoli bo‘lishi mumkin).
 */
export function isStopReply(text: string): boolean {
  const first = String(text ?? '')
    .trim()
    .split(/\s+/)[0]
    ?.replace(/[.!,;:]+$/u, '')
    .toUpperCase();
  return first === 'STOP' || first === 'СТОП';
}

/** Provayder raqamni `+998…`, `998…` yoki bo‘shliq bilan yuborishi mumkin — `+998XXXXXXXXX` yoki null. */
export function normalizeUzPhone(raw: string): string | null {
  const digits = String(raw ?? '').replace(/[\s()-]/g, '');
  const withPlus = digits.startsWith('+') ? digits : `+${digits}`;
  return /^\+998\d{9}$/.test(withPlus) ? withPlus : null;
}
