import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-138: do‘kon bo‘yicha Elchi marketi olib tashlandi — BE-20 dan beri hamma posilka bitta platforma marketida
 * (`ELCHI_PLATFORM_MARKET_ID`). `elchi_market_provision` ni faqat o‘chirilgan admin yo‘llari va cronlar o‘qirdi.
 * Do‘konning market ID si (`catalog.shop.elchi_market_id`) QOLADI — uni eski buyurtma oqimi (EQ-19) o‘qiydi.
 * PROD: yurgizishdan oldin zaxira (`npm run ops:backup`) — ma’lumot o‘chadi (docs/BE-138-ESKI-KOD.md).
 * Down — jadval avvalgi migratsiyalardagi oxirgi ko‘rinishida, bo‘sh holda qayta yaratiladi (ma’lumot zaxiradan).
 */
export class DropElchiMarketProvision1800000138001 implements MigrationInterface {
  name = 'DropElchiMarketProvision1800000138001';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `DROP TABLE IF EXISTS "integration"."elchi_market_provision"`,
    );
  }

  /** `CreateIntegrationTables…` + `AddProvisionTariffs…` + `MoneyToBigint…` (birinchisi `geo_cache` ni ham yaratadi). */
  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "integration"."elchi_market_provision" (
        "id" BIGSERIAL NOT NULL,
        "shop_id" BIGINT NOT NULL,
        "elchi_market_id" BIGINT,
        "status" VARCHAR(20) NOT NULL DEFAULT 'pending',
        "shop_name" VARCHAR(255),
        "phone" VARCHAR(30),
        "retry_count" INTEGER NOT NULL DEFAULT 0,
        "last_error" TEXT,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "is_deleted" BOOLEAN NOT NULL DEFAULT FALSE,
        "region_id" BIGINT,
        "district_id" BIGINT,
        "tariff_home" BIGINT NOT NULL DEFAULT 0,
        "tariff_center" BIGINT NOT NULL DEFAULT 0,
        CONSTRAINT "pk_integration_market_provision" PRIMARY KEY ("id"),
        CONSTRAINT "uq_integration_market_provision_shop" UNIQUE ("shop_id"),
        CONSTRAINT "chk_integration_market_provision_status"
          CHECK ("status" IN ('pending', 'done', 'failed'))
      )
    `);
    await q.query(`
      CREATE INDEX "idx_integration_market_provision_status"
      ON "integration"."elchi_market_provision" ("status")
    `);
  }
}
