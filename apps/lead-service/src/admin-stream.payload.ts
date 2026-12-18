import { BadRequestException } from '@nestjs/common';
import {
  AffiliateStreamStatus,
  hasNulChar,
  isLeadBigintId,
  STREAM_CODE_PATTERN,
} from '@app/common';

// BE-55: admin RPC yuklamalari. Mikroservisda ValidationPipe yo‘q — har handler SQL dan oldin o‘zi tekshiradi (400).

const REASON_MAX = 500;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const bad = (message: string) =>
  new BadRequestException({ message: [message] });

/** Yuklama obyekti: berilmagan — bo‘sh, obyekt emas — 400. */
export function payloadObject(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value))
    throw bad(`${field} obyekt bo‘lsin`);
  return value as Record<string, unknown>;
}

/** Majburiy bigint ID (`isLeadBigintId`). */
export function bigintId(value: unknown, field: string): string {
  if (!isLeadBigintId(value)) throw bad(`${field} noto‘g‘ri`);
  return value;
}

/** Ixtiyoriy bigint ID: berilmagan — undefined. */
export function optionalBigintId(
  value: unknown,
  field: string,
): string | undefined {
  return value === undefined || value === null
    ? undefined
    : bigintId(value, field);
}

/** Sahifa raqami: butun, ≥ 1 (berilmasa 1). */
export function pageOf(value: unknown): number {
  if (value === undefined || value === null) return 1;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || typeof value === 'boolean')
    throw bad('page 1 dan kichik bo‘lmagan butun son bo‘lsin');
  return n;
}

/** Sahifa hajmi: 1..100 (berilmasa 20). */
export function limitOf(value: unknown): number {
  if (value === undefined || value === null) return DEFAULT_LIMIT;
  const n = Number(value);
  if (
    !Number.isSafeInteger(n) ||
    n < 1 ||
    n > MAX_LIMIT ||
    typeof value === 'boolean'
  )
    throw bad(`limit 1 dan ${MAX_LIMIT} gacha butun son bo‘lsin`);
  return n;
}

/** To‘xtatish / qayta ochish sababi: qirqilgan, 1..500 belgi (TC2). */
export function reasonOf(value: unknown): string {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (!reason) throw bad('reason sabab majburiy');
  if (reason.length > REASON_MAX) throw bad('reason 500 belgidan oshmasin');
  if (hasNulChar(reason)) throw bad('reason da NUL belgisi bo‘lmasin');
  return reason;
}

export interface AdminStreamChangeInput {
  actorId: string;
  streamId: string;
  reason: string;
  overrideFraud: boolean;
}

/** STOP / RESUME yuklamasi. `overrideFraud` faqat mantiqiy qiymat (berilmasa false). */
export function changePayload(input: unknown): AdminStreamChangeInput {
  const p = payloadObject(input, 'payload');
  const override = p.overrideFraud;
  if (
    override !== undefined &&
    override !== null &&
    typeof override !== 'boolean'
  )
    throw bad('overrideFraud true yoki false bo‘lsin');
  return {
    actorId: bigintId(p.actorId, 'actorId'),
    streamId: bigintId(p.streamId, 'streamId'),
    reason: reasonOf(p.reason),
    overrideFraud: override === true,
  };
}

export interface AdminStreamsFilter {
  affiliateId?: string;
  productId?: string;
  status?: AffiliateStreamStatus;
  code?: string;
  page: number;
  limit: number;
}

/** LIST so‘rovi: sotuvchi, mahsulot, holat, aniq kod; sahifalash. */
export function listQuery(input: unknown): AdminStreamsFilter {
  const q = payloadObject(input, 'query');
  const status = q.status ?? undefined;
  if (
    status !== undefined &&
    !Object.values(AffiliateStreamStatus).includes(
      status as AffiliateStreamStatus,
    )
  )
    throw bad('status ACTIVE yoki STOPPED bo‘lsin');
  const code = q.code ?? undefined;
  if (
    code !== undefined &&
    (typeof code !== 'string' || !STREAM_CODE_PATTERN.test(code))
  )
    throw bad('code 6 belgili sahifa kodi');
  return {
    affiliateId: optionalBigintId(q.affiliateId, 'affiliateId'),
    productId: optionalBigintId(q.productId, 'productId'),
    status: status as AffiliateStreamStatus | undefined,
    code: code as string | undefined,
    page: pageOf(q.page),
    limit: limitOf(q.limit),
  };
}
