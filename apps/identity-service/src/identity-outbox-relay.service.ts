import { Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  ACCOUNT_PHONE_CHANGED_EVENT,
  BACK_IN_STOCK_CONFIRMED_EVENT,
  NotificationOutboxRelay,
  OutboxMessage,
  OutboxService,
  RmqClient,
} from '@app/common';
import { OtpGuardService } from './affiliate-auth/otp-guard.service';
import {
  VERIFICATION_CODE_EVENT,
  verificationCodeMessage,
} from './verification-code-outbox';

/** BE-68: identity outboxidan notification-service ga ketadigan hodisalar. */
export const IDENTITY_NOTIFICATION_EVENTS: ReadonlySet<string> = new Set([
  VERIFICATION_CODE_EVENT,
  ACCOUNT_PHONE_CHANGED_EVENT,
  BACK_IN_STOCK_CONFIRMED_EVENT, // BE-136
]);

/**
 * BE-68 (TZ T5 «Qoidalar»): SMS kod hodisasi kod bilan bitta tranzaksiyada `identity.outbox_event` ga yoziladi va
 * commitdan keyin darhol yuboriladi (`sendVerificationCodeNow`); o‘shanda navbat ishlamagan bo‘lsa — shu relay har
 * 10 s da qayta yuboradi (kod muddati ichida). Kod outboxda shifrlangan — yuborishda ochiladi. Kirish raqami
 * almashgani (`identity.phone.changed`, eski raqamga ogohlantirish) ham shu yo‘l bilan.
 */
@Injectable()
export class IdentityOutboxRelayService extends NotificationOutboxRelay {
  constructor(
    outbox: OutboxService,
    @Inject(RmqClient.NOTIFICATION) notifications: ClientProxy,
    private readonly otp: OtpGuardService,
  ) {
    super(outbox, notifications, IDENTITY_NOTIFICATION_EVENTS);
  }

  @Cron(CronExpression.EVERY_10_SECONDS, {
    name: 'identity-outbox-relay',
    waitForCompletion: true,
  })
  relayPending(): Promise<number> {
    return this.relay();
  }

  protected message(event: OutboxMessage): unknown {
    return event.eventType === VERIFICATION_CODE_EVENT
      ? verificationCodeMessage(event, this.otp)
      : event.payload;
  }
}
