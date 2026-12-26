import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 (FE-18 §3.2–§3.4): saralanganlar ro‘yxati, brak aktlari va brak rasmlari.
 *
 * - `return_inspection_photo` — brak aktiga ilova (2 tagacha, buyurtma bo‘yicha); fayl file-service da yopiq.
 * - `return_inspection` — brakli qatorlar uchun qisman indeks (brak aktlari ro‘yxati). Kun bo‘yicha saralanganlar uchun
 *   alohida indeks qo‘shilmadi: u optovik «Qaytganlar» so‘rovining noyob (buyurtma, variant) indeksi o‘rniga tanlanadi.
 */
export class ReturnDefectPhoto1800000010710 implements MigrationInterface {
  name = 'ReturnDefectPhoto1800000010710';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "inventory"."return_inspection_photo" (
        "id" BIGSERIAL PRIMARY KEY,
        "order_ref" BIGINT NOT NULL,
        "object_key" VARCHAR(255) NOT NULL,
        "content_type" VARCHAR(64) NOT NULL,
        "size" INT NOT NULL,
        "created_by" BIGINT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "uq_inventory_return_inspection_photo_key" UNIQUE ("object_key")
      )
    `);
    await q.query(`
      CREATE INDEX "idx_inventory_return_inspection_photo_order"
        ON "inventory"."return_inspection_photo" ("order_ref", "id")
    `);
    await q.query(`
      CREATE INDEX "idx_inventory_return_inspection_defective"
        ON "inventory"."return_inspection" ("inspected_at", "id") WHERE "defective_qty" > 0
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      'DROP INDEX IF EXISTS "inventory"."idx_inventory_return_inspection_defective"',
    );
    await q.query('DROP TABLE IF EXISTS "inventory"."return_inspection_photo"');
  }
}
