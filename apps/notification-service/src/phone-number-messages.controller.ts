import { Controller, Inject, Logger } from '@nestjs/common';
import { ClientProxy, EventPattern, Payload } from '@nestjs/microservices';
import {
  PHONE_NUMBER_ALERT_EVENT,
  PhoneNumberAlertEvent,
  PhoneNumberAlertKind,
  RmqClient,
  sendRpc,
} from '@app/common';
import { NotificationService } from './notification.service';

export const PHONE_NUMBER_ALERT_CONSUMER = 'notification.phone-number-alert';
const PHONE = /^\+998\d{9}$/;

/** Admin xabari matni [taklif]; noma’lum tur yoki yaroqsiz raqam — null. */
export function phoneNumberMessage(
  event: PhoneNumberAlertEvent,
): { title: string; body: string } | null {
  const { number, newNumber } = event;
  if (!PHONE.test(String(number ?? ''))) return null;
  const reason = event.reason ? ` ${event.reason}.` : '';
  const left =
    Number(event.usable) > 0
      ? ` Ishlatiladigan raqamlar: ${Number(event.usable)} ta.`
      : ' Ishlatiladigan raqam qolmadi — yangi raqam qo‘shing.';
  switch (event.kind) {
    case PhoneNumberAlertKind.SPAM:
      return {
        title: `Raqam spam deb belgilandi: ${number}`,
        body: `${number} yangi qo‘ng‘iroqlarda ishlatilmaydi.${reason}${left}`,
      };
    case PhoneNumberAlertKind.REPLACED:
      if (!PHONE.test(String(newNumber ?? ''))) return null;
      return {
        title: `Raqam almashtirildi: ${number}`,
        body: `Yangi raqam — ${newNumber}, to‘plamga qo‘shildi.${reason}${left}`,
      };
    case PhoneNumberAlertKind.REPLACE_FAILED:
      return {
        title: `Raqam almashtirilmadi: ${number}`,
        body: PHONE.test(String(newNumber ?? ''))
          ? `Provayder yangi raqam berdi — ${newNumber}, lekin u saqlanmadi: ${event.error || 'noma’lum xato'}. Ertaga qayta uriniladi.${reason}${left}`
          : `Provayder xatosi: ${event.error || 'noma’lum'}. To‘plamdagi raqam o‘zgarmadi, spam belgisi bilan ishlatilmaydi; ertaga qayta uriniladi.${reason}${left}`,
      };
    default:
      return null;
  }
}

/**
 * BE-93 (TZ TEL-15): telefon raqam spam deb belgilandi, almashtirildi yoki provayder almashtira olmadi — har faol admin
 * va superadminga panel xabari (SMS yo‘q). `eventId` bo‘yicha bir marta (`processOnce`).
 */
@Controller()
export class PhoneNumberMessagesController {
  private readonly logger = new Logger(PhoneNumberMessagesController.name);

  constructor(
    private readonly notifications: NotificationService,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @EventPattern(PHONE_NUMBER_ALERT_EVENT)
  async onAlert(@Payload() event: PhoneNumberAlertEvent): Promise<void> {
    const message = event?.eventId ? phoneNumberMessage(event) : null;
    if (!message) {
      this.logger.warn(
        `${PHONE_NUMBER_ALERT_EVENT} tashlandi: eventId, tur yoki raqam noto‘g‘ri (${String(event?.eventId)})`,
      );
      return;
    }
    const recipients = new Set<string>();
    for (const role of ['ADMIN', 'SUPERADMIN'])
      for (const user of await sendRpc<Array<{ id: string }>>(
        this.identity,
        { cmd: 'identity.user.active-by-role' },
        { role },
      ))
        recipients.add(String(user.id));
    if (!recipients.size) {
      this.logger.warn(
        `${PHONE_NUMBER_ALERT_EVENT} ${event.eventId}: faol admin yo‘q`,
      );
      return;
    }
    await this.notifications.createOnce(
      { consumer: PHONE_NUMBER_ALERT_CONSUMER, eventId: event.eventId },
      [...recipients].map((userId) => ({
        recipient: { userId, channels: [] },
        type: 'phone_number_alert',
        ...message,
        data: {
          kind: event.kind,
          phoneNumberId: event.phoneNumberId,
          number: event.number,
          newNumber: event.newNumber,
        },
      })),
    );
  }
}
