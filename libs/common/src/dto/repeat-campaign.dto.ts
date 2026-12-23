import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateNested,
} from 'class-validator';
import { toPlainText } from '../text/plain-text';
import { IsLeadBigintId } from './lead.dto';
import { isCalendarDay } from './lot-return-request.dto';

/**
 * BE-109 (TZ 6.11 SAYT-4; №298, №299): takroriy xarid kampaniyasi — rozilik bergan avvalgi mijozga shaxsiy havolali SMS.
 * Hujjat: docs/BE-109-TAKRORIY-KAMPANIYA.md.
 */
export const REPEAT_CAMPAIGN_RPC = {
  PREVIEW: 'lead.repeat-campaign.preview',
  CREATE: 'lead.repeat-campaign.create',
  LIST: 'lead.repeat-campaign.list',
  GET: 'lead.repeat-campaign.get',
  START: 'lead.repeat-campaign.start',
  CANCEL: 'lead.repeat-campaign.cancel',
  /** Mijoz SMS dagi havolani ochdi. */
  OPEN_OFFER: 'lead.repeat-offer.open',
} as const;

/** Hozir faqat SMS (ega qarori 2026-12-23; Telegram keyin). */
export const REPEAT_CAMPAIGN_CHANNELS = ['SMS'] as const;
export type RepeatCampaignChannel = (typeof REPEAT_CAMPAIGN_CHANNELS)[number];

export enum RepeatCampaignStatus {
  DRAFT = 'DRAFT',
  SENDING = 'SENDING',
  DONE = 'DONE',
  CANCELLED = 'CANCELLED',
}

export const REPEAT_CAMPAIGN_TEXT_MAX = 300;
/** Havola amal qiladigan kunlar: sukut va chegara [taklif]. */
export const REPEAT_CAMPAIGN_LINK_DAYS = 14;
export const REPEAT_CAMPAIGN_LINK_DAYS_MAX = 60;

const DayField = (field: string, description: string) =>
  applyDecorators(
    ApiPropertyOptional({ example: '2026-11-01', description }),
    IsOptional(),
    Matches(/^\d{4}-\d{2}-\d{2}$/, { message: `${field} YYYY-MM-DD sana` }),
    ValidateBy({
      name: 'isCalendarDay',
      validator: {
        validate: (value) => isCalendarDay(value),
        defaultMessage: () => `${field} — bunday kun yo‘q`,
      },
    }),
  );

/** Segment — mijozning OXIRGI yetkazilgan (qaytarilmagan) xaridi bo‘yicha; shartlar VA bilan, bo‘sh — hamma mijoz. */
export class RepeatCampaignSegmentDto {
  @ApiPropertyOptional({
    example: '12',
    description:
      'Oxirgi xarid kategoriyasi: shu kategoriya yoki uning ichki kategoriyalaridagi mahsulot',
  })
  @IsOptional()
  @IsLeadBigintId('categoryId')
  categoryId?: string;

  @DayField('purchasedFrom', 'Oxirgi xarid yetkazilgan kun, Toshkent (kiradi)')
  purchasedFrom?: string;

  @DayField('purchasedTo', 'Oxirgi xarid yetkazilgan kun, Toshkent (kiradi)')
  purchasedTo?: string;
}

export class RepeatCampaignPreviewDto {
  @ApiPropertyOptional({ type: RepeatCampaignSegmentDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RepeatCampaignSegmentDto)
  segment?: RepeatCampaignSegmentDto;
}

export class CreateRepeatCampaignDto extends RepeatCampaignPreviewDto {
  @ApiProperty({ example: 'Qish — maishiy texnika', maxLength: 120 })
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @ApiPropertyOptional({
    enum: REPEAT_CAMPAIGN_CHANNELS,
    default: 'SMS',
    description: 'Hozir faqat SMS',
  })
  @IsOptional()
  @IsIn(REPEAT_CAMPAIGN_CHANNELS)
  channel?: RepeatCampaignChannel;

  @ApiProperty({
    example: 'Elchi Market: avvalgi xaridingiz uchun rahmat! Siz uchun taklif:',
    maxLength: REPEAT_CAMPAIGN_TEXT_MAX,
    description:
      'SMS matni. Shaxsiy havola va obunadan chiqish havolasi oxiriga o‘zi qo‘shiladi',
  })
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(REPEAT_CAMPAIGN_TEXT_MAX)
  text: string;

  @ApiPropertyOptional({
    example: REPEAT_CAMPAIGN_LINK_DAYS,
    default: REPEAT_CAMPAIGN_LINK_DAYS,
    minimum: 1,
    maximum: REPEAT_CAMPAIGN_LINK_DAYS_MAX,
    description: 'Shaxsiy havola SMS yuborilgandan keyin necha kun ishlaydi',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(REPEAT_CAMPAIGN_LINK_DAYS_MAX)
  linkTtlDays?: number;
}

export class RepeatCampaignPreviewResultDto {
  @ApiProperty({ example: 120, description: 'Segmentdagi mijozlar' })
  customers: number;
  @ApiProperty({ example: 20, description: 'Roziligi yo‘q — SMS ketmaydi' })
  noConsent: number;
  @ApiProperty({
    example: 5,
    description:
      'Roziligi bor, lekin oxirgi 31 kunda 2 ta reklama SMS olgan — hozir boshlansa SMS ketmaydi',
  })
  limitReached: number;
  @ApiProperty({ example: 95, description: 'Hozir boshlansa SMS oladiganlar' })
  willReceive: number;
  @ApiProperty({
    description:
      'false — yuborish serverda o‘chiq (sukut): kampaniya yaratiladi, lekin boshlab bo‘lmaydi',
  })
  sendingEnabled: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-12-25T04:00:00.000Z',
    description:
      'Hozir 18:00–09:00 (Toshkent) bo‘lsa — SMS lar keta boshlaydigan vaqt (09:00); kunduzi null',
  })
  deferredUntil: string | null;
}

/** Sonlar bir-biriga mos: customers = noConsent + limitReached + pending + sent + failed + cancelled. */
export class RepeatCampaignResultsDto {
  @ApiProperty({ example: 120, description: 'Segmentdagi mijozlar' })
  customers: number;
  @ApiProperty({
    example: 20,
    description: 'Yuborilmadi: rozilik yo‘q yoki bekor qilingan (SAYT-4)',
  })
  noConsent: number;
  @ApiProperty({
    example: 5,
    description: 'Yuborilmadi: 31 kunda 2 ta reklama SMS chegarasi',
  })
  limitReached: number;
  @ApiProperty({ example: 0, description: 'Navbatda' }) pending: number;
  @ApiProperty({ example: 94, description: 'Yuborildi' }) sent: number;
  @ApiProperty({
    example: 1,
    description: 'Yuborib bo‘lmadi (provayder rad etdi yoki natijasi noma’lum)',
  })
  failed: number;
  @ApiProperty({
    example: 0,
    description: 'Kampaniya to‘xtatilgani uchun yuborilmadi',
  })
  cancelled: number;
  @ApiProperty({ example: 30, description: 'Havolani ochgan mijozlar' })
  opened: number;
  @ApiProperty({
    example: 7,
    description: 'Havoladan kelgan buyurtmalar (sayt lidlari, dublikatlarsiz)',
  })
  orders: number;
}

export class RepeatCampaignDto {
  @ApiProperty({ example: '3' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: REPEAT_CAMPAIGN_CHANNELS })
  channel: RepeatCampaignChannel;
  @ApiProperty({ enum: RepeatCampaignStatus }) status: RepeatCampaignStatus;
  @ApiProperty({ type: RepeatCampaignSegmentDto })
  segment: RepeatCampaignSegmentDto;
  @ApiProperty() text: string;
  @ApiProperty({ example: REPEAT_CAMPAIGN_LINK_DAYS }) linkTtlDays: number;
  @ApiProperty({ type: String, nullable: true }) createdBy: string | null;
  @ApiProperty() createdAt: string;
  @ApiProperty({ type: String, nullable: true }) startedAt: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Hamma SMS yakunlangan yoki kampaniya to‘xtatilgan vaqt',
  })
  finishedAt: string | null;
  @ApiProperty({
    type: RepeatCampaignResultsDto,
    nullable: true,
    description: 'Boshlanmagan (DRAFT) kampaniyada null',
  })
  results: RepeatCampaignResultsDto | null;
}

export class RepeatCampaignsQueryDto {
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

export class RepeatCampaignsPageDto {
  @ApiProperty({ type: [RepeatCampaignDto] }) items: RepeatCampaignDto[];
  @ApiProperty({ example: 1 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({
    description: 'false — yuborish serverda o‘chiq (sukut), «Boshlash» 409',
  })
  sendingEnabled: boolean;
}

/** SMS dagi shaxsiy havola ochildi: telefon, ism va boshqa shaxsiy ma’lumot qaytmaydi. */
export class RepeatOfferDto {
  @ApiProperty({ description: 'Havola shu vaqtgacha ishlaydi' })
  expiresAt: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '12',
    description: 'Shu kategoriya ko‘rsatiladi; null — bosh sahifa',
  })
  categoryId: string | null;
}

/** `POST /storefront/orders`: noto‘g‘ri yoki muddati o‘tgan token buyurtmani to‘xtatmaydi — faqat sanalmaydi. */
export function RepeatOfferTokenField(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      type: String,
      maxLength: 64,
      description:
        'BE-109: mijoz reklama SMS idagi shaxsiy havoladan kelgan bo‘lsa — havoladagi token (kampaniya natijasi uchun). ' +
        'Noto‘g‘ri yoki muddati o‘tgan token buyurtmani to‘xtatmaydi',
    }),
    Transform(({ value }) =>
      typeof value === 'string' ? value.slice(0, 64) : undefined,
    ),
    IsOptional(),
    IsString(),
  );
}
