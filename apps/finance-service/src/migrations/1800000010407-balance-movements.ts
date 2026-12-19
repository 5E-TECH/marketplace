import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 / FE-07 (sotuvchi «Balans harakatlari», «Tekshiruvda», qaytarilganlar soni) — faqat indekslar, jadval va
 * ma’lumot o‘zgarmaydi:
 * - `idx_finance_entry_affiliate_movement` — sotuvchi hisobining haq va pul yechish yozuvlari jurnal bo‘yicha
 *   (harakat = jurnal). Holat va turi INCLUDE da: ro‘yxat va soni jadvalga tegmay (index-only) yig‘iladi. Qisman:
 *   faqat sotuvchi qatorlari (`AFFILIATE_FEE`, `AFFILIATE_MARKUP`, `WITHDRAWAL`), boshqa hisoblar yozuvlari kirmaydi.
 * - `idx_finance_entry_affiliate_reversal` — qaytarishdagi teskari (ko‘zgu) yozuvlar hisob bo‘yicha: «qaytarilgan
 *   buyurtmalar» soni balans so‘rovida yozuvlar soniga emas, qaytarishlar soniga bog‘liq.
 * - `idx_finance_fee_hold_affiliate` — sotuvchining tekshiruvdagi (HELD) haqlari (BE-35) «Tekshiruvda» uchun.
 */
export class BalanceMovements1800000010407 implements MigrationInterface {
  name = 'BalanceMovements1800000010407';

  async up(queryRunner: QueryRunner): Promise<void> {
    // Indeks qurilishi ledger yozuvlarini to‘sadi — qulfni uzoq kutmasin, 5 s da xato bilan to‘xtasin (qayta ishga tushiriladi)
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      CREATE INDEX "idx_finance_entry_affiliate_movement" ON "finance"."ledger_entry" ("account_id", "journal_id")
      INCLUDE ("state", "line_kind", "reverses_entry_id")
      WHERE "line_kind" IN ('AFFILIATE_FEE', 'AFFILIATE_MARKUP', 'WITHDRAWAL')
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_finance_entry_affiliate_reversal" ON "finance"."ledger_entry" ("account_id", "journal_id")
      WHERE "reverses_entry_id" IS NOT NULL AND "line_kind" IN ('AFFILIATE_FEE', 'AFFILIATE_MARKUP')
    `);
    await queryRunner.query(`
      CREATE INDEX "idx_finance_fee_hold_affiliate" ON "finance"."fee_hold" ("affiliate_id", "status")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "finance"."idx_finance_fee_hold_affiliate"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "finance"."idx_finance_entry_affiliate_reversal"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "finance"."idx_finance_entry_affiliate_movement"`,
    );
  }
}
