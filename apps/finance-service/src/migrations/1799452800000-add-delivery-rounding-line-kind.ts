import { MigrationInterface, QueryRunner } from 'typeorm';

/** 1795737600000 dan keyingi qator turlari (14 ta). */
const LINE_KINDS = `'WHOLESALER_BASE','AFFILIATE_FEE','AFFILIATE_MARKUP','CALL_CENTER_FEE',
           'PLATFORM_SERVICE','PLATFORM_MARKUP','HIDDEN_DELIVERY','REFUSAL_FEE',
           'COD_RECEIVABLE','ELCHI_KEPT','WITHDRAWAL','WITHDRAWAL_TAX','WITHDRAWAL_NET',
           'WHOLESALER_PAYOUT'`;

/**
 * BE-54 (TZ 2.4, 2.5-7): Elchi o‘tkazmasidagi yetkazish yaxlitlash qoldig‘i — `DELIVERY_ROUNDING` qator turi.
 * ELCHI_SETTLEMENT jurnalida PLATFORM_SERVICE +qoldiq va COD_CLEARING −qoldiq (qoldiq = Elchi o‘tkazgani, lekin
 * «yig‘ilgan − Elchi haqi» dan oshmagan qismi − buyurtma qatorlari bo‘yicha kutilgan). Jadval o‘zgarmaydi, faqat
 * CHECK kengayadi.
 */
export class AddDeliveryRoundingLineKind1799452800000 implements MigrationInterface {
  name = 'AddDeliveryRoundingLineKind1799452800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // DROP/ADD CONSTRAINT — ACCESS EXCLUSIVE qulf: ledger yozuvlarini uzoq to‘smasin, 5 s da to‘xtasin
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      ALTER TABLE "finance"."ledger_entry"
        DROP CONSTRAINT "chk_finance_entry_line_kind",
        ADD CONSTRAINT "chk_finance_entry_line_kind" CHECK ("line_kind" IN (${LINE_KINDS},'DELIVERY_ROUNDING'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Pul yozuvlari o‘chirilmaydi: yaxlitlash yozuvi bor bo‘lsa orqaga qaytarish to‘xtaydi
    const [used] = (await queryRunner.query(
      `SELECT 1 FROM "finance"."ledger_entry" WHERE "line_kind" = 'DELIVERY_ROUNDING' LIMIT 1`,
    )) as unknown[];
    if (used)
      throw new Error(
        'DELIVERY_ROUNDING yozuvlari bor — migratsiyani orqaga qaytarib bo‘lmaydi (pul yozuvlari o‘chirilmaydi)',
      );
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      ALTER TABLE "finance"."ledger_entry"
        DROP CONSTRAINT "chk_finance_entry_line_kind",
        ADD CONSTRAINT "chk_finance_entry_line_kind" CHECK ("line_kind" IN (${LINE_KINDS}))
    `);
  }
}
