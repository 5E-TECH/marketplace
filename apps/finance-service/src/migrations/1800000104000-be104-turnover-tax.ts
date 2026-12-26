import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-104 (TZ 6.8 MOL-8; ega qarori 2026-12-23): aylanma solig‘i va QQS chegarasi sozlamalari (`finance.setting`, versiyali)
 * va yillik tushum ogohlantirishi belgisi — yil PRIMARY KEY: xabar bitta yilda bir marta.
 */
export class Be104TurnoverTax1800000104000 implements MigrationInterface {
  name = 'Be104TurnoverTax1800000104000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "finance"."turnover_alert" (
        "year" SMALLINT PRIMARY KEY,
        "revenue" BIGINT NOT NULL,
        "limit_amount" BIGINT NOT NULL,
        "warning_percent" SMALLINT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await q.query(`
      INSERT INTO "finance"."setting" ("key", "value", "effective_from", "changed_by")
      VALUES ('turnover_tax_percent', 4, '2026-01-01T00:00:00+05:00', 'migration BE-104'),
             ('vat_turnover_limit', 5000000000, '2026-01-01T00:00:00+05:00', 'migration BE-104'),
             ('vat_warning_percent', 80, '2026-01-01T00:00:00+05:00', 'migration BE-104')
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    // superadmin kiritgan qiymatlar qoladi (eski kod ularni o‘qimaydi)
    await q.query(
      `DELETE FROM "finance"."setting" WHERE "changed_by" = 'migration BE-104'`,
    );
    await q.query(`DROP TABLE "finance"."turnover_alert"`);
  }
}
