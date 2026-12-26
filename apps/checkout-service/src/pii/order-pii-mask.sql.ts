import { EntityManager } from 'typeorm';
import {
  affectedRows,
  ELCHI_STATUS_CONFLICT_EVENT,
  ORDER_EVENTS,
  PII_TEXT_MASK,
} from '@app/common';

/**
 * Buyurtma (`o`) muddati o‘tganmi. `$1` — chegara (hozir − muddat), `$2` — hozir. Faqat yakunlangan buyurtma, muddat
 * oxirgi holat o‘zgarishidan. Eski sayt buyurtmasi yetkazilgach ham `CONFIRMED` da qoladi (holat posilkada) — hamma
 * posilkasi yakunlangan bo‘lsa. Nizoli buyurtma muddati uzayadi:
 * - ochiq nizo — yopilguncha; yopilgani — saqlash muddati (`keep_until`, 1 yil) tugaguncha va yopilganiga ham to‘liq
 *   muddat o‘tguncha;
 * - Elchi ziddiyati (BE-21) — 1 yil; hal bo‘lmagan qaytarish so‘rovi — hal bo‘lguncha (eski sayt buyurtmasida pul
 *   qaytarilguncha).
 * Yuborilmagan hodisa yoki tugamagan yaratish so‘rovi bo‘lsa ham kutadi. Lid tomonidagi nizolar (shikoyat, firibgarlik,
 * nizoli qo‘ng‘iroq) boshqa sxemada — lead-service dan so‘raladi (`HELD_LEADS`).
 */
export const ORDER_PII_DUE_SQL = `
  o.pii_masked_at IS NULL
  AND ((o.source IS NOT NULL AND o.status IN ('SETTLED', 'RETURNED_GRADED', 'CANCELLED'))
       OR (o.source IS NULL
           AND (o.status IN ('FULFILLED', 'REFUNDED', 'CANCELLED')
                OR (o.status = 'CONFIRMED'
                    AND EXISTS (SELECT 1 FROM checkout.parcel p WHERE p.sales_order_id = o.id)
                    AND NOT EXISTS (SELECT 1 FROM checkout.parcel p
                                     WHERE p.sales_order_id = o.id
                                       AND (p.status NOT IN ('DELIVERED', 'RETURNED', 'CANCELLED')
                                            OR p.updated_at > $1))))))
  AND o.created_at <= $1 AND o.updated_at <= $1
  AND NOT EXISTS (SELECT 1 FROM checkout.order_dispute d
                   WHERE d.order_id = o.id AND (d.closed_at IS NULL OR d.closed_at > $1 OR d.keep_until > $2))
  AND NOT EXISTS (SELECT 1 FROM checkout.return_request r
                   WHERE r.sales_order_id = o.id
                     AND (r.status IN ('SUBMITTED', 'IN_REVIEW') OR r.updated_at > $1
                          OR (r.status = 'APPROVED' AND o.source IS NULL)))
  AND NOT EXISTS (SELECT 1 FROM checkout.outbox_event e
                   WHERE e.aggregate_id = o.id::text
                     AND ((e.event_type = '${ELCHI_STATUS_CONFLICT_EVENT}'
                           AND e.created_at > $2::timestamptz - interval '1 year')
                          OR (e.aggregate_type IN ('sales_order', 'inventory_command') AND e.status = 'PENDING')))
  AND NOT EXISTS (SELECT 1 FROM checkout.lead_order_request q
                   WHERE q.order_id = o.id AND q.status = 'PENDING')`;

/** Erkin matnli ustunlar: ichidagi telefon raqami `***` bo‘ladi (`$1` — buyurtma ID lari). */
const TEXTS: ReadonlyArray<
  readonly [table: string, columns: readonly string[], where: string]
> = [
  ['order_status_history', ['reason'], 'order_id = ANY($1::bigint[])'],
  [
    'order_dispute',
    ['reason', 'close_comment'],
    'order_id = ANY($1::bigint[])',
  ],
  ['order_problem_signal', ['note'], 'order_id = ANY($1::bigint[])'],
  ['problem_order_resolution', ['note'], 'order_id = ANY($1::bigint[])'],
  ['label_reprint', ['reason'], 'order_id = ANY($1::bigint[])'],
  [
    'return_request',
    ['comment', 'decision_comment'],
    'sales_order_id = ANY($1::bigint[])',
  ],
  [
    'return_request_history',
    ['comment'],
    'return_request_id IN (SELECT id FROM checkout.return_request WHERE sales_order_id = ANY($1::bigint[]))',
  ],
  [
    'parcel_history',
    ['comment'],
    'parcel_id IN (SELECT id FROM checkout.parcel WHERE sales_order_id = ANY($1::bigint[]))',
  ],
  // BE-25 (FE-18): qabul aktidagi kuryer izohi — akt ko‘p buyurtmali, hammasi niqoblangandan keyin
  [
    'return_receipt',
    ['courier_note'],
    `id IN (SELECT l.receipt_id FROM checkout.return_receipt_line l WHERE l.order_id = ANY($1::bigint[]))
            AND NOT EXISTS (SELECT 1 FROM checkout.return_receipt_line l JOIN checkout.sales_order o ON o.id = l.order_id
                             WHERE l.receipt_id = return_receipt.id AND o.pii_masked_at IS NULL)`,
  ],
];

const COPIES_SQL: readonly string[] = [
  `UPDATE checkout.outbox_event
      SET payload = jsonb_set(payload, '{recipient}', (payload->'recipient')
            || '{"name": "${PII_TEXT_MASK}", "phone": "${PII_TEXT_MASK}", "addressLine": "${PII_TEXT_MASK}"}'::jsonb)
    WHERE aggregate_id = ANY($1::text[]) AND event_type = '${ORDER_EVENTS.STATUS_CHANGED}'
      AND jsonb_typeof(payload->'recipient') = 'object'`,
  // bekor qilish sababi ombor buyrug‘ida ham turadi
  `UPDATE checkout.outbox_event
      SET payload = jsonb_set(payload, '{reason}', to_jsonb(checkout.pii_scrub_text(payload->>'reason')))
    WHERE aggregate_id = ANY($1::text[]) AND aggregate_type = 'inventory_command'
      AND checkout.pii_scrub_text(payload->>'reason') <> payload->>'reason'`,
  // «Manzil noto‘g‘ri» izohlari — manzilning o‘zi yozilgan bo‘lishi mumkin
  ...['order_problem_signal', 'problem_order_resolution'].map(
    (table) => `UPDATE checkout.${table} SET note = '${PII_TEXT_MASK}'
        WHERE order_id = ANY($1::bigint[]) AND reason = 'ADDRESS_INVALID' AND note IS NOT NULL
          AND note <> '${PII_TEXT_MASK}'`,
  ),
  ...TEXTS.flatMap(([table, columns, where]) =>
    columns.map(
      (column) =>
        `UPDATE checkout.${table} SET ${column} = checkout.pii_scrub_text(${column})
          WHERE ${where} AND checkout.pii_scrub_text(${column}) <> ${column}`,
    ),
  ),
];

/** Niqoblangan buyurtmalarning nusxalari; o‘zgargan qatorlar soni. */
export async function maskOrderCopies(
  manager: EntityManager,
  orderIds: string[],
): Promise<number> {
  let changed = 0;
  for (const sql of COPIES_SQL)
    changed += affectedRows(await manager.query(sql, [orderIds]));
  return changed;
}

/**
 * `lead.confirmed` nusxasi (buyurtma yaratish so‘rovi): lidning buyurtmasi niqoblangan bo‘lsa; buyurtmasi umuman
 * yaratilmagan (muvaffaqiyatsiz so‘rov) bo‘lsa — lid muddati bo‘yicha. `$1` — lid chegarasi (muddat bo‘sh — NULL,
 * bunday so‘rov tegilmaydi), `$2` — partiya hajmi.
 */
export const MASK_REQUESTS_SQL = `
  UPDATE checkout.lead_order_request
     SET payload = payload || '{"customerName": "${PII_TEXT_MASK}", "customerPhone": "${PII_TEXT_MASK}",
                               "addressLine": "${PII_TEXT_MASK}"}'::jsonb
   WHERE id IN (
     SELECT q.id FROM checkout.lead_order_request q
       LEFT JOIN checkout.sales_order o ON o.lead_id = q.lead_id
      WHERE q.status <> 'PENDING' AND q.payload->>'customerPhone' IS DISTINCT FROM '${PII_TEXT_MASK}'
        AND CASE WHEN o.id IS NULL THEN q.updated_at <= $1::timestamptz ELSE o.pii_masked_at IS NOT NULL END
      ORDER BY q.id LIMIT $2)`;
