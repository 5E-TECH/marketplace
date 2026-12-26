import { BadRequestException } from '@nestjs/common';
import {
  COMPLAINT_LIMITS,
  ComplaintCloseInput,
  ComplaintCreateInput,
  ComplaintMeasure,
  ComplaintSource,
  ComplaintStatus,
  hasNulChar,
} from '@app/common';
import {
  bigintId,
  limitOf,
  optionalBigintId,
  pageOf,
  payloadObject,
} from './admin-stream.payload';

// BE-67: shikoyat RPC yuklamalari. Mikroservisda ValidationPipe yo‘q — har handler SQL dan oldin o‘zi tekshiradi (400).

const bad = (message: string) =>
  new BadRequestException({ message: [message] });

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function textOf(value: unknown, field: string, max: number): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text)
    throw bad(
      field === 'comment' ? 'comment izoh majburiy' : `${field} majburiy`,
    );
  if (text.length > max) throw bad(`${field} ${max} belgidan oshmasin`);
  if (hasNulChar(text)) throw bad(`${field} da NUL belgisi bo‘lmasin`);
  return text;
}

function enumOf<T extends string>(
  value: unknown,
  values: readonly T[],
  field: string,
): T {
  if (typeof value !== 'string' || !values.includes(value as T))
    throw bad(`${field} noto‘g‘ri`);
  return value as T;
}

/** CREATE: kim, qayerdan, lid yoki buyurtma (bittasi), ixtiyoriy kreativ, matn. */
export function createPayload(input: unknown): ComplaintCreateInput {
  const p = payloadObject(input, 'payload');
  const leadId = optionalBigintId(p.leadId, 'leadId');
  const orderId = optionalBigintId(p.orderId, 'orderId');
  if (!leadId === !orderId) throw bad('leadId yoki orderId — bittasi kerak');
  return {
    actorId: bigintId(p.actorId, 'actorId'),
    source: enumOf(p.source, Object.values(ComplaintSource), 'source'),
    leadId,
    orderId,
    creativeId: optionalBigintId(p.creativeId, 'creativeId'),
    text: textOf(p.text, 'text', COMPLAINT_LIMITS.text),
  };
}

export interface ComplaintListFilter {
  status?: ComplaintStatus;
  affiliateId?: string;
  /** BE-137: `false` — saytdan tokensiz kelgan. */
  verified?: boolean;
  from?: string;
  to?: string;
  page: number;
  limit: number;
}

/** LIST: holat, sotuvchi, sana (Toshkent kuni, YYYY-MM-DD); sahifalash. */
export function listPayload(input: unknown): ComplaintListFilter {
  const q = payloadObject(input, 'query');
  const day = (value: unknown, field: string): string | undefined => {
    if (value === undefined || value === null || value === '') return;
    if (typeof value !== 'string' || !DAY.test(value))
      throw bad(`${field} YYYY-MM-DD ko‘rinishida bo‘lsin`);
    return value;
  };
  const from = day(q.from, 'from');
  const to = day(q.to, 'to');
  if (from && to && from > to) throw bad('from to dan keyin bo‘lmasin');
  return {
    status:
      q.status === undefined || q.status === null
        ? undefined
        : enumOf(q.status, Object.values(ComplaintStatus), 'status'),
    affiliateId: optionalBigintId(q.affiliateId, 'affiliateId'),
    verified:
      q.verified === undefined || q.verified === null
        ? undefined
        : enumOf(q.verified, ['true', 'false'], 'verified') === 'true',
    from,
    to,
    page: pageOf(q.page),
    limit: limitOf(q.limit),
  };
}

/** CLOSE: izoh majburiy (TC4), choralar — takrorsiz ro‘yxat (berilmasa — chorasiz). */
export function closePayload(input: unknown): ComplaintCloseInput {
  const p = payloadObject(input, 'payload');
  const raw = p.measures ?? [];
  if (!Array.isArray(raw)) throw bad('measures ro‘yxat bo‘lsin');
  const measures = raw.map((m) =>
    enumOf(m, Object.values(ComplaintMeasure), 'measures'),
  );
  if (new Set(measures).size !== measures.length)
    throw bad('measures takrorlanmasin');
  return {
    id: bigintId(p.id, 'id'),
    actorId: bigintId(p.actorId, 'actorId'),
    comment: textOf(p.comment, 'comment', COMPLAINT_LIMITS.comment),
    measures,
  };
}
