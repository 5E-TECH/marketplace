import { Module } from '@nestjs/common';
import { TelegramAdapter } from '../adapters/telegram.adapter';
import { TelegramBotService } from './telegram-bot.service';
import { TelegramConnectionService } from './telegram-connection.service';
import { TelegramDispatchService } from './telegram-dispatch.service';
import { TelegramWebhookService } from './telegram-webhook.service';
import { TelegramController } from './telegram.controller';

/** BE-84 (SOT-10): Telegram bot — ulash, kabinet xabarlarini yuborish, webhook. Sozlanmaguncha o‘chiq. */
@Module({
  controllers: [TelegramController],
  providers: [
    TelegramAdapter,
    TelegramBotService,
    TelegramConnectionService,
    TelegramDispatchService,
    TelegramWebhookService,
  ],
})
export class TelegramModule {}
