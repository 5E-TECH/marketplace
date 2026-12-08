import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 14-tur (FE-19 §5): Elchi tekshiruvi farq qatorida posilka tavsifi — checkout `checkout.elchi-check.parcels`
 * javobidagi `productName` (buyurtmaning birinchi tovari « +N», `productLabel`). Farq imzosiga kirmaydi (nom
 * o‘zgarsa izoh ko‘chishi buzilmaydi); ustun qo‘shilgunga qadar yozilgan qatorlarda null.
 */
export class AddElchiCheckProductName1799366400000 implements MigrationInterface {
  name = 'AddElchiCheckProductName1799366400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // ADD COLUMN — ACCESS EXCLUSIVE qulf: FE tekshiruv sahifasi o‘qishlarini uzoq to‘smasin, 5 s da to‘xtasin
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(
      `ALTER TABLE "finance"."elchi_check_item" ADD COLUMN "product_name" VARCHAR(300)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "finance"."elchi_check_item" DROP COLUMN "product_name"`,
    );
  }
}
