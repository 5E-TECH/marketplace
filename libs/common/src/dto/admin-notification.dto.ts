import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { AdminSellerQuality } from './admin-seller.dto';
import { IsLeadBigintId } from './lead.dto';

/**
 * C6.8 — eski auditoriya. BE-87 dan boshlab yangi xabar faqat sotuvchilar (AFFILIATE) segmentiga (`segment`) va
 * `sellers` deb yoziladi; `all` / `buyers` — faqat tarixdagi eski xabarlarda.
 */
export const BROADCAST_AUDIENCES = ['all', 'sellers', 'buyers'] as const;
export type BroadcastAudience = (typeof BROADCAST_AUDIENCES)[number];

/** BE-87: «oxirgi N kunda lidi bor» chegarasi, kun. */
export const SELLER_SEGMENT_MAX_ACTIVE_DAYS = 90;
/** BE-87: sifat (BE-55 `sellerQuality`) shu oxirgi kunlar ko‘rsatkichidan — admin «Sotuvchilar» ro‘yxati sukuti bilan bir xil. */
export const SELLER_SEGMENT_QUALITY_DAYS = 30;
/** BE-87: bitta xabar qabul qiluvchilari chegarasi [taklif]; oshsa — 400, segmentni toraytiring. */
export const SELLER_SEGMENT_MAX_RECIPIENTS = 50_000;

const SEGMENT_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * BE-87 (ADM-7) — sotuvchilar segmenti [taklif]. Asos — faol, bloklanmagan, o‘chirilmagan AFFILIATE; berilgan har
 * shart VA bilan qo‘shiladi, bo‘sh segment — hamma shunday sotuvchi.
 */
export class SellerSegmentDto {
  @ApiPropertyOptional({
    example: 7,
    minimum: 1,
    maximum: SELLER_SEGMENT_MAX_ACTIVE_DAYS,
    description:
      'Faollik: oxirgi N kunda (hozirdan N×24 soat) kamida bitta lidi bor sotuvchilar',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SELLER_SEGMENT_MAX_ACTIVE_DAYS)
  activeDays?: number;

  @ApiPropertyOptional({
    example: '12',
    description:
      'Kategoriya: shu kategoriya yoki uning ichki kategoriyalaridagi offerga o‘chirilmagan sahifasi bor sotuvchilar',
  })
  @IsOptional()
  @IsLeadBigintId('categoryId')
  categoryId?: string;

  @ApiPropertyOptional({
    enum: AdminSellerQuality,
    description:
      'Sifat holati (admin «Sotuvchilar» dagi bilan bir xil, oxirgi 30 kun): OK, LOW yoki NOT_RATED (lidi kam)',
  })
  @IsOptional()
  @IsEnum(AdminSellerQuality)
  quality?: AdminSellerQuality;

  @ApiPropertyOptional({
    example: '2026-11-01',
    description: 'Ro‘yxatdan o‘tgan sana, Toshkent kuni (kiradi)',
  })
  @IsOptional()
  @Matches(SEGMENT_DAY, { message: 'registeredFrom YYYY-MM-DD sana' })
  registeredFrom?: string;

  @ApiPropertyOptional({
    example: '2026-12-18',
    description: 'Ro‘yxatdan o‘tgan sana, Toshkent kuni (kiradi)',
  })
  @IsOptional()
  @Matches(SEGMENT_DAY, { message: 'registeredTo YYYY-MM-DD sana' })
  registeredTo?: string;
}

/** BE-87: segmentni hal qilish uchun servislararo RPC lar (dekoratorsiz shakllar; servis yuklamani o‘zi tekshiradi). */
export const SELLER_SEGMENT_RPC = {
  /** catalog: { categoryId } → { productIds } (kategoriya va ichki kategoriyalari, o‘chirilmagan mahsulotlar); yo‘q — 404. */
  CATEGORY_PRODUCTS: 'catalog.segment.category-products',
  /** lead: SellerSegmentLeadQuery → SellerSegmentLeadResult. */
  LEAD_AFFILIATES: 'lead.segment.affiliates',
  /** identity: SellerSegmentIdentityQuery → { ids } — mos sotuvchilar, id o‘sish tartibida. */
  IDENTITY_IDS: 'identity.broadcast.segment',
  /** identity: { ids } (≤ 500) → BroadcastContact[] — hali faol, bloklanmagan, o‘chirilmagan sotuvchilar aloqasi. */
  IDENTITY_CONTACTS: 'identity.broadcast.contacts',
} as const;

export interface SellerSegmentLeadQuery {
  activeDays?: number;
  /** Kategoriya mahsulotlari ([] — hech kim). */
  productIds?: string[];
  quality?: AdminSellerQuality;
}

/** `include` null — lid tomonida cheklov yo‘q; `exclude` — shulardan tashqari (NOT_RATED: baholanganlar). */
export interface SellerSegmentLeadResult {
  include: string[] | null;
  exclude: string[];
}

export interface SellerSegmentIdentityQuery {
  registeredFrom?: string;
  registeredTo?: string;
  /** Faqat shular (null/yo‘q — cheklov yo‘q, [] — hech kim). */
  ids?: string[] | null;
  excludeIds?: string[];
}

export interface BroadcastContact {
  id: string;
  phone: string;
  email: string | null;
}

/**
 * In-app (ilova ichidagi xabar) har doim yoziladi. Tashqi kanallar ixtiyoriy:
 * SMS pulli, shuning uchun sukut bo'yicha yuborilmaydi. Telegram chat id
 * foydalanuvchi profilida saqlanmaydi — ommaviy xabarda yo'q.
 */
export const BROADCAST_CHANNELS = ['sms', 'email'] as const;
export type BroadcastChannel = (typeof BROADCAST_CHANNELS)[number];

export const BROADCAST_STATUSES = [
  'QUEUED',
  'SENDING',
  'DONE',
  'FAILED',
] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];

export class UpdateNotificationTemplateDto {
  @ApiProperty({ example: 'Do‘kon tasdiqlandi', maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;

  @ApiProperty({
    example: '{shopName} do‘koningiz faol holatga o‘tdi.',
    maxLength: 2000,
    description:
      'O‘zgaruvchilar `{nomi}` ko‘rinishida; faqat shablon ro‘yxatidagilari',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  body: string;
}

export class NotificationTemplateDto {
  @ApiProperty({ example: 'shop_approved' }) key: string;
  @ApiProperty({ example: 'Do‘kon tasdiqlandi' }) name: string;
  @ApiProperty({ example: 'Admin do‘konni tasdiqlaganda sotuvchiga' })
  description: string;
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    example: { shopName: 'Do‘kon nomi' },
    description: 'Shablonda ishlatish mumkin bo‘lgan o‘zgaruvchilar',
  })
  variables: Record<string, string>;
  @ApiProperty() title: string;
  @ApiProperty() body: string;
  @ApiProperty({ description: 'false — standart matn' }) customized: boolean;
  @ApiProperty() defaultTitle: string;
  @ApiProperty() defaultBody: string;
  @ApiProperty({ nullable: true, type: String }) updatedAt: string | null;
}

export class BroadcastPreviewDto {
  @ApiPropertyOptional({
    type: SellerSegmentDto,
    description:
      'BE-87: sotuvchilar segmenti; berilmasa yoki bo‘sh — hamma faol sotuvchi',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SellerSegmentDto)
  segment?: SellerSegmentDto;

  @ApiPropertyOptional({
    example: '501',
    description:
      'BE-87: yangi offer haqida — xabarda offer va «Sahifa yaratish» (`POST /affiliate/streams { offerId }`). ' +
      'Offer sotuvchilarga ochiq bo‘lishi shart, aks holda 400.',
  })
  @IsOptional()
  @IsLeadBigintId('offerId')
  offerId?: string;

  @ApiPropertyOptional({
    enum: BROADCAST_CHANNELS,
    isArray: true,
    example: [],
    description:
      'Kabinet xabari doim. Qo‘shimcha kanallar ixtiyoriy: SMS pulli va 18:00–09:00 (Toshkent) da yuborilmaydi — ' +
      'ertasi 09:00 ga suriladi. Telegram — BE-84 dan keyin.',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(BROADCAST_CHANNELS, { each: true })
  channels?: BroadcastChannel[];

  @ApiProperty({ example: 'Yangi aksiya', maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;

  @ApiProperty({ example: 'Bugundan 20% chegirma!', maxLength: 2000 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  body: string;
}

export class BroadcastSendDto extends BroadcastPreviewDto {
  @ApiProperty({
    description:
      '`POST /admin/broadcast/preview` javobidagi token — aynan ko‘rib chiqilgan xabar yuboriladi',
  })
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  previewToken: string;
}

/** BE-87: xabardagi offer (sotuvchi «Sahifa yaratish» ni bosadi). */
export class BroadcastOfferDto {
  @ApiProperty({ example: '501' }) id: string;
  @ApiProperty({ example: 'Bluetooth quloqchin' }) name: string;
}

export class BroadcastPreviewResultDto {
  @ApiProperty({ type: SellerSegmentDto, description: 'Tozalangan segment' })
  segment: SellerSegmentDto;
  @ApiProperty({ type: BroadcastOfferDto, nullable: true })
  offer: BroadcastOfferDto | null;
  @ApiProperty({ enum: BROADCAST_CHANNELS, isArray: true })
  channels: BroadcastChannel[];
  @ApiProperty() title: string;
  @ApiProperty() body: string;
  @ApiProperty({ example: 42, description: 'Segmentdagi sotuvchilar soni' })
  recipientsCount: number;
  @ApiProperty({ description: 'Yuborishda qaytarilishi shart' })
  previewToken: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-12-20T04:00:00.000Z',
    description:
      'SMS tanlangan va hozir 18:00–09:00 (Toshkent) — SMS shu vaqtga suriladi; aks holda null',
  })
  smsDeferredUntil: string | null;
  @ApiProperty({
    description:
      'Shu muhitda SMS provayderi sozlanganmi (`SMS_PROVIDER`, BE-71). false — SMS tanlansa ham yuborilmaydi ' +
      '(yetkazish SKIPPED), kabinet xabari baribir ketadi',
  })
  smsAvailable: boolean;
}

/**
 * Misol — yuborib bo‘lingan xabar (tarix). `POST /admin/broadcast` javobida yangi xabar `QUEUED`, `sentCount` 0,
 * `finishedAt` null.
 */
export class BroadcastDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty({
    enum: BROADCAST_AUDIENCES,
    example: 'sellers',
    description:
      'BE-87 dan boshlab doim `sellers`; `all`/`buyers` — eski xabarlar',
  })
  audience: BroadcastAudience;
  @ApiProperty({
    type: SellerSegmentDto,
    nullable: true,
    example: { activeDays: 7 },
    description: 'BE-87 segmenti; eski (BE-87 dan oldingi) xabarda null',
  })
  segment: SellerSegmentDto | null;
  @ApiProperty({ type: BroadcastOfferDto, nullable: true, example: null })
  offer: BroadcastOfferDto | null;
  @ApiProperty({ enum: BROADCAST_CHANNELS, isArray: true, example: ['sms'] })
  channels: BroadcastChannel[];
  @ApiProperty({ example: 'Yangi aksiya' }) title: string;
  @ApiProperty({ example: 'Bugundan 20% chegirma!' }) body: string;
  @ApiProperty({ example: 42 }) recipientsCount: number;
  @ApiProperty({ example: 42 }) sentCount: number;
  @ApiProperty({ enum: BROADCAST_STATUSES, example: 'DONE' })
  status: BroadcastStatus;
  @ApiProperty({ nullable: true, type: String, example: '1' })
  createdBy: string | null;
  @ApiProperty({ example: '2026-11-20T08:00:00.000Z' }) createdAt: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-11-20T08:00:41.000Z',
  })
  finishedAt: string | null;
  @ApiProperty({ nullable: true, type: String, example: null })
  lastError: string | null;
  @ApiPropertyOptional({
    description:
      'true — shu token bilan allaqachon yuborilgan (ikki marta bosish)',
  })
  idempotent?: boolean;
}

export class BroadcastsQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class BroadcastsPageDto {
  @ApiProperty({ type: [BroadcastDto] }) items: BroadcastDto[];
  @ApiProperty({ example: 1 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}
