import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-48 (TZ 5-bo‘lim «Raqamlar admin panelda o‘zgartiriladi», 1–8-qoidalar; ADM-2): lid qoidalari va qo‘ng‘iroq vaqti
 * sozlamalari. Har o‘zgarish — yangi qator (kalit, qiymat, kuchga kirish vaqti, kim, izoh); eski qator o‘zgarmaydi,
 * shuning uchun o‘tgan bron va urinishlar o‘sha paytdagi qiymat bilan qoladi. Hali kuchga kirmagan qator bekor qilinsa
 * o‘chirilmaydi — `cancelled_*` bilan belgilanadi (kim, qachon, nega).
 * Boshlang‘ich qiymatlar — TZ dagi (kod sukuti, `QUEUE_RULES`/`LEAD_RULES`), migratsiya vaqtidan.
 */
export class LeadRuleSetting1800000004800 implements MigrationInterface {
  name = 'LeadRuleSetting1800000004800';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "lead"."lead_rule_setting" (
        "id" BIGSERIAL PRIMARY KEY,
        "key" VARCHAR(48) NOT NULL,
        "value" INT NOT NULL,
        "effective_from" TIMESTAMPTZ NOT NULL,
        "changed_by" BIGINT,
        "comment" TEXT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "cancelled_at" TIMESTAMPTZ,
        "cancelled_by" BIGINT,
        "cancel_comment" TEXT,
        CONSTRAINT "chk_lead_rule_setting_comment" CHECK (btrim("comment") <> ''),
        CONSTRAINT "chk_lead_rule_setting_cancel" CHECK (
          ("cancelled_at" IS NULL AND "cancelled_by" IS NULL AND "cancel_comment" IS NULL)
          OR ("cancelled_at" IS NOT NULL AND "cancelled_by" IS NOT NULL AND btrim("cancel_comment") <> '')
        )
      )
    `);
    // bir kalitga bir vaqtga bitta amaldagi qiymat; bekor qilinganlar qatorda qoladi
    await q.query(
      `CREATE UNIQUE INDEX "uq_lead_rule_setting_active" ON "lead"."lead_rule_setting" ("key", "effective_from")
         WHERE "cancelled_at" IS NULL`,
    );
    await q.query(`
      INSERT INTO "lead"."lead_rule_setting" ("key", "value", "effective_from", "comment")
      SELECT k, v, now(), 'Boshlang‘ich qiymat — TZ 5-bo‘lim (BE-48 migratsiyasi)'
        FROM (VALUES
          ('retry_1_minutes', 15),
          ('retry_2_hours', 1),
          ('retry_3_hours', 3),
          ('retry_next_day_at', 600),
          ('max_attempts', 6),
          ('contact_window_days', 3),
          ('call_window_start', 540),
          ('call_window_end', 1260),
          ('callback_grace_minutes', 15),
          ('booking_minutes', 10),
          ('max_new_bookings', 5),
          ('reminder_minutes', 5)
        ) AS d(k, v)
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "lead"."lead_rule_setting"`);
  }
}
