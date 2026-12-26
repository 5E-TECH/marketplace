import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-82 (TZ 5-bo‘lim 16-qoida, OPR-1; ega qarori 2026-12-22 — EQ-13 QISMAN):
 * - `stream.distribution_mode` — sahifa lidini kim qo‘ng‘iroq qiladi: ALL (sukut — mavjud xatti-harakat), SELECTED,
 *   OWN [taklif]. Mavjud sahifalar ALL bo‘lib qoladi.
 * - `stream_operator` — SELECTED sahifaning tanlangan operatorlari (sahifa o‘chsa — qatorlar ham).
 * - `seller_operator` — sotuvchining o‘z operatori (OWN, EQ-23): bitta operator — bitta sotuvchi. BE-80 (YaTT operator)
 *   gacha superadmin biriktiradi.
 * - `lead_distribution_setting` — SELECTED → umumiy navbat muddati (10 daqiqa [taklif]) va OWN rejimi bayrog‘i
 *   (0 — o‘chiq, EQ-23 javobigacha).
 */
export class StreamDistribution1800000010915 implements MigrationInterface {
  name = 'StreamDistribution1800000010915';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "lead"."stream" ADD COLUMN "distribution_mode" VARCHAR(10) NOT NULL DEFAULT 'ALL'
         CONSTRAINT "chk_lead_stream_distribution_mode" CHECK ("distribution_mode" IN ('ALL', 'SELECTED', 'OWN'))`,
    );
    await q.query(`
      CREATE TABLE "lead"."stream_operator" (
        "stream_id" BIGINT NOT NULL REFERENCES "lead"."stream" ("id") ON DELETE CASCADE,
        "operator_id" BIGINT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY ("stream_id", "operator_id")
      )
    `);
    await q.query(
      `CREATE INDEX "idx_lead_stream_operator_operator" ON "lead"."stream_operator" ("operator_id")`,
    );
    await q.query(`
      CREATE TABLE "lead"."seller_operator" (
        "operator_id" BIGINT PRIMARY KEY,
        "affiliate_id" BIGINT NOT NULL,
        "created_by" BIGINT,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await q.query(
      `CREATE INDEX "idx_lead_seller_operator_affiliate" ON "lead"."seller_operator" ("affiliate_id")`,
    );
    await q.query(`
      CREATE TABLE "lead"."lead_distribution_setting" (
        "key" VARCHAR(48) PRIMARY KEY,
        "value" INT NOT NULL,
        "updated_by" BIGINT,
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await q.query(`
      INSERT INTO "lead"."lead_distribution_setting" ("key", "value")
      VALUES ('selected_fallback_minutes', 10), ('own_mode_enabled', 0)
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "lead"."lead_distribution_setting"`);
    await q.query(`DROP TABLE "lead"."seller_operator"`);
    await q.query(`DROP TABLE "lead"."stream_operator"`);
    await q.query(
      `ALTER TABLE "lead"."stream" DROP COLUMN "distribution_mode"`,
    );
  }
}
