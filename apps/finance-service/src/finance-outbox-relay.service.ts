import { Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  BALANCE_CHECK_MISMATCH_EVENT,
  COD_RECONCILIATION_MISMATCH_EVENT,
  ELCHI_CHECK_MISMATCH_EVENT,
  NotificationOutboxRelay,
  OutboxService,
  RmqClient,
  SETTLEMENT_PAID_EVENT,
  TURNOVER_THRESHOLD_EVENT,
  WITHDRAWAL_CONFLICT_EVENT,
  WITHDRAWAL_FAILED_EVENT,
  WITHDRAWAL_OVERDUE_EVENT,
  WITHDRAWAL_PAID_EVENT,
} from '@app/common';

/** `finance.outbox_event` sxemasi (`recordOutboxEvent`). */
export const FINANCE_OUTBOX = 'finance';

/** BE-68: finance outboxidan notification-service ga ketadigan hodisalar. */
export const FINANCE_NOTIFICATION_EVENTS: ReadonlySet<string> = new Set([
  WITHDRAWAL_PAID_EVENT,
  WITHDRAWAL_FAILED_EVENT,
  WITHDRAWAL_CONFLICT_EVENT,
  WITHDRAWAL_OVERDUE_EVENT,
  SETTLEMENT_PAID_EVENT,
  ELCHI_CHECK_MISMATCH_EVENT,
  COD_RECONCILIATION_MISMATCH_EVENT,
  BALANCE_CHECK_MISMATCH_EVENT, // BE-74
  TURNOVER_THRESHOLD_EVENT, // BE-104
]);

/**
 * BE-68 (TZ T5 «Qoidalar»): pul yechish, optovik to‘lovi va sverka xabarlari biznes tranzaksiyasi bilan
 * `finance.outbox_event` ga yoziladi; relay har 10 s da `notification_queue_v2` ga yuboradi. RabbitMQ uzilsa hodisa
 * `PENDING` da kutadi va broker qaytgach ketadi (TC1); bir nechta nusxada ham bir marta (SKIP LOCKED).
 */
@Injectable()
export class FinanceOutboxRelayService extends NotificationOutboxRelay {
  constructor(
    outbox: OutboxService,
    @Inject(RmqClient.NOTIFICATION) notifications: ClientProxy,
  ) {
    super(outbox, notifications, FINANCE_NOTIFICATION_EVENTS);
  }

  @Cron(CronExpression.EVERY_10_SECONDS, {
    name: 'finance-outbox-relay',
    waitForCompletion: true,
  })
  relayPending(): Promise<number> {
    return this.relay();
  }
}
