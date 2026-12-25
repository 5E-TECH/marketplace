import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-97 (TZ 6.6 OMB-7): inventarizatsiya vazifasi va qatorlari.
 * - `stock_count` — vazifa (to‘liq yoki tanlab); omborda bir vaqtda bitta ochiq vazifa (qisman UNIQUE indeks).
 *   `created_by` null — avtomatik (cron). `notified_at` — farq xabari yozilgan vaqt (vazifaga bir marta).
 * - `stock_count_line` — SKU qatori: yacheyka, qoldiq snapshoti va snapshot paytidagi oxirgi harakat ID si; sanalgan,
 *   kiritish paytidagi kutilgan qoldiq va yopishda yozilgan `ADJUST` miqdori.
 */
export class StockCount1800000009900 implements MigrationInterface {
  name = 'StockCount1800000009900';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "inventory"."stock_count" (
        "id" BIGSERIAL PRIMARY KEY,
        "warehouse_id" BIGINT NOT NULL REFERENCES "inventory"."warehouse"("id"),
        "kind" VARCHAR(10) NOT NULL,
        "status" VARCHAR(10) NOT NULL DEFAULT 'OPEN',
        "created_by" BIGINT,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "closed_by" BIGINT,
        "closed_at" TIMESTAMPTZ,
        "close_reason" TEXT,
        "notified_at" TIMESTAMPTZ,
        CONSTRAINT "chk_inventory_stock_count_kind" CHECK ("kind" IN ('FULL', 'SAMPLE')),
        CONSTRAINT "chk_inventory_stock_count_status" CHECK ("status" IN ('OPEN', 'CLOSED', 'CANCELLED'))
      )
    `);
    await q.query(`
      CREATE UNIQUE INDEX "uq_inventory_stock_count_open"
        ON "inventory"."stock_count" ("warehouse_id") WHERE "status" = 'OPEN'
    `);
    await q.query(`
      CREATE TABLE "inventory"."stock_count_line" (
        "id" BIGSERIAL PRIMARY KEY,
        "count_id" BIGINT NOT NULL REFERENCES "inventory"."stock_count"("id"),
        "stock_id" BIGINT NOT NULL REFERENCES "inventory"."stock"("id"),
        "variant_id" BIGINT NOT NULL,
        "cell" VARCHAR(32),
        "snapshot_on_hand" INT NOT NULL,
        "snapshot_movement_id" BIGINT NOT NULL DEFAULT 0,
        "counted" INT,
        "expected" INT,
        "counted_at" TIMESTAMPTZ,
        "counted_by" BIGINT,
        "adjusted" INT,
        "adjusted_at" TIMESTAMPTZ,
        CONSTRAINT "uq_inventory_stock_count_line" UNIQUE ("count_id", "variant_id"),
        CONSTRAINT "chk_inventory_stock_count_line_counted" CHECK ("counted" IS NULL OR "counted" >= 0)
      )
    `);
    await q.query(`
      CREATE INDEX "idx_inventory_stock_count_line_stock"
        ON "inventory"."stock_count_line" ("stock_id", "counted_at")
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE IF EXISTS "inventory"."stock_count_line"');
    await q.query('DROP TABLE IF EXISTS "inventory"."stock_count"');
  }
}
