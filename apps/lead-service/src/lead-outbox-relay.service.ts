import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { firstValueFrom } from 'rxjs';
import { Repository } from 'typeorm';
import {
  LEAD_EVENTS,
  OutboxEvent,
  OutboxStatus,
  RequestContext,
  RmqClient,
  runInEventContext,
} from '@app/common';

/**
 * lead-service outbox → RabbitMQ (T02:122: hodisa o‘z tranzaksiyasidagi outbox orqali; namuna
 * payment-outbox-relay.service.ts). `LEAD_OUTBOX_RELAY=on` bo‘lmaguncha yubormaydi: qabul qiluvchilar
 * (checkout — BE-18, eslatma — realtime/bildirishnoma) tayyor bo‘lguncha hodisalar PENDING da kutadi.
 */
@Injectable()
export class LeadOutboxRelayService {
  private readonly logger = new Logger(LeadOutboxRelayService.name);
  constructor(
    @InjectRepository(OutboxEvent)
    private readonly outbox: Repository<OutboxEvent>,
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
    @Inject(RmqClient.NOTIFICATION) private readonly notification: ClientProxy,
    private readonly config: ConfigService,
    @Optional()
    @Inject(RmqClient.FINANCE)
    private readonly finance?: ClientProxy,
  ) {}

  /**
   * BE-18 TC1 (tasdiqdan buyurtmagacha 1 s): tranzaksiya commit bo‘lgach darhol yuborish. Cron (10 s) — zaxira:
   * navbat yoki checkout ishlamasa hodisa PENDING da qoladi va keyingi urinishda ketadi. Parallel ishga tushsa ham
   * xavfsiz — qatorlar `SKIP LOCKED` bilan olinadi, har hodisa bir marta yuboriladi.
   *
   * BE-73: so‘rov kontekstidan tashqarida — relay boshqa so‘rovlarning hodisalarini ham yuboradi, har birining so‘rov
   * ID si o‘zida saqlangan.
   */
  trigger(): void {
    void RequestContext.detached(() => this.relay()).catch(() => undefined);
  }

  @Cron(CronExpression.EVERY_10_SECONDS, {
    name: 'lead-outbox',
    waitForCompletion: true,
  })
  async relay(): Promise<number> {
    if (this.config.get<string>('LEAD_OUTBOX_RELAY') !== 'on') return 0;
    let sent = 0;
    try {
      await this.outbox.manager.transaction(async (manager) => {
        const repo = manager.getRepository(OutboxEvent);
        const rows = await repo
          .createQueryBuilder('event')
          .where('event.status = :status', { status: OutboxStatus.PENDING })
          // Faqat yo‘nalishi bor hodisalar: yuborilmaydigani navbat boshida turib qolib, qolganini to‘smasin (BE-35)
          .andWhere('event.eventType IN (:...types)', {
            types: Object.values(LEAD_EVENTS).filter((t) => this.route(t)),
          })
          .orderBy('event.id', 'ASC')
          .take(20)
          .setLock('pessimistic_write')
          .setOnLocked('skip_locked')
          .getMany();
        for (const event of rows) {
          const client = this.route(event.eventType);
          if (!client) continue;
          try {
            await firstValueFrom(client.emit(event.eventType, event.payload));
          } catch {
            runInEventContext(event, () =>
              this.logger.warn(`Lead outbox qayta urinadi (id=${event.id})`),
            );
            continue;
          }
          event.status = OutboxStatus.PROCESSED;
          event.processedAt = new Date();
          // BE-34: SMS tasdiq havolasi (kod) yuborilgach bazada qolmaydi — bazada faqat xeshi
          if (event.eventType === LEAD_EVENTS.SITE_CONFIRM_SMS)
            event.payload = {
              ...(event.payload as Record<string, unknown>),
              text: null,
            };
          await repo.save(event);
          sent++;
        }
      });
    } catch {
      this.logger.warn(
        'Lead outbox yetkazilmadi; keyingi urinishda takrorlanadi',
      );
    }
    return sent;
  }

  private route(eventType: string): ClientProxy | null {
    if (eventType === LEAD_EVENTS.CONFIRMED) return this.checkout;
    // BE-96: ochiq buyurtmasi bor raqamdan yangi ariza — checkout nazoratchi ro‘yxatiga qo‘shadi
    if (eventType === LEAD_EVENTS.ORDER_REASKED) return this.checkout;
    if (eventType === LEAD_EVENTS.CALLBACK_REMINDER) return this.notification;
    // BE-35: sotuvchiga chora xabari; sotuvchi haqini ushlash, qo‘yib yuborish va bekor qilish — moliyaga.
    if (eventType === LEAD_EVENTS.FRAUD_MEASURE) return this.notification;
    // BE-65: ushlangan haq muddati o‘tdi — admin va superadminga eslatma
    if (eventType === LEAD_EVENTS.FRAUD_FEE_OVERDUE) return this.notification;
    // BE-34: saytdan buyurtma — mijozga SMS tasdiq havolasi
    if (eventType === LEAD_EVENTS.SITE_CONFIRM_SMS) return this.notification;
    // BE-49: 13-qoida — javob bermagan mijozga bir martalik SMS
    if (eventType === LEAD_EVENTS.NO_ANSWER_SMS) return this.notification;
    // BE-89 (TEL-12): haftalik baho kvotasi bajarilmadi — nazoratchi va adminga panel xabari
    if (eventType === LEAD_EVENTS.CALL_REVIEW_QUOTA_SHORTFALL)
      return this.notification;
    if (
      eventType === LEAD_EVENTS.FRAUD_FEE_HOLD ||
      eventType === LEAD_EVENTS.FRAUD_FEE_RELEASE ||
      eventType === LEAD_EVENTS.FRAUD_FEE_CANCEL
    )
      return this.finance ?? null;
    return null;
  }
}
