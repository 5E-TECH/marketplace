import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createHash } from 'crypto';
import { DataSource } from 'typeorm';
import {
  BACK_IN_STOCK_AVAILABILITY_LIMIT,
  BACK_IN_STOCK_RPC,
  BACK_IN_STOCK_TTL_DAYS,
  BackInStockConfirmedEvent,
  backInStockEnabled,
  BackInStockUnsubscribedDto,
  CatalogInventoryProduct,
  isLeadBigintId,
  PHONE_UZ_PATTERN,
  plainText,
  processOnce,
  RmqClient,
  runAsLeader,
  sendRpc,
  StorefrontAvailability,
} from '@app/common';
import { NotificationChannel } from './entities/notification-delivery.entity';
import {
  EVENT_CONSUMERS,
  eventIdOf,
  NotificationService,
} from './notification.service';
import {
  BACK_IN_STOCK_NOTIFICATION_TYPE,
  SMS_QUIET_HOURS,
  smsQuietUntil,
} from './sms-quiet-hours';

const TABLE = 'notification.back_in_stock_subscription';
/** Bir vaqtda shuncha SMS (NotificationService qayta urinishi bilan bir xil). */
const PARALLEL = 10;
/** Nom qirqiladi: SMS 1–2 bo‘lakdan oshmasin. */
const NAME_LENGTH = 60;

/** SMS matni [taklif]. */
export const backInStockText = (productName: string) =>
  `Elchi Market: «${plainText(productName, NAME_LENGTH)}» yana sotuvda. Saytdan buyurtma berishingiz mumkin.`;

/**
 * BE-136 (SAYT-2, DZ-09): «Qaytganda xabar bering».
 *
 * **Bir obunaga bitta SMS.** Xabar `back-in-stock:<obuna ID>` kaliti bilan yaratiladi (`createOnce`: `processed_event`,
 * xabar va yetkazish qatori bitta tranzaksiyada), keyin obuna `NOTIFIED` bo‘ladi. Takror va parallel hodisa, qoldiqning
 * tez tugab-qaytishi yoki ikki qadam orasida servis to‘xtashi ikkinchi xabar yaratmaydi.
 *
 * **Hodisa — faqat turtki**: SMS oldidan katalogdan hozirgi holat olinadi (saytda sotuvda va qoldig‘i bor). Har 5
 * daqiqada hamma faol obuna ham tekshiriladi: hodisa yo‘qolgan, katalog javob bermagan, mahsulot qoldiqdan keyin
 * sotuvga qaytgan yoki qoldiq SMS yuborilmaydigan soatda kelgan bo‘lishi mumkin.
 *
 * 18:00–09:00 (Toshkent) da obuna olinmaydi: 09:00 da qoldiq qayta tekshiriladi — tunda sotilib ketgan tovar haqida
 * «yana sotuvda» SMS i ketmaydi.
 */
@Injectable()
export class BackInStockService {
  private readonly logger = new Logger(BackInStockService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationService,
    private readonly config: ConfigService,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {}

  /**
   * identity tasdiqlagan raqam. Hodisa `eventId` bo‘yicha bir marta: SMS ketgandan keyin takror kelsa yangi obuna
   * ochilmaydi. Faol obuna bor bo‘lsa — muddati yangilanadi.
   */
  async subscribe(event: BackInStockConfirmedEvent): Promise<void> {
    const eventId = eventIdOf(event?.eventId);
    if (
      !eventId ||
      !isLeadBigintId(event.productId) ||
      !PHONE_UZ_PATTERN.test(String(event.phone)) ||
      !/^[0-9a-f]{64}$/.test(String(event.tokenHash))
    ) {
      this.logger.warn('Obuna hodisasi noto‘g‘ri — tashlandi');
      return;
    }
    await processOnce(
      this.dataSource,
      {
        table: 'notification.processed_event',
        consumer: EVENT_CONSUMERS.BACK_IN_STOCK_SUBSCRIBE,
        eventId,
      },
      (m) =>
        m.query(
          `INSERT INTO ${TABLE} (product_id, phone, token_hash, expires_at)
           VALUES ($1, $2, $3, now() + make_interval(days => $4))
           ON CONFLICT (product_id, phone) WHERE status = 'ACTIVE'
           DO UPDATE SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at`,
          [
            event.productId,
            event.phone,
            event.tokenHash,
            BACK_IN_STOCK_TTL_DAYS,
          ],
        ),
    );
  }

  /** Sozlama o‘chiq bo‘lsa ham ishlaydi. Bunday obuna bor-yo‘qligi javobda bilinmaydi. */
  async unsubscribe(token: string): Promise<BackInStockUnsubscribedDto> {
    await this.dataSource.query(
      `UPDATE ${TABLE} SET status = 'CANCELLED', phone = NULL, closed_at = now()
        WHERE token_hash = $1 AND status = 'ACTIVE'`,
      [createHash('sha256').update(String(token)).digest('hex')],
    );
    return { subscribed: false };
  }

  /** Ombor: shu variantlar qoldig‘i 0 dan ko‘tarildi. */
  async onRestocked(variantIds: string[]): Promise<void> {
    if (!this.canSend()) return;
    const waiting = new Set(await this.waitingProducts());
    if (!waiting.size) return;
    const products = await sendRpc<CatalogInventoryProduct[]>(
      this.catalog,
      { cmd: 'inventory.variant-details' },
      { shopId: null, variantIds },
    );
    await this.notify(
      [...new Set((products ?? []).map((p) => String(p.productId)))].filter(
        (id) => waiting.has(id),
      ),
    );
  }

  @Cron(CronExpression.EVERY_5_MINUTES, {
    name: 'notification-back-in-stock',
    waitForCompletion: true,
  })
  async sweep(): Promise<void> {
    await runAsLeader(
      this.dataSource,
      'notification-back-in-stock',
      async () => {
        await this.expire();
        if (this.canSend()) await this.notify(await this.waitingProducts());
      },
    );
  }

  /** Sozlama yoqilgan, SMS kanali bor va hozir SMS yuborish mumkin bo‘lgan soat. */
  private canSend(): boolean {
    return (
      backInStockEnabled(this.config) &&
      this.notifications.channelConfigured(NotificationChannel.SMS) &&
      !smsQuietUntil(this.notifications.clock(), SMS_QUIET_HOURS)
    );
  }

  private async waitingProducts(): Promise<string[]> {
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `SELECT DISTINCT product_id::text AS id FROM ${TABLE}
        WHERE status = 'ACTIVE' AND expires_at > now()`,
    );
    return rows.map((row) => row.id);
  }

  private async notify(productIds: string[]): Promise<void> {
    for (
      let i = 0;
      i < productIds.length;
      i += BACK_IN_STOCK_AVAILABILITY_LIMIT
    ) {
      const products = await sendRpc<StorefrontAvailability[]>(
        this.catalog,
        { cmd: BACK_IN_STOCK_RPC.AVAILABILITY },
        {
          productIds: productIds.slice(i, i + BACK_IN_STOCK_AVAILABILITY_LIMIT),
        },
      );
      for (const product of products ?? [])
        // null — ombor javob bermadi: keyingi tekshiruvda
        if (product.inStock === true) await this.notifyProduct(product);
    }
  }

  private async notifyProduct(product: StorefrontAvailability): Promise<void> {
    const rows = await this.dataSource.query<
      Array<{ id: string; phone: string }>
    >(
      `SELECT id::text AS id, phone FROM ${TABLE}
        WHERE product_id = $1 AND status = 'ACTIVE' AND expires_at > now() ORDER BY id`,
      [product.productId],
    );
    for (let i = 0; i < rows.length; i += PARALLEL) {
      const results = await Promise.allSettled(
        rows.slice(i, i + PARALLEL).map((row) => this.notifyOne(row, product)),
      );
      for (const result of results)
        if (result.status === 'rejected')
          this.logger.warn(
            `«Yana sotuvda» (mahsulot ${product.productId}) yozilmadi: ${(result.reason as Error)?.message}`,
          );
    }
  }

  private async notifyOne(
    row: { id: string; phone: string },
    product: StorefrontAvailability,
  ): Promise<void> {
    const key = `back-in-stock:${row.id}`;
    await this.notifications.createOnce(
      { consumer: EVENT_CONSUMERS.BACK_IN_STOCK_SMS, eventId: key },
      [
        {
          recipient: {
            userId: null,
            phone: row.phone,
            channels: [NotificationChannel.SMS],
          },
          type: BACK_IN_STOCK_NOTIFICATION_TYPE,
          title: 'Tovar yana sotuvda',
          body: backInStockText(product.name),
          data: { subscriptionId: row.id, productId: product.productId },
          dedupeKey: key,
        },
      ],
    );
    await this.dataSource.query(
      `UPDATE ${TABLE} SET status = 'NOTIFIED', phone = NULL, closed_at = now()
        WHERE id = $1 AND status = 'ACTIVE'`,
      [row.id],
    );
  }

  /** Muddati tugagan obuna yopiladi va raqami o‘chadi — sozlama o‘chiq bo‘lsa ham. */
  private async expire(): Promise<void> {
    await this.dataSource.query(
      `UPDATE ${TABLE} SET status = 'EXPIRED', phone = NULL, closed_at = now()
        WHERE status = 'ACTIVE' AND expires_at <= now()`,
    );
  }
}
