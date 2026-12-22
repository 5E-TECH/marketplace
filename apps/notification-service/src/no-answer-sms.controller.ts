import { Controller, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventPattern, Payload } from '@nestjs/microservices';
import { isLeadBigintId, LEAD_EVENTS, LeadNoAnswerSmsEvent } from '@app/common';
import { NotificationChannel } from './entities/notification-delivery.entity';
import { NO_ANSWER_SMS, noAnswerSmsText } from './no-answer-sms';
import { EVENT_CONSUMERS, NotificationService } from './notification.service';

const PHONE = /^\+998\d{9}$/;

/**
 * BE-49 (13-qoida): `lead.no-answer.sms` → mijozga bir martalik SMS. BE-24 dagi mijoz SMS yo‘li (`NotificationService`,
 * `SMS_WEBHOOK_URL` adapteri): provayder xatosida qayta urinish (24 soatgacha), 21:00–09:00 (Toshkent) da kutadi va
 * oyna ochilganda ketadi (`sms-quiet-hours`). Bir lidga bitta SMS: `dedupeKey = lead-no-answer:<lid>` — takror hodisa
 * yoki boshqa `eventId` bilan kelgan hodisa ham ikkinchi SMS bermaydi (TC4). Lid holatiga ta’sir qilmaydi (TC5).
 * Noto‘g‘ri hodisa logga yoziladi va tashlanadi.
 */
@Controller()
export class NoAnswerSmsController {
  private readonly logger = new Logger(NoAnswerSmsController.name);

  constructor(
    private readonly notifications: NotificationService,
    private readonly config: ConfigService,
  ) {}

  @EventPattern(LEAD_EVENTS.NO_ANSWER_SMS)
  async onNoAnswer(@Payload() event: LeadNoAnswerSmsEvent): Promise<void> {
    const leadId = String(event?.leadId ?? '');
    const phone = String(event?.phone ?? '');
    if (!isLeadBigintId(leadId) || !PHONE.test(phone)) {
      this.logger.warn(
        `13-qoida SMS: hodisa noto‘g‘ri (lid ${String(event?.leadId)})`,
      );
      return;
    }
    await this.notifications.createForEvent(
      { consumer: EVENT_CONSUMERS.LEAD_NO_ANSWER_SMS, eventId: event.eventId },
      [
        {
          recipient: {
            userId: null,
            phone,
            channels: [NotificationChannel.SMS],
          },
          type: NO_ANSWER_SMS.type,
          title: NO_ANSWER_SMS.title,
          body: noAnswerSmsText(
            this.config.get<string>('CUSTOMER_SUPPORT_PHONE'),
          ),
          data: { leadId, at: event.at ?? null },
          dedupeKey: `lead-no-answer:${leadId}`,
        },
      ],
    );
  }
}
