import type { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import {
  unsubscribeLinkBuilder,
  unsubscribeSecret,
} from '../marketing-consent';

const TOKEN = /^([1-9]\d{0,18})\.([A-Za-z0-9_-]{22})$/;

/** 132 bit — taxmin qilib bo‘lmaydi, SMS da esa qisqa. */
function signature(recipientId: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`be109-repeat-offer:${recipientId}`)
    .digest('base64url')
    .slice(0, 22);
}

/**
 * Shaxsiy havola tokeni: `<qabul qiluvchi id>.<HMAC-SHA256 imzo, 22 belgi>`. lead bazasida saqlanmaydi (SMS matni bilan
 * faqat notification-service da), telefon kirmaydi;
 * qayta urinishda o‘sha token chiqadi (mijozdagi SMS havolasi eskirib qolmaydi). Muddat — `link_expires_at`.
 */
export function repeatOfferToken(recipientId: string, secret: string): string {
  return `${recipientId}.${signature(recipientId, secret)}`;
}

/** Imzo to‘g‘ri bo‘lsa — qabul qiluvchi id si, aks holda null. */
export function verifyRepeatOfferToken(
  token: unknown,
  secret: string | null,
): string | null {
  const match = TOKEN.exec(String(token ?? ''));
  if (!match || !secret) return null;
  const expected = Buffer.from(signature(match[1], secret));
  return timingSafeEqual(expected, Buffer.from(match[2])) ? match[1] : null;
}

/** `REPEAT_OFFER_URL` (https, sayt sahifasi) + kalit — `<url>/<token>`; biri yo‘q bo‘lsa null. */
export function repeatOfferLinkBuilder(
  config: Pick<ConfigService, 'get'>,
): ((recipientId: string) => string) | null {
  const secret = unsubscribeSecret(config);
  const base = (config.get<string>('REPEAT_OFFER_URL') ?? '')
    .trim()
    .replace(/\/+$/, '');
  if (!secret || !/^https:\/\/\S+$/.test(base)) return null;
  return (recipientId) => `${base}/${repeatOfferToken(recipientId, secret)}`;
}

/** Ikkala havola ham sozlanganmi: obunadan chiqish havolasisiz reklama SMS i ketmaydi (BE-108). */
export const repeatLinksConfigured = (
  config: Pick<ConfigService, 'get'>,
): boolean =>
  repeatOfferLinkBuilder(config) !== null &&
  unsubscribeLinkBuilder(config) !== null;
