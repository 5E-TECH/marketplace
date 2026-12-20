import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

/**
 * BE-116 (TZ LID-7): landing konstruktori — sotuvchi o‘z sahifasiga matn va rasm bloklarini qo‘shadi, admin tasdiqlamagan
 * versiya ochiq sahifada ko‘rinmaydi.
 *
 * Tartib: QORALAMA (`DRAFT`) → MODERATSIYADA (`PENDING`) → TASDIQLANGAN (`APPROVED`) | RAD (`REJECTED`, sabab bilan).
 * Ochiq sahifa (`GET /landing/:code`) oxirgi tasdiqlangan versiya bloklarini beradi (`blocks`); yangi versiya
 * tasdiqlangunicha eskisi ko‘rinib turadi. Narx, yetkazish va buyurtma formasi platformaniki — bloklar ularni
 * o‘zgartirmaydi [taklif]. Rasm — `POST /affiliate/streams/{id}/landing/images` bilan yuklangan (`landings/` papkasi).
 */
export enum LandingVersionStatus {
  DRAFT = 'DRAFT',
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

export enum LandingBlockType {
  TEXT = 'TEXT',
  IMAGE = 'IMAGE',
}

/** Bloklar soni, matn va izoh chegaralari [taklif]. */
export const LANDING_BLOCKS_MAX = 20;
export const LANDING_TEXT_MAX = 2000;
export const LANDING_CAPTION_MAX = 200;
/** Landing rasmlari papkasi (ochiq o‘qiladi). */
export const LANDING_MEDIA_FOLDER = 'landings';

export const LANDING_BUILDER_RPC = {
  AFFILIATE_GET: 'lead.landing-builder.affiliate-get',
  SAVE_DRAFT: 'lead.landing-builder.save-draft',
  SUBMIT: 'lead.landing-builder.submit',
  ADMIN_LIST: 'lead.landing-builder.admin-list',
  ADMIN_GET: 'lead.landing-builder.admin-get',
  APPROVE: 'lead.landing-builder.approve',
  REJECT: 'lead.landing-builder.reject',
} as const;

/** file-service: landing rasmi manzilini tekshirish (platforma omborida, `landings/` papkasida va mavjud). */
export const LANDING_IMAGE_RPC = {
  VERIFY: 'file.landing-image.verify',
} as const;

export class LandingBlockDto {
  @ApiProperty({ enum: LandingBlockType })
  @IsEnum(LandingBlockType)
  type: LandingBlockType;

  @ApiPropertyOptional({
    description: `Faqat TEXT: oddiy matn (HTML emas), ${LANDING_TEXT_MAX} belgigacha`,
  })
  @ValidateIf((block: LandingBlockDto) => block.type === LandingBlockType.TEXT)
  @IsString()
  @MinLength(1)
  @MaxLength(LANDING_TEXT_MAX)
  text?: string;

  @ApiPropertyOptional({
    description: 'Faqat IMAGE: `…/landing/images` javobidagi `url`',
  })
  @ValidateIf((block: LandingBlockDto) => block.type === LandingBlockType.IMAGE)
  @IsUrl({ protocols: ['http', 'https'], require_tld: false })
  @MaxLength(500)
  imageUrl?: string;

  @ApiPropertyOptional({
    description: `IMAGE izohi, ${LANDING_CAPTION_MAX} belgigacha`,
  })
  @IsOptional()
  @IsString()
  @MaxLength(LANDING_CAPTION_MAX)
  caption?: string;
}

export class SaveLandingDraftDto {
  @ApiProperty({ type: [LandingBlockDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(LANDING_BLOCKS_MAX)
  @ValidateNested({ each: true })
  @Type(() => LandingBlockDto)
  blocks: LandingBlockDto[];
}

export class RejectLandingDto {
  @ApiProperty({ example: 'Davolash va’dasi: «100% shifo» — taqiqlangan' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class AdminLandingQueryDto {
  @ApiPropertyOptional({
    enum: LandingVersionStatus,
    description: 'Sukut — PENDING',
  })
  @IsOptional()
  @IsEnum(LandingVersionStatus)
  status?: LandingVersionStatus;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class LandingVersionDto {
  @ApiProperty() id: string;
  @ApiProperty() streamId: string;
  @ApiProperty({ description: 'Sahifadagi tartib raqami (1, 2, …)' })
  version: number;
  @ApiProperty({ enum: LandingVersionStatus }) status: LandingVersionStatus;
  @ApiProperty({ type: [LandingBlockDto] }) blocks: LandingBlockDto[];
  @ApiProperty({ nullable: true, type: String }) rejectReason: string | null;
  @ApiProperty() createdAt: string;
  @ApiProperty() updatedAt: string;
  @ApiProperty({ nullable: true, type: String }) submittedAt: string | null;
  @ApiProperty({ nullable: true, type: String }) reviewedAt: string | null;
}

export class AffiliateLandingDto {
  @ApiProperty() streamId: string;
  @ApiProperty({
    type: LandingVersionDto,
    nullable: true,
    description: 'Ochiq sahifadagi (oxirgi tasdiqlangan) versiya',
  })
  live: LandingVersionDto | null;
  @ApiProperty({
    type: LandingVersionDto,
    nullable: true,
    description:
      'Ishlanayotgan versiya: qoralama, moderatsiyada yoki rad etilgan',
  })
  working: LandingVersionDto | null;
}

export class AdminLandingVersionDto extends LandingVersionDto {
  @ApiProperty() streamCode: string;
  @ApiProperty() affiliateId: string;
  @ApiProperty() productId: string;
  @ApiProperty({ nullable: true, type: String }) reviewedBy: string | null;
  @ApiProperty({
    nullable: true,
    type: Boolean,
    description:
      'BAD mahsulot — davolash va’dalari qoidasi (EQ-10) bo‘yicha diqqat bilan; katalog javob bermasa null',
  })
  productIsBad: boolean | null;
}

export class AdminLandingPageDto {
  @ApiProperty({ type: [AdminLandingVersionDto] })
  items: AdminLandingVersionDto[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
  @ApiProperty() totalPages: number;
}

export class LandingImageDto {
  @ApiProperty({ description: 'Blokda `imageUrl` sifatida yuboriladi' })
  url: string;
  @ApiProperty() contentType: string;
  @ApiProperty() size: number;
}
