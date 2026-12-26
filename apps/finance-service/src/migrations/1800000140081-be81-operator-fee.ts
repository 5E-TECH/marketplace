import { MigrationInterface, QueryRunner } from 'typeorm';

/** 1800000120000 dan keyingi hisob, jurnal (8 ta) va qator (18 ta) turlari. */
const ACCOUNT_TYPES = `'PLATFORM_SERVICE','CALL_CENTER','WHOLESALER','AFFILIATE','ELCHI','TAX','COD_CLEARING'`;
/** Yangi tur — sotuvchidan keyin (`FinanceAccountType` dagi ko‘rsatish tartibi). */
const NEW_ACCOUNT_TYPES = ACCOUNT_TYPES.replace(
  `'AFFILIATE'`,
  `'AFFILIATE','OPERATOR'`,
);
const JOURNAL_KINDS = `'ORDER_DELIVERED','ORDER_REFUSED','ORDER_REVERSAL','ELCHI_SETTLEMENT','WITHDRAWAL_PAID',
           'WHOLESALER_PAID','STORAGE_FEE','EARLY_PAYMENT'`;
const LINE_KINDS = `'WHOLESALER_BASE','AFFILIATE_FEE','AFFILIATE_MARKUP','CALL_CENTER_FEE',
           'PLATFORM_SERVICE','PLATFORM_MARKUP','HIDDEN_DELIVERY','REFUSAL_FEE',
           'COD_RECEIVABLE','ELCHI_KEPT','WITHDRAWAL','WITHDRAWAL_TAX','WITHDRAWAL_NET',
           'WHOLESALER_PAYOUT','DELIVERY_ROUNDING','STORAGE_FEE','EARLY_PAYMENT','EARLY_PAYMENT_FEE'`;

/**
 * BE-81 (TZ 1-bo‘lim 7-qaror; ega qarori 2026-12-23): YaTT operator haqi.
 * - ledger: OPERATOR hisobi (egasi — operator) va `OPERATOR_FEE` jurnali (CALL_CENTER −haq, OPERATOR +haq);
 * - operator_fee — buyurtma bo‘yicha haq qarori: summa yetkazilgan paytda, ish turi identity javobi bilan muhrlanadi;
 * - withdrawal_request: `owner_type` (sotuvchi yoki operator), soliq stavkasi, operatorning to‘lov ma’lumoti (ism, STIR) va
 *   so‘rovni operator o‘rniga ochgan xodim. Kunlik cheklov — egasi turi bilan.
 * Haq summasi (`operator_order_fee`) bu yerda QO‘YILMAYDI: superadmin kiritmaguncha 0.
 */
export class Be81OperatorFee1800000140081 implements MigrationInterface {
  name = 'Be81OperatorFee1800000140081';

  async up(q: QueryRunner): Promise<void> {
    // DROP/ADD CONSTRAINT — ACCESS EXCLUSIVE qulf: ledger yozuvlarini uzoq to‘smasin, 5 s da to‘xtasin
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(`
      ALTER TABLE "finance"."account"
        DROP CONSTRAINT "chk_finance_account_type",
        ADD CONSTRAINT "chk_finance_account_type" CHECK ("type" IN (${NEW_ACCOUNT_TYPES})),
        DROP CONSTRAINT "chk_finance_account_owner",
        ADD CONSTRAINT "chk_finance_account_owner"
          CHECK (("type" IN ('WHOLESALER','AFFILIATE','OPERATOR')) = ("owner_id" <> ''))
    `);
    await q.query(`
      ALTER TABLE "finance"."journal"
        DROP CONSTRAINT "chk_finance_journal_kind",
        ADD CONSTRAINT "chk_finance_journal_kind" CHECK ("kind" IN (${JOURNAL_KINDS},'OPERATOR_FEE'))
    `);
    await q.query(`
      ALTER TABLE "finance"."ledger_entry"
        DROP CONSTRAINT "chk_finance_entry_line_kind",
        ADD CONSTRAINT "chk_finance_entry_line_kind" CHECK ("line_kind" IN (${LINE_KINDS},'OPERATOR_FEE'))
    `);
    await q.query(`
      CREATE TABLE "finance"."operator_fee" (
        "order_id" VARCHAR(64) PRIMARY KEY,
        "operator_id" VARCHAR(64) NOT NULL,
        "confirmed_at" TIMESTAMPTZ NOT NULL,
        "delivered_at" TIMESTAMPTZ NOT NULL,
        "amount" BIGINT NOT NULL,
        "employment" VARCHAR(10),
        "status" VARCHAR(10) NOT NULL DEFAULT 'PENDING',
        "journal_id" BIGINT REFERENCES "finance"."journal"("id"),
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "resolved_at" TIMESTAMPTZ,
        CONSTRAINT "chk_finance_operator_fee_amount" CHECK ("amount" > 0),
        CONSTRAINT "chk_finance_operator_fee_employment"
          CHECK ("employment" IS NULL OR "employment" IN ('STAFF','FREELANCE')),
        CONSTRAINT "chk_finance_operator_fee_status"
          CHECK ("status" IN ('PENDING','RECORDED','SKIPPED','RETURNED')),
        CONSTRAINT "chk_finance_operator_fee_resolved" CHECK (("status" = 'PENDING') = ("resolved_at" IS NULL)),
        CONSTRAINT "chk_finance_operator_fee_journal" CHECK (("status" = 'RECORDED') = ("journal_id" IS NOT NULL)),
        CONSTRAINT "chk_finance_operator_fee_recorded"
          CHECK ("status" <> 'RECORDED' OR "employment" = 'FREELANCE')
      )
    `);
    await q.query(
      `CREATE INDEX "idx_finance_operator_fee_pending" ON "finance"."operator_fee" ("created_at") WHERE "status" = 'PENDING'`,
    );
    await q.query(`
      ALTER TABLE "finance"."withdrawal_request"
        ADD COLUMN "owner_type" VARCHAR(10) NOT NULL DEFAULT 'AFFILIATE',
        ADD COLUMN "tax_percent" SMALLINT NOT NULL DEFAULT 1,
        ADD COLUMN "payee_name" VARCHAR(201),
        ADD COLUMN "payee_tin" VARCHAR(9),
        ADD COLUMN "requested_by" VARCHAR(64),
        ADD COLUMN "comment" VARCHAR(500),
        ADD CONSTRAINT "chk_finance_withdrawal_owner_type" CHECK ("owner_type" IN ('AFFILIATE','OPERATOR')),
        ADD CONSTRAINT "chk_finance_withdrawal_tax_percent" CHECK ("tax_percent" IN (0, 1)),
        ADD CONSTRAINT "chk_finance_withdrawal_payee"
          CHECK ("owner_type" <> 'OPERATOR' OR ("payee_name" IS NOT NULL AND "payee_tin" IS NOT NULL)),
        ADD CONSTRAINT "chk_finance_withdrawal_requested_by"
          CHECK ("requested_by" IS NULL OR ("owner_type" = 'OPERATOR' AND "comment" IS NOT NULL)),
        ADD CONSTRAINT "chk_finance_withdrawal_operator_manual"
          CHECK ("owner_type" <> 'OPERATOR' OR "payout_mode" IS DISTINCT FROM 'CARD')
    `);
    await q.query(`DROP INDEX "finance"."uq_finance_withdrawal_daily"`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_finance_withdrawal_daily"
        ON "finance"."withdrawal_request" ("affiliate_id", "owner_type", "request_day")
      WHERE "status" NOT IN ('REJECTED', 'FAILED')
    `);
    await q.query(`
      INSERT INTO "finance"."setting" ("key", "value", "effective_from", "changed_by")
      VALUES ('operator_withdrawal_tax_percent', 1, '2026-01-01T00:00:00Z', 'migration BE-81')
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    // Pul yozuvlari o‘chirilmaydi: operatorga haq yozilgan yoki so‘rovi bo‘lsa orqaga qaytmaydi
    const [used] = (await q.query(
      `SELECT 1 FROM "finance"."account" WHERE "type" = 'OPERATOR'
       UNION ALL SELECT 1 FROM "finance"."operator_fee" WHERE "status" = 'PENDING'
       UNION ALL SELECT 1 FROM "finance"."withdrawal_request" WHERE "owner_type" = 'OPERATOR' LIMIT 1`,
    )) as unknown[];
    if (used)
      throw new Error(
        'YaTT operator haqi yozilgan — migratsiyani orqaga qaytarib bo‘lmaydi (pul yozuvlari o‘chirilmaydi)',
      );
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(
      `DELETE FROM "finance"."setting" WHERE "key" IN ('operator_order_fee', 'operator_withdrawal_tax_percent')`,
    );
    await q.query(`DROP INDEX "finance"."uq_finance_withdrawal_daily"`);
    await q.query(`
      ALTER TABLE "finance"."withdrawal_request"
        DROP COLUMN "comment",
        DROP COLUMN "requested_by",
        DROP COLUMN "payee_tin",
        DROP COLUMN "payee_name",
        DROP COLUMN "tax_percent",
        DROP COLUMN "owner_type"
    `);
    await q.query(`
      CREATE UNIQUE INDEX "uq_finance_withdrawal_daily" ON "finance"."withdrawal_request" ("affiliate_id", "request_day")
      WHERE "status" NOT IN ('REJECTED', 'FAILED')
    `);
    await q.query(`DROP TABLE "finance"."operator_fee"`);
    await q.query(`
      ALTER TABLE "finance"."ledger_entry"
        DROP CONSTRAINT "chk_finance_entry_line_kind",
        ADD CONSTRAINT "chk_finance_entry_line_kind" CHECK ("line_kind" IN (${LINE_KINDS}))
    `);
    await q.query(`
      ALTER TABLE "finance"."journal"
        DROP CONSTRAINT "chk_finance_journal_kind",
        ADD CONSTRAINT "chk_finance_journal_kind" CHECK ("kind" IN (${JOURNAL_KINDS}))
    `);
    await q.query(`
      ALTER TABLE "finance"."account"
        DROP CONSTRAINT "chk_finance_account_owner",
        ADD CONSTRAINT "chk_finance_account_owner"
          CHECK (("type" IN ('WHOLESALER','AFFILIATE')) = ("owner_id" <> '')),
        DROP CONSTRAINT "chk_finance_account_type",
        ADD CONSTRAINT "chk_finance_account_type" CHECK ("type" IN (${ACCOUNT_TYPES}))
    `);
  }
}
