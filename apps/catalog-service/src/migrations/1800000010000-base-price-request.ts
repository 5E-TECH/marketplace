import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-100 (TZ 6.9 OPT-6, 6.13 NRX-6): optovik sotuvdagi mahsulotining bazaviy narxini (B) o‘zgartirishni so‘raydi —
 * `catalog.product.base_price` faqat admin tasdig‘ida, yangi narx qarori (`price_decision`) bilan bitta tranzaksiyada
 * yoziladi. Tasdiqlanguncha eski bazaviy narx amal qiladi; yaratilgan buyurtmalar o‘z nusxasini saqlaydi (NRX-10).
 *
 * - `PENDING` → `APPROVED` (`price_decision_id` — yangi qaror) | `REJECTED` (`decision_note` — sabab, majburiy).
 * - `current_base_price` — so‘rov paytidagi bazaviy narx: tasdiqda mahsulotniki boshqa bo‘lsa (admin keyin o‘zgartirgan)
 *   — 409, admin tuzatishi jimgina yo‘qolmaydi.
 * - Bir mahsulotga bitta ochiq (`PENDING`) so‘rov — qisman UNIQUE indeks (poygada ham) [taklif].
 * - CHECK lar NULL ga chidamli: har majburiy maydon `IS NOT NULL` bilan alohida yozilgan.
 */
export class BasePriceRequest1800000010000 implements MigrationInterface {
  name = 'BasePriceRequest1800000010000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "catalog"."base_price_request" (
        "id" BIGSERIAL PRIMARY KEY,
        "product_id" BIGINT NOT NULL REFERENCES "catalog"."product"("id") ON DELETE RESTRICT,
        "shop_id" BIGINT NOT NULL REFERENCES "catalog"."shop"("id") ON DELETE RESTRICT,
        "status" VARCHAR(10) NOT NULL,
        "current_base_price" BIGINT NOT NULL,
        "new_base_price" BIGINT NOT NULL,
        "reason" TEXT NOT NULL,
        "requested_by" BIGINT NOT NULL,
        "decided_by" BIGINT,
        "decided_at" TIMESTAMPTZ,
        "decision_note" TEXT,
        "price_decision_id" BIGINT REFERENCES "catalog"."price_decision"("id") ON DELETE RESTRICT,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "is_deleted" BOOLEAN NOT NULL DEFAULT FALSE,
        CONSTRAINT "chk_catalog_bpr_status" CHECK ("status" IN ('PENDING','APPROVED','REJECTED')),
        CONSTRAINT "chk_catalog_bpr_money" CHECK (
          "current_base_price" > 0 AND "new_base_price" > 0 AND "new_base_price" <> "current_base_price"
        ),
        CONSTRAINT "chk_catalog_bpr_reason" CHECK (btrim("reason") <> ''),
        CONSTRAINT "chk_catalog_bpr_decided" CHECK (
          ("status" = 'PENDING') = ("decided_at" IS NULL)
          AND ("decided_at" IS NULL) = ("decided_by" IS NULL)
        ),
        CONSTRAINT "chk_catalog_bpr_rejected_note" CHECK (
          "status" <> 'REJECTED' OR ("decision_note" IS NOT NULL AND btrim("decision_note") <> '')
        ),
        CONSTRAINT "chk_catalog_bpr_approved_decision"
          CHECK (("status" = 'APPROVED') = ("price_decision_id" IS NOT NULL))
      )
    `);
    await q.query(`
      CREATE UNIQUE INDEX "uq_catalog_base_price_request_open"
        ON "catalog"."base_price_request" ("product_id")
        WHERE "status" = 'PENDING'
    `);
    await q.query(`
      CREATE INDEX "idx_catalog_base_price_request_product"
        ON "catalog"."base_price_request" ("product_id", "id" DESC)
    `);
    await q.query(`
      CREATE INDEX "idx_catalog_base_price_request_status"
        ON "catalog"."base_price_request" ("status", "created_at")
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE IF EXISTS "catalog"."base_price_request"');
  }
}
