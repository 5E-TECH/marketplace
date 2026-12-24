import { MigrationInterface, QueryRunner } from 'typeorm';

/** 1800000118000 dan keyingi qator turlari (16 ta) va jurnal turlari (7 ta). */
const LINE_KINDS = `'WHOLESALER_BASE','AFFILIATE_FEE','AFFILIATE_MARKUP','CALL_CENTER_FEE',
           'PLATFORM_SERVICE','PLATFORM_MARKUP','HIDDEN_DELIVERY','REFUSAL_FEE',
           'COD_RECEIVABLE','ELCHI_KEPT','WITHDRAWAL','WITHDRAWAL_TAX','WITHDRAWAL_NET',
           'WHOLESALER_PAYOUT','DELIVERY_ROUNDING','STORAGE_FEE'`;
const JOURNAL_KINDS = `'ORDER_DELIVERED','ORDER_REFUSED','ORDER_REVERSAL','ELCHI_SETTLEMENT','WITHDRAWAL_PAID',
           'WHOLESALER_PAID','STORAGE_FEE'`;
const NO_ORDER_KINDS = `'WITHDRAWAL_PAID','WHOLESALER_PAID','STORAGE_FEE'`;

/**
 * BE-120 (TZ 6.8 MOL-10): optovikka erta to‘lov.
 * - ledger: `EARLY_PAYMENT` jurnali (WHOLESALER −so‘ralgan summa, COD_CLEARING +o‘tkazilgani, PLATFORM_SERVICE +foiz);
 * - early_payment — so‘rov: foiz so‘rov paytidagisi bilan muhrlanadi; settlement_id — ayiriladigan akt;
 *   ko‘rib chiqilmagan so‘rov optovikda bitta (`uq_finance_early_payment_open`);
 * - early_payment_approval — tasdiqlar, bir xodim bir marta;
 * - wholesaler_settlement.early_payment_amount — aktdagi erta to‘lovlar jami.
 * Foiz va limit (`finance.setting`) bu yerda QO‘YILMAYDI: superadmin kiritmaguncha o‘chiq.
 */
export class Be120EarlyPayment1800000120000 implements MigrationInterface {
  name = 'Be120EarlyPayment1800000120000';

  async up(q: QueryRunner): Promise<void> {
    // DROP/ADD CONSTRAINT — ACCESS EXCLUSIVE qulf: ledger yozuvlarini uzoq to‘smasin, 5 s da to‘xtasin
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(`
      ALTER TABLE "finance"."journal"
        DROP CONSTRAINT "chk_finance_journal_kind",
        ADD CONSTRAINT "chk_finance_journal_kind" CHECK ("kind" IN (${JOURNAL_KINDS},'EARLY_PAYMENT')),
        DROP CONSTRAINT "chk_finance_journal_order",
        ADD CONSTRAINT "chk_finance_journal_order"
          CHECK ("order_id" IS NOT NULL OR "kind" IN (${NO_ORDER_KINDS},'EARLY_PAYMENT'))
    `);
    await q.query(`
      ALTER TABLE "finance"."ledger_entry"
        DROP CONSTRAINT "chk_finance_entry_line_kind",
        ADD CONSTRAINT "chk_finance_entry_line_kind"
          CHECK ("line_kind" IN (${LINE_KINDS},'EARLY_PAYMENT','EARLY_PAYMENT_FEE'))
    `);
    await q.query(`
      ALTER TABLE "finance"."wholesaler_settlement"
        ADD COLUMN "early_payment_amount" BIGINT NOT NULL DEFAULT 0,
        ADD CONSTRAINT "chk_finance_settlement_early_payment" CHECK ("early_payment_amount" >= 0)
    `);
    await q.query(`
      CREATE TABLE "finance"."early_payment" (
        "id" BIGSERIAL PRIMARY KEY,
        "wholesaler_id" VARCHAR(64) NOT NULL,
        "amount" BIGINT NOT NULL,
        "fee_percent" INTEGER NOT NULL,
        "fee_amount" BIGINT NOT NULL,
        "net_amount" BIGINT NOT NULL,
        "status" VARCHAR(16) NOT NULL DEFAULT 'REQUESTED',
        "required_approvals" INTEGER NOT NULL,
        "requested_by" VARCHAR(64) NOT NULL,
        "exported_at" TIMESTAMPTZ,
        "exported_by" VARCHAR(64),
        "paid_at" TIMESTAMPTZ,
        "paid_by" VARCHAR(64),
        "closed_at" TIMESTAMPTZ,
        "closed_by" VARCHAR(64),
        "reject_reason" VARCHAR(500),
        "journal_id" BIGINT REFERENCES "finance"."journal"("id"),
        "settlement_id" BIGINT REFERENCES "finance"."wholesaler_settlement"("id"),
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_finance_early_payment_status"
          CHECK ("status" IN ('REQUESTED','APPROVED','EXPORTED','PAID','REJECTED','CANCELLED')),
        CONSTRAINT "chk_finance_early_payment_amount"
          CHECK ("fee_percent" > 0 AND "fee_amount" > 0 AND "net_amount" > 0 AND "amount" = "fee_amount" + "net_amount"),
        CONSTRAINT "chk_finance_early_payment_exported"
          CHECK (("status" IN ('EXPORTED','PAID')) = ("exported_at" IS NOT NULL)),
        CONSTRAINT "chk_finance_early_payment_paid" CHECK (("status" = 'PAID') = ("journal_id" IS NOT NULL)),
        CONSTRAINT "chk_finance_early_payment_settlement"
          CHECK ("settlement_id" IS NULL OR "status" IN ('EXPORTED','PAID'))
      )
    `);
    await q.query(
      `CREATE UNIQUE INDEX "uq_finance_early_payment_open" ON "finance"."early_payment" ("wholesaler_id") WHERE "status" = 'REQUESTED'`,
    );
    await q.query(
      `CREATE INDEX "idx_finance_early_payment_wholesaler" ON "finance"."early_payment" ("wholesaler_id", "status")`,
    );
    await q.query(
      `CREATE INDEX "idx_finance_early_payment_settlement" ON "finance"."early_payment" ("settlement_id")`,
    );
    await q.query(`
      CREATE TABLE "finance"."early_payment_approval" (
        "request_id" BIGINT NOT NULL REFERENCES "finance"."early_payment"("id"),
        "approver_id" VARCHAR(64) NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY ("request_id", "approver_id")
      )
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    // Pul yozuvlari o‘chirilmaydi: puli chiqqan (bank faylidagi yoki to‘langan) erta to‘lov bo‘lsa orqaga qaytmaydi
    const [used] = (await q.query(
      `SELECT 1 FROM "finance"."early_payment" WHERE "status" IN ('EXPORTED','PAID') LIMIT 1`,
    )) as unknown[];
    if (used)
      throw new Error(
        'EARLY_PAYMENT to‘lovlari bor — migratsiyani orqaga qaytarib bo‘lmaydi (pul yozuvlari o‘chirilmaydi)',
      );
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(`DROP TABLE "finance"."early_payment_approval"`);
    await q.query(`DROP TABLE "finance"."early_payment"`);
    await q.query(`
      ALTER TABLE "finance"."wholesaler_settlement"
        DROP CONSTRAINT "chk_finance_settlement_early_payment",
        DROP COLUMN "early_payment_amount"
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
