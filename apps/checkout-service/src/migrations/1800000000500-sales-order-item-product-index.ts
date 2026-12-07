import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 (FE-23 §7): mahsulot bo‘yicha buyurtma qatorlari — optovik kartasidagi «Sotuv» (davr kogortasi) butun
 * `sales_order_item` jadvalini ko‘rmaydi; arxivlashni to‘sadigan ochiq buyurtmalar soni (`product_id = ANY`) ham shu
 * indeksdan foydalanadi.
 */
export class SalesOrderItemProductIndex1800000000500 implements MigrationInterface {
  name = 'SalesOrderItemProductIndex1800000000500';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE INDEX IF NOT EXISTS "idx_checkout_sales_order_item_product"
      ON "checkout"."sales_order_item" ("product_id")
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DROP INDEX IF EXISTS "checkout"."idx_checkout_sales_order_item_product"`,
    );
  }
}
