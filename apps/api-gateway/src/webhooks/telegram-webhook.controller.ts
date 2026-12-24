import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBody,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Request } from 'express';
import {
  ProviderCallback,
  rawResponse,
  RmqClient,
  sendRpc,
  TELEGRAM_BOT_RPC,
  TELEGRAM_START_TOKEN,
  TelegramBotReply,
  TelegramBotUpdate,
} from '@app/common';

const PRIVATE_CHAT_ID = /^[1-9]\d{0,15}$/;
const USERNAME = /^[A-Za-z0-9_]{1,64}$/;
const COMMAND = /^\/(start|stop)(?:@\w+)?(?:\s+(\S+))?\s*$/i;

/**
 * BE-84 (SOT-10): Telegram bot webhooki. Telegram har so‘rovda `setWebhook` da berilgan kalitni
 * `X-Telegram-Bot-Api-Secret-Token` sarlavhasida yuboradi; mos kelmasa yoki kalit sozlanmagan bo‘lsa — 401. Bot javobi
 * alohida so‘rovsiz, shu javob tanasida (`method: sendMessage`) qaytadi. notification-service javob bermasa — 5xx:
 * Telegram yangilanishni qayta yuboradi (takror xavfsiz: token bir martalik).
 */
@ApiTags('webhooks')
@ProviderCallback()
// hamma foydalanuvchi yangilanishi bir necha Telegram IP sidan keladi — IP chegarasi ularni birga to‘sib qo‘yardi
@SkipThrottle()
@Controller('webhooks/telegram')
export class TelegramWebhookController {
  constructor(
    @Inject(RmqClient.NOTIFICATION)
    private readonly notifications: ClientProxy,
    private readonly config: ConfigService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Telegram bot yangilanishlari (BE-84)',
    description:
      'Faqat Telegram chaqiradi. Shaxsiy chatdagi `/start <token>`, `/stop` va botni bloklash ishlanadi; guruh va boshqa yangilanishlar e’tiborsiz (200).',
  })
  @ApiHeader({ name: 'X-Telegram-Bot-Api-Secret-Token', required: true })
  @ApiBody({
    description: 'Telegram `Update` obyekti; faqat shu maydonlar o‘qiladi',
    schema: {
      type: 'object',
      properties: {
        update_id: { type: 'integer', example: 1 },
        message: {
          type: 'object',
          additionalProperties: true,
          description: 'Xabar: `chat` (id, type, username) va `text`',
        },
        my_chat_member: {
          type: 'object',
          additionalProperties: true,
          description: 'Bot bloklandi: `new_chat_member.status = kicked`',
        },
      },
    },
  })
  @ApiOkResponse({
    description: 'Bot javobi (`sendMessage`) yoki `{ ok: true }`',
    schema: { example: { ok: true } },
  })
  @ApiUnauthorizedResponse({ description: 'Kalit yo‘q yoki noto‘g‘ri' })
  async receive(
    // tana `@Body()` bilan bog‘lanmaydi: global ValidationPipe Telegramning ortiqcha maydonlarini 400 qilardi
    @Req() request: Request,
    @Headers('x-telegram-bot-api-secret-token') key: string | undefined,
  ) {
    const secret = this.config.get<string>('TELEGRAM_WEBHOOK_SECRET')?.trim();
    if (!secret || !key || !sameSecret(key, secret))
      throw new UnauthorizedException('Webhook kaliti noto‘g‘ri');
    const update = parseTelegramUpdate(request.body);
    if (!update) return rawResponse({ ok: true });
    const { text } = await sendRpc<TelegramBotReply>(
      this.notifications,
      { cmd: TELEGRAM_BOT_RPC.UPDATE },
      update,
    );
    return text
      ? rawResponse({ method: 'sendMessage', chat_id: update.chatId, text })
      : rawResponse({ ok: true });
  }
}

/** Uzunlik farqi ham vaqtdan bilinmasin — xeshlari solishtiriladi. */
function sameSecret(a: string, b: string): boolean {
  const hash = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(a), hash(b));
}

interface RawChat {
  id?: unknown;
  type?: unknown;
  username?: unknown;
}

/** Telegram `Update` dan faqat kerakli maydonlar; shaxsiy chat emas yoki keraksiz yangilanish — null. */
export function parseTelegramUpdate(body: unknown): TelegramBotUpdate | null {
  const update = (body ?? {}) as {
    message?: { chat?: RawChat; text?: unknown };
    my_chat_member?: {
      chat?: RawChat;
      new_chat_member?: { status?: unknown };
    };
  };
  const chat = update.message?.chat ?? update.my_chat_member?.chat;
  const chatId = String(chat?.id ?? '');
  if (chat?.type !== 'private' || !PRIVATE_CHAT_ID.test(chatId)) return null;
  const base = {
    chatId,
    token: null,
    username:
      typeof chat.username === 'string' && USERNAME.test(chat.username)
        ? chat.username
        : null,
  };
  if (!update.message)
    return update.my_chat_member?.new_chat_member?.status === 'kicked'
      ? { ...base, kind: 'BLOCKED' }
      : null;
  const text = update.message.text;
  const command = typeof text === 'string' ? COMMAND.exec(text.trim()) : null;
  if (!command) return { ...base, kind: 'OTHER' };
  if (command[1].toLowerCase() === 'stop') return { ...base, kind: 'STOP' };
  return {
    ...base,
    kind: 'START',
    token:
      command[2] && TELEGRAM_START_TOKEN.test(command[2]) ? command[2] : null,
  };
}
