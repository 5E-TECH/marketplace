import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 13-tur (FE-23 §10, FE-25 §8): optovik kabinetidan rekvizit (nom, rahbar, manzil) va bank hisobini
 * o‘zgartirish so‘rovi. Qiymat `catalog.shop` ga faqat admin tasdig‘ida yoziladi (bitta tranzaksiya); tasdiqlanguncha
 * eskisi amal qiladi (to‘lovlar ham). STIR o‘zgarmaydi.
 *
 * - Bank: `AWAITING_CODE` (SMS kod kirish raqamiga) → `PENDING` → `APPROVED` | `REJECTED`; yoki `CANCELLED` (optovik,
 *   yangi kod so‘ralgani — `SUPERSEDED`, SMS yuborilmadi — `OTP_NOT_SENT`). Rekvizit — darhol `PENDING` (kodsiz).
 * - `base` — so‘rov `PENDING` bo‘lgandagi optovik qiymatlari: tasdiqda joriy qiymat boshqa bo‘lsa (admin keyin
 *   o‘zgartirgan) — 409, admin tuzatishi jimgina yo‘qolmaydi. Tasdiqda u almashtirilgan qiymatlarning o‘zi (audit).
 * - Optovikda tur bo‘yicha bitta ochiq (`AWAITING_CODE`, `PENDING`) so‘rov — qisman UNIQUE indeks (poygada ham).
 * - CHECK lar NULL ga chidamli: PostgreSQL da CHECK faqat FALSE da yiqiladi, shuning uchun har majburiy maydon
 *   `IS NOT NULL` bilan alohida yozilgan.
 * - `dismissed_at` — rad etilgan so‘rovni optovik yopdi yoki yangisini berdi (kabinetda ko‘rinmaydi).
 */
export class WholesalerChangeRequest1800000000900 implements MigrationInterface {
  name = 'WholesalerChangeRequest1800000000900';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "catalog"."wholesaler_change_request" (
        "id" BIGSERIAL PRIMARY KEY,
        "shop_id" BIGINT NOT NULL REFERENCES "catalog"."shop"("id"),
        "kind" VARCHAR(16) NOT NULL,
        "status" VARCHAR(16) NOT NULL,
        "name" VARCHAR(255),
        "director_name" VARCHAR(255),
        "address" VARCHAR(1000),
        "bank_name" VARCHAR(255),
        "bank_mfo" VARCHAR(5),
        "bank_account" VARCHAR(20),
        "document_id" BIGINT REFERENCES "catalog"."wholesaler_document"("id"),
        "base" JSONB,
        "note" VARCHAR(1000),
        "code_expires_at" TIMESTAMPTZ,
        "requested_by" BIGINT NOT NULL,
        "requested_at" TIMESTAMPTZ,
        "decided_by" BIGINT,
        "decided_at" TIMESTAMPTZ,
        "cancelled_at" TIMESTAMPTZ,
        "cancel_reason" VARCHAR(16),
        "dismissed_at" TIMESTAMPTZ,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_catalog_wcr_kind" CHECK ("kind" IN ('REQUISITES','BANK')),
        CONSTRAINT "chk_catalog_wcr_status"
          CHECK ("status" IN ('AWAITING_CODE','PENDING','APPROVED','REJECTED','CANCELLED')),
        CONSTRAINT "chk_catalog_wcr_cancel_reason"
          CHECK ("cancel_reason" IS NULL OR "cancel_reason" IN ('USER','SUPERSEDED','OTP_NOT_SENT')),
        CONSTRAINT "chk_catalog_wcr_requisites" CHECK (
          "kind" <> 'REQUISITES' OR (
            "name" IS NOT NULL AND btrim("name") <> ''
            AND "director_name" IS NOT NULL AND btrim("director_name") <> ''
            AND ("address" IS NULL OR btrim("address") <> '')
            AND "bank_name" IS NULL AND "bank_mfo" IS NULL AND "bank_account" IS NULL
            AND "status" <> 'AWAITING_CODE'
          )
        ),
        CONSTRAINT "chk_catalog_wcr_bank" CHECK (
          "kind" <> 'BANK' OR (
            "bank_name" IS NOT NULL AND btrim("bank_name") <> ''
            AND "bank_mfo" IS NOT NULL AND "bank_mfo" ~ '^[0-9]{5}$'
            AND "bank_account" IS NOT NULL AND "bank_account" ~ '^[0-9]{20}$'
            AND "document_id" IS NOT NULL
            AND "name" IS NULL AND "director_name" IS NULL AND "address" IS NULL
          )
        ),
        CONSTRAINT "chk_catalog_wcr_decided"
          CHECK (("status" IN ('APPROVED','REJECTED')) = ("decided_at" IS NOT NULL)),
        CONSTRAINT "chk_catalog_wcr_cancelled" CHECK (
          ("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL)
          AND ("cancelled_at" IS NULL) = ("cancel_reason" IS NULL)
        ),
        CONSTRAINT "chk_catalog_wcr_dismissed"
          CHECK ("dismissed_at" IS NULL OR "status" = 'REJECTED'),
        CONSTRAINT "chk_catalog_wcr_requested"
          CHECK ("status" NOT IN ('PENDING','APPROVED','REJECTED') OR "requested_at" IS NOT NULL),
        CONSTRAINT "chk_catalog_wcr_base"
          CHECK ("status" NOT IN ('PENDING','APPROVED','REJECTED') OR "base" IS NOT NULL),
        CONSTRAINT "chk_catalog_wcr_code"
          CHECK ("status" <> 'AWAITING_CODE' OR "code_expires_at" IS NOT NULL),
        CONSTRAINT "chk_catalog_wcr_note" CHECK (
          "note" IS NULL OR (btrim("note") <> '' AND "status" IN ('APPROVED','REJECTED'))
        )
      )
    `);
    await q.query(`
      CREATE UNIQUE INDEX "uq_catalog_wholesaler_change_open"
        ON "catalog"."wholesaler_change_request" ("shop_id", "kind")
        WHERE "status" IN ('AWAITING_CODE','PENDING')
    `);
    await q.query(`
      CREATE INDEX "idx_catalog_wholesaler_change_shop"
        ON "catalog"."wholesaler_change_request" ("shop_id", "kind", "id" DESC)
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE IF EXISTS "catalog"."wholesaler_change_request"');
  }
}
