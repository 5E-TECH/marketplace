import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-96 (TZ 6.5 BUY-7): muammoli buyurtmalar — nazoratchiga kunlik ro‘yxat.
 * - `order_problem_signal` — «Manzil noto‘g‘ri» operator belgisi va «Mijoz qayta so‘ragan» (shu raqamdan yangi ariza,
 *   lead-service `lead.order.reasked`). Elchi manzil xatosi saqlanmaydi — posilkaning hozirgi holatidan o‘qiladi.
 * - `problem_order_resolution` — «Hal qilindi» tarixi: kim, qachon, izoh, o‘sha paytdagi holat va holat boshlangan vaqt
 *   («3 kundan ortiq» ni shu holat davomida qayta boshlash uchun).
 * - `problem_order_run` — kunlik jarayon belgisi: nazoratchiga xabar kuniga bir marta.
 * - Ochiq lid buyurtmalari uchun qisman indeks: ro‘yxat yopilgan buyurtmalarni ko‘rmaydi.
 */
export class ProblemOrders1800000009600 implements MigrationInterface {
  name = 'ProblemOrders1800000009600';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "checkout"."order_problem_signal" (
        "id" BIGSERIAL PRIMARY KEY,
        "order_id" BIGINT NOT NULL REFERENCES "checkout"."sales_order"("id"),
        "reason" VARCHAR(20) NOT NULL,
        "source" VARCHAR(10) NOT NULL,
        "lead_id" BIGINT,
        "actor_id" BIGINT,
        "actor_role" VARCHAR(20),
        "note" TEXT,
        "occurred_at" TIMESTAMPTZ NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_checkout_order_problem_signal_kind" CHECK (
          ("source" = 'LEAD' AND "reason" = 'CUSTOMER_REASKED' AND "lead_id" IS NOT NULL)
          OR ("source" = 'OPERATOR' AND "reason" = 'ADDRESS_INVALID' AND "actor_id" IS NOT NULL
              AND char_length(btrim("note")) >= 3)
        )
      )
    `);
    await q.query(`
      CREATE UNIQUE INDEX "uq_checkout_order_problem_signal_lead"
      ON "checkout"."order_problem_signal" ("order_id", "lead_id") WHERE "source" = 'LEAD'
    `);
    await q.query(`
      CREATE INDEX "idx_checkout_order_problem_signal_order"
      ON "checkout"."order_problem_signal" ("order_id", "reason", "occurred_at")
    `);

    await q.query(`
      CREATE TABLE "checkout"."problem_order_resolution" (
        "id" BIGSERIAL PRIMARY KEY,
        "order_id" BIGINT NOT NULL REFERENCES "checkout"."sales_order"("id"),
        "reason" VARCHAR(20) NOT NULL,
        "note" TEXT NOT NULL,
        "order_status" VARCHAR(20) NOT NULL,
        "status_since" TIMESTAMPTZ NOT NULL,
        "resolved_by" BIGINT NOT NULL,
        "resolved_role" VARCHAR(20),
        "resolved_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_checkout_problem_order_resolution_reason"
          CHECK ("reason" IN ('STALE_STATUS', 'ADDRESS_INVALID', 'CUSTOMER_REASKED')),
        CONSTRAINT "chk_checkout_problem_order_resolution_note"
          CHECK (char_length(btrim("note")) >= 3)
      )
    `);
    await q.query(`
      CREATE INDEX "idx_checkout_problem_order_resolution_order"
      ON "checkout"."problem_order_resolution" ("order_id", "reason", "resolved_at")
    `);

    await q.query(`
      CREATE TABLE "checkout"."problem_order_run" (
        "run_date" DATE PRIMARY KEY,
        "total" INTEGER NOT NULL,
        "counts" JSONB NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    await q.query(`
      CREATE INDEX IF NOT EXISTS "idx_checkout_sales_order_open_lead"
      ON "checkout"."sales_order" ("id")
      WHERE "source" IS NOT NULL AND "status" NOT IN ('SETTLED', 'CANCELLED', 'RETURNED_GRADED')
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DROP INDEX IF EXISTS "checkout"."idx_checkout_sales_order_open_lead"`,
    );
    await q.query(`DROP TABLE "checkout"."problem_order_run"`);
    await q.query(`DROP TABLE "checkout"."problem_order_resolution"`);
    await q.query(`DROP TABLE "checkout"."order_problem_signal"`);
  }
}
