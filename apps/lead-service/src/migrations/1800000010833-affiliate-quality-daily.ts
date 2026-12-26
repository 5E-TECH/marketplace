import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-83 (SOT-8, TZ 7-bo‘lim): sotuvchi sifat reytingining kunlik tarixi — `lead.affiliate_quality_daily`.
 * Bir sotuvchiga bir kun (Toshkent) — bitta qator (PK): kunlik jarayon ikki nusxada yursa ham ikkinchisi hech narsa
 * yozmaydi (TC4). Qator yozilgandan keyin o‘zgarmaydi (tarix); chegaralar va davr — hisob paytidagi sozlama (`rules`).
 * Sotilish % chegarasi — BE-65 sozlamasiga yangi kalit `quality_min_sale_percent`, boshlang‘ich qiymat 0 (chegara yo‘q;
 * ega qarori 2026-12-22): superadmin kiritsagina reytingga ta’sir qiladi.
 * Past reytingdagi chora — BE-35 hodisasi (`fraud_incident`, qoida QUALITY, `affiliate:<id>`): `incident_id`.
 */
export class AffiliateQualityDaily1800000010833 implements MigrationInterface {
  name = 'AffiliateQualityDaily1800000010833';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "lead"."affiliate_quality_daily" (
        "affiliate_id" BIGINT NOT NULL,
        "day" DATE NOT NULL,
        "window_from" TIMESTAMPTZ NOT NULL,
        "window_to" TIMESTAMPTZ NOT NULL,
        "leads" INT NOT NULL,
        "valid_leads" INT NOT NULL,
        "confirmed" INT NOT NULL,
        "delivered" INT NOT NULL,
        "refused" INT NOT NULL,
        "valid_rate" SMALLINT,
        "confirm_rate" SMALLINT,
        "sale_rate" SMALLINT,
        "quality" VARCHAR(12) NOT NULL,
        "low_reasons" TEXT[] NOT NULL DEFAULT '{}',
        "rules" JSONB NOT NULL,
        "incident_id" BIGINT,
        "computed_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_lead_affiliate_quality_daily" PRIMARY KEY ("affiliate_id", "day"),
        CONSTRAINT "chk_lead_affiliate_quality_daily_quality"
          CHECK ("quality" IN ('OK', 'LOW', 'NOT_RATED')),
        CONSTRAINT "chk_lead_affiliate_quality_daily_counts"
          CHECK ("leads" >= 0 AND "valid_leads" >= 0 AND "confirmed" >= 0 AND "delivered" >= 0 AND "refused" >= 0)
      )
    `);
    await q.query(
      `CREATE INDEX "idx_lead_affiliate_quality_daily_day" ON "lead"."affiliate_quality_daily" ("day")`,
    );
    // `fraud_setting` — BE-65; o‘z migratsiya ro‘yxati bilan ishlaydigan eski testlarda jadval yo‘q (BE-53 naqshi)
    await q.query(`
      DO $$
      BEGIN
        IF to_regclass('lead.fraud_setting') IS NOT NULL THEN
          INSERT INTO "lead"."fraud_setting" ("key", "value", "effective_from", "comment")
          SELECT 'quality_min_sale_percent', 0, now(),
                 'Boshlang‘ich qiymat — 0: sotilish % chegarasi yo‘q (BE-83, ega qarori 2026-12-22)'
           WHERE NOT EXISTS (SELECT 1 FROM "lead"."fraud_setting" WHERE "key" = 'quality_min_sale_percent');
        END IF;
      END $$
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      DO $$
      BEGIN
        IF to_regclass('lead.fraud_setting') IS NOT NULL THEN
          DELETE FROM "lead"."fraud_setting" WHERE "key" = 'quality_min_sale_percent';
        END IF;
      END $$
    `);
    await q.query(`DROP TABLE IF EXISTS "lead"."affiliate_quality_daily"`);
  }
}
