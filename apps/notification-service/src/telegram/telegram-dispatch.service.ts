import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import {
  returningRows,
  runAsLeader,
  TelegramDisconnectReason,
} from '@app/common';
import { TelegramAdapter } from '../adapters/telegram.adapter';
import { TelegramApiError, telegramBotEnabled } from './telegram-api';
import { TelegramConnectionService } from './telegram-connection.service';
import { withoutFreeText } from './telegram-text';
import { TELEGRAM_TYPE_MAP } from './telegram-topics';

/** Bir bo‘lakda nechta xabar; bo‘lak — kamida 1 s: Telegram chegarasi ~30 xabar/s, bir chatga ~1 xabar/s. */
export const TELEGRAM_BATCH = 25;
const BATCH_PACE_MS = 1_000;
/** Bitta ishga tushish shuncha davom etadi — keyin navbatga yangi xabarlar ham olinadi. */
const RUN_MAX_MS = 20_000;
/** Olingan xabar shu vaqt band: jarayon yuborish paytida to‘xtasa, keyin qayta olinadi. */
const LEASE_SECONDS = 120;
/**
 * Telegram yoki tarmoq javob bermasa kutish [taklif]; oxirgisi 24 soatgacha takrorlanadi — uzilish tugagach xabar bir
 * daqiqa ichida ketadi.
 */
export const RETRY_DELAYS_SECONDS = [10, 30, 60] as const;
/** Shuncha chat bir vaqtda 429 kutayotgan bo‘lsa — chegara umumiy, hech kimga yuborilmaydi. */
const FLOOD_CHATS = 2;

const TYPES = TELEGRAM_TYPE_MAP.map(({ type }) => type);
const TOPICS = TELEGRAM_TYPE_MAP.map(({ topic }) => topic);

interface ClaimedMessage {
  id: string;
  chatId: string;
  attempts: number;
  title: string;
  body: string;
  reason: string | null;
}

/**
 * BE-84 (SOT-10): kabinet xabarini ulangan foydalanuvchiga Telegramga yuborish. Xabarlar `NotificationService` yozgan
 * `notification` jadvalidan har 5 soniyada olinadi — hodisa qabul qiluvchilari Telegramni bilmaydi va uning xatosi
 * kabinet xabariga yoki SMS ga ta’sir qilmaydi. Navbat SMS navbatidan alohida (`telegram_delivery`).
 *
 * Bir xabar — bitta qator (PK), demak takror hodisa ikkinchi Telegram xabarini bermaydi. Chat har urinishda ulanishdan
 * olinadi: uzilgan bo‘lsa yuborilmaydi. Bot sozlanmagan bo‘lsa ish bazaga ham bormaydi.
 */
@Injectable()
export class TelegramDispatchService {
  private readonly logger = new Logger(TelegramDispatchService.name);
  /** Bo‘laklar orasi, ms (testda 0). */
  paceMs = BATCH_PACE_MS;

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly connections: TelegramConnectionService,
    private readonly adapter: TelegramAdapter,
  ) {}

  /** BE-03: bir nechta nusxada faqat qulfni olgan nusxa yuboradi. */
  @Cron('*/5 * * * * *', {
    name: 'notification-telegram-dispatch',
    waitForCompletion: true,
  })
  async tick(): Promise<void> {
    if (!telegramBotEnabled(this.config)) return;
    await runAsLeader(this.dataSource, 'notification-telegram-dispatch', () =>
      this.run(),
    );
  }

  async run(): Promise<void> {
    const startedAt = Date.now();
    await this.enqueueNew();
    while (Date.now() - startedAt < RUN_MAX_MS) {
      await this.dropStale();
      const batchAt = Date.now();
      const batch = await this.claim();
      if (!batch.length) return;
      await Promise.all(batch.map((message) => this.deliver(message)));
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, batchAt + this.paceMs - Date.now())),
      );
    }
  }

  /**
   * Ulangandan keyin yozilgan yangi xabarlar navbatga. O‘chirilgan tur — SKIPPED: keyin yoqilsa eskisi ketmaydi.
   * Oyna 1 soat: xabarni shu servisning o‘zi yozadi, undan eskisi — bot o‘chiq turgan payt, yuborilmaydi. Oyna alohida
   * shart bo‘lib turadi (`linked_at` bilan bitta ifodada emas): shunda indeks butun tarixni o‘qimaydi.
   */
  private async enqueueNew(): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO notification.telegram_delivery (notification_id, user_id, status, next_attempt_at)
       SELECT n.id, n.user_id,
              CASE WHEN t.topic = ANY(c.muted_topics) THEN 'SKIPPED' ELSE 'PENDING' END,
              CASE WHEN t.topic = ANY(c.muted_topics) THEN NULL ELSE now() END
         FROM notification.telegram_connection c
         JOIN notification.notification n
           ON n.user_id = c.user_id
          AND n.created_at >= now() - interval '1 hour'
          AND n.created_at >= c.linked_at
         JOIN unnest($1::text[], $2::text[]) AS t(type, topic) ON t.type = n.type
        WHERE c.chat_id IS NOT NULL
       ON CONFLICT (notification_id) DO NOTHING`,
      [TYPES, TOPICS],
    );
  }

  /** Uzilgan (yoki keyin qayta ulangan) chat va o‘chirilgan tur — SKIPPED; 24 soatdan eskisi — FAILED. */
  private async dropStale(): Promise<void> {
    await this.dataSource.query(
      `UPDATE notification.telegram_delivery d
          SET status = 'SKIPPED', next_attempt_at = NULL, rate_limited = false, updated_at = now(),
              last_error = COALESCE(d.last_error || ' · ', '') || 'Telegram uzilgan yoki tur o‘chirilgan'
         FROM notification.telegram_connection c, notification.notification n,
              unnest($1::text[], $2::text[]) AS t(type, topic)
        WHERE d.status = 'PENDING' AND c.user_id = d.user_id AND n.id = d.notification_id AND t.type = n.type
          AND (c.chat_id IS NULL OR n.created_at < c.linked_at OR t.topic = ANY(c.muted_topics))`,
      [TYPES, TOPICS],
    );
    await this.dataSource.query(
      `UPDATE notification.telegram_delivery
          SET status = 'FAILED', next_attempt_at = NULL, rate_limited = false, updated_at = now(),
              last_error = 'Eskirgan (24 soatdan oshdi): ' || COALESCE(last_error, '')
        WHERE status = 'PENDING' AND created_at < now() - interval '24 hours'`,
    );
  }

  /**
   * Har foydalanuvchining eng eski kutayotgan xabari, vaqti kelgan bo‘lsa. Eskisi kutyapti (xato, 429) — keyingisi ham
   * kutadi: tartib saqlanadi va cheklangan chatga qayta-qayta urinilmaydi. Umumiy 429 da hech narsa olinmaydi — holat
   * bazada, hamma nusxa rioya qiladi.
   */
  private async claim(): Promise<ClaimedMessage[]> {
    return returningRows<ClaimedMessage>(
      await this.dataSource.query(
        `UPDATE notification.telegram_delivery d
            SET attempts = d.attempts + 1, rate_limited = false, updated_at = now(),
                next_attempt_at = now() + make_interval(secs => $2)
           FROM notification.telegram_connection c, notification.notification n
          WHERE d.notification_id IN (
                  SELECT q.notification_id
                    FROM (SELECT DISTINCT ON (user_id) notification_id, next_attempt_at
                            FROM notification.telegram_delivery
                           WHERE status = 'PENDING'
                           ORDER BY user_id, notification_id) q
                   WHERE q.next_attempt_at <= now()
                   ORDER BY q.next_attempt_at, q.notification_id LIMIT $1)
            AND (SELECT count(*) FROM notification.telegram_delivery l
                  WHERE l.status = 'PENDING' AND l.rate_limited AND l.next_attempt_at > now()) < $3
            AND d.status = 'PENDING' AND d.next_attempt_at <= now()
            AND c.user_id = d.user_id AND c.chat_id IS NOT NULL
            AND n.id = d.notification_id
          RETURNING d.notification_id::text AS id, c.chat_id::text AS "chatId", d.attempts,
                    n.title, n.body, n.data->>'reason' AS reason`,
        [TELEGRAM_BATCH, LEASE_SECONDS, FLOOD_CHATS],
      ),
    );
  }

  private async deliver(message: ClaimedMessage): Promise<void> {
    try {
      try {
        await this.adapter.send({
          recipient: message.chatId,
          title: message.title,
          body: withoutFreeText(message.body, message.reason),
        });
      } catch (error) {
        await this.onError(message, error);
        return;
      }
      await this.finish(message.id, 'SENT');
    } catch (error) {
      // baza xatosi: qator band muddati tugagach qayta olinadi, bo‘lakdagi boshqa xabarlar davom etadi
      this.logger.error(
        `Telegram xabari ${message.id} holati yozilmadi: ${(error as Error)?.message}`,
      );
    }
  }

  private async onError(
    message: ClaimedMessage,
    error: unknown,
  ): Promise<void> {
    const kind = error instanceof TelegramApiError ? error.kind : 'UNAVAILABLE';
    const text = String((error as Error)?.message ?? error).slice(0, 500);
    this.logger.warn(
      `Telegram xabari ${message.id}, urinish ${message.attempts}: ${text}`,
    );
    switch (kind) {
      case 'BLOCKED':
        await this.connections.disconnectChat(
          message.chatId,
          TelegramDisconnectReason.BLOCKED,
        );
        return this.finish(message.id, 'SKIPPED', text);
      case 'REJECTED':
        return this.finish(message.id, 'FAILED', text);
      case 'RATE_LIMITED':
        return this.retryLater(
          message.id,
          (error as TelegramApiError).retryAfterSeconds,
          text,
          true,
        );
      default:
        return this.retryLater(
          message.id,
          RETRY_DELAYS_SECONDS[message.attempts - 1] ??
            RETRY_DELAYS_SECONDS.at(-1)!,
          text,
        );
    }
  }

  private async finish(
    id: string,
    status: 'SENT' | 'SKIPPED' | 'FAILED',
    lastError: string | null = null,
  ): Promise<void> {
    await this.dataSource.query(
      `UPDATE notification.telegram_delivery
          SET status = $2::text, last_error = $3, next_attempt_at = NULL, updated_at = now(),
              sent_at = CASE WHEN $2::text = 'SENT' THEN now() END
        WHERE notification_id = $1`,
      [id, status, lastError],
    );
  }

  private async retryLater(
    id: string,
    delaySeconds: number,
    lastError: string,
    rateLimited = false,
  ): Promise<void> {
    await this.dataSource.query(
      `UPDATE notification.telegram_delivery
          SET last_error = $3, rate_limited = $4, updated_at = now(),
              next_attempt_at = now() + make_interval(secs => $2)
        WHERE notification_id = $1 AND status = 'PENDING'`,
      [id, delaySeconds, lastError, rateLimited],
    );
  }
}
