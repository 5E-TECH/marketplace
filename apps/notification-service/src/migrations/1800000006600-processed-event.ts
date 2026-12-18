import { MigrationInterface, QueryRunner } from 'typeorm';
import { processedEventTableSql } from '@app/common';

/**
 * BE-66: `notification.processed_event` — lid-sotuv hodisalari (`fraud.measure.applied`, `lead.callback.reminder`)
 * `processOnce` bilan `eventId` bo‘yicha bir marta ishlanadi: belgi va xabar bitta tranzaksiyada.
 */
export class NotificationProcessedEvent1800000006600 implements MigrationInterface {
  name = 'NotificationProcessedEvent1800000006600';

  async up(q: QueryRunner): Promise<void> {
    await q.query(processedEventTableSql('notification'));
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "notification"."processed_event"`);
  }
}
