import { BadRequestException, Controller, UseFilters } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { DataSource } from 'typeorm';
import {
  CUSTOMER_MARKETING_NOTIFICATION_TYPE,
  CUSTOMER_MARKETING_RPC,
  CUSTOMER_MARKETING_STATUS_MAX,
  CustomerMarketingSmsInput,
  customerMarketingSmsEnabled,
  CustomerMarketingSmsState,
  CustomerMarketingSmsStatus,
  RpcHttpExceptionFilter,
} from '@app/common';
import { NotificationChannel } from './entities/notification-delivery.entity';
import { EVENT_CONSUMERS, NotificationService } from './notification.service';

const KEY = /^[a-z0-9:-]{1,100}$/;
const PHONE = /^\+998\d{9}$/;
const MAX_TEXT = 1_000;

/**
 * BE-109: mijozga reklama SMS i (lead-service kampaniyasi). SMS kalit bo‘yicha bir marta yaratiladi (`createOnce`):
 * takror so‘rov yangi SMS yaratmaydi, mavjudining holatini qaytaradi. Rozilik, 09:00–18:00 oynasi va ko‘pi bilan bir
 * marta yuborish — `NotificationService` da (`customer_marketing` turi).
 */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class CustomerMarketingController {
  constructor(
    private readonly notifications: NotificationService,
    private readonly db: DataSource,
    private readonly config: ConfigService,
  ) {}

  /** null — SMS yaratilmadi: reklama o‘chiq, SMS provayderi yo‘q yoki so‘rov kech keldi. */
  @MessagePattern({ cmd: CUSTOMER_MARKETING_RPC.SEND })
  async send(
    @Payload() input: CustomerMarketingSmsInput,
  ): Promise<CustomerMarketingSmsStatus | null> {
    const key = String(input?.key ?? '');
    const phone = String(input?.phone ?? '');
    const text = String(input?.text ?? '').trim();
    const sendBefore = Date.parse(String(input?.sendBefore ?? ''));
    if (
      !KEY.test(key) ||
      !PHONE.test(phone) ||
      !text ||
      text.length > MAX_TEXT ||
      Number.isNaN(sendBefore)
    )
      throw new BadRequestException('Reklama SMS so‘rovi noto‘g‘ri');
    if (
      customerMarketingSmsEnabled(this.config) &&
      this.notifications.channelConfigured(NotificationChannel.SMS) &&
      this.notifications.clock().getTime() < sendBefore
    )
      await this.notifications.createOnce(
        { consumer: EVENT_CONSUMERS.CUSTOMER_MARKETING_SMS, eventId: key },
        [
          {
            recipient: {
              userId: null,
              phone,
              channels: [NotificationChannel.SMS],
            },
            type: CUSTOMER_MARKETING_NOTIFICATION_TYPE,
            title: 'Elchi Market',
            body: text,
            dedupeKey: dedupeKeyOf(key),
          },
        ],
      );
    return (await this.statuses({ keys: [key] }))[0] ?? null;
  }

  @MessagePattern({ cmd: CUSTOMER_MARKETING_RPC.STATUSES })
  async statuses(
    @Payload() input: { keys?: unknown },
  ): Promise<CustomerMarketingSmsStatus[]> {
    const keys = input?.keys;
    if (
      !Array.isArray(keys) ||
      keys.length > CUSTOMER_MARKETING_STATUS_MAX ||
      !keys.every((key) => typeof key === 'string' && KEY.test(key))
    )
      throw new BadRequestException('keys noto‘g‘ri');
    // Yuborish paytida qator vaqtincha FAILED turadi (`claimMarketing`) — 2 daqiqadan yangi FAILED hali yakuniy emas
    const rows = (await this.db.query(
      `SELECT n.dedupe_key AS key, d.sent_at AS "sentAt",
              CASE WHEN d.status IN ('SENT', 'SKIPPED') THEN d.status
                   WHEN d.status = 'FAILED' AND d.updated_at < now() - interval '2 minutes' THEN 'FAILED'
                   ELSE 'PENDING' END AS status
         FROM notification.notification n
         JOIN notification.notification_delivery d ON d.notification_id = n.id AND d.channel = 'sms'
        WHERE n.dedupe_key = ANY($1::varchar[]) AND n.type = $2`,
      [keys.map(dedupeKeyOf), CUSTOMER_MARKETING_NOTIFICATION_TYPE],
    )) as Array<{
      key: string;
      sentAt: Date | null;
      status: CustomerMarketingSmsState;
    }>;
    return rows.map((row) => ({
      key: row.key.slice(dedupeKeyOf('').length),
      status: row.status,
      sentAt: row.sentAt?.toISOString() ?? null,
    }));
  }
}

const dedupeKeyOf = (key: string): string => `customer-marketing:${key}`;
