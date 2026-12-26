import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  callTelegram,
  telegramBotEnabled,
  telegramConfigProblems,
} from './telegram-api';

/**
 * BE-84: bot webhookini Telegramda ro‘yxatdan o‘tkazadi (`setWebhook`, maxfiy `secret_token` bilan — Telegram uni har
 * so‘rovda `X-Telegram-Bot-Api-Secret-Token` sarlavhasida qaytaradi, gateway tekshiradi). Bot o‘chiq bo‘lsa — hech
 * narsa qilmaydi. Telegram javob bermasa servis baribir ko‘tariladi va har 5 daqiqada qayta urinadi.
 */
@Injectable()
export class TelegramWebhookService implements OnApplicationBootstrap {
  private readonly logger = new Logger(TelegramWebhookService.name);
  private registered = false;

  constructor(private readonly config: ConfigService) {}

  onApplicationBootstrap(): void {
    const problems = telegramConfigProblems(this.config);
    // hech narsa berilmagan — odatiy holat; chala yoki noto‘g‘ri berilgan bo‘lsa — nomini aytamiz
    if (
      problems.length &&
      ['BOT_TOKEN', 'WEBHOOK_URL', 'WEBHOOK_SECRET'].some((key) =>
        this.config.get<string>(`TELEGRAM_${key}`)?.trim(),
      )
    )
      this.logger.warn(
        `Telegram bot o‘chiq — yo‘q yoki noto‘g‘ri: ${problems.join(', ')} (docs/BE-84-TELEGRAM-BOT.md)`,
      );
    void this.register();
  }

  @Cron(CronExpression.EVERY_5_MINUTES, {
    name: 'notification-telegram-webhook',
    waitForCompletion: true,
  })
  async register(): Promise<void> {
    if (this.registered || !telegramBotEnabled(this.config)) return;
    try {
      await callTelegram(this.config, 'setWebhook', {
        url: this.config.get<string>('TELEGRAM_WEBHOOK_URL')!.trim(),
        secret_token: this.config
          .get<string>('TELEGRAM_WEBHOOK_SECRET')!
          .trim(),
        allowed_updates: ['message', 'my_chat_member'],
      });
      this.registered = true;
      this.logger.log('Telegram bot webhooki ro‘yxatdan o‘tdi');
    } catch (error) {
      this.logger.warn(
        `Telegram bot webhooki ro‘yxatdan o‘tmadi: ${(error as Error).message}`,
      );
    }
  }
}
