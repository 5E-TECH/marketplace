import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-59 (TZ 6.6 OMB-2): yacheyka ma’lumotnomasi (`warehouse_cell`), SKU ning asosiydan boshqa yacheykalardagi donasi
 * (`stock_cell`), partiya yacheykasi (`stock_lot.cell_id`) va ombor sozlamalari (`warehouse_setting`, SKU yorlig‘i
 * o‘lchami). Mavjud yacheykalar (BE-17 qabulida yozilgan `stock.cell` va postavka qatorlari) ma’lumotnomaga ko‘chiriladi;
 * partiyaga o‘z qabul qatorining yacheykasi yoziladi.
 */
export class WarehouseCells1800000010700 implements MigrationInterface {
  name = 'WarehouseCells1800000010700';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "inventory"."warehouse_cell" (
        "id" BIGSERIAL PRIMARY KEY,
        "warehouse_id" BIGINT NOT NULL REFERENCES "inventory"."warehouse"("id"),
        "code" VARCHAR(32) NOT NULL,
        "zone" VARCHAR(32),
        "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
        "created_by" BIGINT,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await q.query(
      `CREATE UNIQUE INDEX "uq_inventory_warehouse_cell_code" ON "inventory"."warehouse_cell" ("warehouse_id", upper("code"))`,
    );
    await q.query(`
      CREATE TABLE "inventory"."stock_cell" (
        "stock_id" BIGINT NOT NULL REFERENCES "inventory"."stock"("id"),
        "cell_id" BIGINT NOT NULL REFERENCES "inventory"."warehouse_cell"("id"),
        "quantity" INT NOT NULL CHECK ("quantity" >= 0),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY ("stock_id", "cell_id")
      )
    `);
    await q.query(
      `CREATE INDEX "idx_inventory_stock_cell_cell" ON "inventory"."stock_cell" ("cell_id") WHERE "quantity" > 0`,
    );
    await q.query(
      `ALTER TABLE "inventory"."stock_lot" ADD COLUMN "cell_id" BIGINT REFERENCES "inventory"."warehouse_cell"("id")`,
    );
    await q.query(
      `CREATE INDEX "idx_inventory_lot_cell" ON "inventory"."stock_lot" ("cell_id") WHERE "quantity" > 0`,
    );
    await q.query(`
      CREATE TABLE "inventory"."warehouse_setting" (
        "key" VARCHAR(64) PRIMARY KEY,
        "value" JSONB NOT NULL,
        "updated_by" BIGINT,
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    // mavjud yacheykalar: SKU asosiy yacheykasi va postavka qatorlari (HQ ombor; katta-kichik harf — bitta yacheyka)
    await q.query(`
      INSERT INTO "inventory"."warehouse_cell" ("warehouse_id", "code", "zone")
      SELECT DISTINCT ON (c.warehouse_id, upper(c.code)) c.warehouse_id, upper(c.code),
             NULLIF(split_part(upper(c.code), '-', 1), '')
        FROM (
          SELECT s.warehouse_id, btrim(s.cell) AS code FROM "inventory"."stock" s
           WHERE s.cell IS NOT NULL AND btrim(s.cell) <> ''
          UNION ALL
          SELECT w.id, btrim(i.cell) FROM "inventory"."inbound_shipment_item" i
            CROSS JOIN "inventory"."warehouse" w
           WHERE w.owner_type = 'HQ' AND w.is_deleted = FALSE
             AND i.cell IS NOT NULL AND btrim(i.cell) <> ''
        ) c
       ORDER BY c.warehouse_id, upper(c.code)
    `);
    await q.query(`
      UPDATE "inventory"."stock_lot" l SET "cell_id" = c.id
        FROM "inventory"."inbound_shipment_item" i, "inventory"."warehouse_cell" c
       WHERE i.id = l.shipment_item_id AND c.warehouse_id = l.warehouse_id
         AND upper(c.code) = upper(btrim(i.cell))
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE IF EXISTS "inventory"."warehouse_setting"');
    await q.query(
      'ALTER TABLE "inventory"."stock_lot" DROP COLUMN IF EXISTS "cell_id"',
    );
    await q.query('DROP TABLE IF EXISTS "inventory"."stock_cell"');
    await q.query('DROP TABLE IF EXISTS "inventory"."warehouse_cell"');
  }
}
