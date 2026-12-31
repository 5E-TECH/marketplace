import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { AffiliateQualityRulesDto } from './affiliate-measures.dto';

/**
 * BE-143 (FE-58 §3.1): `GET /admin/seller-ratings` — barcha sotuvchilarning kunlik sifat reytingi. Raqamlar BE-83
 * kunlik jadvalidan (`lead.affiliate_quality_daily`) o‘qiladi, qayta hisoblanmaydi: admin va sotuvchi bir xil raqamni
 * ko‘radi. Ism, niqoblangan telefon va blok — identity dan.
 */
export const SELLER_RATINGS_RPC = {
  /** lead-service: `{ day? }` → `SellerRatingsDay` (o‘sha kunning hamma qatorlari). */
  DAY: 'lead.admin.seller-ratings.day',
} as const;

export const SELLER_RATING_QUALITIES = ['OK', 'LOW', 'NOT_RATED'] as const;
export type SellerRatingQuality = (typeof SELLER_RATING_QUALITIES)[number];
export const SELLER_RATING_SANCTIONS = [
  'WARNING',
  'HOLD',
  'BLOCKED',
  'NONE',
] as const;
export const SELLER_RATING_SORTS = [
  'quality',
  'leads',
  'validRate',
  'confirmRate',
  'saleRate',
  'lowDays',
] as const;
export type SellerRatingSort = (typeof SELLER_RATING_SORTS)[number];
/** Bir kunda o‘qiladigan qatorlar chegarasi (sotuvchilar soni). */
export const SELLER_RATINGS_MAX_ROWS = 5_000;

export class SellerRatingsQueryDto {
  @ApiPropertyOptional({
    example: '2027-01-13',
    description: 'Sukut — oxirgi hisoblangan kun; kelajak — 400',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'day YYYY-MM-DD sana' })
  day?: string;

  @ApiPropertyOptional({ enum: SELLER_RATING_QUALITIES })
  @IsOptional()
  @IsIn(SELLER_RATING_QUALITIES)
  quality?: SellerRatingQuality;

  @ApiPropertyOptional({
    enum: SELLER_RATING_SANCTIONS,
    description: 'NONE — jazosiz',
  })
  @IsOptional()
  @IsIn(SELLER_RATING_SANCTIONS)
  sanction?: (typeof SELLER_RATING_SANCTIONS)[number];

  @ApiPropertyOptional({
    description: 'Ism, telefon (≥ 4 raqam) yoki ID (U-123 yoki 123)',
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    enum: SELLER_RATING_SORTS,
    default: 'quality',
    description:
      'quality — past, hisoblanmagan, me’yorda (ichida yaroqli % o‘sishi); foizlar — pasti tepada; lidlar va past kunlar — ko‘pi tepada',
  })
  @IsOptional()
  @IsIn(SELLER_RATING_SORTS)
  sort?: SellerRatingSort;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/** lead-service qatori (ism va blok gateway da qo‘shiladi). */
export interface SellerRatingSourceRow {
  affiliateId: string;
  day: string;
  leads: number;
  validLeads: number;
  confirmed: number;
  delivered: number;
  refused: number;
  validRate: number | null;
  confirmRate: number | null;
  saleRate: number | null;
  quality: SellerRatingQuality;
  lowReasons: string[];
  incidentId: string | null;
  /** HOLD yoki WARNING (admin «Sotuvchilar» bilan bir xil); blok — gateway da. */
  sanction: 'HOLD' | 'WARNING' | null;
  previous: {
    validRate: number | null;
    confirmRate: number | null;
    saleRate: number | null;
    quality: SellerRatingQuality;
  } | null;
  lowDays: number;
}

export interface SellerRatingsDay {
  /** Ko‘rsatilgan kun; hali hisoblanmagan bo‘lsa — so‘ralgan kun (qatorsiz), hech narsa bo‘lmasa null. */
  day: string | null;
  latest: string | null;
  computedAt: string | null;
  rules: AffiliateQualityRulesDto;
  rows: SellerRatingSourceRow[];
}

export class SellerRatingPreviousDto {
  @ApiProperty({ nullable: true, type: Number }) validRate!: number | null;
  @ApiProperty({ nullable: true, type: Number }) confirmRate!: number | null;
  @ApiProperty({ nullable: true, type: Number }) saleRate!: number | null;
  @ApiProperty({ enum: SELLER_RATING_QUALITIES }) quality!: SellerRatingQuality;
}

export class SellerRatingRowDto {
  @ApiProperty({ example: '107' }) affiliateId!: string;
  @ApiProperty({ nullable: true, type: String, example: 'Diyor Saidov' })
  name!: string | null;
  @ApiProperty({ nullable: true, type: String, example: '****0107' })
  phoneMasked!: string | null;
  @ApiProperty({ example: '2027-01-13' }) day!: string;
  @ApiProperty({ example: 64 }) leads!: number;
  @ApiProperty({ example: 34 }) validLeads!: number;
  @ApiProperty({ example: 11 }) confirmed!: number;
  @ApiProperty({ example: 6 }) delivered!: number;
  @ApiProperty({ example: 3 }) refused!: number;
  @ApiProperty({ nullable: true, type: Number, example: 53 }) validRate!:
    number | null;
  @ApiProperty({ nullable: true, type: Number, example: 32 }) confirmRate!:
    number | null;
  @ApiProperty({ nullable: true, type: Number, example: 67 }) saleRate!:
    number | null;
  @ApiProperty({ enum: SELLER_RATING_QUALITIES }) quality!: SellerRatingQuality;
  @ApiProperty({ type: [String], example: ['VALID'] }) lowReasons!: string[];
  @ApiProperty({ nullable: true, type: String, example: '41' }) incidentId!:
    string | null;
  @ApiProperty({
    nullable: true,
    enum: ['WARNING', 'HOLD', 'BLOCKED'],
    description: 'BLOCKED > HOLD > WARNING',
  })
  sanction!: 'WARNING' | 'HOLD' | 'BLOCKED' | null;
  @ApiProperty({
    type: SellerRatingPreviousDto,
    nullable: true,
    description: 'day − 1 qatori',
  })
  previous!: SellerRatingPreviousDto | null;
  @ApiProperty({
    example: 6,
    description: '`day` bilan tugaydigan ketma-ket LOW kunlar',
  })
  lowDays!: number;
}

export class SellerRatingCountsDto {
  @ApiProperty() ALL!: number;
  @ApiProperty() OK!: number;
  @ApiProperty() LOW!: number;
  @ApiProperty() NOT_RATED!: number;
}

export class SellerRatingsPageDto {
  @ApiProperty({ nullable: true, type: String }) day!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Oxirgi hisoblangan kun',
  })
  latest!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  computedAt!: string | null;
  @ApiProperty({
    type: AffiliateQualityRulesDto,
    description: 'Hisob paytidagi chegaralar (hisob yo‘q kunda — hozirgi)',
  })
  rules!: AffiliateQualityRulesDto;
  @ApiProperty({
    type: SellerRatingCountsDto,
    description: 'Qidiruvdan keyin, sifat va jazo filtridan oldin',
  })
  counts!: SellerRatingCountsDto;
  @ApiProperty({ type: [SellerRatingRowDto] }) items!: SellerRatingRowDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() totalPages!: number;
}
