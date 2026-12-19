import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-98 (TZ 6.6 OMB-8): 90 kundan beri sotilmagan partiya — optovikka haftalik xabar.
 * - `stale_lot_notice` — qaysi partiya qaysi haftaning xabariga kirgan: partiya bir haftada bir marta (UNIQUE), optovik
 *   shu haftada xabar olganmi — `(wholesaler_id, week_start)` indeksi. `on_hand`, `days_without_sale` — xabar paytidagi
 *   qiymat (tarix uchun).
 * - SKU ning oxirgi sotuvi (`COMMIT`) — qisman indeks: haftalik ish va ro‘yxat har partiya uchun `max(created_at)` ni
 *   indeksdan oladi (jurnalning hammasini o‘qimaydi).
 */
export class StaleLotNotice1800000009800 implements MigrationInterface {
  name = 'StaleLotNotice1800000009800';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "inventory"."stale_lot_notice" (
        "id" BIGSERIAL PRIMARY KEY,
        "week_start" DATE NOT NULL,
        "wholesaler_id" BIGINT NOT NULL,
        "shipment_item_id" BIGINT NOT NULL REFERENCES "inventory"."inbound_shipment_item"("id"),
        "on_hand" INT NOT NULL,
        "days_without_sale" INT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "uq_inventory_stale_lot_notice_week" UNIQUE ("shipment_item_id", "week_start"),
        CONSTRAINT "chk_inventory_stale_lot_notice_qty" CHECK ("on_hand" > 0)
      )
    `);
    await q.query(`
      CREATE INDEX "idx_inventory_stale_lot_notice_wholesaler"
        ON "inventory"."stale_lot_notice" ("wholesaler_id", "week_start")
    `);
    await q.query(`
      CREATE INDEX "idx_inventory_movement_variant_sale"
        ON "inventory"."stock_movement" ("variant_id", "created_at")
        WHERE "type" = 'COMMIT'
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DROP INDEX "inventory"."idx_inventory_movement_variant_sale"`,
    );
    await q.query('DROP TABLE IF EXISTS "inventory"."stale_lot_notice"');
  }
}
