import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-58 (TZ 6.6 OMB-3, 6.12): sotuvdan chiqishiga 14 kun qolgan partiya haqida optovikka ogohlantirish — partiyaga bir
 * marta. `expiry_warned_at` — ogohlantirish hodisasi outbox’ga yozilgan vaqt (kunlik ish shu tranzaksiyada qo‘yadi;
 * bo‘sh — hali ogohlantirilmagan). Qisman indeks — kunlik ish faqat ogohlantirilmagan, qoldiqli partiyalarni ko‘radi.
 */
export class LotExpiryWarning1800000005800 implements MigrationInterface {
  name = 'LotExpiryWarning1800000005800';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "inventory"."stock_lot" ADD COLUMN "expiry_warned_at" TIMESTAMPTZ`,
    );
    await q.query(
      `CREATE INDEX "idx_inventory_lot_expiry_warning" ON "inventory"."stock_lot" ("sellable_until")
        WHERE "quantity" > 0 AND "expiry_warned_at" IS NULL`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX "inventory"."idx_inventory_lot_expiry_warning"`);
    await q.query(
      `ALTER TABLE "inventory"."stock_lot" DROP COLUMN "expiry_warned_at"`,
    );
  }
}
