import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-101 (TZ 6.7 ELC-7): Elchi quvvat prognozi — kunlik yuborish tarixi.
 * - `elchi_forecast_dispatch` — kunga bitta qator (kalit — Toshkent kuni): yuborilgan prognoz nusxasi, kanal, holat,
 *   urinishlar, oxirgi xato, keyingi urinish vaqti va adminga xabar vaqti. Bir kunga ikki marta yuborilmaydi.
 */
export class ElchiForecast1800000010100 implements MigrationInterface {
  name = 'ElchiForecast1800000010100';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "checkout"."elchi_forecast_dispatch" (
        "forecast_date" DATE PRIMARY KEY,
        "channel" VARCHAR(20) NOT NULL,
        "status" VARCHAR(10) NOT NULL DEFAULT 'PENDING',
        "attempts" INTEGER NOT NULL DEFAULT 0,
        "next_day_total" INTEGER NOT NULL,
        "payload" JSONB NOT NULL,
        "last_error" TEXT,
        "last_attempt_at" TIMESTAMPTZ,
        "next_attempt_at" TIMESTAMPTZ,
        "sent_at" TIMESTAMPTZ,
        "reference" VARCHAR(200),
        "alerted_at" TIMESTAMPTZ,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_checkout_elchi_forecast_dispatch_status"
          CHECK ("status" IN ('PENDING', 'SENT', 'FAILED', 'SKIPPED')),
        CONSTRAINT "chk_checkout_elchi_forecast_dispatch_attempts"
          CHECK ("attempts" >= 0 AND "next_day_total" >= 0),
        CONSTRAINT "chk_checkout_elchi_forecast_dispatch_sent"
          CHECK ("status" <> 'SENT' OR "sent_at" IS NOT NULL)
      )
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "checkout"."elchi_forecast_dispatch"`);
  }
}
