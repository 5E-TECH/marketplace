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

const ID = /^[1-9]\d{0,17}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EVENT = /^[A-Za-z0-9_.:-]{1,50}$/;
/** `NotificationService.maxAttempts` bilan bir xil. */
export const SMS_MAX_ATTEMPTS = 5;

/**
 * Jurnal holati: navbatdagi (PENDING, RETRY, PROCESSING) — PENDING; provayder qabul qilib, mijozga yetmagan — FAILED;
 * qolgani yetkazish holati bo‘yicha.
 */
const STATUS_SQL = `CASE
  WHEN d.status = 'SENT' AND m.status = 'UNDELIVERED' THEN 'FAILED'
  WHEN d.status = 'SENT' THEN 'SENT'
  WHEN d.status IN ('PENDING','RETRY','PROCESSING') THEN 'PENDING'
  WHEN d.status = 'SKIPPED' THEN 'SKIPPED'
  ELSE 'FAILED' END`;

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

/**
 * BE-142 (FE-37 §4.2): SMS yuborishlari admin jurnali uchun — faqat o‘qish. Matn va to‘liq raqam chiqmaydi:
 * qabul qiluvchi — oxirgi 4 raqam. Provayder javob kodi saqlanmaydi, shuning uchun `responseCode` doim null.
 */
@Injectable()
export class AdminSmsDeliveriesService {
  constructor(private readonly dataSource: DataSource) {}

  async list(query: DeliverySourceQuery): Promise<DeliverySourceResult> {
    const q = query ?? ({ take: 20 } as DeliverySourceQuery);
    const take = Math.trunc(Number(q.take));
    if (!(take >= 1 && take <= DELIVERIES_MAX_DEPTH))
      throw new BadRequestException('take noto‘g‘ri');
    const empty = Object.fromEntries(
      DELIVERY_STATES.map((s) => [s, 0]),
    ) as Record<DeliveryState, number>;
    if (q.channel && q.channel !== 'SMS') return { items: [], counts: empty };
    if (q.status && !DELIVERY_STATES.includes(q.status))
      throw new BadRequestException('status noto‘g‘ri');

    const params: unknown[] = [];
    const where: string[] = [`d.channel = 'sms'`];
    const add = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
    if (q.event) {
      if (!EVENT.test(q.event))
        throw new BadRequestException('event noto‘g‘ri');
      where.push(`n.type = ${add(q.event)}`);
    }
    if (q.ref) {
      if (!ID.test(String(q.ref)))
        throw new BadRequestException('ref noto‘g‘ri');
      const p = add(String(q.ref));
      where.push(`(n.data->>'orderId' = ${p} OR n.data->>'leadId' = ${p})`);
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
      WITH v AS (
        SELECT d.id, n.type AS event, n.data->>'orderId' AS order_id, n.data->>'leadId' AS lead_id,
               CASE WHEN d.recipient IS NULL THEN NULL ELSE '****' || right(d.recipient, 4) END AS recipient,
               d.attempts, d.next_retry_at, d.created_at, d.updated_at,
               ${STATUS_SQL} AS status,
               CASE WHEN m.status = 'UNDELIVERED'
                    THEN 'mijozga yetkazilmadi (' || COALESCE(m.provider_status, '?') || ')'
                    ELSE left(d.last_error, 500) END AS error
          FROM notification.notification_delivery d
          JOIN notification.notification n ON n.id = d.notification_id
          LEFT JOIN LATERAL (
            SELECT status, provider_status FROM notification.sms_message
             WHERE delivery_id = d.id ORDER BY id DESC LIMIT 1) m ON true
         WHERE ${where.join(' AND ')}
      )`;
    const statusFilter = q.status ? `WHERE status = ${add(q.status)}` : '';
    const rows = (await this.dataSource.query(
      `${base}
       SELECT id::text AS id, event, order_id AS "orderId", lead_id AS "leadId", recipient, attempts,
              error, status, next_retry_at AS "nextAttemptAt", created_at AS "createdAt", updated_at AS "updatedAt"
         FROM v ${statusFilter}
        ORDER BY (status IN ('PENDING','FAILED')) DESC, created_at DESC, id DESC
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
        id: `SMS:${r.id}`,
        channel: 'SMS',
        event: String(r.event),
        orderId: (r.orderId as string) ?? null,
        leadId: (r.leadId as string) ?? null,
        streamCode: null,
        affiliateId: null,
        recipient: (r.recipient as string) ?? null,
        attempts: Number(r.attempts),
        maxAttempts: SMS_MAX_ATTEMPTS,
        responseCode: null,
        error: (r.error as string) ?? null,
        status: r.status as DeliveryState,
        nextAttemptAt:
          r.status === 'PENDING' ? iso(r.nextAttemptAt as Date | null) : null,
        createdAt: iso(r.createdAt as Date)!,
        updatedAt: iso(r.updatedAt as Date)!,
      })),
      counts,
    };
  }
}
