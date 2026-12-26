import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-118 (TZ 6.6 OMB-9): pullik saqlash uchun kunlik son.
 * - storage_day_count — optovik va kun: PRIMARY KEY — bir kun ikki marta sanalmaydi (hodisa bilan bitta tranzaksiyada);
 * - storage_day — hamma optovigi sanalgan kun; bu yerda yo‘q kun keyingi ishga tushishda to‘ldiriladi.
 */
export class Be118StorageDay1800000118000 implements MigrationInterface {
  name = 'Be118StorageDay1800000118000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "inventory"."storage_day" (
        "day" DATE PRIMARY KEY,
        "completed_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await q.query(`
      CREATE TABLE "inventory"."storage_day_count" (
        "day" DATE NOT NULL,
        "wholesaler_id" BIGINT NOT NULL,
        "lots" INTEGER NOT NULL,
        "quantity" INTEGER NOT NULL,
        "backfilled" BOOLEAN NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_inventory_storage_day_count" PRIMARY KEY ("day", "wholesaler_id")
      )
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "inventory"."storage_day_count"`);
    await q.query(`DROP TABLE "inventory"."storage_day"`);
  }
}
