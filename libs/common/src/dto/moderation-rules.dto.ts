import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { toPlainText } from '../text/plain-text';
import { IsLeadBigintId } from './lead.dto';

/**
 * BE-64 (ADM-1, TZ 8 «Reklama va BAD», EQ-10): taqiqlangan tovar turlari va mahsulot tasdig‘idagi tekshiruv ro‘yxati.
 * Ro‘yxatlar mazmuni yuristdan (EQ-10) — admin API orqali kiritiladi; u kelguncha taqiqlangan ro‘yxat bo‘sh.
 */

/** Tekshiruv bandi qaysi mahsulotlarga: hammasiga yoki faqat BAD ga (o‘z belgisi yoki toifasi BAD). */
export enum ModerationCheckScope {
  ALL = 'ALL',
  BAD = 'BAD',
}

/** Tizim bandlari: o‘chirilmaydi va doirasi o‘zgarmaydi (matnini yurist matniga moslab tahrirlash mumkin). */
export enum ModerationCheckCode {
  /** TZ 8: BAD mahsulotda «Dori vositasi emas» yozuvi — tasdiqda majburiy (BE-64 TC2). */
  NOT_MEDICINE = 'NOT_MEDICINE',
}

/** BE-25 (FE-45 §2): reklama qoidasi qayerda tekshiriladi — mahsulot tasdig‘i, kreativ, sotuvchi sahifasi. */
export enum ModerationRulePlace {
  PRODUCT = 'PRODUCT',
  CREATIVE = 'CREATIVE',
  LANDING = 'LANDING',
}

export const MODERATION_RULES_RPC = {
  BANNED_LIST: 'catalog.moderation.banned.list',
  BANNED_CREATE: 'catalog.moderation.banned.create',
  BANNED_UPDATE: 'catalog.moderation.banned.update',
  BANNED_DELETE: 'catalog.moderation.banned.delete',
  CHECKLIST_LIST: 'catalog.moderation.checklist.list',
  CHECKLIST_CREATE: 'catalog.moderation.checklist.create',
  CHECKLIST_UPDATE: 'catalog.moderation.checklist.update',
  CHECKLIST_DELETE: 'catalog.moderation.checklist.delete',
  /** Sotuvchi o‘qiydigan qoidalar (faqat o‘qish). */
  AD_RULES: 'catalog.moderation.ad-rules',
} as const;

/** `'true'`/`'false'` (query) → boolean; boshqasi o‘zgarmaydi (validator rad etadi). */
const toBool = ({ value }: { value: unknown }) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

/** Ko‘p qatorli matn (sotuvchiga ko‘rinadigan izoh): faqat boshi va oxiri qirqiladi; bo‘sh — null. */
const toTextOrNull = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() || null : value;

// ------------------------------------------------------------------ taqiqlangan ro‘yxat

export class BannedItemDto {
  @ApiProperty({ example: '3' }) id: string;

  @ApiProperty({
    example: 'Retsept bilan beriladigan dori vositalari',
    description: 'Tovar turi nomi (EQ-10 «Taqiqlangan tovarlar» bandidan)',
  })
  name: string;

  @ApiProperty({
    example: 'Faqat dorixonada sotiladi',
    description: 'Nega taqiqlangan',
  })
  reason: string;

  @ApiProperty({
    example: 'EQ-10, 2-band',
    description: 'Manba hujjati (qonun, yurist xulosasi va h.k.)',
  })
  sourceDocument: string;

  @ApiProperty({
    example: 'Sigaret, vape va suyuqliklari',
    nullable: true,
    type: String,
    description: 'BE-25 (FE-45): «Nimalar kiradi» (ixtiyoriy)',
  })
  scope: string | null;

  @ApiProperty({ example: '7', nullable: true, type: String })
  createdBy: string | null;

  @ApiProperty({
    example: '12',
    nullable: true,
    type: String,
    description:
      'Bog‘langan katalog toifasi: shu toifa va uning ichki toifalaridagi mahsulot moderatsiyada belgi bilan chiqadi (`banned`). ' +
      'Bo‘sh — faqat ro‘yxatdagi yozuv (sotuvchi qoidalarida ko‘rinadi)',
  })
  categoryId: string | null;

  @ApiProperty({ example: 'Dori-darmon', nullable: true, type: String })
  categoryName: string | null;

  @ApiProperty({
    example: false,
    description: 'Yumshoq o‘chirilgan (faqat `includeDeleted=true` bilan)',
  })
  isDeleted: boolean;

  @ApiProperty({ example: null, nullable: true, type: String })
  deletedAt: Date | null;

  @ApiProperty({ example: '2026-12-18T10:00:00.000Z' }) createdAt: Date;
  @ApiProperty({ example: '2026-12-18T10:00:00.000Z' }) updatedAt: Date;
}

export class BannedItemListDto {
  @ApiProperty({ type: [BannedItemDto] }) items: BannedItemDto[];
}

export class BannedItemsQueryDto {
  @ApiPropertyOptional({
    example: false,
    description: 'O‘chirilganlar ham (tarix uchun)',
  })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  includeDeleted?: boolean;
}

export class CreateBannedItemDto {
  @ApiProperty({ example: 'Retsept bilan beriladigan dori vositalari' })
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty({ message: 'name nomi majburiy' })
  @MaxLength(255)
  name: string;

  @ApiProperty({ example: 'Faqat dorixonada sotiladi' })
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty({ message: 'reason sabab majburiy' })
  @MaxLength(1000)
  reason: string;

  @ApiProperty({ example: 'EQ-10, 2-band' })
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty({ message: 'sourceDocument manba hujjati majburiy' })
  @MaxLength(500)
  sourceDocument: string;

  @ApiPropertyOptional({
    example: 'Sigaret, vape va suyuqliklari',
    nullable: true,
    type: String,
    maxLength: 500,
    description: 'BE-25 (FE-45): «Nimalar kiradi»',
  })
  @IsOptional()
  @Transform(toTextOrNull)
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(500)
  scope?: string | null;

  @ApiPropertyOptional({
    example: '12',
    nullable: true,
    type: String,
    description:
      'Katalog toifasi (ixtiyoriy): bitta toifaga bitta faol yozuv. `null` — bog‘lanmagan',
  })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsLeadBigintId('categoryId')
  categoryId?: string | null;
}

export class UpdateBannedItemDto extends PartialType(CreateBannedItemDto) {}

// ------------------------------------------------------------------ tekshiruv ro‘yxati

export class ModerationCheckItemDto {
  @ApiProperty({ example: '1' }) id: string;

  @ApiProperty({
    enum: ModerationCheckCode,
    nullable: true,
    example: ModerationCheckCode.NOT_MEDICINE,
    description:
      'Tizim bandi kodi (o‘chirilmaydi, doirasi o‘zgarmaydi); admin qo‘shgan bandda — null',
  })
  code: ModerationCheckCode | null;

  @ApiProperty({ example: '«Dori vositasi emas» yozuvi bor' })
  title: string;

  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description: 'Izoh — sotuvchi qoidalarida ham ko‘rinadi',
  })
  description: string | null;

  @ApiProperty({
    enum: ModerationCheckScope,
    description:
      'ALL — har mahsulot tasdig‘ida; BAD — faqat BAD mahsulotda (o‘z belgisi yoki toifasi)',
  })
  scope: ModerationCheckScope;

  @ApiProperty({ example: 0, description: 'Tartib (kichigi oldin)' })
  sortOrder: number;

  @ApiProperty({
    enum: ModerationRulePlace,
    isArray: true,
    example: [ModerationRulePlace.PRODUCT],
    description:
      'BE-25 (FE-45): qayerda tekshiriladi; mahsulot tasdig‘ida faqat `PRODUCT` li bandlar majburiy',
  })
  places: ModerationRulePlace[];

  @ApiProperty({ example: '7', nullable: true, type: String })
  createdBy: string | null;

  @ApiProperty({ example: '2026-12-18T10:00:00.000Z' }) createdAt: Date;
  @ApiProperty({ example: '2026-12-18T10:00:00.000Z' }) updatedAt: Date;
}

export class ModerationChecklistDto {
  @ApiProperty({ type: [ModerationCheckItemDto] })
  items: ModerationCheckItemDto[];
}

export class CreateModerationCheckItemDto {
  @ApiProperty({ example: 'Davolash va’dasi yo‘q' })
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty({ message: 'title band matni majburiy' })
  @MaxLength(255)
  title: string;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 2000 })
  @IsOptional()
  @Transform(toTextOrNull)
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiProperty({ enum: ModerationCheckScope })
  @IsEnum(ModerationCheckScope)
  scope: ModerationCheckScope;

  @ApiPropertyOptional({ example: 0, minimum: 0, maximum: 1000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000)
  sortOrder?: number;

  @ApiPropertyOptional({
    enum: ModerationRulePlace,
    isArray: true,
    example: [ModerationRulePlace.PRODUCT],
    description: 'BE-25 (FE-45): berilmasa — `[PRODUCT]`',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: 'places kamida bitta joy' })
  @ArrayMaxSize(3)
  @ArrayUnique()
  @IsEnum(ModerationRulePlace, { each: true })
  places?: ModerationRulePlace[];
}

export class UpdateModerationCheckItemDto extends PartialType(
  CreateModerationCheckItemDto,
) {}

/**
 * `POST /admin/products/:id/approve`: admin belgilagan bandlar (ID lar). Mahsulotga taalluqli hamma faol band
 * belgilanmasa — 400 (BE-64).
 */
export class ApproveProductDto {
  @ApiProperty({
    type: [String],
    example: ['1', '2'],
    description:
      'Belgilangan tekshiruv bandlari (`GET /admin/moderation/checklist`). `places` ida `PRODUCT` bor bandlardan doirasi `ALL` ' +
      'bo‘lgan hammasi, BAD mahsulotda `BAD` bandlari ham (jumladan «Dori vositasi emas») majburiy; mahsulotga taalluqli band ' +
      'bo‘lmasa — `[]`',
  })
  @IsArray({
    message:
      'checklist tekshiruv ro‘yxati yuborilmagan (massiv bo‘lishi kerak)',
  })
  @ArrayMaxSize(200, { message: 'checklist 200 bandgacha' })
  @ArrayUnique({ message: 'checklist bandlari takrorlanmasin' })
  @IsLeadBigintId('checklist', { each: true })
  checklist: string[];
}

/** Admin ro‘yxati va kartasida: mahsulot toifasi taqiqlangan (BE-64 TC4). */
export class ProductBannedMarkDto {
  @ApiProperty({ example: '3', description: 'Taqiqlangan ro‘yxat yozuvi' })
  id: string;
  @ApiProperty({ example: 'Retsept bilan beriladigan dori vositalari' })
  name: string;
  @ApiProperty({ example: 'Faqat dorixonada sotiladi' }) reason: string;
  @ApiProperty({
    example: '12',
    description: 'Taqiqlangan toifa (mahsulot toifasi yoki uning otasi)',
  })
  categoryId: string;
}

// ------------------------------------------------------------------ sotuvchi uchun qoidalar (faqat o‘qish)

export class AdRuleCheckDto {
  @ApiProperty({ example: '«Dori vositasi emas» yozuvi bor' }) title: string;
  @ApiProperty({ example: null, nullable: true, type: String })
  description: string | null;
  @ApiProperty({ enum: ModerationCheckScope }) scope: ModerationCheckScope;
}

export class AdRuleBannedDto {
  @ApiProperty({ example: 'Retsept bilan beriladigan dori vositalari' })
  name: string;
  @ApiProperty({ example: 'Faqat dorixonada sotiladi' }) reason: string;
  @ApiProperty({ example: 'EQ-10, 2-band' }) sourceDocument: string;
  @ApiProperty({ example: 'Dori-darmon', nullable: true, type: String })
  categoryName: string | null;
}

export class AdRulesDto {
  @ApiProperty({
    type: [AdRuleCheckDto],
    description:
      'Reklama talablari — admin mahsulot tasdig‘ida tekshiradigan bandlar (BAD — faqat BAD mahsulot reklamasida)',
  })
  checklist: AdRuleCheckDto[];

  @ApiProperty({
    type: [AdRuleBannedDto],
    description:
      'Taqiqlangan tovar turlari (EQ-10 kelguncha bo‘sh bo‘lishi mumkin)',
  })
  banned: AdRuleBannedDto[];

  @ApiProperty({
    example: '2026-12-18T10:00:00.000Z',
    nullable: true,
    type: String,
    description:
      'Qoidalar oxirgi o‘zgargan vaqt (o‘chirish ham); hech narsa yo‘q — null',
  })
  updatedAt: string | null;
}
