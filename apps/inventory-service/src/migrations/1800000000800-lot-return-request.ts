import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 (FE-23 §9): partiyani qaytarib olish so‘rovi — optovik kabinetidan (`POST /wholesaler/stock/lots/{id}/return-request`).
 * Partiya — postavka qatori (`inbound_shipment_item`, muddatsizda ham); `stock_lot_id` — muddatli partiya. Hozir faqat
 * `REQUESTED` yoziladi, qolgan holatlar — ombor ishlovi (OMB-6, M2). Bitta partiyada bitta ochiq (`REQUESTED`,
 * `SCHEDULED`) so‘rov — qisman UNIQUE indeks (bir vaqtdagi ikki so‘rov ham o‘tmaydi); u partiyalar ro‘yxatidagi ochiq
 * so‘rov qo‘shilishiga ham ishlaydi. Admin ro‘yxati — optovik yoki holat bo‘yicha, yangisi tepada.
 */
export class LotReturnRequest1800000000800 implements MigrationInterface {
  name = 'LotReturnRequest1800000000800';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "inventory"."lot_return_request" (
        "id" BIGSERIAL PRIMARY KEY,
        "shipment_item_id" BIGINT NOT NULL REFERENCES "inventory"."inbound_shipment_item"("id"),
        "stock_lot_id" BIGINT REFERENCES "inventory"."stock_lot"("id"),
        "wholesaler_id" BIGINT NOT NULL,
        "variant_id" BIGINT NOT NULL,
        "quantity" INT NOT NULL,
        "comment" VARCHAR(500),
        "status" VARCHAR(16) NOT NULL DEFAULT 'REQUESTED',
        "requested_by" BIGINT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_inventory_lot_return_request_qty" CHECK ("quantity" > 0),
        CONSTRAINT "chk_inventory_lot_return_request_status"
          CHECK ("status" IN ('REQUESTED','SCHEDULED','DONE','CANCELLED','REJECTED')),
        CONSTRAINT "chk_inventory_lot_return_request_comment"
          CHECK ("comment" IS NULL OR btrim("comment") <> '')
      )
    `);
    await q.query(`
      CREATE UNIQUE INDEX "uq_inventory_lot_return_request_open"
        ON "inventory"."lot_return_request" ("shipment_item_id")
        WHERE "status" IN ('REQUESTED','SCHEDULED')
    `);
    await q.query(`
      CREATE INDEX "idx_inventory_lot_return_request_wholesaler"
        ON "inventory"."lot_return_request" ("wholesaler_id", "id")
    `);
    await q.query(`
      CREATE INDEX "idx_inventory_lot_return_request_status"
        ON "inventory"."lot_return_request" ("status", "id")
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE IF EXISTS "inventory"."lot_return_request"');
  }
}
