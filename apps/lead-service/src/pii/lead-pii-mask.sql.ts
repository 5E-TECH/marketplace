import { EntityManager } from 'typeorm';
import {
  affectedRows,
  PII_TEXT_MASK,
  scrubPhonesSql,
  textHasPhoneSql,
} from '@app/common';

/** Niqoblanadigan lidlar: buyurtmasiz yopilgan yoki buyurtmali (holatini checkout hal qiladi). */
export type LeadPiiKind = 'closed' | 'ordered';

const KIND_SQL: Record<LeadPiiKind, string> = {
  closed: `l.order_id IS NULL AND l.status IN ('REJECTED', 'INVALID', 'MERGED', 'NO_CONTACT')`,
  ordered: `(l.order_id IS NOT NULL OR l.status = 'CONFIRMED')`,
};

/**
 * Lid (`l`) muddati o‘tganmi. `$1` — chegara (hozir − muddat), `$2` — hozir. Muddat oxirgi harakatdan sanaladi: lidning
 * o‘zi yoki tarixi (dublikat ariza, izoh) o‘zgargan bo‘lsa — uzayadi. Quyidagilar niqoblashni to‘xtatib turadi:
 * - shikoyat ochiq yoki chegaradan keyin yopilgan (BE-67);
 * - qo‘ng‘iroq nizoli (BE-52: qaytarish so‘rovi, buyurtma nizosi, Elchi ziddiyati, firibgarlik — 1 yil);
 * - ochiq firibgarlik hodisasi (lidning o‘zi yoki guruh dalilida);
 * - raqam yozilgan hodisa hali yuborilmagan (`lead.confirmed`, SMS).
 */
export const leadPiiDueSql = (kind: LeadPiiKind) => `
  l.pii_masked_at IS NULL AND ${KIND_SQL[kind]}
  AND l.created_at <= $1 AND l.updated_at <= $1
  AND NOT EXISTS (SELECT 1 FROM lead.lead_history h WHERE h.lead_id = l.id AND h.created_at > $1)
  AND NOT EXISTS (SELECT 1 FROM lead.complaint c
                   WHERE c.lead_id = l.id AND (c.status <> 'CLOSED' OR c.closed_at > $1))
  AND NOT EXISTS (SELECT 1 FROM lead.call c WHERE c.lead_id = l.id AND c.dispute_until > $2)
  AND NOT EXISTS (SELECT 1 FROM lead.fraud_incident f
                   WHERE f.status = 'OPEN' AND (f.lead_id = l.id OR f.evidence->'leadIds' ? l.id::text))
  AND NOT EXISTS (SELECT 1 FROM lead.outbox_event e
                   WHERE e.aggregate_id = l.id::text AND e.aggregate_type = 'lead' AND e.status = 'PENDING'
                     AND e.payload ?| ARRAY['customerPhone', 'phone'])`;

/** Lid ID lari (`$1`) bo‘yicha ma’lumot nusxalari: manzil tarixi, hodisalar, CAPI jurnali, erkin matndagi raqamlar. */
const TEXTS: ReadonlyArray<readonly [table: string, column: string]> = [
  ['lead_attempt', 'comment'],
  ['lead_history', 'note'],
  ['complaint', 'text'],
  ['complaint', 'close_comment'],
  ['call', 'dispute_note'],
  ['blacklist_release', 'reason'],
];

const COPIES_SQL: readonly string[] = [
  `UPDATE lead.lead_history
      SET old_value = CASE WHEN old_value IS NOT NULL THEN '{"value": null}'::jsonb END,
          new_value = CASE WHEN new_value IS NOT NULL THEN '{"value": null}'::jsonb END
    WHERE lead_id = ANY($1::bigint[]) AND field = 'address_line'`,
  // qayta ochish sababi JSON da ham turadi
  `UPDATE lead.lead_history
      SET new_value = jsonb_set(new_value, '{reason}', to_jsonb(${scrubPhonesSql(`new_value->>'reason'`)}))
    WHERE lead_id = ANY($1::bigint[]) AND jsonb_typeof(new_value->'reason') = 'string'
      AND ${textHasPhoneSql(`(new_value->>'reason')`)}`,
  `UPDATE lead.outbox_event e
      SET payload = e.payload || (SELECT jsonb_object_agg(k, '${PII_TEXT_MASK}'::text)
                                    FROM unnest(ARRAY['customerName', 'customerPhone', 'addressLine', 'phone']) k
                                   WHERE e.payload ? k)
    WHERE e.aggregate_type = 'lead' AND e.aggregate_id = ANY($1::text[])
      AND e.payload ?| ARRAY['customerName', 'customerPhone', 'addressLine', 'phone']`,
  // Meta ga ketgan telefon xeshi kalitsiz (SHA-256) — raqamni topib olish mumkin
  `UPDATE lead.capi_delivery
      SET request = jsonb_set(request, '{body}',
            to_jsonb(regexp_replace(request->>'body', '("ph":\\s*)\\[[^]]*\\]', '\\1["${PII_TEXT_MASK}"]', 'g')))
    WHERE lead_id = ANY($1::bigint[]) AND request->>'body' LIKE '%"ph"%'`,
  ...TEXTS.map(
    ([table, column]) =>
      `UPDATE lead.${table} SET ${column} = ${scrubPhonesSql(column)}
        WHERE lead_id = ANY($1::bigint[]) AND ${textHasPhoneSql(column)}`,
  ),
];

/** Niqoblangan lidlarning nusxalari; o‘zgargan qatorlar soni. */
export async function maskLeadCopies(
  manager: EntityManager,
  leadIds: string[],
): Promise<number> {
  let changed = 0;
  for (const sql of COPIES_SQL)
    changed += affectedRows(await manager.query(sql, [leadIds]));
  return changed;
}
