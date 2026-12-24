import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-51 (TZ 5-bo‘lim 14-qoida; 2.5-5; OPR-7; 7-bo‘lim): operatorga sotuv bonusi va oylik hisobot.
 * - `operator_bonus_setting.sale_bonus` — superadmin sozlamasi, so‘m, sukut 0 (hisoblanmaydi) [taklif: TZ summa bermaydi].
 * - `operator_bonus` — `kind = SALE` qatori: bir lidga bitta (qisman unikal indeks), qator (`lead_item_id`) bo‘lmaydi.
 * - Bekor qilish sababi va kimligi: `cancel_reason` (RETURNED — qaytarish, FRAUD — firibgarlik qarori), `cancelled_by`,
 *   `cancel_incident_id`. Avval bekor qilinganlar (BE-45) — RETURNED. Sababsiz bekor qilingan qator (deploy paytida eski
 *   lead-service yozadi) — RETURNED deb o‘qiladi, shuning uchun CHECK sababni majburlamaydi.
 * - Oylik hisobot hamma operator bo‘yicha `earned_at` / `cancelled_at` oralig‘ida o‘qiydi — indekslar.
 * - REVOKE_BONUS qarorlari (`fraud_action`) yangi bonus yozishda tekshiriladi — qisman indeks.
 */
export class OperatorSaleBonus1800000010651 implements MigrationInterface {
  name = 'OperatorSaleBonus1800000010651';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "lead"."operator_bonus_setting"
        ADD COLUMN "sale_bonus" BIGINT NOT NULL DEFAULT 0 CHECK ("sale_bonus" >= 0)
    `);
    await q.query(`
      ALTER TABLE "lead"."operator_bonus"
        ALTER COLUMN "lead_item_id" DROP NOT NULL,
        ADD COLUMN "cancel_reason" VARCHAR(16),
        ADD COLUMN "cancelled_by" BIGINT,
        ADD COLUMN "cancel_incident_id" BIGINT
    `);
    await q.query(
      `UPDATE "lead"."operator_bonus" SET "cancel_reason" = 'RETURNED' WHERE "cancelled_at" IS NOT NULL`,
    );
    await q.query(`
      ALTER TABLE "lead"."operator_bonus"
        ADD CONSTRAINT "chk_lead_operator_bonus_kind" CHECK ("kind" IN ('SALE', 'UPSELL')),
        ADD CONSTRAINT "chk_lead_operator_bonus_item" CHECK ("kind" = 'SALE' OR "lead_item_id" IS NOT NULL),
        ADD CONSTRAINT "chk_lead_operator_bonus_cancel" CHECK (
          "cancel_reason" IS NULL OR ("cancelled_at" IS NOT NULL AND "cancel_reason" IN ('RETURNED', 'FRAUD')))
    `);
    await q.query(`
      CREATE UNIQUE INDEX "uq_lead_operator_bonus_sale" ON "lead"."operator_bonus" ("lead_id") WHERE "kind" = 'SALE'
    `);
    await q.query(`
      CREATE INDEX "idx_lead_operator_bonus_earned" ON "lead"."operator_bonus" ("earned_at")
    `);
    await q.query(`
      CREATE INDEX "idx_lead_operator_bonus_cancelled" ON "lead"."operator_bonus" ("cancelled_at")
        WHERE "cancelled_at" IS NOT NULL
    `);
    await q.query(`
      CREATE INDEX "idx_lead_fraud_action_revoke_bonus" ON "lead"."fraud_action" ("created_at")
        WHERE "action" = 'REVOKE_BONUS'
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX "lead"."idx_lead_fraud_action_revoke_bonus"`);
    await q.query(`DROP INDEX "lead"."idx_lead_operator_bonus_cancelled"`);
    await q.query(`DROP INDEX "lead"."idx_lead_operator_bonus_earned"`);
    await q.query(`DROP INDEX "lead"."uq_lead_operator_bonus_sale"`);
    // sotuv bonuslari eski sxemada yo‘q (qator majburiy) — o‘chiriladi
    await q.query(`DELETE FROM "lead"."operator_bonus" WHERE "kind" = 'SALE'`);
    await q.query(`
      ALTER TABLE "lead"."operator_bonus"
        DROP CONSTRAINT "chk_lead_operator_bonus_cancel",
        DROP CONSTRAINT "chk_lead_operator_bonus_item",
        DROP CONSTRAINT "chk_lead_operator_bonus_kind",
        DROP COLUMN "cancel_incident_id",
        DROP COLUMN "cancelled_by",
        DROP COLUMN "cancel_reason",
        ALTER COLUMN "lead_item_id" SET NOT NULL
    `);
    await q.query(
      `ALTER TABLE "lead"."operator_bonus_setting" DROP COLUMN "sale_bonus"`,
    );
  }
}
