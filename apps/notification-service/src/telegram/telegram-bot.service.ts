import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BusinessException,
  ErrorCode,
  Role,
  TELEGRAM_START_TOKEN,
  TelegramBotReply,
  TelegramBotUpdate,
  TelegramConnectionDto,
  TelegramConnectionStatus,
  TelegramDisconnectReason,
  TelegramLinkDto,
} from '@app/common';
import {
  callTelegram,
  TelegramApiError,
  telegramBotEnabled,
} from './telegram-api';
import {
  LinkResult,
  TelegramConnectionService,
} from './telegram-connection.service';
import { BOT_TEXT } from './telegram-text';
import { isTopicOf, topicsFor } from './telegram-topics';

const LINK_REPLY: Record<LinkResult, string> = {
  LINKED: BOT_TEXT.linked,
  ALREADY_LINKED: BOT_TEXT.alreadyLinked,
  INVALID_LINK: BOT_TEXT.invalidLink,
  CHAT_TAKEN: BOT_TEXT.chatTaken,
};

/** BE-84: kabinetdagi ulash, uzish va tur sozlamasi; bot buyruqlariga javob. */
@Injectable()
export class TelegramBotService {
  private botUsername: string | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly connections: TelegramConnectionService,
  ) {}

  async status(userId: string, role: Role): Promise<TelegramConnectionDto> {
    const row = await this.connections.find(userId);
    const status = row?.chatId
      ? TelegramConnectionStatus.ACTIVE
      : row?.disconnectedAt
        ? TelegramConnectionStatus.DISCONNECTED
        : TelegramConnectionStatus.NOT_LINKED;
    const iso = (date: Date | null | undefined) => date?.toISOString() ?? null;
    return {
      available: telegramBotEnabled(this.config),
      status,
      username: row?.username ?? null,
      linkedAt: iso(row?.linkedAt),
      disconnectedAt: iso(row?.disconnectedAt),
      disconnectReason: row?.disconnectReason ?? null,
      topics: topicsFor(role, row?.mutedTopics ?? []),
    };
  }

  async link(userId: string): Promise<TelegramLinkDto> {
    if (!telegramBotEnabled(this.config))
      throw new BusinessException(
        'Telegram bot hali yoqilmagan',
        ErrorCode.TELEGRAM_NOT_CONFIGURED,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    const username = await this.username();
    const { token, expiresAt } = await this.connections.issueToken(userId);
    return {
      url: `https://t.me/${username}?start=${token}`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async unlink(userId: string, role: Role): Promise<TelegramConnectionDto> {
    await this.connections.disconnectUser(userId);
    return this.status(userId, role);
  }

  async setTopic(
    userId: string,
    role: Role,
    topic: string,
    enabled: boolean,
  ): Promise<TelegramConnectionDto> {
    if (!isTopicOf(role, topic))
      throw new NotFoundException('Xabar turi topilmadi');
    await this.connections.setTopic(userId, topic, enabled);
    return this.status(userId, role);
  }

  /** Bot yangilanishi (gateway webhooki imzoni tekshirgan). */
  async onUpdate(update: TelegramBotUpdate): Promise<TelegramBotReply> {
    switch (update.kind) {
      case 'START':
        if (!update.token || !TELEGRAM_START_TOKEN.test(update.token))
          return { text: BOT_TEXT.help };
        return {
          text: LINK_REPLY[
            await this.connections.link(
              update.token,
              update.chatId,
              update.username,
            )
          ],
        };
      case 'STOP':
        return {
          text: (await this.connections.disconnectChat(
            update.chatId,
            TelegramDisconnectReason.BOT,
          ))
            ? BOT_TEXT.stopped
            : BOT_TEXT.notLinked,
        };
      case 'BLOCKED':
        await this.connections.disconnectChat(
          update.chatId,
          TelegramDisconnectReason.BLOCKED,
        );
        return { text: null };
      default:
        return { text: BOT_TEXT.help };
    }
  }

  /** Bot nomi havola uchun — Telegramdan (`getMe`) bir marta olinadi, alohida sozlama kerak emas. */
  private async username(): Promise<string> {
    if (this.botUsername) return this.botUsername;
    try {
      const me = await callTelegram<{ username?: string }>(
        this.config,
        'getMe',
      );
      if (!me?.username)
        throw new TelegramApiError('UNAVAILABLE', 'getMe: bot nomi yo‘q');
      return (this.botUsername = me.username);
    } catch (error) {
      throw new BusinessException(
        `Telegram hozir javob bermayapti: ${(error as Error).message}`,
        ErrorCode.TELEGRAM_UNAVAILABLE,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }
}
