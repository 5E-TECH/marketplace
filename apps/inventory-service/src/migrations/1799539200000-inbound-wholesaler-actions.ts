import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 (FE-23 §6): optovik kabinetidan postavka amallari — «Jo‘natdim» (kim va qachon), qabulgacha bekor qilish
 * (`CANCELLED`, sabab majburiy).
 */
export class InboundWholesalerActions1799539200000 implements MigrationInterface {
  name = 'InboundWholesalerActions1799539200000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "inventory"."inbound_shipment"
        ADD COLUMN "in_transit_at" TIMESTAMPTZ,
        ADD COLUMN "in_transit_by" BIGINT,
        ADD COLUMN "in_transit_by_role" VARCHAR(32),
        ADD COLUMN "cancelled_at" TIMESTAMPTZ,
        ADD COLUMN "cancelled_by" BIGINT,
        ADD COLUMN "cancel_reason" TEXT
    `);
    await q.query(
      'ALTER TABLE "inventory"."inbound_shipment" DROP CONSTRAINT "chk_inventory_inbound_status"',
    );
    await q.query(`
      ALTER TABLE "inventory"."inbound_shipment"
        ADD CONSTRAINT "chk_inventory_inbound_status"
          CHECK ("status" IN ('DECLARED','IN_TRANSIT','RECEIVED','DISCREPANCY','CANCELLED')),
        ADD CONSTRAINT "chk_inventory_inbound_cancelled"
          CHECK (("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL AND "cancel_reason" IS NOT NULL))
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      'ALTER TABLE "inventory"."inbound_shipment" DROP CONSTRAINT IF EXISTS "chk_inventory_inbound_cancelled"',
    );
    await q.query(
      'ALTER TABLE "inventory"."inbound_shipment" DROP CONSTRAINT IF EXISTS "chk_inventory_inbound_status"',
    );
    // bekor qilingan postavkalar qolsa ham eski tekshiruv qaytadi (faqat yangi yozuvlarga)
    await q.query(`
      ALTER TABLE "inventory"."inbound_shipment"
        ADD CONSTRAINT "chk_inventory_inbound_status"
          CHECK ("status" IN ('DECLARED','IN_TRANSIT','RECEIVED','DISCREPANCY')) NOT VALID
    `);
    await q.query(`
      ALTER TABLE "inventory"."inbound_shipment"
        DROP COLUMN IF EXISTS "cancel_reason",
        DROP COLUMN IF EXISTS "cancelled_by",
        DROP COLUMN IF EXISTS "cancelled_at",
        DROP COLUMN IF EXISTS "in_transit_by_role",
        DROP COLUMN IF EXISTS "in_transit_by",
        DROP COLUMN IF EXISTS "in_transit_at"
    `);
  }
}
