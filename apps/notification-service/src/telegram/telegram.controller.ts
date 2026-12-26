import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  Role,
  RpcHttpExceptionFilter,
  TELEGRAM_BOT_RPC,
  TelegramBotReply,
  TelegramBotUpdate,
  TelegramConnectionDto,
  TelegramLinkDto,
} from '@app/common';
import { TelegramBotService } from './telegram-bot.service';

/** BE-84: Telegram bot RPC lari (rol, throttle va webhook kaliti — gateway). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class TelegramController {
  constructor(private readonly bot: TelegramBotService) {}

  @MessagePattern({ cmd: TELEGRAM_BOT_RPC.STATUS })
  status(
    @Payload() data: { userId: string; role: Role },
  ): Promise<TelegramConnectionDto> {
    return this.bot.status(data.userId, data.role);
  }

  @MessagePattern({ cmd: TELEGRAM_BOT_RPC.LINK })
  link(@Payload() data: { userId: string }): Promise<TelegramLinkDto> {
    return this.bot.link(data.userId);
  }

  @MessagePattern({ cmd: TELEGRAM_BOT_RPC.UNLINK })
  unlink(
    @Payload() data: { userId: string; role: Role },
  ): Promise<TelegramConnectionDto> {
    return this.bot.unlink(data.userId, data.role);
  }

  @MessagePattern({ cmd: TELEGRAM_BOT_RPC.SET_TOPIC })
  setTopic(
    @Payload()
    data: {
      userId: string;
      role: Role;
      topic: string;
      enabled: boolean;
    },
  ): Promise<TelegramConnectionDto> {
    return this.bot.setTopic(data.userId, data.role, data.topic, data.enabled);
  }

  @MessagePattern({ cmd: TELEGRAM_BOT_RPC.UPDATE })
  update(@Payload() update: TelegramBotUpdate): Promise<TelegramBotReply> {
    return this.bot.onUpdate(update);
  }
}
