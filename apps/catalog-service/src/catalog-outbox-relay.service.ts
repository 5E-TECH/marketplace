import { Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  BASE_PRICE_REVIEWED_EVENT,
  NotificationOutboxRelay,
  OutboxService,
  RmqClient,
  WHOLESALER_CHANGE_REQUESTED_EVENT,
  WHOLESALER_CHANGE_REVIEWED_EVENT,
} from '@app/common';
import { PRICE_ORANGE_EVENT } from './pricing.service';

/** BE-68: catalog outboxidan notification-service ga ketadigan hodisalar. */
export const CATALOG_NOTIFICATION_EVENTS: ReadonlySet<string> = new Set([
  PRICE_ORANGE_EVENT,
  WHOLESALER_CHANGE_REQUESTED_EVENT,
  WHOLESALER_CHANGE_REVIEWED_EVENT,
  // BE-100: bazaviy narx so‘rovi qarori — optovik va sotuvchilarga
  BASE_PRICE_REVIEWED_EVENT,
]);

/**
 * BE-68 (TZ T5 «Qoidalar»): to‘q sariq narx qarori, optovik rekvizit/bank so‘rovi va (BE-100) bazaviy narx so‘rovi
 * qarori bilan bitta tranzaksiyada
 * `catalog.outbox_event` ga yozilgan hodisani har 10 s da `notification_queue_v2` ga yuboradi. RabbitMQ yoki notification-service ishlamasa hodisa
 * yo‘qolmaydi (TC4); bir nechta nusxada ham bir marta (SKIP LOCKED, BE-03).
 */
@Injectable()
export class CatalogOutboxRelayService extends NotificationOutboxRelay {
  constructor(
    outbox: OutboxService,
    @Inject(RmqClient.NOTIFICATION) notifications: ClientProxy,
  ) {
    super(outbox, notifications, CATALOG_NOTIFICATION_EVENTS);
  }

  @Cron(CronExpression.EVERY_10_SECONDS, {
    name: 'catalog-outbox-relay',
    waitForCompletion: true,
  })
  relayPending(): Promise<number> {
    return this.relay();
  }
}
