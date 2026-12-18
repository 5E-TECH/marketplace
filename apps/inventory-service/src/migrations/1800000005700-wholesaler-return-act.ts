import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-57 (OMB-6): brak va qaytarib olinadigan partiyani optovikka OT-akt bilan topshirish.
 *
 * - `lot_return_request` — admin qarori: olib ketish kuni (`pickup_date`, kim va qachon), rad etish (sabab, kim va
 *   qachon) va topshirilgan payt (`done_at`). Yangi CHECK yo‘q (R18): mavjud testlar holatni qo‘lda yozadi, qoidani
 *   servis tekshiradi.
 * - `wholesaler_return_act` — akt (`OT-000001` = `id`): `AWAITING_SIGNATURE` → `HANDED` | `CANCELLED`. Topshirilganda vakil
 *   F.I.Sh. majburiy; imzoli skan faqat topshirilgan aktda (kalit yagona).
 * - `wholesaler_return_act_line` — qator snapshot’i (nom, SKU, shtrix-kod, skan kodi, partiya, asos) va soni. Hisobning
 *   yagona manbai: band = `AWAITING_SIGNATURE` + `HANDED` aktlar qatorlari, qaytarilgan = faqat `HANDED`. Bekor qilingan
 *   akt qatorlari tarix uchun qoladi. Manba (`source`, `source_id`) bo‘yicha indeks — har o‘qishda qatorlar shu bilan
 *   yig‘iladi; `LOT_RETURN` qatorlari postavka qatori bo‘yicha ham (partiya qoldig‘i hisobi).
 */
export class WholesalerReturnAct1800000005700 implements MigrationInterface {
  name = 'WholesalerReturnAct1800000005700';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "inventory"."lot_return_request"
        ADD COLUMN "pickup_date" DATE,
        ADD COLUMN "scheduled_by" BIGINT,
        ADD COLUMN "scheduled_at" TIMESTAMPTZ,
        ADD COLUMN "reject_reason" VARCHAR(500),
        ADD COLUMN "rejected_by" BIGINT,
        ADD COLUMN "rejected_at" TIMESTAMPTZ,
        ADD COLUMN "done_at" TIMESTAMPTZ
    `);
    await q.query(`
      CREATE TABLE "inventory"."wholesaler_return_act" (
        "id" BIGSERIAL PRIMARY KEY,
        "wholesaler_id" BIGINT NOT NULL,
        "status" VARCHAR(20) NOT NULL DEFAULT 'AWAITING_SIGNATURE',
        "created_by" BIGINT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "handed_by" BIGINT,
        "handed_at" TIMESTAMPTZ,
        "representative" VARCHAR(120),
        "proxy_no" VARCHAR(60),
        "objection" VARCHAR(1000),
        "cancelled_by" BIGINT,
        "cancelled_at" TIMESTAMPTZ,
        "cancel_reason" VARCHAR(500),
        "signed_object_key" VARCHAR(255),
        "signed_file_name" VARCHAR(255),
        "signed_content_type" VARCHAR(64),
        "signed_size" INT,
        "signed_by" BIGINT,
        "signed_at" TIMESTAMPTZ,
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "uq_inventory_wholesaler_return_act_signed_key" UNIQUE ("signed_object_key"),
        CONSTRAINT "chk_inventory_wholesaler_return_act_status"
          CHECK ("status" IN ('AWAITING_SIGNATURE','HANDED','CANCELLED')),
        CONSTRAINT "chk_inventory_wholesaler_return_act_handed"
          CHECK ("status" <> 'HANDED' OR ("handed_at" IS NOT NULL AND "handed_by" IS NOT NULL
            AND "representative" IS NOT NULL AND btrim("representative") <> '')),
        CONSTRAINT "chk_inventory_wholesaler_return_act_cancelled"
          CHECK ("status" <> 'CANCELLED' OR "cancelled_at" IS NOT NULL),
        CONSTRAINT "chk_inventory_wholesaler_return_act_signed"
          CHECK ("signed_object_key" IS NULL OR "status" = 'HANDED')
      )
    `);
    await q.query(`
      CREATE INDEX "idx_inventory_wholesaler_return_act_wholesaler"
        ON "inventory"."wholesaler_return_act" ("wholesaler_id", "id")
    `);
    await q.query(`
      CREATE INDEX "idx_inventory_wholesaler_return_act_status"
        ON "inventory"."wholesaler_return_act" ("status", "id")
    `);
    await q.query(`
      CREATE TABLE "inventory"."wholesaler_return_act_line" (
        "id" BIGSERIAL PRIMARY KEY,
        "act_id" BIGINT NOT NULL REFERENCES "inventory"."wholesaler_return_act"("id"),
        "source" VARCHAR(16) NOT NULL,
        "source_id" BIGINT NOT NULL,
        "variant_id" BIGINT NOT NULL,
        "product_name" VARCHAR(255) NOT NULL,
        "sku" VARCHAR(100) NOT NULL,
        "barcode" VARCHAR(100),
        "scan_code" VARCHAR(100) NOT NULL,
        "lot" VARCHAR(100),
        "basis" VARCHAR(32) NOT NULL,
        "basis_at" TIMESTAMPTZ,
        "order_ref" BIGINT,
        "note" VARCHAR(1000),
        "shipment_item_id" BIGINT,
        "stock_lot_id" BIGINT,
        "quantity" INT NOT NULL,
        CONSTRAINT "uq_inventory_wholesaler_return_act_line" UNIQUE ("act_id", "source", "source_id"),
        CONSTRAINT "chk_inventory_wholesaler_return_act_line_source"
          CHECK ("source" IN ('INBOUND','RETURN','LOT_RETURN')),
        CONSTRAINT "chk_inventory_wholesaler_return_act_line_qty" CHECK ("quantity" > 0),
        CONSTRAINT "chk_inventory_wholesaler_return_act_line_scan" CHECK (btrim("scan_code") <> '')
      )
    `);
    await q.query(`
      CREATE INDEX "idx_inventory_wholesaler_return_act_line_source"
        ON "inventory"."wholesaler_return_act_line" ("source", "source_id")
    `);
    await q.query(`
      CREATE INDEX "idx_inventory_wholesaler_return_act_line_item"
        ON "inventory"."wholesaler_return_act_line" ("shipment_item_id")
        WHERE "source" = 'LOT_RETURN'
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      'DROP TABLE IF EXISTS "inventory"."wholesaler_return_act_line"',
    );
    await q.query('DROP TABLE IF EXISTS "inventory"."wholesaler_return_act"');
    await q.query(`
      ALTER TABLE "inventory"."lot_return_request"
        DROP COLUMN IF EXISTS "done_at",
        DROP COLUMN IF EXISTS "rejected_at",
        DROP COLUMN IF EXISTS "rejected_by",
        DROP COLUMN IF EXISTS "reject_reason",
        DROP COLUMN IF EXISTS "scheduled_at",
        DROP COLUMN IF EXISTS "scheduled_by",
        DROP COLUMN IF EXISTS "pickup_date"
    `);
  }
}
