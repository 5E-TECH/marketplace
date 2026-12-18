import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { NoNulChar } from './admin-stream.dto';
import { IsLeadBigintId, trimLeadText } from './lead.dto';
import { PlatformLeadMetricsRowDto } from './platform-metrics.dto';
import { SelfEmployedStatus } from './self-employed.dto';

// BE-55: admin «Sotuvchilar» bo‘limi (FE-35) — ro‘yxat qatori. Kartaning to‘liq javobi admin-seller-card.dto.ts da,
// servislararo RPC shakllari admin-seller-rpc.dto.ts da. Yo‘llar va nomlar [taklif].

/** Sotuvchi holati (FE `SellerStatus`): faol, ogohlantirilgan, haqi ushlangan, bloklangan. Ustunlik: BLOCKED > HOLD > WARNING. */
export enum AdminSellerStatus {
  ACTIVE = 'ACTIVE',
  WARNING = 'WARNING',
  HOLD = 'HOLD',
  BLOCKED = 'BLOCKED',
}

/** Jazo turi (firibgarlik markazi choralaridan): ogohlantirish yoki haqni ushlab turish. */
export enum AdminSellerSanctionKind {
  WARNING = 'WARNING',
  HOLD = 'HOLD',
}

/** Sifat (TZ 7): ≥50 lidgacha baholanmaydi; yaroqli <60% yoki tasdiq <25% — past [taklif]. */
export enum AdminSellerQuality {
  NOT_RATED = 'NOT_RATED',
  OK = 'OK',
  LOW = 'LOW',
}

/** Blok manbai: admin (BE-27, audit) yoki firibgarlik qarori (BLOCK_AFFILIATE). */
export enum AdminSellerBlockSource {
  ADMIN = 'ADMIN',
  FRAUD = 'FRAUD',
}

/** «Ogohlantirilgan» holati oxirgi WARN dan keyin shuncha kun turadi [taklif]. */
export const ADMIN_SELLER_WARNING_DAYS = 30;
/** Ro‘yxat davri: berilmasa — Toshkent bo‘yicha bugun va oldingi 29 kun; eng uzuni [taklif]. */
export const ADMIN_SELLER_DEFAULT_DAYS = 30;
export const ADMIN_SELLER_MAX_DAYS = 92;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class AdminSellersQueryDto {
  @ApiPropertyOptional({
    example: 'Bobur',
    description: 'Ism, telefon raqamlari, ID (U-123 yoki 123) yoki sahifa kodi',
  })
  @IsOptional()
  @Transform(trimLeadText)
  @IsString()
  @MaxLength(100)
  @NoNulChar('search')
  search?: string;

  @ApiPropertyOptional({ enum: AdminSellerStatus })
  @IsOptional()
  @IsEnum(AdminSellerStatus)
  status?: AdminSellerStatus;

  @ApiPropertyOptional({
    example: '501',
    description: 'Shu mahsulotda sahifasi bor sotuvchilar',
  })
  @IsOptional()
  @IsLeadBigintId('productId')
  productId?: string;

  @ApiPropertyOptional({
    example: '2026-11-19',
    description: 'Toshkent kuni (kiradi); `to` bilan birga',
  })
  @IsOptional()
  @Matches(DAY, { message: 'from YYYY-MM-DD sana' })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-18',
    description: 'Toshkent kuni (kiradi); `from` bilan birga',
  })
  @IsOptional()
  @Matches(DAY, { message: 'to YYYY-MM-DD sana' })
  to?: string;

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

/** Karta davri (ro‘yxat bilan bir xil qoida). */
export class AdminSellerPeriodQueryDto {
  @ApiPropertyOptional({ example: '2026-11-19' })
  @IsOptional()
  @Matches(DAY, { message: 'from YYYY-MM-DD sana' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-18' })
  @IsOptional()
  @Matches(DAY, { message: 'to YYYY-MM-DD sana' })
  to?: string;
}

/** BE-27 bloklash: ixtiyoriy sabab (FE-15 yuboradi) — audit `meta.reason` ga yoziladi. */
export class AdminUserBlockDto {
  @ApiPropertyOptional({ example: 'Aldovli reklama', maxLength: 500 })
  @IsOptional()
  @Transform(trimLeadText)
  @IsString()
  @MaxLength(500, { message: 'reason 500 belgidan oshmasin' })
  @NoNulChar('reason')
  reason?: string;
}

export class AdminSellerSanctionDto {
  @ApiProperty({ enum: AdminSellerSanctionKind }) kind: AdminSellerSanctionKind;
  @ApiProperty({ example: '2026-12-01T10:00:00.000Z' }) since: Date;
}

export class AdminSellerBlockDto {
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  at: Date | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'Akmal Sobirov',
    description: 'Kim (ism)',
  })
  by: string | null;
  @ApiProperty({ type: String, nullable: true, example: '7' }) byId:
    string | null;
  @ApiProperty({ type: String, nullable: true, example: 'Aldovli reklama' })
  reason: string | null;
  @ApiProperty({ enum: AdminSellerBlockSource }) source: AdminSellerBlockSource;
}

export class AdminSellerOfferDto {
  @ApiProperty({ example: '1.1' }) version: string;
  @ApiProperty({ example: '2026-11-02T08:00:00.000Z' }) acceptedAt: Date;
  @ApiProperty({ example: true, description: 'Joriy e’lon qilingan versiyami' })
  current: boolean;
}

export class AdminSellerBalanceDto {
  @ApiProperty({ example: 130000, description: 'Ushlab turilgan (HOLD), so‘m' })
  hold: number;
  @ApiProperty({ example: 1200000, description: 'Mavjud (AVAILABLE), so‘m' })
  available: number;
  @ApiProperty({ example: 0, description: 'Ochiq so‘rovlarda band, so‘m' })
  reserved: number;
  @ApiProperty({ example: 1200000, description: 'Yechish mumkin' })
  withdrawable: number;
}

export class AdminSellerPagesDto {
  @ApiProperty({ example: 3, description: 'Sahifalar (o‘chirilmagan)' })
  streams: number;
  @ApiProperty({ example: 1, description: 'Shundan to‘xtatilgan' })
  stoppedStreams: number;
}

export class AdminSellerDto {
  @ApiProperty({ example: '42' }) id: string;
  @ApiProperty({ example: 'Bobur Yusupov' }) name: string;
  @ApiProperty({ type: String, nullable: true, example: 'Bobur' }) firstName:
    string | null;
  @ApiProperty({ type: String, nullable: true, example: 'Yusupov' }) lastName:
    string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '****2233',
    description: 'Faqat oxirgi 4 raqam',
  })
  phoneMasked: string | null;

  @ApiProperty({ enum: AdminSellerStatus }) status: AdminSellerStatus;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Holat qachondan (faolda null)',
  })
  statusSince: Date | null;

  @ApiProperty({ example: true }) isActive: boolean;
  @ApiProperty({ example: false }) isBlocked: boolean;
  @ApiProperty({ example: '2026-10-01T08:00:00.000Z' }) createdAt: Date;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Oxirgi kirish; null — hali kirmagan',
  })
  lastLoginAt: Date | null;

  @ApiProperty({ type: () => AdminSellerSanctionDto, nullable: true })
  sanction: AdminSellerSanctionDto | null;
  @ApiProperty({
    type: () => AdminSellerBlockDto,
    nullable: true,
    description: 'Faqat bloklanganda',
  })
  block: AdminSellerBlockDto | null;
  @ApiProperty({
    type: () => AdminSellerOfferDto,
    nullable: true,
    description: 'Oferta: oxirgi qabul qilingan versiya',
  })
  offer: AdminSellerOfferDto | null;

  @ApiProperty({
    enum: SelfEmployedStatus,
    nullable: true,
    description:
      'JShShIR (o‘zini o‘zi band qilgan) maqomi; moliya javob bermasa null',
  })
  selfEmployedStatus: SelfEmployedStatus | null;

  @ApiProperty({ type: () => AdminSellerPagesDto })
  affiliate: AdminSellerPagesDto;

  @ApiProperty({
    type: () => PlatformLeadMetricsRowDto,
    description:
      'Davr ko‘rsatkichlari — BE-46 AFFILIATE qatori bilan bir xil (lid, yaroqli %, tasdiq %, sotuv = delivered); daromad va EPC bu yerda null',
  })
  stats: PlatformLeadMetricsRowDto;

  @ApiProperty({ enum: AdminSellerQuality }) quality: AdminSellerQuality;

  @ApiProperty({
    type: () => AdminSellerBalanceDto,
    nullable: true,
    description: 'Moliya javob bermasa null',
  })
  balance: AdminSellerBalanceDto | null;
}
