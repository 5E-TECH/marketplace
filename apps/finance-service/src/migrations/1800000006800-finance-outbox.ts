import { MigrationInterface, QueryRunner } from 'typeorm';
import { outboxEventTableSql } from '@app/common';

/**
 * BE-68 (TZ T5 «Qoidalar»: har hodisa o‘z tranzaksiyasida outboxga): `finance.outbox_event` — hodisa biznes yozuvi bilan
 * bitta tranzaksiyada yoziladi, relay commitdan keyin notification-service ga yuboradi (BE-03 jadvali bilan bir xil).
 */
export class FinanceOutbox1800000006800 implements MigrationInterface {
  name = 'FinanceOutbox1800000006800';

  async up(q: QueryRunner): Promise<void> {
    for (const sql of outboxEventTableSql('finance')) await q.query(sql);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "finance"."outbox_event"`);
  }
}
