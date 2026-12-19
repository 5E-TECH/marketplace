import { BadRequestException } from '@nestjs/common';
import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import {
  AffiliateDeliveryDetailDto,
  AffiliateDeliverySummaryDto,
  AffiliateDeliveryView,
  AffiliatePostbackStatus,
} from '@app/common';
import { Stream } from './entities';
import {
  DeliveryAttemptLog,
  DeliveryRequestLog,
} from './entities/delivery.entity';
import { tashkentDayStart } from './lead-schedule';

/**
 * Postback (BE-14) va Meta CAPI (BE-31) jurnali uchun umumiy qism (BE-25 / FE-28 §2, §5): filtrlar, holatlar sanog‘i,
 * qator tafsiloti. Jadval taxallusi — `d`, sotuvchi sahifasi — `s`.
 */
export const DELIVERY_LOG_RULES = {
  /** Qatorda saqlanadigan urinishlar: oxirgi 20 tasi (har «Qayta yuborish» 5 ta qo‘shadi). */
  maxAttemptLog: 20,
  /** Treker / Meta javobining saqlanadigan boshi. */
  maxResponseBytes: 1024,
} as const;

export interface DeliveryJournalQuery {
  page?: number;
  limit?: number;
  streamId?: string;
  event?: string;
  status?: AffiliateDeliveryView;
  from?: string;
  to?: string;
  leadId?: string;
}

const ID = /^[1-9]\d{0,18}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Ekrandagi holat SQL da (FE-28 §5): `SKIPPED` — so‘rov umuman yuborilmagan FAILED. */
const VIEW_SQL: Record<AffiliateDeliveryView, string> = {
  [AffiliateDeliveryView.SENT]: 'd.delivered_at IS NOT NULL',
  [AffiliateDeliveryView.PENDING]:
    'd.delivered_at IS NULL AND d.next_attempt_at IS NOT NULL',
  [AffiliateDeliveryView.FAILED]:
    'd.delivered_at IS NULL AND d.next_attempt_at IS NULL AND d.attempts > 0',
  [AffiliateDeliveryView.SKIPPED]:
    'd.delivered_at IS NULL AND d.next_attempt_at IS NULL AND d.attempts = 0',
};

export function deliveryStatus(row: {
  deliveredAt: Date | null;
  nextAttemptAt: Date | null;
}): AffiliatePostbackStatus {
  return row.deliveredAt
    ? AffiliatePostbackStatus.SENT
    : row.nextAttemptAt
      ? AffiliatePostbackStatus.PENDING
      : AffiliatePostbackStatus.FAILED;
}

export function journalPaging(query: DeliveryJournalQuery): {
  page: number;
  limit: number;
} {
  return {
    page: Math.max(1, Math.trunc(Number(query.page)) || 1),
    limit: Math.min(100, Math.max(1, Math.trunc(Number(query.limit)) || 20)),
  };
}

const bad = (field: string, message: string) =>
  new BadRequestException({ message: [`${field} ${message}`] });

/**
 * Sotuvchining o‘z sahifalari va `status` dan boshqa filtrlar. Gateway DTO si tekshiradi; bu yerda — RPC to‘g‘ridan-to‘g‘ri
 * chaqirilsa ham bazaga noto‘g‘ri qiymat bormasin.
 */
export function applyJournalFilters<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  affiliateId: string,
  query: DeliveryJournalQuery,
  events: readonly string[],
): SelectQueryBuilder<T> {
  qb.innerJoin(Stream, 's', 's.id = d.stream_id').where(
    's.affiliate_id = :affiliateId',
    { affiliateId },
  );
  if (query.streamId) {
    if (!ID.test(String(query.streamId)))
      throw bad('streamId', 'musbat son bo‘lishi kerak');
    qb.andWhere('d.stream_id = :streamId', { streamId: query.streamId });
  }
  if (query.leadId) {
    if (!ID.test(String(query.leadId)))
      throw bad('leadId', 'musbat son bo‘lishi kerak');
    qb.andWhere('d.lead_id = :leadId', { leadId: query.leadId });
  }
  if (query.event) {
    if (!events.includes(query.event))
      throw bad('event', `quyidagilardan biri: ${events.join(', ')}`);
    qb.andWhere('d.event = :event', { event: query.event });
  }
  for (const [field, edge] of [
    ['from', 0],
    ['to', 1],
  ] as const) {
    const day = query[field];
    if (!day) continue;
    const start = DAY.test(day) ? tashkentDayStart(day, edge) : null;
    if (!start || Number.isNaN(start.getTime()))
      throw bad(field, 'YYYY-MM-DD bo‘lishi kerak');
    qb.andWhere(
      edge ? 'd.created_at < :toBound' : 'd.created_at >= :fromBound',
      edge ? { toBound: start } : { fromBound: start },
    );
  }
  return qb;
}

export function applyStatusFilter<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  status: AffiliateDeliveryView | undefined,
): SelectQueryBuilder<T> {
  if (!status) return qb;
  const sql = VIEW_SQL[status];
  if (!sql)
    throw bad(
      'status',
      `quyidagilardan biri: ${Object.keys(VIEW_SQL).join(', ')}`,
    );
  return qb.andWhere(`(${sql})`);
}

/** «Yuborildi 61 · Navbatda 1 · Xato 2»: `status` filtrisiz; FAILED ga «O‘tkazib yuborildi» ham kiradi. */
export async function journalSummary<T extends ObjectLiteral>(
  filtered: SelectQueryBuilder<T>,
): Promise<AffiliateDeliverySummaryDto> {
  const raw = await filtered
    .clone()
    .select(
      `count(*) FILTER (WHERE ${VIEW_SQL[AffiliateDeliveryView.SENT]})::int`,
      'sent',
    )
    .addSelect(
      `count(*) FILTER (WHERE ${VIEW_SQL[AffiliateDeliveryView.PENDING]})::int`,
      'pending',
    )
    .addSelect(
      'count(*) FILTER (WHERE d.delivered_at IS NULL AND d.next_attempt_at IS NULL)::int',
      'failed',
    )
    .getRawOne<{ sent: number; pending: number; failed: number }>();
  return {
    SENT: Number(raw?.sent ?? 0),
    PENDING: Number(raw?.pending ?? 0),
    FAILED: Number(raw?.failed ?? 0),
  };
}

/** Yangi urinish: raqam tartib bilan davom etadi («Qayta yuborish»dan keyin ham), oxirgi 20 tasi qoladi. */
export function appendAttempt(
  log: DeliveryAttemptLog[] | null | undefined,
  entry: Omit<DeliveryAttemptLog, 'number'>,
): DeliveryAttemptLog[] {
  const list = Array.isArray(log) ? log : [];
  const number = (list.at(-1)?.number ?? list.length) + 1;
  return [...list, { number, ...entry }].slice(
    -DELIVERY_LOG_RULES.maxAttemptLog,
  );
}

const NUL = String.fromCharCode(0);
const TRAILING_REPLACEMENT = new RegExp(`${String.fromCharCode(0xfffd)}+$`);

/** Javob boshi: 1 KB gacha, NUL belgisiz (PostgreSQL text uni saqlamaydi); bo‘sh — `null`. */
export function capBody(
  value: string | Buffer | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
  if (!buf.length) return null;
  const cut = buf.length > DELIVERY_LOG_RULES.maxResponseBytes;
  const text = buf
    .subarray(0, DELIVERY_LOG_RULES.maxResponseBytes)
    .toString('utf8')
    .split(NUL)
    .join('');
  // Kesilgan ko‘p baytli belgi o‘rniga U+FFFD qoladi — olib tashlanadi
  return cut ? text.replace(TRAILING_REPLACEMENT, '') : text;
}

/** «x-elchi-signature» → «X-Elchi-Signature». */
const canonicalHeader = (name: string) =>
  name
    .split('-')
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join('-');

/** Qator tafsiloti (FE-28 §2). */
export function deliveryDetail(row: {
  attempts: number;
  responseCode: number | null;
  attemptLog: DeliveryAttemptLog[] | null;
  request: DeliveryRequestLog | null;
  responseBody: string | null;
}): AffiliateDeliveryDetailDto {
  const log = Array.isArray(row.attemptLog) ? row.attemptLog : [];
  return {
    attempts: log.map((a, i) => ({
      number: a.number ?? i + 1,
      at: a.at,
      responseCode: a.responseCode ?? null,
      error: a.error ?? null,
    })),
    request: row.request
      ? {
          method: row.request.method,
          url: row.request.url,
          headers: Object.fromEntries(
            Object.entries(row.request.headers ?? {}).map(([k, v]) => [
              canonicalHeader(k),
              String(v),
            ]),
          ),
          body: row.request.body ?? null,
        }
      : null,
    response:
      log.length || row.attempts > 0
        ? { status: row.responseCode, body: row.responseBody }
        : null,
  };
}

/** RPC dagi ID: musbat butun son (aks holda baza bigint xatosi o‘rniga — 404). */
export const isDeliveryId = (value: unknown): value is string =>
  ID.test(String(value ?? ''));
