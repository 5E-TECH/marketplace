import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-65 (TZ 7-bo‘lim, 6.10 ADM-4; EQ-17 [taklif]):
 * - `fraud_setting` — firibgarlik qoidalari raqamlari (BE-48 `lead_rule_setting` naqshi): har o‘zgarish — yangi qator
 *   (kalit, qiymat, kuchga kirish vaqti, kim, izoh); bekor qilingan rejalashtirilgan qator o‘chmaydi (`cancelled_*`).
 *   Boshlang‘ich qiymatlar — kod sukuti (TZ 7, BE-12 va [taklif]), migratsiya vaqtidan.
 * - `fraud_check_run` — avtomatik tekshiruv oxirgi marta qachon ishlagani (`check_interval_hours` uchun).
 * - `fraud_hold_overdue` — muddati (`fee_hold_max_days`) o‘tgan har ushlash bir marta: eslatma yuborildi yoki
 *   avtomatik qo‘yib yuborildi. `hold_action_id` — `fraud_action` dagi HOLD_FEE qatori.
 */
export class FraudSetting1800000010650 implements MigrationInterface {
  name = 'FraudSetting1800000010650';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "lead"."fraud_setting" (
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
        CONSTRAINT "chk_lead_fraud_setting_comment" CHECK (btrim("comment") <> ''),
        CONSTRAINT "chk_lead_fraud_setting_cancel" CHECK (
          ("cancelled_at" IS NULL AND "cancelled_by" IS NULL AND "cancel_comment" IS NULL)
          OR ("cancelled_at" IS NOT NULL AND "cancelled_by" IS NOT NULL AND btrim("cancel_comment") <> '')
        )
      )
    `);
    // bir kalitga bir vaqtga bitta amaldagi qiymat; bekor qilinganlar qatorda qoladi
    await q.query(
      `CREATE UNIQUE INDEX "uq_lead_fraud_setting_active" ON "lead"."fraud_setting" ("key", "effective_from")
         WHERE "cancelled_at" IS NULL`,
    );
    await q.query(`
      INSERT INTO "lead"."fraud_setting" ("key", "value", "effective_from", "comment")
      SELECT k, v, now(), 'Boshlang‘ich qiymat — TZ 7-bo‘lim va [taklif] (BE-65 migratsiyasi)'
        FROM (VALUES
          ('quality_min_valid_percent', 60),
          ('quality_min_confirm_percent', 25),
          ('quality_min_leads', 50),
          ('quality_window_days', 7),
          ('check_interval_hours', 1),
          ('self_order_lookback_hours', 24),
          ('same_address_min_leads', 3),
          ('same_address_window_days', 7),
          ('same_device_min_leads', 3),
          ('same_device_window_hours', 24),
          ('fee_hold_max_days', 30),
          ('fee_hold_auto_release', 0),
          ('spam_ip_max_leads', 5),
          ('spam_ip_window_minutes', 10),
          ('blacklist_rejections', 2),
          ('fake_confirm_window_days', 30),
          ('fake_confirm_min_orders', 20),
          ('fake_confirm_ratio_percent', 150),
          ('fake_confirm_min_gap_points', 10)
        ) AS d(k, v)
    `);
    await q.query(`
      CREATE TABLE "lead"."fraud_check_run" (
        "job" VARCHAR(48) PRIMARY KEY,
        "last_run_at" TIMESTAMPTZ NOT NULL
      )
    `);
    await q.query(`
      CREATE TABLE "lead"."fraud_hold_overdue" (
        "hold_action_id" BIGINT PRIMARY KEY REFERENCES "lead"."fraud_action" ("id"),
        "lead_id" BIGINT NOT NULL,
        "affiliate_id" BIGINT,
        "incident_id" BIGINT,
        "held_at" TIMESTAMPTZ NOT NULL,
        "max_days" INT NOT NULL,
        "mode" VARCHAR(10) NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_lead_fraud_hold_overdue_mode" CHECK ("mode" IN ('REMIND','RELEASED'))
      )
    `);
    // ushlangan haqlarni topish: HOLD_FEE qatorlari (BE-35 da indeks yo‘q edi)
    await q.query(
      `CREATE INDEX "idx_lead_fraud_action_hold" ON "lead"."fraud_action" ("created_at")
         WHERE "action" = 'HOLD_FEE' AND "target_type" = 'LEAD'`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "lead"."idx_lead_fraud_action_hold"`);
    await q.query(`DROP TABLE IF EXISTS "lead"."fraud_hold_overdue"`);
    await q.query(`DROP TABLE IF EXISTS "lead"."fraud_check_run"`);
    await q.query(`DROP TABLE IF EXISTS "lead"."fraud_setting"`);
  }
}
