import type { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import { isLeadBigintId } from '../dto/lead.dto';

/** Shundan qisqa kalit bilan havola berilmaydi va ochilmaydi. */
export const ORDER_STATUS_SECRET_MIN_LENGTH = 32;
/** 22 belgi base64url — 132 bit: taxmin qilib bo‘lmaydi, SMS esa qisqa qoladi [taklif]. */
const SIGNATURE_LENGTH = 22;
const TOKEN = /^([1-9]\d{0,18})\.([A-Za-z0-9_-]{22})$/;

type Config = Pick<ConfigService, 'get'>;

function secretOf(config: Config): string | null {
  const secret = (config.get<string>('ORDER_STATUS_SECRET') ?? '').trim();
  return secret.length >= ORDER_STATUS_SECRET_MIN_LENGTH ? secret : null;
}

function signature(leadId: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`be137-order-status:${leadId}`)
    .digest('base64url')
    .slice(0, SIGNATURE_LENGTH);
}

/**
 * BE-137: buyurtma holati havolasi tokeni — `<ariza raqami>.<HMAC-SHA256>` (BE-108 namunasi). Bazada saqlanmaydi,
 * telefon ichida yo‘q. Ariza raqami — chunki ariza buyurtmadan oldin ham bor. Kalit sozlanmagan — null.
 */
export function orderStatusToken(
  config: Config,
  leadId: string,
): string | null {
  const secret = secretOf(config);
  return secret && isLeadBigintId(leadId)
    ? `${leadId}.${signature(leadId, secret)}`
    : null;
}

/** Imzo to‘g‘ri bo‘lsa — ariza raqami; begona, buzilgan token yoki sozlanmagan kalit — null. */
export function orderStatusLeadId(
  config: Config,
  token: unknown,
): string | null {
  const secret = secretOf(config);
  const match = typeof token === 'string' ? TOKEN.exec(token) : null;
  if (!secret || !match || !isLeadBigintId(match[1])) return null;
  return timingSafeEqual(
    Buffer.from(signature(match[1], secret)),
    Buffer.from(match[2]),
  )
    ? match[1]
    : null;
}

/** SMS dagi havola: `ORDER_STATUS_URL` (https) + token. Manzil yoki kalit yo‘q — null: SMS havolasiz ketadi. */
export function orderStatusLink(config: Config, leadId: string): string | null {
  const base = (config.get<string>('ORDER_STATUS_URL') ?? '')
    .trim()
    .replace(/\/+$/, '');
  if (!/^https:\/\/\S+$/.test(base)) return null;
  const token = orderStatusToken(config, leadId);
  return token && `${base}/${token}`;
}
