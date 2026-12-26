import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotificationChannel } from '../entities/notification-delivery.entity';
import { callTelegram } from '../telegram/telegram-api';
import { AdapterMessage, NotificationAdapter } from './notification-adapter';

/** Telegram xabari 4096 belgidan oshmaydi: sarlavha (≤ 255) va shuncha matn sig‘adi. */
const BODY_MAX = 3_500;

@Injectable()
export class TelegramAdapter implements NotificationAdapter {
  readonly channel = NotificationChannel.TELEGRAM;

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return Boolean(this.config.get<string>('TELEGRAM_BOT_TOKEN'));
  }

  /** Xatoda `TelegramApiError` (BE-84): turi bo‘yicha qayta urinish yoki ulanishni uzish. */
  async send(message: AdapterMessage): Promise<void> {
    const body =
      message.body.length > BODY_MAX
        ? `${message.body.slice(0, BODY_MAX).trimEnd()}…`
        : message.body;
    await callTelegram(this.config, 'sendMessage', {
      chat_id: message.recipient,
      text: `<b>${this.escape(message.title)}</b>\n${this.escape(body)}`,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
  }

  private escape(value: string): string {
    return value.replace(
      /[&<>]/g,
      (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]!,
    );
  }
}
