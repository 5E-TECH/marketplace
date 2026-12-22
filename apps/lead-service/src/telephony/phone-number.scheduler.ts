import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import {
  emitWithin,
  PHONE_NUMBER_ALERT_EVENT,
  publishOutboxEventSoon,
  RmqClient,
} from '@app/common';
import {
  PHONE_NUMBER_CHECK_JOB,
  PhoneNumberCheckService,
} from './phone-number-check.service';

/**
 * BE-93 (TEL-15): raqamlarning kunlik tekshiruvi — Toshkent 04:40 [taklif]. Keyingi soatlarda ham uradi, lekin kuniga
 * bir marta ishlaydi: 04:40 da servis o‘chiq yoki baza xato bergan bo‘lsa, o‘sha kuni keyinroq bajariladi.
 */
@Injectable()
export class PhoneNumberScheduler {
  private readonly logger = new Logger(PhoneNumberScheduler.name);

  constructor(
    private readonly db: DataSource,
    private readonly checks: PhoneNumberCheckService,
    private readonly config: ConfigService,
    @Inject(RmqClient.NOTIFICATION) private readonly notification: ClientProxy,
  ) {}

  @Cron('40 4-23 * * *', {
    name: PHONE_NUMBER_CHECK_JOB,
    timeZone: 'Asia/Tashkent',
    waitForCompletion: true,
  })
  async daily(): Promise<void> {
    try {
      const result = await this.checks.runDaily();
      if (result && Object.values(result).some(Boolean))
        this.logger.log(
          `Raqamlar tekshiruvi: ${result.checked} ta, spam ${result.spam}, almashtirildi ${result.replaced}, almashtirilmadi ${result.failed}, tekshirilmadi ${result.errors}`,
        );
    } catch (error) {
      this.logger.error(
        `Raqamlar tekshiruvi xato: ${(error as Error).message}`,
      );
    }
  }

  /**
   * `telephony.number.alert` → notification-service. Umumiy `LeadOutboxRelayService` faqat `LEAD_EVENTS` ni yuboradi;
   * bu hodisa o‘z yo‘li bilan, lekin o‘sha `LEAD_OUTBOX_RELAY=on` bilan. Bir nechta nusxada ham bir marta (qator qulfi).
   */
  @Cron(CronExpression.EVERY_10_SECONDS, {
    name: 'lead-phone-number-alerts',
    waitForCompletion: true,
  })
  async relayAlerts(): Promise<void> {
    if (this.config.get<string>('LEAD_OUTBOX_RELAY') !== 'on') return;
    try {
      const rows = (await this.db.query(
        `SELECT e.id::text AS id FROM lead.outbox_event e WHERE e.event_type = $1 AND e.status = 'PENDING'
          ORDER BY e.id LIMIT 20`,
        [PHONE_NUMBER_ALERT_EVENT],
      )) as Array<{ id: string }>;
      for (const { id } of rows)
        await publishOutboxEventSoon(this.db, 'lead', id, (event) =>
          emitWithin(this.notification, event.eventType, event.payload),
        );
    } catch (error) {
      this.logger.warn(
        `Raqam xabari yuborilmadi — qayta uriniladi: ${(error as Error).message}`,
      );
    }
  }
}
