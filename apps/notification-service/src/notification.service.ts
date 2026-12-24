import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  EntityManager,
  In,
  LessThan,
  LessThanOrEqual,
  Repository,
} from 'typeorm';
import {
  CUSTOMER_MARKETING_NOTIFICATION_TYPE,
  NotificationsQueryDto,
  processOnce,
} from '@app/common';
import {
  NOTIFICATION_ADAPTERS,
  NotificationAdapter,
} from './adapters/notification-adapter';
import {
  DeliveryStatus,
  NotificationChannel,
  NotificationDelivery,
} from './entities/notification-delivery.entity';
import { Notification } from './entities/notification.entity';
import { NotificationRecipient } from './notification.events';
import {
  MARKETING_CONSENT_GATE,
  MarketingConsentGate,
} from './marketing-consent.gate';
import { SMS_QUIET_WINDOWS, smsQuietUntil } from './sms-quiet-hours';
import { SmsJournalService } from './sms/sms-journal.service';
import {
  isPermanentSmsError,
  isSmsRejection,
  SMS_RETRY_DELAYS_MS,
} from './sms/sms-provider';

/** Qayta urinish ishi bir vaqtda shuncha xabar yuboradi [taklif]. */
const RETRY_PARALLEL = 10;
/** Yetkazish shu vaqtdan ko‘p `PROCESSING` da — jarayon o‘rtada to‘xtagan (bitta yuborish ko‘pi bilan ~40 s). */
export const PROCESSING_STUCK_MS = 10 * 60_000;

const EVENT_ID = /^[A-Za-z0-9_.:-]{1,200}$/;

/** Hodisa ID si (outbox `eventId`, UUID yoki `price-decision:12` kabi); yaroqsiz yoki yo‘q — null. */
export function eventIdOf(value: unknown): string | null {
  return typeof value === 'string' && EVENT_ID.test(value) ? value : null;
}

/**
 * BE-68: `processed_event` iste’molchilari — bir hodisani bir nechta handler oladi (masalan, `finance.withdrawal.failed`
 * — sotuvchiga va moliyaga), har biri o‘z nomi bilan bir marta.
 */
export const EVENT_CONSUMERS = {
  PRICE_ORANGE: 'notification.price-orange',
  LOT_BLOCKED: 'notification.lot-blocked',
  // BE-58: o‘sha `inventory.lot.blocked` — partiya egasi optovikka (alohida handler)
  LOT_BLOCKED_WHOLESALER: 'notification.lot-blocked.wholesaler',
  LOT_EXPIRY_WARNING: 'notification.lot-expiry-warning',
  // BE-98: `inventory.lot.stale-weekly` — optovikka haftasiga bitta (`stale-lots:<optovik>:<hafta>`)
  LOT_STALE_WEEKLY: 'notification.lot-stale-weekly',
  COD_MISMATCH: 'notification.cod-mismatch',
  ELCHI_CHECK_MISMATCH: 'notification.elchi-check-mismatch',
  // BE-74: kechki balans tekshiruvida farq — moliya va superadminga
  BALANCE_CHECK_MISMATCH: 'notification.balance-check-mismatch',
  // BE-104: yillik tushum QQS chegarasiga yaqin (`turnover-threshold:<yil>`)
  TURNOVER_THRESHOLD: 'notification.turnover-threshold',
  ELCHI_STATUS_CONFLICT: 'notification.elchi-status-conflict',
  WITHDRAWAL_PAID: 'notification.withdrawal-paid',
  WITHDRAWAL_FAILED_SELLER: 'notification.withdrawal-failed.seller',
  WITHDRAWAL_FAILED_FINANCE: 'notification.withdrawal-failed.finance',
  WITHDRAWAL_OVERDUE: 'notification.withdrawal-overdue',
  WITHDRAWAL_CONFLICT: 'notification.withdrawal-conflict',
  SETTLEMENT_PAID: 'notification.settlement-paid',
  VERIFICATION_CODE: 'notification.verification-code',
  // BE-87: ommaviy xabar — har sotuvchiga `broadcast:<xabar id>:<sotuvchi id>` bo‘yicha bir marta
  BROADCAST: 'notification.broadcast',
  // BE-100: `catalog.base-price.reviewed` — optovikka va (narx o‘zgarsa) sotuvchilarga, har biri o‘z belgisi bilan
  BASE_PRICE_WHOLESALER: 'notification.base-price-reviewed.wholesaler',
  BASE_PRICE_SELLERS: 'notification.base-price-reviewed.sellers',
  // BE-96: muammoli buyurtmalarning kunlik ro‘yxati — nazoratchilarga (`problem-orders:<kun>`)
  PROBLEM_ORDERS_DAILY: 'notification.problem-orders-daily',
  // BE-49: 13-qoida — javob bermagan mijozga SMS (`lead-no-answer:<lid>` bo‘yicha bir lidga bitta)
  LEAD_NO_ANSWER_SMS: 'notification.lead-no-answer-sms',
  // BE-101: Elchi prognozi yuborilmadi — admin va superadminga (`elchi-forecast-failed:<kun>`)
  ELCHI_FORECAST_FAILED: 'notification.elchi-forecast-failed',
  // BE-136: obuna hodisasi (`identity.back-in-stock.confirmed`) va obunaga bitta SMS (`back-in-stock:<obuna ID>`)
  BACK_IN_STOCK_SUBSCRIBE: 'notification.back-in-stock.subscribe',
  BACK_IN_STOCK_SMS: 'notification.back-in-stock.sms',
  // BE-109: kampaniya SMS i — `repeat-campaign:<qabul qiluvchi ID>` bo‘yicha bir marta
  CUSTOMER_MARKETING_SMS: 'notification.customer-marketing-sms',
} as const;

interface CreateNotificationInput {
  recipient: NotificationRecipient;
  type: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  /** BE-24: berilsa — shu kalit bilan xabar bor bo‘lsa qayta yaratilmaydi (hodisa takrori). */
  dedupeKey?: string;
}

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);
  private readonly maxAttempts = 5;
  /** Kechikkan xabar (masalan bir haftalik "yangi buyurtma") chalkashtiradi. */
  private readonly maxDeliveryAgeMs = 24 * 60 * 60 * 1000;
  /** Joriy vaqt — BE-87 SMS tinch oynasi uchun (testda almashtiriladi). */
  clock: () => Date = () => new Date();

  constructor(
    @InjectRepository(Notification)
    private readonly notifications: Repository<Notification>,
    @InjectRepository(NotificationDelivery)
    private readonly deliveries: Repository<NotificationDelivery>,
    @Inject(NOTIFICATION_ADAPTERS)
    private readonly adapters: NotificationAdapter[],
    // BE-108: reklama SMS i (customer_marketing) faqat roziligi bor raqamga — yuborish paytida tekshiriladi
    @Optional()
    @Inject(MARKETING_CONSENT_GATE)
    private readonly consentGate?: MarketingConsentGate,
    // BE-71: provayder ID si va yetkazish holati
    @Optional() private readonly smsJournal?: SmsJournalService,
  ) {}

  async create(input: CreateNotificationInput): Promise<Notification> {
    if (input.dedupeKey) {
      const existing = await this.notifications.findOne({
        where: { dedupeKey: input.dedupeKey },
      });
      // takror hodisa: xabar bor — lekin oldingi urinishda yetkazish yozilmay qolgan bo‘lsa (DLQ dan qayta), yoziladi
      if (existing) return this.ensureDeliveries(existing, input);
    }
    let notification: Notification;
    try {
      notification = await this.notifications.save(
        this.notifications.create({
          userId: input.recipient.userId ?? null,
          dedupeKey: input.dedupeKey ?? null,
          type: input.type,
          title: input.title,
          body: input.body,
          data: input.data ?? {},
          isRead: false,
          readAt: null,
        }),
      );
    } catch (error) {
      // bir vaqtda kelgan takror hodisa — birinchisi yozdi, ikkinchisi jim o‘tadi
      if ((error as { code?: string }).code === '23505' && input.dedupeKey) {
        const existing = await this.notifications.findOne({
          where: { dedupeKey: input.dedupeKey },
        });
        if (existing) return existing;
      }
      throw error;
    }
    return this.ensureDeliveries(notification, input);
  }

  /** Kanal shu muhitda sozlanganmi (SMS — `SMS_PROVIDER` yoki `SMS_WEBHOOK_URL`). */
  channelConfigured(channel: NotificationChannel): boolean {
    return !!this.adapters
      .find((adapter) => adapter.channel === channel)
      ?.isConfigured();
  }

  /**
   * BE-25: xabar va yetkazish qatorlari bitta qisqa tranzaksiyada; yuborish fonda (chaqiruvchi provayderni kutmaydi,
   * jarayon to‘xtasa — qayta urinish ishi 60 s dan keyin oladi). Kalit band bo‘lsa — null: boshqa so‘rov yaratgan.
   */
  async enqueue(
    input: CreateNotificationInput & { dedupeKey: string },
  ): Promise<Notification | null> {
    let saved: {
      notification: Notification;
      deliveries: NotificationDelivery[];
    };
    try {
      saved = await this.notifications.manager.transaction(async (manager) => {
        const notification = await manager.save(
          manager.create(Notification, {
            userId: input.recipient.userId ?? null,
            dedupeKey: input.dedupeKey,
            type: input.type,
            title: input.title,
            body: input.body,
            data: input.data ?? {},
            isRead: false,
            readAt: null,
          }),
        );
        const deliveries = await manager.save(
          this.pendingDeliveries(notification, input.recipient),
        );
        return { notification, deliveries };
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') return null;
      throw error;
    }
    void Promise.allSettled(
      saved.deliveries.map((delivery) =>
        this.attemptDelivery(delivery, saved.notification),
      ),
    );
    return saved.notification;
  }

  /**
   * BE-66: hodisa bo‘yicha bir marta (`processOnce`, `eventId`): `processed_event` belgisi, xabarlar va yetkazish
   * qatorlari bitta tranzaksiyada — takror hodisa ikkinchi xabar yaratmaydi (null qaytadi). Yuborish commitdan keyin
   * (`create` kabi kutiladi; provayder xatosida qator RETRY da qoladi va qayta urinish ishi oladi).
   *
   * BE-136: `claim` — o‘sha tranzaksiyada, xabardan oldin; false qaytarsa xabar yaratilmaydi (bo‘sh ro‘yxat).
   */
  async createOnce(
    event: { consumer: string; eventId: string },
    inputs: CreateNotificationInput[],
    claim?: (manager: EntityManager) => Promise<boolean>,
  ): Promise<Notification[] | null> {
    const done = await processOnce(
      this.notifications.manager.connection,
      {
        table: 'notification.processed_event',
        consumer: event.consumer,
        eventId: event.eventId,
      },
      async (manager) => {
        const saved: Array<{
          notification: Notification;
          deliveries: NotificationDelivery[];
        }> = [];
        if (claim && !(await claim(manager))) return saved;
        for (const input of inputs) {
          // BE-68: shu kalitli xabar bor (eski yo‘l yoki boshqa hodisa yaratgan) — ikkinchisi yaratilmaydi
          if (
            input.dedupeKey &&
            (await manager.count(Notification, {
              where: { dedupeKey: input.dedupeKey },
            }))
          )
            continue;
          const notification = await manager.save(
            manager.create(Notification, {
              userId: input.recipient.userId ?? null,
              dedupeKey: input.dedupeKey ?? null,
              type: input.type,
              title: input.title,
              body: input.body,
              data: input.data ?? {},
              isRead: false,
              readAt: null,
            }),
          );
          const pending = this.pendingDeliveries(notification, input.recipient);
          const deliveries = pending.length ? await manager.save(pending) : [];
          saved.push({ notification, deliveries });
        }
        return saved;
      },
    );
    if (done.duplicate) return null;
    await Promise.allSettled(
      done.result.flatMap(({ notification, deliveries }) =>
        deliveries.map((delivery) =>
          this.attemptDelivery(delivery, notification),
        ),
      ),
    );
    return done.result.map(({ notification }) => notification);
  }

  /**
   * BE-68: hodisa qabul qiluvchilari uchun. `eventId` bor — `createOnce` (belgi va xabarlar bitta tranzaksiyada,
   * takror hodisa hech narsa yaratmaydi — false); yo‘q (eski, `eventId` siz xabar) — har xabar `create` bilan, takrorni
   * `dedupeKey` ushlaydi.
   */
  async createForEvent(
    event: { consumer: string; eventId?: unknown },
    inputs: CreateNotificationInput[],
  ): Promise<boolean> {
    const eventId = eventIdOf(event.eventId);
    if (!eventId) {
      for (const input of inputs) await this.create(input);
      return true;
    }
    const created = await this.createOnce(
      { consumer: event.consumer, eventId },
      inputs,
    );
    if (!created)
      this.logger.log(
        `${event.consumer} ${eventId}: takror hodisa — tashlandi`,
      );
    return created !== null;
  }

  /**
   * BE-68: xabar jurnalga yozilmaydigan hodisa (SMS kod) uchun faqat `processed_event` belgisi: true — birinchi marta
   * (yuborish mumkin), false — takror. `eventId` siz (eski) hodisa — true.
   */
  async claimEvent(consumer: string, eventId: unknown): Promise<boolean> {
    const id = eventIdOf(eventId);
    if (!id) return true;
    const done = await processOnce(
      this.notifications.manager.connection,
      { table: 'notification.processed_event', consumer, eventId: id },
      () => Promise.resolve(true),
    );
    if (done.duplicate)
      this.logger.log(`${consumer} ${id}: takror hodisa — tashlandi`);
    return !done.duplicate;
  }

  /** Xabarning yetkazish qatorlari (bo‘lmasa yaratiladi) va darhol birinchi urinish. */
  private async ensureDeliveries(
    notification: Notification,
    input: CreateNotificationInput,
  ): Promise<Notification> {
    if (input.dedupeKey) {
      const existing = await this.deliveries.count({
        where: { notificationId: notification.id },
      });
      if (existing > 0) return notification;
    }
    const pending = this.pendingDeliveries(notification, input.recipient);
    let savedDeliveries: NotificationDelivery[] = [];
    try {
      savedDeliveries = pending.length
        ? await this.deliveries.save(pending)
        : [];
    } catch (error) {
      // parallel takror hodisa yetkazishni allaqachon yozgan (notification_id + channel noyob)
      if ((error as { code?: string }).code === '23505') return notification;
      throw error;
    }
    await Promise.allSettled(
      savedDeliveries.map((delivery) =>
        this.attemptDelivery(delivery, notification),
      ),
    );
    return notification;
  }

  private pendingDeliveries(
    notification: Notification,
    recipient: NotificationRecipient,
  ): NotificationDelivery[] {
    const channels = recipient.channels ?? [
      NotificationChannel.EMAIL,
      NotificationChannel.TELEGRAM,
      NotificationChannel.SMS,
    ];
    return channels.map((channel) =>
      this.deliveries.create({
        notificationId: notification.id,
        channel,
        recipient: this.recipientFor(recipient, channel),
        status: DeliveryStatus.PENDING,
        attempts: 0,
        // BE-24: darhol shu yerda yuboriladi; qayta urinish ishi (30 s) yo‘ldagi so‘rovni ikkinchi marta olmasin
        nextRetryAt: new Date(Date.now() + 60_000),
        lastError: null,
        sentAt: null,
      }),
    );
  }

  async findAll(userId: string, query: NotificationsQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where = {
      userId,
      ...(query.unreadOnly === 'true' ? { isRead: false } : {}),
    };
    const [[items, total], unreadCount] = await Promise.all([
      this.notifications.findAndCount({
        where,
        order: { createdAt: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.notifications.count({ where: { userId, isRead: false } }),
    ]);
    return { items, total, unreadCount, page, limit };
  }

  async markRead(userId: string, id: string): Promise<Notification> {
    const notification = await this.notifications.findOne({
      where: { id, userId },
    });
    if (!notification) throw new NotFoundException('Xabarnoma topilmadi');
    if (!notification.isRead) {
      notification.isRead = true;
      notification.readAt = new Date();
      await this.notifications.save(notification);
    }
    return notification;
  }

  async markAllRead(userId: string): Promise<{ updated: number }> {
    const result = await this.notifications.update(
      { userId, isRead: false },
      { isRead: true, readAt: new Date() },
    );
    return { updated: result.affected ?? 0 };
  }

  async retryDue(): Promise<number> {
    await this.releaseStuck();
    await this.expireStale();
    const due = await this.deliveries.find({
      where: {
        status: In([DeliveryStatus.PENDING, DeliveryStatus.RETRY]),
        nextRetryAt: LessThanOrEqual(new Date()),
      },
      order: { nextRetryAt: 'ASC' },
      take: 50,
    });
    // BE-71: provayder osilib qolsa (har so‘rov 10 s) bitta-bittalab 50 ta xabar daqiqalab kutardi
    for (let i = 0; i < due.length; i += RETRY_PARALLEL) {
      const results = await Promise.allSettled(
        due.slice(i, i + RETRY_PARALLEL).map((item) => this.retryOne(item)),
      );
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
    return due.length;
  }

  private async retryOne(delivery: NotificationDelivery): Promise<void> {
    const claimed = await this.deliveries.update(
      { id: delivery.id, status: delivery.status },
      { status: DeliveryStatus.PROCESSING },
    );
    if (!claimed.affected) return;
    const notification = await this.notifications.findOneBy({
      id: delivery.notificationId,
    });
    if (notification) await this.attemptDelivery(delivery, notification);
  }

  /**
   * BE-71 (xabar yo‘qolmaydi): qayta urinish o‘rtasida servis to‘xtagan bo‘lsa qator `PROCESSING` da qolib ketardi —
   * 10 daqiqadan keyin navbatga qaytadi. Provayder uni olib ulgurgan bo‘lsa SMS takrorlanishi mumkin.
   */
  private async releaseStuck(): Promise<void> {
    await this.deliveries.update(
      {
        status: DeliveryStatus.PROCESSING,
        updatedAt: LessThan(new Date(Date.now() - PROCESSING_STUCK_MS)),
      },
      { status: DeliveryStatus.RETRY, nextRetryAt: new Date() },
    );
  }

  /** 24 soatda yetkazilmagan xabar qayta yuborilmaydi; asl xato saqlanadi. */
  private async expireStale(): Promise<void> {
    await this.deliveries.update(
      {
        status: In([DeliveryStatus.PENDING, DeliveryStatus.RETRY]),
        createdAt: LessThan(new Date(Date.now() - this.maxDeliveryAgeMs)),
      },
      {
        status: DeliveryStatus.FAILED,
        nextRetryAt: null,
        lastError: () =>
          `'Eskirgan (24 soatdan oshdi): ' || COALESCE(last_error, '')`,
      },
    );
  }

  private async attemptDelivery(
    delivery: NotificationDelivery,
    notification: Notification,
  ): Promise<void> {
    // BE-87 (8-bo‘lim): ommaviy SMS 18:00–09:00 (Toshkent) da ketmaydi — 09:00 ga suriladi, urinish sanalmaydi.
    // BE-49 (13-qoida): javob bermagan mijozga SMS 21:00–09:00 da ketmaydi [taklif, 3-qoida].
    // Birinchi urinishda ham, qayta urinishda ham (kunduzgi xato SMS kechasi qayta ketmasin).
    const quiet =
      delivery.channel === NotificationChannel.SMS
        ? SMS_QUIET_WINDOWS.get(notification.type)
        : undefined;
    if (quiet) {
      const until = smsQuietUntil(this.clock(), quiet);
      if (until) {
        await this.deliveries.update(delivery.id, {
          status: DeliveryStatus.PENDING,
          nextRetryAt: until,
        });
        return;
      }
    }
    const marketing =
      notification.type === CUSTOMER_MARKETING_NOTIFICATION_TYPE;
    if (marketing && !(await this.marketingAllowed(delivery))) return;
    const adapter = this.adapters.find(
      (item) => item.channel === delivery.channel,
    );
    if (!adapter || !adapter.isConfigured() || !delivery.recipient) {
      await this.deliveries.update(delivery.id, {
        status: DeliveryStatus.SKIPPED,
        nextRetryAt: null,
        lastError: !delivery.recipient
          ? 'Qabul qiluvchi manzili yo‘q'
          : 'Adapter sozlanmagan',
      });
      return;
    }
    if (marketing && !(await this.claimMarketing(delivery))) return;
    const attempts = delivery.attempts + 1;
    try {
      const receipt = await adapter.send({
        recipient: delivery.recipient,
        title: notification.title,
        body: notification.body,
      });
      await this.deliveries.update(delivery.id, {
        status: DeliveryStatus.SENT,
        attempts,
        sentAt: new Date(),
        nextRetryAt: null,
        lastError: null,
      });
      if (receipt)
        await this.smsJournal?.sent(receipt, {
          kind: notification.type,
          phone: delivery.recipient,
          deliveryId: delivery.id,
        });
    } catch (error) {
      // BE-71: provayder xabarning o‘zini rad etdi (raqam, matn) — takrorlash foydasiz
      // BE-109: javobsiz qolgan reklama SMS i ketgan bo‘lishi mumkin — ikkinchi marta yuborilmaydi (FAILED); provayder
      // olmagani aniq bo‘lsa — SKIPPED: mijozning oylik chegarasida sanalmaydi
      const rejected = marketing && isSmsRejection(error);
      const failed =
        attempts >= this.maxAttempts ||
        isPermanentSmsError(error) ||
        (marketing && !rejected);
      const finalStatus = rejected
        ? DeliveryStatus.SKIPPED
        : DeliveryStatus.FAILED;
      const message = (error as Error).message.slice(0, 2000);
      await this.deliveries.update(delivery.id, {
        status: failed ? finalStatus : DeliveryStatus.RETRY,
        attempts,
        nextRetryAt: failed ? null : this.nextRetry(attempts, delivery.channel),
        lastError: message,
      });
      this.logger.warn(
        `${delivery.channel} delivery ${delivery.id} urinishi ${attempts} xato: ${message}`,
      );
    }
  }

  /**
   * BE-109: reklama SMS i ko‘pi bilan bir marta ketadi. Provayderga berishdan OLDIN qator FAILED qilib yoziladi: jarayon
   * shu payt to‘xtasa SMS ketgan-ketmagani noma’lum, qayta urinish ishi uni olmaydi. Natija kelgach holat to‘g‘rilanadi.
   * `attempts` bo‘yicha shart — bir vaqtdagi ikkinchi urinish (qayta urinish ishi) yubormaydi.
   */
  private async claimMarketing(
    delivery: NotificationDelivery,
  ): Promise<boolean> {
    const claimed = await this.deliveries.update(
      { id: delivery.id, attempts: delivery.attempts },
      {
        status: DeliveryStatus.FAILED,
        attempts: delivery.attempts + 1,
        nextRetryAt: null,
        lastError: 'Yuborish natijasi noma’lum — takror yuborilmaydi',
      },
    );
    return !!claimed.affected;
  }

  /**
   * BE-108 (qabul mezoni): reklama faqat SMS bilan va faqat hozir roziligi bor raqamga. Rozilik yo‘q yoki tekshiruvchi
   * sozlanmagan — SKIPPED (yuborilmaydi). lead-service javob bermasa — yuborilmaydi, keyinroq qayta urinadi.
   */
  private async marketingAllowed(
    delivery: NotificationDelivery,
  ): Promise<boolean> {
    const skip = (lastError: string) =>
      this.deliveries.update(delivery.id, {
        status: DeliveryStatus.SKIPPED,
        nextRetryAt: null,
        lastError,
      });
    if (delivery.channel !== NotificationChannel.SMS || !delivery.recipient) {
      await skip('Reklama faqat SMS bilan (rozilik raqam bo‘yicha)');
      return false;
    }
    if (!this.consentGate) {
      await skip('Reklama roziligi tekshiruvi sozlanmagan');
      return false;
    }
    // BE-109: yuborish o‘chirilsa navbatda turgan reklama SMS lari ham ketmaydi
    if (!this.consentGate.enabled()) {
      await skip('Reklama SMS o‘chiq (CUSTOMER_MARKETING_SMS_ENABLED)');
      return false;
    }
    let allowed: boolean;
    try {
      allowed = await this.consentGate.allows(delivery.recipient);
    } catch (error) {
      const attempts = delivery.attempts + 1;
      const failed = attempts >= this.maxAttempts;
      await this.deliveries.update(delivery.id, {
        status: failed ? DeliveryStatus.SKIPPED : DeliveryStatus.RETRY,
        attempts,
        nextRetryAt: failed ? null : this.nextRetry(attempts),
        lastError:
          `Reklama roziligi tekshirilmadi: ${(error as Error).message}`.slice(
            0,
            2000,
          ),
      });
      return false;
    }
    if (!allowed) await skip('Reklama roziligi yo‘q yoki bekor qilingan');
    return allowed;
  }

  private recipientFor(
    recipient: NotificationRecipient,
    channel: NotificationChannel,
  ): string | null {
    if (channel === NotificationChannel.EMAIL) return recipient.email ?? null;
    if (channel === NotificationChannel.SMS) return recipient.phone ?? null;
    return recipient.telegramChatId ?? null;
  }

  /** SMS — 15 s, 60 s (BE-71 TC3), keyin 4 va 8 daqiqa; boshqa kanallar — 1, 2, 4, 8 daqiqa. */
  private nextRetry(attempts: number, channel?: NotificationChannel): Date {
    const smsDelay =
      channel === NotificationChannel.SMS
        ? SMS_RETRY_DELAYS_MS[attempts - 1]
        : undefined;
    if (smsDelay) return new Date(Date.now() + smsDelay);
    const delayMinutes = Math.min(2 ** (attempts - 1), 60);
    return new Date(Date.now() + delayMinutes * 60_000);
  }
}
