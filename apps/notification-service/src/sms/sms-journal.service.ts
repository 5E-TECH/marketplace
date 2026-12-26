import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { maskPhone, SmsDeliveryStatusEvent } from '@app/common';
import { DeliveryReceipt } from '../adapters/notification-adapter';
import { SmsMessageStatus } from '../entities/sms-message.entity';

/**
 * Provayder holati → jurnal holati. Ro‘yxatda yo‘q (NEW, STORED, ACCEPTED, ENROUTE, PARTDELIVERED, UNKNOWN …) — hali
 * yakuniy emas, `SENT` da qoladi.
 */
const FINAL_STATUSES: ReadonlyMap<string, SmsMessageStatus> = new Map([
  ['DELIVRD', SmsMessageStatus.DELIVERED],
  ['DELIVERED', SmsMessageStatus.DELIVERED],
  ['UNDELIV', SmsMessageStatus.UNDELIVERED],
  ['UNDELIVERABLE', SmsMessageStatus.UNDELIVERED],
  ['EXPIRED', SmsMessageStatus.UNDELIVERED],
  ['REJECTD', SmsMessageStatus.UNDELIVERED],
  ['REJECTED', SmsMessageStatus.UNDELIVERED],
  ['DELETED', SmsMessageStatus.UNDELIVERED],
]);

/** BE-71: `notification.sms_message` — yuborilgan SMS lar va ularning yetkazish holati. */
@Injectable()
export class SmsJournalService {
  private readonly logger = new Logger(SmsJournalService.name);

  constructor(private readonly dataSource: DataSource) {}

  /**
   * Provayder qabul qildi. Jurnal yozilmasa ham xato tashlanmaydi: SMS ketgan, qayta urinish uni ikkinchi marta
   * yuborardi. Callback qatordan oldin kelgan bo‘lsa — holat saqlanadi, qolgan maydonlar to‘ldiriladi.
   */
  async sent(
    receipt: DeliveryReceipt,
    sms: { kind: string; phone: string; deliveryId?: string | null },
  ): Promise<void> {
    try {
      await this.dataSource.query(
        `INSERT INTO notification.sms_message
           (provider, provider_message_id, kind, delivery_id, phone_masked)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (provider, provider_message_id) DO UPDATE
           SET kind = EXCLUDED.kind, delivery_id = EXCLUDED.delivery_id,
               phone_masked = EXCLUDED.phone_masked, updated_at = now()`,
        [
          receipt.provider,
          receipt.messageId,
          sms.kind.slice(0, 50),
          sms.deliveryId ?? null,
          maskPhone(sms.phone),
        ],
      );
    } catch (error) {
      this.logger.error(
        `SMS jurnaliga yozilmadi (${sms.kind}): ${(error as Error).message}`,
      );
    }
  }

  /**
   * Yetkazish holati. Takror va kechikkan callback xavfsiz: yakuniy holat oraliqqa qaytmaydi. Ko‘p bo‘lakli SMS ning
   * bitta bo‘lagi yetmasa — butun SMS yetkazilmagan [taklif], shuning uchun UNDELIVERED o‘zgarmaydi.
   */
  async status(event: SmsDeliveryStatusEvent): Promise<void> {
    const status = FINAL_STATUSES.get(event.status) ?? SmsMessageStatus.SENT;
    const [row] = await this.dataSource.query<
      Array<{ kind: string | null; masked: string | null }>
    >(
      `INSERT INTO notification.sms_message AS m
         (provider, provider_message_id, status, provider_status, status_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (provider, provider_message_id) DO UPDATE
         SET status = EXCLUDED.status, provider_status = EXCLUDED.provider_status,
             status_at = EXCLUDED.status_at, updated_at = now()
         WHERE m.status = 'SENT' OR (m.status = 'DELIVERED' AND EXCLUDED.status = 'UNDELIVERED')
       RETURNING m.kind, m.phone_masked AS masked`,
      [event.provider, event.messageId, status, event.status, event.receivedAt],
    );
    if (row && status === SmsMessageStatus.UNDELIVERED)
      this.logger.warn(
        `SMS yetkazilmadi (${row.kind ?? 'turi noma’lum'}, ${row.masked ?? 'raqam noma’lum'}): ${event.provider} ${event.status}`,
      );
  }
}
