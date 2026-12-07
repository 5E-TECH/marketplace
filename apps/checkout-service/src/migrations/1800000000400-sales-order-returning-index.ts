import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 (FE-23 §9): qaytish yo‘lidagi lid buyurtmalari — `REFUSED` (Elchi’da) va `RETURNING` (omborda saralanmoqda)
 * uchun qisman indeks. Optovik kabinetidagi «qaytmoqda» va omborning «qaytganlar» navbati butun `sales_order` jadvalini
 * ko‘rmaydi: bu holatdagi buyurtmalar oz (saralangach `RETURNED_GRADED` ga o‘tadi), indeks ham kichik.
 */
export class SalesOrderReturningIndex1800000000400 implements MigrationInterface {
  name = 'SalesOrderReturningIndex1800000000400';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE INDEX IF NOT EXISTS "idx_checkout_sales_order_returning"
      ON "checkout"."sales_order" ("status")
      WHERE "source" IS NOT NULL AND "status" IN ('REFUSED', 'RETURNING')
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DROP INDEX IF EXISTS "checkout"."idx_checkout_sales_order_returning"`,
    );
  }
}
