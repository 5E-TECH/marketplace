import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-53 (LID-5; EQ-17 [taklif]): bir qurilmadan ko‘p ariza — tekshiruvga.
 * - `lead.device_id` — mijoz qurilmasi identifikatori (sahifa yoki sayt yuboradi, ixtiyoriy) va qisman indeks
 *   (qurilma + vaqt; IP qoidasidagi `idx_lead_lead_ip_created` bilan bir xil vazifa, faqat qurilmasi bor qatorlar).
 * - `review_reason` cheklovi: `DEVICE_RATE` qo‘shiladi.
 * - Firibgarlik sozlamasi (BE-65) — `spam_device_max_leads` = 5, `spam_device_window_minutes` = 10: boshlang‘ich
 *   qiymat IP qoidasi bilan bir xil [taklif]; superadmin `PUT /admin/settings/fraud/{key}` bilan o‘zgartiradi.
 *
 * `down`: `DEVICE_RATE` belgili lidlar `IP_RATE` ga o‘tadi (eski kod faqat shuni biladi — ariza tekshiruvdan chiqib
 * navbatga tushib ketmasin), ustun, indeks va sozlama qatorlari o‘chadi.
 */
export class LeadDeviceId1800000010653 implements MigrationInterface {
  name = 'LeadDeviceId1800000010653';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "lead"."lead" ADD COLUMN "device_id" VARCHAR(64)`,
    );
    await q.query(
      `CREATE INDEX "idx_lead_lead_device_created" ON "lead"."lead" ("device_id", "created_at")
         WHERE "device_id" IS NOT NULL`,
    );
    await q.query(`
      ALTER TABLE "lead"."lead"
        DROP CONSTRAINT "chk_lead_lead_review_reason",
        ADD CONSTRAINT "chk_lead_lead_review_reason"
          CHECK ("review_reason" IS NULL OR "review_reason" IN ('IP_RATE', 'DEVICE_RATE'))
    `);
    // `fraud_setting` — BE-65 (1800000010650). O‘z migratsiya ro‘yxati bilan ishlaydigan eski integratsiya testlarida
    // (lead, lead-stats) jadval yo‘q — u yerda qator yozilmaydi, kod sukuti ishlaydi.
    await q.query(`
      DO $$
      BEGIN
        IF to_regclass('lead.fraud_setting') IS NOT NULL THEN
          INSERT INTO "lead"."fraud_setting" ("key", "value", "effective_from", "comment")
          SELECT d.k, d.v, now(), 'Boshlang‘ich qiymat — IP qoidasi bilan bir xil [taklif] (BE-53 migratsiyasi)'
            FROM (VALUES ('spam_device_max_leads', 5), ('spam_device_window_minutes', 10)) AS d(k, v)
           WHERE NOT EXISTS (SELECT 1 FROM "lead"."fraud_setting" s WHERE s."key" = d.k);
        END IF;
      END $$
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      DO $$
      BEGIN
        IF to_regclass('lead.fraud_setting') IS NOT NULL THEN
          DELETE FROM "lead"."fraud_setting" WHERE "key" IN ('spam_device_max_leads', 'spam_device_window_minutes');
        END IF;
      END $$
    `);
    await q.query(
      `UPDATE "lead"."lead" SET "review_reason" = 'IP_RATE' WHERE "review_reason" = 'DEVICE_RATE'`,
    );
    await q.query(`
      ALTER TABLE "lead"."lead"
        DROP CONSTRAINT "chk_lead_lead_review_reason",
        ADD CONSTRAINT "chk_lead_lead_review_reason"
          CHECK ("review_reason" IS NULL OR "review_reason" IN ('IP_RATE'))
    `);
    await q.query(`DROP INDEX IF EXISTS "lead"."idx_lead_lead_device_created"`);
    await q.query(
      `ALTER TABLE "lead"."lead" DROP COLUMN IF EXISTS "device_id"`,
    );
  }
}
