import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 14-tur (FE-19 «Elchi sverkasi va farqlar»):
 * - `order_fact` — buyurtma yakunlanganda (`order.status.changed` DELIVERED/REFUSED) muhrlangan faktlar: posilka
 *   tavsifi (birinchi tovar « +N»), markaz/eshik (CENTER/DOOR), og‘irlik, COD, Elchi tarifi, trek. Sverkaning «Tizim
 *   hisobi» ustunlari va posilka tavsifi shundan o‘qiladi. Mijoz ismi, telefoni va manzili yozilmaydi (PII yo‘q).
 *   CHECK cheklovi ataylab yo‘q: qiymatlar kodda tozalanadi, yozuv esa SAVEPOINT ichida — fakt yozilmasa ham pul
 *   yozuvlari yoziladi (`LedgerService.recordFact`).
 * - `idx_finance_journal_finished` — kutilayotgan va kechikkan o‘tkazmalar yakun vaqti (`occurred_at`) bo‘yicha
 *   qidiriladi; `journal(occurred_at)` bo‘yicha indeks shu paytgacha yo‘q edi.
 */
export class CreateOrderFact1799280000000 implements MigrationInterface {
  name = 'CreateOrderFact1799280000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // Indeks qurilishi journal yozuvlarini to‘sadi — qulfni uzoq kutmasin, 5 s da xato bilan to‘xtasin (qayta ishga tushiriladi)
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      CREATE TABLE "finance"."order_fact" (
        "order_id" VARCHAR(64) PRIMARY KEY,
        "product_name" VARCHAR(300),
        "delivery_point" VARCHAR(10),
        "weight_grams" INTEGER,
        "cod_amount" BIGINT,
        "elchi_tariff" BIGINT,
        "shipment_id" VARCHAR(64),
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_finance_journal_finished" ON "finance"."journal" ("occurred_at")
      WHERE "kind" IN ('ORDER_DELIVERED', 'ORDER_REFUSED')
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // DIQQAT: ma’lumot yo‘qoladi — faktlar faqat yakun hodisasida yoziladi, qayta tiklash (backfill) yo‘q; qaytarilgandan
    // keyin oldingi buyurtmalarning sverkadagi «Tizim hisobi» va posilka tavsifi bo‘sh (null) chiqadi.
    await queryRunner.query(
      `DROP INDEX IF EXISTS "finance"."idx_finance_journal_finished"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "finance"."order_fact"`);
  }
}
