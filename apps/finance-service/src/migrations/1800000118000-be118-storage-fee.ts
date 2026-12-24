import { MigrationInterface, QueryRunner } from 'typeorm';

/** 1799452800000 dan keyingi qator turlari (15 ta) va 1795737600000 dan keyingi jurnal turlari (6 ta). */
const LINE_KINDS = `'WHOLESALER_BASE','AFFILIATE_FEE','AFFILIATE_MARKUP','CALL_CENTER_FEE',
           'PLATFORM_SERVICE','PLATFORM_MARKUP','HIDDEN_DELIVERY','REFUSAL_FEE',
           'COD_RECEIVABLE','ELCHI_KEPT','WITHDRAWAL','WITHDRAWAL_TAX','WITHDRAWAL_NET',
           'WHOLESALER_PAYOUT','DELIVERY_ROUNDING'`;
const JOURNAL_KINDS = `'ORDER_DELIVERED','ORDER_REFUSED','ORDER_REVERSAL','ELCHI_SETTLEMENT','WITHDRAWAL_PAID','WHOLESALER_PAID'`;
const NO_ORDER_KINDS = `'WITHDRAWAL_PAID','WHOLESALER_PAID'`;

/**
 * BE-118 (TZ 6.6 OMB-9): pullik saqlash.
 * - ledger: `STORAGE_FEE` jurnali va qatori (WHOLESALER −summa, PLATFORM_SERVICE +summa), buyurtmasiz;
 * - storage_charge — partiya va kun bo‘yicha hisob (dona, shu kun narxi, summa); bir kun bir marta; settlement_id —
 *   kirgan akti (hali kirmagan — NULL);
 * - wholesaler_settlement: storage_amount — aktdagi saqlash xizmati, carried_debt — yopilmay keyingi aktga o‘tgan qarz.
 * Narx (`finance.setting.storage_fee_per_unit_day`) bu yerda QO‘YILMAYDI: superadmin kiritmaguncha hisob o‘chiq.
 */
export class Be118StorageFee1800000118000 implements MigrationInterface {
  name = 'Be118StorageFee1800000118000';

  async up(q: QueryRunner): Promise<void> {
    // DROP/ADD CONSTRAINT — ACCESS EXCLUSIVE qulf: ledger yozuvlarini uzoq to‘smasin, 5 s da to‘xtasin
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(`
      ALTER TABLE "finance"."journal"
        DROP CONSTRAINT "chk_finance_journal_kind",
        ADD CONSTRAINT "chk_finance_journal_kind" CHECK ("kind" IN (${JOURNAL_KINDS},'STORAGE_FEE')),
        DROP CONSTRAINT "chk_finance_journal_order",
        ADD CONSTRAINT "chk_finance_journal_order"
          CHECK ("order_id" IS NOT NULL OR "kind" IN (${NO_ORDER_KINDS},'STORAGE_FEE'))
    `);
    await q.query(`
      ALTER TABLE "finance"."ledger_entry"
        DROP CONSTRAINT "chk_finance_entry_line_kind",
        ADD CONSTRAINT "chk_finance_entry_line_kind" CHECK ("line_kind" IN (${LINE_KINDS},'STORAGE_FEE'))
    `);
    await q.query(`
      ALTER TABLE "finance"."wholesaler_settlement"
        ADD COLUMN "storage_amount" BIGINT NOT NULL DEFAULT 0,
        ADD COLUMN "carried_debt" BIGINT NOT NULL DEFAULT 0,
        ADD CONSTRAINT "chk_finance_settlement_storage" CHECK ("storage_amount" >= 0 AND "carried_debt" >= 0)
    `);
    await q.query(`
      CREATE TABLE "finance"."storage_charge" (
        "id" BIGSERIAL PRIMARY KEY,
        "wholesaler_id" VARCHAR(64) NOT NULL,
        "day" DATE NOT NULL,
        "lot_id" VARCHAR(64) NOT NULL,
        "lot_number" VARCHAR(32) NOT NULL,
        "product_id" VARCHAR(64) NOT NULL,
        "product_name" VARCHAR(255) NOT NULL,
        "sku" VARCHAR(100) NOT NULL,
        "quantity" INTEGER NOT NULL,
        "unit_price" BIGINT NOT NULL,
        "amount" BIGINT NOT NULL,
        "journal_id" BIGINT NOT NULL REFERENCES "finance"."journal"("id"),
        "settlement_id" BIGINT REFERENCES "finance"."wholesaler_settlement"("id"),
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_finance_storage_charge_quantity" CHECK ("quantity" > 0 AND "unit_price" > 0),
        CONSTRAINT "chk_finance_storage_charge_amount" CHECK ("amount" = "quantity" * "unit_price"),
        CONSTRAINT "uq_finance_storage_charge_day" UNIQUE ("wholesaler_id", "day", "lot_id")
      )
    `);
    await q.query(
      `CREATE INDEX "idx_finance_storage_charge_settlement" ON "finance"."storage_charge" ("settlement_id")`,
    );
    await q.query(
      `CREATE INDEX "idx_finance_storage_charge_open" ON "finance"."storage_charge" ("wholesaler_id", "day") WHERE "settlement_id" IS NULL`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    // Pul yozuvlari o‘chirilmaydi: saqlash haqi yozilgan bo‘lsa orqaga qaytarish to‘xtaydi
    const [used] = (await q.query(
      `SELECT 1 FROM "finance"."journal" WHERE "kind" = 'STORAGE_FEE' LIMIT 1`,
    )) as unknown[];
    if (used)
      throw new Error(
        'STORAGE_FEE yozuvlari bor — migratsiyani orqaga qaytarib bo‘lmaydi (pul yozuvlari o‘chirilmaydi)',
      );
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(`DROP TABLE "finance"."storage_charge"`);
    await q.query(`
      ALTER TABLE "finance"."wholesaler_settlement"
        DROP CONSTRAINT "chk_finance_settlement_storage",
        DROP COLUMN "carried_debt",
        DROP COLUMN "storage_amount"
    `);
    await q.query(`
      ALTER TABLE "finance"."ledger_entry"
        DROP CONSTRAINT "chk_finance_entry_line_kind",
        ADD CONSTRAINT "chk_finance_entry_line_kind" CHECK ("line_kind" IN (${LINE_KINDS}))
    `);
    await q.query(`
      ALTER TABLE "finance"."journal"
        DROP CONSTRAINT "chk_finance_journal_order",
        ADD CONSTRAINT "chk_finance_journal_order"
          CHECK ("order_id" IS NOT NULL OR "kind" IN (${NO_ORDER_KINDS})),
        DROP CONSTRAINT "chk_finance_journal_kind",
        ADD CONSTRAINT "chk_finance_journal_kind" CHECK ("kind" IN (${JOURNAL_KINDS}))
    `);
  }
}
