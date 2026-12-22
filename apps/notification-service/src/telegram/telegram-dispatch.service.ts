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
import { hidePhones } from './telegram-text';
import { TELEGRAM_TYPE_MAP } from './telegram-topics';

/** Bir bo‘lakda nechta xabar; bo‘lak — kamida 1 s: Telegram chegarasi ~30 xabar/s, bir chatga ~1 xabar/s. */
export const TELEGRAM_BATCH = 25;
const BATCH_PACE_MS = 1_000;
/** Bitta ishga tushish shuncha davom etadi — keyin navbatga yangi xabarlar ham olinadi. */
const RUN_MAX_MS = 20_000;
/** Olingan xabar shu vaqt band: jarayon yuborish paytida to‘xtasa, keyin qayta olinadi. */
const LEASE_SECONDS = 120;
/** Vaqtinchalik xatodan keyingi kutish [taklif]: birinchi qayta urinish bir daqiqa ichida. */
export const RETRY_DELAYS_SECONDS = [10, 30, 120, 600] as const;
/** 429 da boshqa xabarlar ham ko‘pi bilan shuncha kutadi. */
const MAX_PAUSE_SECONDS = 30;

interface ClaimedMessage {
  id: string;
  chatId: string;
  attempts: number;
  title: string;
  body: string;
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
  private pausedUntil = 0;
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
    if (startedAt < this.pausedUntil) return;
    await this.enqueueNew();
    while (Date.now() - startedAt < RUN_MAX_MS) {
      await this.skipStale();
      const batchAt = Date.now();
      const batch = await this.claim();
      if (!batch.length) return;
      await Promise.all(batch.map((message) => this.deliver(message)));
      if (Date.now() < this.pausedUntil) return;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, batchAt + this.paceMs - Date.now())),
      );
    }
  }

  /**
   * Ulangandan keyin yozilgan yangi xabarlar navbatga. O‘chirilgan tur — SKIPPED: keyin yoqilsa eskisi ketmaydi.
   * Oyna 1 soat: xabarni shu servisning o‘zi yozadi, undan eskisi — bot o‘chiq turgan payt, yuborilmaydi.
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
          AND n.created_at >= GREATEST(c.linked_at, now() - interval '1 hour')
         JOIN unnest($1::text[], $2::text[]) AS t(type, topic) ON t.type = n.type
        WHERE c.chat_id IS NOT NULL
       ON CONFLICT (notification_id) DO NOTHING`,
      [
        TELEGRAM_TYPE_MAP.map(({ type }) => type),
        TELEGRAM_TYPE_MAP.map(({ topic }) => topic),
      ],
    );
  }

  /** Uzilgan (yoki keyin qayta ulangan) chatning kutayotgan xabarlari yuborilmaydi; 24 soatdan eskisi — FAILED. */
  private async skipStale(): Promise<void> {
    await this.dataSource.query(
      `UPDATE notification.telegram_delivery d
          SET status = 'SKIPPED', next_attempt_at = NULL, updated_at = now(),
              last_error = COALESCE(d.last_error || ' · ', '') || 'Telegram uzilgan'
         FROM notification.telegram_connection c, notification.notification n
        WHERE d.status = 'PENDING' AND c.user_id = d.user_id AND n.id = d.notification_id
          AND (c.chat_id IS NULL OR n.created_at < c.linked_at)`,
    );
    await this.dataSource.query(
      `UPDATE notification.telegram_delivery
          SET status = 'FAILED', next_attempt_at = NULL, updated_at = now(),
              last_error = 'Eskirgan (24 soatdan oshdi): ' || COALESCE(last_error, '')
        WHERE status = 'PENDING' AND created_at < now() - interval '24 hours'`,
    );
  }

  /** Vaqti kelgan eng eski xabarlar — har foydalanuvchidan bittadan (tartib saqlansin, chat chegarasi oshmasin). */
  private async claim(): Promise<ClaimedMessage[]> {
    return returningRows<ClaimedMessage>(
      await this.dataSource.query(
        `UPDATE notification.telegram_delivery d
            SET attempts = d.attempts + 1, updated_at = now(),
                next_attempt_at = now() + make_interval(secs => $2)
           FROM notification.telegram_connection c, notification.notification n
          WHERE d.notification_id IN (
                  SELECT q.notification_id
                    FROM (SELECT DISTINCT ON (user_id) notification_id
                            FROM notification.telegram_delivery
                           WHERE status = 'PENDING' AND next_attempt_at <= now()
                           ORDER BY user_id, notification_id) q
                   ORDER BY q.notification_id LIMIT $1)
            AND d.status = 'PENDING' AND d.next_attempt_at <= now()
            AND c.user_id = d.user_id AND c.chat_id IS NOT NULL
            AND n.id = d.notification_id
          RETURNING d.notification_id::text AS id, c.chat_id::text AS "chatId", d.attempts, n.title, n.body`,
        [TELEGRAM_BATCH, LEASE_SECONDS],
      ),
    );
  }

  private async deliver(message: ClaimedMessage): Promise<void> {
    try {
      try {
        await this.adapter.send({
          recipient: message.chatId,
          title: hidePhones(message.title),
          body: hidePhones(message.body),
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
    if (kind === 'BLOCKED') {
      await this.connections.disconnectChat(
        message.chatId,
        TelegramDisconnectReason.BLOCKED,
      );
      await this.finish(message.id, 'SKIPPED', text);
      this.logger.log(`Telegram xabari ${message.id}: chat uzildi (${text})`);
      return;
    }
    if (kind === 'RATE_LIMITED') {
      const seconds = (error as TelegramApiError).retryAfterSeconds;
      this.pausedUntil =
        Date.now() + Math.min(seconds, MAX_PAUSE_SECONDS) * 1000;
      // chegara — xabarning aybi emas: urinish sanalmaydi
      await this.retryLater(message.id, message.attempts - 1, seconds, text);
      return;
    }
    const delay = RETRY_DELAYS_SECONDS[message.attempts - 1];
    if (kind === 'REJECTED' || delay === undefined)
      await this.finish(message.id, 'FAILED', text);
    else await this.retryLater(message.id, message.attempts, delay, text);
    this.logger.warn(
      `Telegram xabari ${message.id}, urinish ${message.attempts}: ${text}`,
    );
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
    attempts: number,
    delaySeconds: number,
    lastError: string,
  ): Promise<void> {
    await this.dataSource.query(
      `UPDATE notification.telegram_delivery
          SET attempts = $2, last_error = $4, updated_at = now(),
              next_attempt_at = now() + make_interval(secs => $3)
        WHERE notification_id = $1 AND status = 'PENDING'`,
      [id, attempts, delaySeconds, lastError],
    );
  }
}
