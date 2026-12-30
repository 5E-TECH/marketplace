import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  DELIVERIES_MAX_DEPTH,
  DELIVERY_STATES,
  DeliverySourceQuery,
  DeliverySourceResult,
  DeliverySourceRow,
  DeliveryState,
} from '@app/common';
import { POSTBACK_RULES } from './postback.service';

const ID = /^[1-9]\d{0,17}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EVENT = /^[A-Za-z0-9_.:-]{1,50}$/;
const LEAD_CHANNELS = ['POSTBACK', 'CAPI', 'TIKTOK'];

/** Holat — sotuvchi jurnali (FE-28 §5) bilan bir xil: SKIPPED — so‘rov umuman yuborilmagan FAILED. */
const STATUS_SQL = `CASE WHEN d.delivered_at IS NOT NULL THEN 'SENT'
                         WHEN d.next_attempt_at IS NOT NULL THEN 'PENDING'
                         WHEN d.attempts > 0 THEN 'FAILED' ELSE 'SKIPPED' END`;

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

/**
 * BE-142 (FE-37 §4.2): hamma sotuvchilarning postback, Meta CAPI va TikTok yuborishlari — admin jurnali uchun, faqat
 * o‘qish. Qabul qiluvchi: postback — faqat domen (yo‘l, so‘rov qatori, imzo va token chiqmaydi), CAPI — «Meta»,
 * TikTok — «TikTok». Mijoz raqami umuman o‘qilmaydi.
 */
@Injectable()
export class AdminDeliveriesService {
  constructor(private readonly dataSource: DataSource) {}

  async list(query: DeliverySourceQuery): Promise<DeliverySourceResult> {
    const q = query ?? ({ take: 20 } as DeliverySourceQuery);
    const take = Math.trunc(Number(q.take));
    if (!(take >= 1 && take <= DELIVERIES_MAX_DEPTH))
      throw new BadRequestException('take noto‘g‘ri');
    const empty = Object.fromEntries(
      DELIVERY_STATES.map((s) => [s, 0]),
    ) as Record<DeliveryState, number>;
    if (q.channel && !LEAD_CHANNELS.includes(q.channel))
      return { items: [], counts: empty };
    if (q.status && !DELIVERY_STATES.includes(q.status))
      throw new BadRequestException('status noto‘g‘ri');

    const params: unknown[] = [];
    const where: string[] = ['TRUE'];
    const add = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
    if (q.channel) where.push(`d.channel = ${add(q.channel)}`);
    if (q.event) {
      if (!EVENT.test(q.event))
        throw new BadRequestException('event noto‘g‘ri');
      where.push(`d.event = ${add(q.event)}`);
    }
    if (q.ref) {
      if (!ID.test(String(q.ref)))
        throw new BadRequestException('ref noto‘g‘ri');
      const p = add(String(q.ref));
      where.push(`(d.lead_id = ${p}::bigint OR l.order_id = ${p}::bigint)`);
    }
    for (const [field, op, plus] of [
      ['from', '>=', 0],
      ['to', '<', 1],
    ] as const) {
      const day = q[field];
      if (!day) continue;
      if (!DAY.test(day) || Number.isNaN(Date.parse(day)))
        throw new BadRequestException(`${field} YYYY-MM-DD bo‘lishi kerak`);
      where.push(
        `d.created_at ${op} ((${add(day)}::date + ${plus})::timestamp AT TIME ZONE 'Asia/Tashkent')`,
      );
    }
    const base = `
      WITH d AS (
        SELECT 'POSTBACK'::text AS channel, p.id, p.lead_id, p.stream_id, p.event, p.attempts, p.next_attempt_at,
               p.response_code, p.delivered_at, p.last_error,
               substring(p.request->>'url' from '^[a-zA-Z]+://([^/:?#@]+)') AS recipient, p.created_at, p.updated_at
          FROM lead.postback_delivery p WHERE NOT p.is_deleted
        UNION ALL
        SELECT 'CAPI', c.id, c.lead_id, c.stream_id, c.event, c.attempts, c.next_attempt_at, c.response_code,
               c.delivered_at, c.last_error, 'Meta', c.created_at, c.updated_at
          FROM lead.capi_delivery c WHERE NOT c.is_deleted
        UNION ALL
        SELECT 'TIKTOK', t.id, t.lead_id, t.stream_id, t.event, t.attempts, t.next_attempt_at, t.response_code,
               t.delivered_at, t.last_error, 'TikTok', t.created_at, t.updated_at
          FROM lead.tiktok_delivery t WHERE NOT t.is_deleted
      ), v AS (
        SELECT d.*, ${STATUS_SQL} AS status, l.order_id, s.code AS stream_code, s.affiliate_id
          FROM d
          LEFT JOIN lead.lead l ON l.id = d.lead_id
          LEFT JOIN lead.stream s ON s.id = d.stream_id
         WHERE ${where.join(' AND ')}
      )`;
    const statusFilter = q.status ? `WHERE status = ${add(q.status)}` : '';
    const rows = (await this.dataSource.query(
      `${base}
       SELECT channel, id::text AS id, event, order_id::text AS "orderId", lead_id::text AS "leadId",
              stream_code AS "streamCode", affiliate_id::text AS "affiliateId", recipient, attempts,
              response_code AS "responseCode", last_error AS error, status, next_attempt_at AS "nextAttemptAt",
              created_at AS "createdAt", updated_at AS "updatedAt"
         FROM v ${statusFilter}
        ORDER BY (status IN ('PENDING','FAILED')) DESC, created_at DESC, channel DESC, id DESC
        LIMIT ${take}`,
      params,
    )) as Array<Record<string, unknown>>;
    const counted = (await this.dataSource.query(
      `${base} SELECT status, count(*)::int AS n FROM v GROUP BY status`,
      q.status ? params.slice(0, -1) : params,
    )) as Array<{ status: DeliveryState; n: number }>;
    const counts = { ...empty };
    for (const { status, n } of counted) counts[status] = Number(n);
    return {
      items: rows.map((r): DeliverySourceRow => ({
        id: `${r.channel}:${r.id}`,
        channel: r.channel as DeliverySourceRow['channel'],
        event: String(r.event),
        orderId: (r.orderId as string) ?? null,
        leadId: (r.leadId as string) ?? null,
        streamCode: (r.streamCode as string) ?? null,
        affiliateId: (r.affiliateId as string) ?? null,
        recipient: (r.recipient as string) ?? null,
        attempts: Number(r.attempts),
        maxAttempts: POSTBACK_RULES.maxAttempts,
        responseCode: r.responseCode == null ? null : Number(r.responseCode),
        error: (r.error as string) ?? null,
        status: r.status as DeliveryState,
        nextAttemptAt: iso(r.nextAttemptAt as Date | null),
        createdAt: iso(r.createdAt as Date)!,
        updatedAt: iso(r.updatedAt as Date)!,
      })),
      counts,
    };
  }
}
