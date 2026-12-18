import { Controller, Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy, EventPattern, Payload } from '@nestjs/microservices';
import {
  CallbackReminderEvent,
  FraudMeasureEvent,
  isLeadBigintId,
  LEAD_EVENTS,
  RmqClient,
  sendRpc,
} from '@app/common';
import { NotificationChannel } from './entities/notification-delivery.entity';
import {
  callbackReminderMessage,
  fraudMeasureMessage,
  SMS_MEASURES,
  streamCodeOf,
} from './lead-messages';
import { NotificationService } from './notification.service';

const LOGIN_PHONE = /^\+998\d{9}$/;
const EVENT_ID = /^[A-Za-z0-9_.:-]{1,200}$/;
const idOf = (value: unknown): string | null =>
  isLeadBigintId(String(value ?? '')) ? String(value) : null;
const eventIdOf = (value: unknown): string | null =>
  typeof value === 'string' && EVENT_ID.test(value) ? value : null;

/** `processed_event` iste’molchilari (bir `eventId` — bir marta). */
export const LEAD_MESSAGE_CONSUMERS = {
  FRAUD_MEASURE: 'notification.fraud-measure',
  CALLBACK_REMINDER: 'notification.callback-reminder',
} as const;

/**
 * BE-66 (TZ 6.12, 7-bo‘lim; 5-bo‘lim 8-qoida): lid-sotuv hodisalari qabul qiluvchisi.
 * - `fraud.measure.applied` → sotuvchiga kabinet xabari: chora turi va sabab. Sahifani to‘xtatish yoki bloklashda SMS
 *   ham — faqat `FRAUD_MEASURE_SMS=on` bo‘lsa (ega hali tasdiqlamagan [taklif], sukut o‘chiq); SMS kirish raqamiga,
 *   qisqa matn (sabab kabinetda), alohida xabar `user_id` siz (kabinet ro‘yxatida ikki marta chiqmasin).
 * - `lead.callback.reminder` → operatorga panel xabari: lid raqami va qo‘ng‘iroq vaqti.
 * Ikkalasi `processOnce` bilan `eventId` bo‘yicha bir marta: takror hodisa ikkinchi xabar yaratmaydi (TC2, TC7).
 * Noto‘g‘ri hodisa logga yoziladi va tashlanadi (DLQ ga emas).
 */
@Controller()
export class LeadMessagesController {
  private readonly logger = new Logger(LeadMessagesController.name);

  constructor(
    private readonly notifications: NotificationService,
    private readonly config: ConfigService,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @EventPattern(LEAD_EVENTS.FRAUD_MEASURE)
  async onFraudMeasure(@Payload() event: FraudMeasureEvent): Promise<void> {
    const eventId = eventIdOf(event?.eventId);
    const affiliateId = idOf(event?.affiliateId);
    const message = event ? fraudMeasureMessage(event) : null;
    if (!eventId || !affiliateId || !message) {
      this.logger.warn(
        `fraud.measure.applied tashlandi: eventId, affiliateId yoki chora noto‘g‘ri (${String(event?.eventId)}, ${String(event?.action)})`,
      );
      return;
    }
    const streamId = idOf(event.streamId);
    const data = {
      action: event.action,
      streamId,
      streamCode: streamCodeOf(event.streamCode),
    };
    const phone =
      message.sms &&
      SMS_MEASURES.includes(event.action as never) &&
      this.smsEnabled()
        ? await this.loginPhone(affiliateId)
        : null;
    const created = await this.notifications.createOnce(
      { consumer: LEAD_MESSAGE_CONSUMERS.FRAUD_MEASURE, eventId },
      [
        {
          recipient: { userId: affiliateId, channels: [] },
          type: 'fraud_measure',
          title: message.title,
          body: message.body,
          data,
        },
        ...(phone && message.sms
          ? [
              {
                recipient: {
                  userId: null,
                  phone,
                  channels: [NotificationChannel.SMS],
                },
                type: 'fraud_measure_sms',
                title: message.title,
                body: message.sms,
                data: { ...data, affiliateId },
              },
            ]
          : []),
      ],
    );
    if (!created)
      this.logger.log(`fraud.measure.applied ${eventId}: takror — tashlandi`);
  }

  @EventPattern(LEAD_EVENTS.CALLBACK_REMINDER)
  async onCallbackReminder(
    @Payload() event: CallbackReminderEvent,
  ): Promise<void> {
    const eventId = eventIdOf(event?.eventId);
    const leadId = idOf(event?.leadId);
    const operatorId = idOf(event?.operatorId);
    if (!eventId || !leadId || !operatorId) {
      this.logger.warn(
        `lead.callback.reminder tashlandi: eventId, leadId yoki operatorId noto‘g‘ri (${String(event?.eventId)})`,
      );
      return;
    }
    const at = new Date(String(event.callbackAt ?? ''));
    const created = await this.notifications.createOnce(
      { consumer: LEAD_MESSAGE_CONSUMERS.CALLBACK_REMINDER, eventId },
      [
        {
          recipient: { userId: operatorId, channels: [] },
          type: 'lead_callback_reminder',
          ...callbackReminderMessage({ leadId, callbackAt: event.callbackAt }),
          data: {
            leadId,
            callbackAt: Number.isNaN(at.getTime()) ? null : at.toISOString(),
          },
        },
      ],
    );
    if (!created)
      this.logger.log(`lead.callback.reminder ${eventId}: takror — tashlandi`);
  }

  /** Chora SMS i — ega tasdiqlaguncha o‘chiq (sukut); `on` yoki `true` bo‘lsa yoqiladi. */
  private smsEnabled(): boolean {
    const flag = String(this.config.get<string>('FRAUD_MEASURE_SMS') ?? '')
      .trim()
      .toLowerCase();
    return flag === 'on' || flag === 'true';
  }

  /**
   * Sotuvchining kirish raqami (identity). SMS — qo‘shimcha kanal: topilmasa yoki identity javob bermasa SMS
   * yuborilmaydi, kabinet xabari baribir yoziladi (hodisa DLQ ga tushmaydi).
   */
  private async loginPhone(userId: string): Promise<string | null> {
    try {
      const user = await sendRpc<{ phone?: string | null }>(
        this.identity,
        { cmd: 'identity.user.admin-get' },
        { userId },
      );
      const phone = String(user?.phone ?? '');
      return LOGIN_PHONE.test(phone) ? phone : null;
    } catch (error) {
      this.logger.warn(
        `Chora SMS i: sotuvchi ${userId} raqami olinmadi — faqat kabinet xabari (${(error as Error)?.message})`,
      );
      return null;
    }
  }
}
