import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-87 (ADM-7): ommaviy xabar sotuvchilar segmentiga.
 * - `broadcast.segment` — tanlangan segment (eski, BE-87 dan oldingi xabarlarda null), `offer_id`/`offer_name` — xabardagi
 *   offer («Sahifa yaratish»).
 * - `broadcast_recipient` — yuborish bosilgan paytdagi qabul qiluvchilar ro‘yxati: segment yuborish davomida o‘zgarsa ham
 *   aynan ko‘rib chiqilgan sotuvchilarga boradi; (xabar, sotuvchi) noyob — bir sotuvchiga bir marta.
 */
export class BroadcastSegment1800000008700 implements MigrationInterface {
  name = 'BroadcastSegment1800000008700';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "notification"."broadcast"
        ADD COLUMN "segment" JSONB NULL,
        ADD COLUMN "offer_id" BIGINT NULL,
        ADD COLUMN "offer_name" VARCHAR(255) NULL`);
    await q.query(`
      CREATE TABLE "notification"."broadcast_recipient" (
        "broadcast_id" BIGINT NOT NULL,
        "user_id" BIGINT NOT NULL,
        CONSTRAINT "pk_broadcast_recipient" PRIMARY KEY ("broadcast_id", "user_id"),
        CONSTRAINT "fk_broadcast_recipient_broadcast" FOREIGN KEY ("broadcast_id")
          REFERENCES "notification"."broadcast" ("id") ON DELETE CASCADE
      )`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "notification"."broadcast_recipient"`);
    await q.query(`
      ALTER TABLE "notification"."broadcast"
        DROP COLUMN "offer_name",
        DROP COLUMN "offer_id",
        DROP COLUMN "segment"`);
  }
}
