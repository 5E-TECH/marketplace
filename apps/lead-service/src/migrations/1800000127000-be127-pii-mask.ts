import { MigrationInterface, QueryRunner } from 'typeorm';

const PHONE_TOKEN = String.raw`^\*[A-Za-z0-9_-]{11}[0-9]{4}$`;

/**
 * Erkin matndagi (izoh, sabab) O‘zbekiston raqami: `+998 90 123 45 67`, `90-123-45-67`, `901 234 567`, `901234567`; kodsiz
 * yozilgani — faqat mavjud operator va shahar kodlari bilan boshlansa, atrofida boshqa raqam bo‘lmasa. Sana va ko‘p summalar
 * tushmaydi; `9`, `7`, `6` … bilan boshlangan 9 xonali son (masalan, posilka raqami) telefondan farqlanmaydi.
 */
const SEP = String.raw`[\s().–—-]`;
const PHONE_IN_TEXT =
  String.raw`(?<![0-9])(?:\+?998${SEP}{0,3}[0-9]{2}|20|33|5[05]|6[1-9]|7[0-9]|8[78]|9[0-9])` +
  String.raw`(?:${SEP}{0,3}[0-9]{3}${SEP}{0,3}[0-9]{2}${SEP}{0,3}[0-9]{2}` +
  String.raw`|[0-9]${SEP}{1,3}[0-9]{3}${SEP}{1,3}[0-9]{3}` +
  String.raw`|[0-9]${SEP}{1,3}[0-9]{2}${SEP}{1,3}[0-9]{2}${SEP}{1,3}[0-9]{2})(?![0-9])`;

/**
 * BE-127 (TZ T8 «Shaxsiy ma’lumot», EQ-35): muddati o‘tgan lidlarni niqoblash. Migratsiya hech bir yozuvni o‘zgartirmaydi.
 * - `lead.pii_masked_at` — niqoblangan payt. CHECK: niqoblangan lidda to‘liq telefon, ism va manzil turolmaydi (keyin
 *   qaytib yozilmaydi ham); manzil majburiyligi faqat niqoblanganda olinadi, viloyat va tuman statistika uchun qoladi.
 * - `pii_retention_setting` — sozlama, faqat qo‘shiladi (kim, qachon, asos); amaldagisi — oxirgi qator. Jadval BO‘SH
 *   yaratiladi: qator yo‘q — jarayon o‘chiq (sukut).
 * - `pii_mask_run` — har ishga tushishda nechta yozuv o‘zgardi (niqoblash bilan bitta tranzaksiyada).
 * - `pii_scrub_text` — matndagi telefon raqami `***`; `pii_scrub_evidence` — dalildagi manzil NULL, matnlari tozalangan.
 * - `fraud_action` faqat qo‘shiladi qoidasi qoladi; yagona istisno — telefonni niqobga, sabab va dalilni aynan shu ikki
 *   funksiya natijasiga almashtirish (boshqa har qanday o‘zgarish — avvalgidek xato).
 */
export class Be127PiiMask1800000127000 implements MigrationInterface {
  name = 'Be127PiiMask1800000127000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "lead"."lead"
        ADD COLUMN "pii_masked_at" TIMESTAMPTZ,
        DROP CONSTRAINT "chk_lead_lead_address_required"
    `);
    await q.query(`
      ALTER TABLE "lead"."lead"
        ADD CONSTRAINT "chk_lead_lead_address_required" CHECK (
          "source" = 'API'
          OR ("region_soato" IS NOT NULL AND "district_soato" IS NOT NULL AND "where_deliver" IS NOT NULL
              AND ("address_line" IS NOT NULL OR "pii_masked_at" IS NOT NULL))
        ),
        ADD CONSTRAINT "chk_lead_lead_pii_masked" CHECK (
          "pii_masked_at" IS NULL
          OR ("address_line" IS NULL AND "name" = '***' AND "phone_e164" ~ '${PHONE_TOKEN}')
        )
    `);
    // jarayon o‘chiq ekan — bo‘sh indeks
    await q.query(`
      CREATE INDEX "idx_lead_lead_pii_masked" ON "lead"."lead" ("pii_masked_at")
        WHERE "pii_masked_at" IS NOT NULL
    `);
    // dublikatdagi nizo asosiy lidni ham ushlab turadi
    await q.query(`
      CREATE INDEX "idx_lead_lead_merged_into" ON "lead"."lead" ("merged_into_id")
        WHERE "merged_into_id" IS NOT NULL
    `);
    // lid hodisalari nusxasi (`lead.confirmed` va SMS) lid bo‘yicha topiladi
    await q.query(`
      CREATE INDEX "idx_lead_outbox_event_aggregate" ON "lead"."outbox_event" ("aggregate_id")
    `);
    await q.query(`
      CREATE TABLE "lead"."pii_retention_setting" (
        "id" BIGSERIAL PRIMARY KEY,
        "enabled" BOOLEAN NOT NULL DEFAULT FALSE,
        "lead_days" INT CHECK ("lead_days" BETWEEN 90 AND 3650),
        "order_days" INT CHECK ("order_days" BETWEEN 90 AND 3650),
        "comment" VARCHAR(500) NOT NULL CHECK (char_length(btrim("comment")) >= 3),
        "changed_by" BIGINT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_lead_pii_retention_setting_enabled"
          CHECK (NOT "enabled" OR "lead_days" IS NOT NULL OR "order_days" IS NOT NULL)
      )
    `);
    await q.query(`
      CREATE TABLE "lead"."pii_mask_run" (
        "id" UUID PRIMARY KEY,
        "lead_days" INT,
        "order_days" INT,
        "leads" INT NOT NULL DEFAULT 0,
        "copies" INT NOT NULL DEFAULT 0,
        "started_at" TIMESTAMPTZ NOT NULL,
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await q.query(`
      CREATE FUNCTION "lead"."pii_scrub_text"(value TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
        SELECT regexp_replace(value, '${PHONE_IN_TEXT}', '***', 'g')
      $$
    `);
    await q.query(`
      CREATE FUNCTION "lead"."pii_scrub_evidence"(value JSONB) RETURNS JSONB LANGUAGE sql IMMUTABLE AS $$
        SELECT CASE WHEN jsonb_typeof(value) = 'object' THEN COALESCE((
          SELECT jsonb_object_agg(e.key, CASE
                   WHEN jsonb_typeof(e.value) <> 'string' THEN e.value
                   WHEN e.key = 'address' THEN 'null'::jsonb
                   WHEN e.key IN ('text', 'comment', 'note') THEN to_jsonb("lead"."pii_scrub_text"(e.value #>> '{}'))
                   ELSE e.value END)
            FROM jsonb_each(value) e), '{}'::jsonb) ELSE value END
      $$
    `);
    await q.query(`
      CREATE OR REPLACE FUNCTION "lead"."fraud_action_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        -- BE-127: saqlash muddati o‘tgan telefon va manzilni niqoblash — yagona ruxsat etilgan o‘zgarish
        IF TG_OP = 'UPDATE'
          AND to_jsonb(NEW) - 'target_id' - 'reason' - 'evidence' = to_jsonb(OLD) - 'target_id' - 'reason' - 'evidence'
          AND (NEW.target_id = OLD.target_id
               OR (OLD.target_type = 'PHONE' AND OLD.target_id LIKE '+%' AND NEW.target_id ~ '${PHONE_TOKEN}'
                   AND right(NEW.target_id, 4) = right(OLD.target_id, 4)))
          AND (NEW.reason = OLD.reason OR NEW.reason = "lead"."pii_scrub_text"(OLD.reason))
          AND (NEW.evidence = OLD.evidence OR NEW.evidence = "lead"."pii_scrub_evidence"(OLD.evidence))
        THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'fraud_action faqat qo‘shiladi: o‘zgartirish va o‘chirish taqiqlangan';
      END $$
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    // Niqoblangan ma’lumot tiklanmaydi: eski sxema (manzil majburiy) unga sig‘maydi
    const [{ count }] = (await q.query(
      `SELECT count(*)::int AS count FROM "lead"."lead" WHERE "pii_masked_at" IS NOT NULL`,
    )) as Array<{ count: number }>;
    if (count > 0)
      throw new Error(
        `Be127PiiMask1800000127000: ${count} ta niqoblangan lid bor — migratsiya qaytarilmaydi`,
      );
    await q.query(`
      CREATE OR REPLACE FUNCTION "lead"."fraud_action_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'fraud_action faqat qo‘shiladi: o‘zgartirish va o‘chirish taqiqlangan';
      END $$
    `);
    await q.query(`DROP FUNCTION "lead"."pii_scrub_evidence"(JSONB)`);
    await q.query(`DROP FUNCTION "lead"."pii_scrub_text"(TEXT)`);
    await q.query(`DROP TABLE "lead"."pii_mask_run"`);
    await q.query(`DROP TABLE "lead"."pii_retention_setting"`);
    await q.query(`DROP INDEX "lead"."idx_lead_outbox_event_aggregate"`);
    await q.query(`DROP INDEX "lead"."idx_lead_lead_merged_into"`);
    await q.query(`DROP INDEX "lead"."idx_lead_lead_pii_masked"`);
    await q.query(`
      ALTER TABLE "lead"."lead"
        DROP CONSTRAINT "chk_lead_lead_pii_masked",
        DROP CONSTRAINT "chk_lead_lead_address_required",
        DROP COLUMN "pii_masked_at"
    `);
    await q.query(`
      ALTER TABLE "lead"."lead"
        ADD CONSTRAINT "chk_lead_lead_address_required" CHECK (
          "source" = 'API'
          OR ("region_soato" IS NOT NULL AND "district_soato" IS NOT NULL AND "address_line" IS NOT NULL
              AND "where_deliver" IS NOT NULL)
        )
    `);
  }
}
