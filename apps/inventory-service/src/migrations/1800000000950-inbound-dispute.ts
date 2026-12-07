import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz — optovik kabinetidan (`POST /wholesaler/shipments/{id}/disputes`),
 * javob — admin yoki superadmin. Bitta aktga bitta e’tiroz (UNIQUE `shipment_id`, javobdan keyin ham ikkinchisi yo‘q),
 * javob bitta va yakuniy: `OPEN` → `ANSWERED`; javob maydonlari holat bilan birga to‘liq yoki bo‘sh (CHECK). Akt tuzatish
 * ustuni yo‘q — `actChanged` doim false (tuzatish oqimi keyin, tarix bilan). Fayllar — `private/inbound-disputes/…`
 * kalitlari (MinIO, yopiq), har tomonda 0…5 (servis tekshiradi). CHECK lar NULL ga chidamli.
 */
export class InboundDispute1800000000950 implements MigrationInterface {
  name = 'InboundDispute1800000000950';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "inventory"."inbound_dispute" (
        "id" BIGSERIAL PRIMARY KEY,
        "shipment_id" BIGINT NOT NULL REFERENCES "inventory"."inbound_shipment"("id"),
        "wholesaler_id" BIGINT NOT NULL,
        "text" VARCHAR(1000) NOT NULL,
        "status" VARCHAR(16) NOT NULL DEFAULT 'OPEN',
        "created_by" BIGINT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "answer_text" VARCHAR(2000),
        "answered_by" BIGINT,
        "answered_by_role" VARCHAR(16),
        "answered_at" TIMESTAMPTZ,
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "uq_inventory_inbound_dispute_shipment" UNIQUE ("shipment_id"),
        CONSTRAINT "chk_inventory_inbound_dispute_text" CHECK (btrim("text") <> ''),
        CONSTRAINT "chk_inventory_inbound_dispute_status" CHECK ("status" IN ('OPEN','ANSWERED')),
        CONSTRAINT "chk_inventory_inbound_dispute_role"
          CHECK ("answered_by_role" IS NULL OR "answered_by_role" IN ('ADMIN','SUPERADMIN','WAREHOUSE')),
        CONSTRAINT "chk_inventory_inbound_dispute_answer" CHECK (
          ("status" = 'OPEN' AND "answer_text" IS NULL AND "answered_by" IS NULL
            AND "answered_by_role" IS NULL AND "answered_at" IS NULL)
          OR ("status" = 'ANSWERED' AND "answer_text" IS NOT NULL AND btrim("answer_text") <> ''
            AND "answered_by" IS NOT NULL AND "answered_by_role" IS NOT NULL AND "answered_at" IS NOT NULL)
        )
      )
    `);
    await q.query(`
      CREATE INDEX "idx_inventory_inbound_dispute_status"
        ON "inventory"."inbound_dispute" ("status", "id")
    `);
    await q.query(`
      CREATE INDEX "idx_inventory_inbound_dispute_wholesaler"
        ON "inventory"."inbound_dispute" ("wholesaler_id", "id")
    `);
    await q.query(`
      CREATE TABLE "inventory"."inbound_dispute_file" (
        "id" BIGSERIAL PRIMARY KEY,
        "dispute_id" BIGINT NOT NULL REFERENCES "inventory"."inbound_dispute"("id"),
        "side" VARCHAR(16) NOT NULL,
        "object_key" VARCHAR(255) NOT NULL,
        "file_name" VARCHAR(160) NOT NULL,
        "content_type" VARCHAR(32) NOT NULL,
        "size" INT NOT NULL,
        "uploaded_by" BIGINT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "uq_inventory_inbound_dispute_file_key" UNIQUE ("object_key"),
        CONSTRAINT "chk_inventory_inbound_dispute_file_side" CHECK ("side" IN ('WHOLESALER','STAFF')),
        CONSTRAINT "chk_inventory_inbound_dispute_file_name" CHECK (btrim("file_name") <> ''),
        CONSTRAINT "chk_inventory_inbound_dispute_file_type"
          CHECK ("content_type" IN ('application/pdf','image/jpeg','image/png')),
        CONSTRAINT "chk_inventory_inbound_dispute_file_size" CHECK ("size" > 0 AND "size" <= 10485760)
      )
    `);
    await q.query(`
      CREATE INDEX "idx_inventory_inbound_dispute_file_dispute"
        ON "inventory"."inbound_dispute_file" ("dispute_id", "id")
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE IF EXISTS "inventory"."inbound_dispute_file"');
    await q.query('DROP TABLE IF EXISTS "inventory"."inbound_dispute"');
  }
}
