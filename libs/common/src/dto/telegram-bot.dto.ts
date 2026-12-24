import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import { Role } from '../enums';

/** BE-84 (SOT-10, TZ 6.12): Telegram bot — gateway ↔ notification-service RPC lari. */
export const TELEGRAM_BOT_RPC = {
  /** { userId, role } → TelegramConnectionDto */
  STATUS: 'notifications.telegram.status',
  /** { userId } → TelegramLinkDto (bir martalik havola); sozlanmagan yoki Telegram javob bermasa — 503. */
  LINK: 'notifications.telegram.link',
  /** { userId, role } → TelegramConnectionDto */
  UNLINK: 'notifications.telegram.unlink',
  /** { userId, role, topic, enabled } → TelegramConnectionDto; rolga tegishli bo‘lmagan tur — 404. */
  SET_TOPIC: 'notifications.telegram.set-topic',
  /** TelegramBotUpdate (gateway webhooki) → TelegramBotReply */
  UPDATE: 'notifications.telegram.update',
} as const;

/** Deep-link tokeni: Telegram `start` parametri — ko‘pi bilan 64 belgi, `A-Za-z0-9_-`. */
export const TELEGRAM_START_TOKEN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Bot yangilanishining kerakli qismi. Gateway Telegram tanasidan faqat shularni oladi — xabar matni, ism va boshqa
 * shaxsiy maydonlar navbatga tushmaydi.
 */
export interface TelegramBotUpdate {
  /** START — `/start [token]`; STOP — `/stop`; BLOCKED — foydalanuvchi botni blokladi; OTHER — boshqa matn. */
  kind: 'START' | 'STOP' | 'BLOCKED' | 'OTHER';
  /** Shaxsiy chat ID si (musbat son, satr). */
  chatId: string;
  /** Faqat START: havoladagi token; yo‘q yoki shakli noto‘g‘ri — null. */
  token: string | null;
  /** Telegram foydalanuvchi nomi (`@` siz); yo‘q bo‘lsa null. */
  username: string | null;
}

/** Bot javobi matni; null — javob yo‘q. */
export interface TelegramBotReply {
  text: string | null;
}

/** «Tur bo‘yicha sozlama»: xabar guruhlari. Sukutda hammasi yoqiq. */
export enum TelegramTopic {
  NEW_SALE = 'new_sale',
  DELIVERED = 'delivered',
  REFUSED = 'refused',
  PAYOUT = 'payout',
  OFFER = 'offer',
  MEASURE = 'measure',
  INBOUND = 'inbound',
  STOCK = 'stock',
  LOT_RETURN = 'lot_return',
  PRODUCT = 'product',
  ACCOUNT = 'account',
}

/** Bot ulash mumkin bo‘lgan rollar: sotuvchi va optovik. */
export const TELEGRAM_BOT_ROLES = [Role.AFFILIATE, Role.WHOLESALER] as const;

export enum TelegramConnectionStatus {
  /** Hali ulanmagan. */
  NOT_LINKED = 'NOT_LINKED',
  ACTIVE = 'ACTIVE',
  /** Uzilgan: `disconnectReason` ga qarang. */
  DISCONNECTED = 'DISCONNECTED',
}

export enum TelegramDisconnectReason {
  /** Kabinetdan uzildi. */
  CABINET = 'CABINET',
  /** Botda `/stop`. */
  BOT = 'BOT',
  /** Bot bloklangan yoki chat topilmadi. */
  BLOCKED = 'BLOCKED',
}

export class TelegramTopicDto {
  @ApiProperty({ enum: TelegramTopic, example: TelegramTopic.NEW_SALE })
  key: TelegramTopic;

  @ApiProperty({ example: 'Yangi sotuv' })
  title: string;

  @ApiProperty({
    example: true,
    description: 'false — shu tur Telegramga yuborilmaydi (kabinetda qoladi)',
  })
  enabled: boolean;
}

export class TelegramConnectionDto {
  @ApiProperty({
    example: true,
    description:
      'false — bot serverda hali sozlanmagan: «Telegramni ulash» ko‘rsatilmaydi',
  })
  available: boolean;

  @ApiProperty({
    enum: TelegramConnectionStatus,
    example: TelegramConnectionStatus.ACTIVE,
  })
  status: TelegramConnectionStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'ali_savdo',
    description: 'Ulangan Telegram foydalanuvchi nomi (`@` siz); yo‘q — null',
  })
  username: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  linkedAt: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  disconnectedAt: string | null;

  @ApiProperty({
    enum: TelegramDisconnectReason,
    nullable: true,
    example: null,
    description:
      'Faqat `DISCONNECTED` da: CABINET — kabinetdan, BOT — botda `/stop`, BLOCKED — bot bloklangan',
  })
  disconnectReason: TelegramDisconnectReason | null;

  @ApiProperty({
    type: [TelegramTopicDto],
    description: 'Shu rolga tegishli xabar turlari',
  })
  topics: TelegramTopicDto[];
}

export class TelegramLinkDto {
  @ApiProperty({
    example: 'https://t.me/elchi_market_bot?start=BIR_MARTALIK_TOKEN',
    description:
      'Bir martalik havola: foydalanuvchi ochadi va botda «Start» ni bosadi. Boshqa odamga berilmasin',
  })
  url: string;

  @ApiProperty({ format: 'date-time', example: '2026-12-22T10:10:00.000Z' })
  expiresAt: string;
}

export class UpdateTelegramTopicDto {
  @ApiProperty({ example: false })
  @IsBoolean()
  enabled: boolean;
}
