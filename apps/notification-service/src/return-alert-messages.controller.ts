import { Controller, Inject, Logger } from '@nestjs/common';
import { ClientProxy, EventPattern, Payload } from '@nestjs/microservices';
import {
  plainText,
  RETURN_PARCEL_ALERT_EVENT,
  ReturnParcelAlertEvent,
  RmqClient,
  sendRpc,
} from '@app/common';
import { NotificationService } from './notification.service';

/** Xabar matnida kod uzunligi (kod skanerdan keladi — matnni buzmasin). */
const CODE_MAX = 64;

/**
 * BE-25 (FE-18 §4.3): omborchi qaytganlar qabulida ro‘yxatda yo‘q posilkani chetga qo‘ydi va «Adminga xabar berish»
 * ni bosdi — har faol admin va superadminga panel xabari (SMS yo‘q). Bitta xabarga har qabul qiluvchiga bitta
 * (`dedupeKey`); faol admin yo‘q — log; identity javob bermasa — xato (qayta urinish).
 */
@Controller()
export class ReturnAlertMessagesController {
  private readonly logger = new Logger(ReturnAlertMessagesController.name);

  constructor(
    private readonly notifications: NotificationService,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @EventPattern(RETURN_PARCEL_ALERT_EVENT)
  async onAlert(@Payload() event: ReturnParcelAlertEvent): Promise<void> {
    const alertId = String(event?.alertId ?? '');
    const code = plainText(String(event?.code ?? ''), CODE_MAX);
    if (!/^[1-9]\d{0,18}$/.test(alertId) || !code) {
      this.logger.warn(
        `${RETURN_PARCEL_ALERT_EVENT} tashlandi: hodisa buzilgan`,
      );
      return;
    }
    const staff = new Set<string>();
    for (const role of ['ADMIN', 'SUPERADMIN'])
      for (const user of await sendRpc<Array<{ id: string }>>(
        this.identity,
        { cmd: 'identity.user.active-by-role' },
        { role },
      ))
        staff.add(String(user.id));
    if (!staff.size) {
      this.logger.warn(`Ro‘yxatda yo‘q posilka ${alertId}: faol admin yo‘q`);
      return;
    }
    const order = event.orderId ? ` (buyurtma L-${event.orderId})` : '';
    for (const userId of staff)
      await this.notifications.create({
        recipient: { userId, channels: [] },
        type: 'return_parcel_alert',
        title: 'Qaytganlar: ro‘yxatda yo‘q posilka',
        body: `Omborchi Elchi kuryeridan kelgan, qaytish ro‘yxatida yo‘q posilkani chetga qo‘ydi: kod ${code}${order}. Ombor → Qaytganlar.`,
        data: {
          alertId,
          code,
          orderId: event.orderId ?? null,
          receiptId: event.receiptId ?? null,
        },
        dedupeKey: `return-parcel-alert:${alertId}:user:${userId}`,
      });
  }
}
