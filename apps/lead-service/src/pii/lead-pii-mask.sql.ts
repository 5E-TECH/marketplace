import { EntityManager } from 'typeorm';
import { affectedRows, PII_TEXT_MASK } from '@app/common';

/** Niqoblanadigan lidlar: buyurtmasiz yopilgan yoki buyurtmali (holatini checkout hal qiladi). */
export type LeadPiiKind = 'closed' | 'ordered';

const KIND_SQL: Record<LeadPiiKind, string> = {
  // dublikat — asosiy lidi niqoblangach: uning nizosi va buyurtmasi shu arizaga ham tegishli
  closed: `l.order_id IS NULL AND l.status IN ('REJECTED', 'INVALID', 'MERGED', 'NO_CONTACT')
    AND NOT EXISTS (SELECT 1 FROM lead.lead root WHERE root.id = l.merged_into_id AND root.pii_masked_at IS NULL)`,
  ordered: `(l.order_id IS NOT NULL OR l.status = 'CONFIRMED')`,
};

const heldSql = (lead: string) => `(
  EXISTS (SELECT 1 FROM lead.complaint c
           WHERE c.lead_id = ${lead}.id AND (c.status <> 'CLOSED' OR c.closed_at > $1)
             AND (c.verified OR c.created_at > $1))
  OR EXISTS (SELECT 1 FROM lead.call c WHERE c.lead_id = ${lead}.id AND c.dispute_until > $2)
  OR EXISTS (SELECT 1 FROM lead.fraud_incident f
              WHERE (f.status = 'OPEN' OR f.closed_at > $1)
                AND (f.lead_id = ${lead}.id OR f.evidence->'leadIds' ? ${lead}.id::text))
  OR EXISTS (SELECT 1 FROM lead.outbox_event e
              WHERE e.aggregate_id = ${lead}.id::text AND e.aggregate_type = 'lead' AND e.status = 'PENDING'
                AND e.payload ?| ARRAY['customerPhone', 'phone']))`;

/**
 * Lid (`l`) nizoli yoki ishi tugamagan — niqoblash kutadi, buyurtmasi ham (checkout shu ro‘yxatni so‘raydi). `$1` —
 * chegara (hozir − muddat), `$2` — hozir. Lidning o‘zida yoki unga qo‘shilgan dublikatda:
 * - shikoyat (BE-67; saytdan tokensiz kelgani — yozilganidan bitta muddat, begona odam niqoblashni to‘xtatib turolmasin,
 *   BE-137) yoki firibgarlik hodisasi (guruh dalilida ham) ochiq yoki chegaradan keyin yopilgan;
 * - qo‘ng‘iroq nizoli (BE-52: qaytarish so‘rovi, buyurtma nizosi, Elchi ziddiyati, firibgarlik — 1 yil);
 * - raqam yozilgan hodisa hali yuborilmagan (`lead.confirmed`, SMS).
 */
export const LEAD_PII_HELD_SQL = `(${heldSql('l')}
  OR EXISTS (SELECT 1 FROM lead.lead copy WHERE copy.merged_into_id = l.id AND ${heldSql('copy')}))`;

/**
 * Lid muddati o‘tganmi (`$1`, `$2` — yuqoridagidek). Muddat oxirgi harakatdan sanaladi: lidning o‘zi yoki tarixi
 * (dublikat ariza, izoh) o‘zgargan bo‘lsa — uzayadi.
 */
export const leadPiiDueSql = (kind: LeadPiiKind) => `
  l.pii_masked_at IS NULL AND ${KIND_SQL[kind]}
  AND l.created_at <= $1 AND l.updated_at <= $1
  AND NOT EXISTS (SELECT 1 FROM lead.lead_history h WHERE h.lead_id = l.id AND h.created_at > $1)
  AND NOT ${LEAD_PII_HELD_SQL}`;

/** Erkin matnli ustunlar: ichidagi telefon raqami `***` bo‘ladi. */
const TEXTS: ReadonlyArray<readonly [table: string, column: string]> = [
  ['lead_attempt', 'comment'],
  ['lead_history', 'note'],
  ['complaint', 'text'],
  ['complaint', 'close_comment'],
  ['call', 'dispute_note'],
  ['call_review', 'comment'], // BE-89
  ['blacklist_release', 'reason'],
];

/** JSON dagi matn kaliti: telefon raqami bo‘lsa — tozalanadi (`rows` — qaysi qatorlar). */
const scrubJsonKey = (
  table: string,
  column: string,
  key: string,
  rows: string,
) => `UPDATE lead.${table}
    SET ${column} = jsonb_set(${column}, '{${key}}', to_jsonb(lead.pii_scrub_text(${column}->>'${key}')))
  WHERE ${rows} AND jsonb_typeof(${column}->'${key}') = 'string'
    AND lead.pii_scrub_text(${column}->>'${key}') <> ${column}->>'${key}'`;

/** Lid ID lari (`$1`) bo‘yicha ma’lumot nusxalari: manzil tarixi, hodisalar, CAPI jurnali, izohlar. */
const COPIES_SQL: readonly string[] = [
  `UPDATE lead.lead_history
      SET old_value = CASE WHEN old_value IS NOT NULL THEN '{"value": null}'::jsonb END,
          new_value = CASE WHEN new_value IS NOT NULL THEN '{"value": null}'::jsonb END
    WHERE lead_id = ANY($1::bigint[]) AND field = 'address_line'`,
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
  // qayta ochish sababi JSON da ham turadi
  scrubJsonKey(
    'lead_history',
    'new_value',
    'reason',
    `lead_id = ANY($1::bigint[])`,
  ),
  scrubJsonKey(
    'call_recording_log',
    'meta',
    'note',
    `call_id IN (SELECT id FROM lead.call WHERE lead_id = ANY($1::bigint[]))`,
  ),
  ...TEXTS.map(
    ([table, column]) =>
      `UPDATE lead.${table} SET ${column} = lead.pii_scrub_text(${column})
        WHERE lead_id = ANY($1::bigint[]) AND lead.pii_scrub_text(${column}) <> ${column}`,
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

/** Dalildagi lidlar: `leadId` va guruh `leadIds`. */
const evidenceLeads = (evidence: string) => `ARRAY(
  SELECT x.id::bigint FROM jsonb_array_elements_text(
           (CASE WHEN jsonb_typeof(${evidence}->'leadIds') = 'array' THEN ${evidence}->'leadIds' ELSE '[]'::jsonb END)
           || jsonb_build_array(${evidence}->>'leadId')) AS x(id)
   WHERE x.id ~ '^[0-9]{1,18}$')`;
const incidentLeads = (f: string) =>
  `(array_remove(ARRAY[${f}.lead_id], NULL) || ${evidenceLeads(`${f}.evidence`)})`;
/** Kamida bitta lid bor va hammasi niqoblangan. */
const allMasked = (ids: string) => `cardinality(${ids}) > 0
  AND NOT EXISTS (SELECT 1 FROM lead.lead l WHERE l.id = ANY(${ids}) AND l.pii_masked_at IS NULL)`;
const actionLeads = `(${evidenceLeads('r.evidence')}
  || CASE WHEN r.target_type = 'LEAD' AND r.target_id ~ '^[0-9]{1,18}$' THEN ARRAY[r.target_id::bigint] ELSE '{}' END
  || COALESCE((SELECT ${incidentLeads('f')} FROM lead.fraud_incident f WHERE f.id = r.incident_id), '{}'))`;

const incidentDone = `f.status <> 'OPEN' AND f.closed_at <= $1 AND ${allMasked(incidentLeads('f'))}`;

/**
 * Firibgarlik yozuvlaridagi manzil va matndagi raqamlar — yozuvdagi hamma lid niqoblangan, hodisa yopilgan va yozuvning
 * o‘ziga ham muddat (`$1` — chegara) o‘tgan bo‘lsa: niqoblangan lidga yangi yozilgan matn darhol yopilmaydi.
 * `fraud_action` da bu o‘zgarishni trigger ham tekshiradi.
 */
export const FRAUD_COPIES_SQL: readonly string[] = [
  `UPDATE lead.outbox_event e
      SET payload = jsonb_set(e.payload, '{reason}', to_jsonb(lead.pii_scrub_text(e.payload->>'reason')))
     FROM lead.fraud_incident f
    WHERE e.aggregate_type = 'fraud' AND e.status <> 'PENDING' AND e.payload->>'incidentId' = f.id::text
      AND e.created_at <= $1 AND lead.pii_scrub_text(e.payload->>'reason') <> e.payload->>'reason'
      AND ${incidentDone}`,
  `UPDATE lead.fraud_action r
      SET reason = lead.pii_scrub_text(r.reason), evidence = lead.pii_scrub_evidence(r.evidence)
    WHERE (lead.pii_scrub_text(r.reason) <> r.reason OR lead.pii_scrub_evidence(r.evidence) <> r.evidence)
      AND r.created_at <= $1
      AND NOT EXISTS (SELECT 1 FROM lead.fraud_incident f
                       WHERE f.id = r.incident_id AND (f.status = 'OPEN' OR f.closed_at > $1))
      AND ${allMasked(actionLeads)}`,
  `UPDATE lead.fraud_incident f
      SET summary = lead.pii_scrub_text(f.summary), evidence = lead.pii_scrub_evidence(f.evidence)
    WHERE (lead.pii_scrub_text(f.summary) <> f.summary OR lead.pii_scrub_evidence(f.evidence) <> f.evidence)
      AND ${incidentDone}`,
];

/**
 * BE-137: saytdan kelgan lidsiz shikoyat — aloqa ma’lumoti faqat o‘zida. Muddat (`$1` — chegara) yopilgan kundan,
 * yopilmagan bo‘lsa — yozilgan kundan: qaralmagan spamdagi begona raqam abadiy qolmasin. Niqob ko‘rinadigan raqam bilan bir xil (`****4567`).
 */
export const COMPLAINT_CONTACT_SQL = `UPDATE lead.complaint
    SET contact_name = CASE WHEN contact_name IS NOT NULL THEN '${PII_TEXT_MASK}' END,
        contact_phone = '****' || right(contact_phone, 4),
        text = lead.pii_scrub_text(text), close_comment = lead.pii_scrub_text(close_comment)
  WHERE contact_phone LIKE '+%' AND COALESCE(closed_at, created_at) <= $1`;
