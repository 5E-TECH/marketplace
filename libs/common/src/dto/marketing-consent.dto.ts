import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { MARKETING_CONSENT_VERSIONS } from './marketing-consent-fields';

/**
 * BE-108 (SAYT-4, TZ 6.11; 8-bo‘lim): mijozning reklama roziligi telefon bo‘yicha — lead-service (`lead.marketing_consent`).
 * Rozilik manbai: sotuvchi sahifasi, sayt yoki kabinet; bekor qilish: obunadan chiqish havolasi, STOP javobi, kabinet
 * yoki admin (mijoz qo‘ng‘iroq qilib so‘radi).
 */
export enum MarketingConsentSource {
  /** Sotuvchi sahifasi formasi (`POST /leads`). */
  LANDING = 'LANDING',
  /** Asosiy sayt buyurtmasi (`POST /storefront/orders`). */
  SITE = 'SITE',
  /** Mijoz kabineti [taklif]: kabinet tayyor bo‘lganda RPC orqali. */
  CABINET = 'CABINET',
  /** SMS dagi tokenli obunadan chiqish havolasi. */
  UNSUBSCRIBE_LINK = 'UNSUBSCRIBE_LINK',
  /** Mijoz SMS ga STOP deb javob yozdi [taklif]. */
  SMS_STOP = 'SMS_STOP',
  /** Admin mijoz so‘rovi bilan bekor qildi. */
  ADMIN = 'ADMIN',
}

export enum MarketingConsentStatus {
  GRANTED = 'GRANTED',
  REVOKED = 'REVOKED',
}

export const MARKETING_CONSENT_RPC = {
  /** Kabinetdan rozilik berish yoki bekor qilish [taklif]. */
  SET: 'lead.marketing-consent.set',
  UNSUBSCRIBE_INFO: 'lead.marketing-consent.unsubscribe-info',
  UNSUBSCRIBE: 'lead.marketing-consent.unsubscribe',
  SMS_INBOUND: 'lead.marketing-consent.sms-inbound',
  ADMIN_GET: 'lead.marketing-consent.admin-get',
  ADMIN_REVOKE: 'lead.marketing-consent.admin-revoke',
  /** Reklama yuborish filtri: roziligi bor (GRANTED) raqamlargina qaytadi. */
  RECIPIENTS: 'lead.marketing-consent.recipients',
} as const;

/**
 * Mijozga reklama SMS ining bildirishnoma turi: notification-service bu turdagi SMS ni 18:00–09:00 (Toshkent) da
 * yubormaydi — keyingi 09:00 ga suradi (8-bo‘lim, TC3). Qabul qiluvchilar faqat `MARKETING_CONSENT_RPC.RECIPIENTS` dan.
 */
export const CUSTOMER_MARKETING_NOTIFICATION_TYPE = 'customer_marketing';

/** Bitta filtr so‘rovidagi raqamlar chegarasi (kampaniya bo‘lak-bo‘lak so‘raydi). */
export const MARKETING_RECIPIENTS_MAX = 5_000;

export class MarketingConsentTextDto {
  @ApiProperty({ example: 'marketing-2026-12-22-taklif' }) version: string;
  @ApiProperty({ description: 'Formada katakcha yonida ko‘rsatiladigan matn' })
  text: string;
  @ApiProperty({
    description:
      'true — vaqtinchalik matn (yurist matni EQ-29 kelguncha) [taklif]',
  })
  provisional: boolean;
}

export class MarketingUnsubscribeInfoDto {
  @ApiProperty({
    example: '****4567',
    description: 'Niqoblangan raqam — mijoz o‘z raqamini taniydi',
  })
  phoneMasked: string;
  @ApiProperty({ description: 'Hozir reklama SMS olishga roziligi bormi' })
  subscribed: boolean;
}

export class MarketingUnsubscribeResultDto extends MarketingUnsubscribeInfoDto {
  @ApiProperty({
    description: 'true — avval chiqqan edi (takror bosish xavfsiz)',
  })
  alreadyUnsubscribed: boolean;
}

/** `POST /webhooks/sms/inbound` [taklif]: SMS provayderi mijoz javobini yuboradi (shakl EQ — provayder bilan). */
export class SmsInboundWebhookDto {
  @ApiProperty({ example: '+998901234567', description: 'Mijoz raqami' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  from: string;

  @ApiProperty({ example: 'STOP', description: 'Mijoz yozgan matn' })
  @IsString()
  @MaxLength(1000)
  text: string;
}

export class SmsInboundResultDto {
  @ApiProperty({ description: 'STOP so‘zi tanildi va rozilik bekor qilindi' })
  unsubscribed: boolean;
}

export class AdminMarketingConsentQueryDto {
  @ApiProperty({ example: '+998901234567' })
  @Matches(/^\+998\d{9}$/, {
    message: "phone +998XXXXXXXXX formatida bo'lishi kerak",
  })
  phone: string;
}

export class AdminMarketingConsentRevokeDto extends AdminMarketingConsentQueryDto {
  @ApiPropertyOptional({
    example: 'Mijoz qo‘ng‘iroq qilib so‘radi',
    description: 'Izoh (tarixga yoziladi)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class MarketingConsentEventDto {
  @ApiProperty({ enum: MarketingConsentStatus, description: 'Amal natijasi' })
  status: MarketingConsentStatus;
  @ApiProperty({ enum: MarketingConsentSource }) source: MarketingConsentSource;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Rozilik matni versiyasi (berishda)',
  })
  textVersion: string | null;
  @ApiProperty({ nullable: true, type: String }) leadId: string | null;
  @ApiProperty({ nullable: true, type: String }) actorId: string | null;
  @ApiProperty({ nullable: true, type: String }) note: string | null;
  @ApiProperty() at: string;
}

export class AdminMarketingConsentDto {
  @ApiProperty({ example: '+998901234567' }) phone: string;
  @ApiProperty({
    enum: MarketingConsentStatus,
    nullable: true,
    description: 'null — bu raqamda rozilik yozuvi yo‘q (reklama yuborilmaydi)',
  })
  status: MarketingConsentStatus | null;
  @ApiProperty({ nullable: true, type: String }) textVersion: string | null;
  @ApiProperty({ enum: MarketingConsentSource, nullable: true })
  source: MarketingConsentSource | null;
  @ApiProperty({ nullable: true, type: String }) grantedAt: string | null;
  @ApiProperty({ nullable: true, type: String }) revokedAt: string | null;
  @ApiProperty({ type: [MarketingConsentEventDto] })
  history: MarketingConsentEventDto[];
}

/** Kabinetdan [taklif] — RPC kirishi (gateway yo‘li mijoz kabineti bilan). */
export class SetMarketingConsentDto {
  @ApiProperty({ example: '+998901234567' })
  @Matches(/^\+998\d{9}$/)
  phone: string;

  @ApiProperty() @IsBoolean() granted: boolean;

  @ApiPropertyOptional({ enum: MARKETING_CONSENT_VERSIONS })
  @IsOptional()
  @IsIn(MARKETING_CONSENT_VERSIONS)
  textVersion?: string;
}

/** Filtr natijasi: faqat roziligi bor raqamlar va har biriga obunadan chiqish havolasi. */
export interface MarketingRecipient {
  phone: string;
  /** `MARKETING_UNSUBSCRIBE_URL`/`MARKETING_UNSUBSCRIBE_SECRET` sozlanmagan bo‘lsa — null. */
  unsubscribeUrl: string | null;
}

export interface MarketingRecipientsResult {
  recipients: MarketingRecipient[];
  /** Roziligi yo‘q, bekor qilingan yoki noto‘g‘ri raqamlar soni (raqamlarning o‘zi qaytmaydi). */
  excluded: number;
}
