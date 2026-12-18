import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateBy,
} from 'class-validator';
import { AffiliateStreamStatus } from './lead-affiliate.dto';
import { IsLeadBigintId, StreamTemplate, trimLeadText } from './lead.dto';

// BE-55: admin — sotuvchi sahifalari ro‘yxati, to‘xtatish va qayta ochish (yo‘llar [taklif]).
// Ommaviy holat o‘zgarmaydi: to‘xtatilgan sahifa landingda NOT_ACCEPTED, lid — 409 LANDING_NOT_OPEN (BE-11).

/** lead-service RPC lari (gateway ↔ lead-service). */
export const ADMIN_STREAM_RPC = {
  LIST: 'lead.admin.streams.list',
  GET: 'lead.admin.streams.get',
  STOP: 'lead.admin.streams.stop',
  RESUME: 'lead.admin.streams.resume',
} as const;

/** NUL belgisi (U+0000) PostgreSQL text va jsonb ga yozilmaydi — 500 o‘rniga 400 bo‘lsin (sabab, qidiruv). */
export function hasNulChar(value: unknown): boolean {
  return typeof value === 'string' && value.includes('\u0000');
}

export function NoNulChar(field: string): PropertyDecorator {
  return ValidateBy({
    name: 'noNulChar',
    validator: {
      validate: (value) => !hasNulChar(value),
      defaultMessage: () => `${field} da NUL belgisi bo‘lmasin`,
    },
  });
}

/** Sahifa kod formati (lead-service `CODE_ALPHABET`, 6 belgi). */
export const STREAM_CODE_PATTERN = /^[A-Za-z0-9]{6}$/;

/** Sahifa nima sababdan yopiq: admin, firibgarlik qarori yoki sotuvchi bloklangani. */
export enum AdminStreamStopSource {
  ADMIN = 'ADMIN',
  FRAUD = 'FRAUD',
  SELLER_BLOCKED = 'SELLER_BLOCKED',
}

export class AdminStreamsQueryDto {
  @ApiPropertyOptional({ example: '42', description: 'Sotuvchi ID si' })
  @IsOptional()
  @IsLeadBigintId('affiliateId')
  affiliateId?: string;

  @ApiPropertyOptional({
    example: '501',
    description: 'Mahsulot (offer) ID si',
  })
  @IsOptional()
  @IsLeadBigintId('productId')
  productId?: string;

  @ApiPropertyOptional({ enum: AffiliateStreamStatus })
  @IsOptional()
  @IsEnum(AffiliateStreamStatus)
  status?: AffiliateStreamStatus;

  @ApiPropertyOptional({ example: 'k7Qm2x', description: 'Sahifa kodi (aniq)' })
  @IsOptional()
  @Matches(STREAM_CODE_PATTERN, { message: 'code 6 belgili sahifa kodi' })
  code?: string;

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

export class AdminStreamStopInfoDto {
  @ApiProperty({ enum: AdminStreamStopSource })
  source: AdminStreamStopSource;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2027-01-11T11:05:00.000Z',
  })
  at: Date | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '7',
    description: 'Kim (xodim ID si)',
  })
  by: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'Akmal Sobirov' })
  byName: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'Aldovli reklama' })
  reason: string | null;
}

export class AdminStreamDto {
  @ApiProperty({ example: '3301' }) id: string;
  @ApiProperty({ example: 'k7Qm2x' }) code: string;
  @ApiProperty({ example: 'https://[sotuvchi-sahifasi-domeni]/k7Qm2x' })
  link: string;

  @ApiProperty({ example: '42' }) affiliateId: string;
  @ApiProperty({ type: String, nullable: true, example: 'Bobur Yusupov' })
  affiliateName: string | null;

  @ApiProperty({ example: '501' }) productId: string;
  @ApiProperty({ type: String, nullable: true, example: 'Simsiz quloqchinlar' })
  productName: string | null;

  @ApiProperty({ enum: StreamTemplate }) template: StreamTemplate;
  @ApiProperty({ example: 262000 }) salePrice: number;
  @ApiProperty({ enum: AffiliateStreamStatus }) status: AffiliateStreamStatus;

  @ApiProperty({
    type: () => AdminStreamStopInfoDto,
    nullable: true,
    description: 'Faol sahifada null',
  })
  stop: AdminStreamStopInfoDto | null;

  @ApiProperty({ example: 1240, description: 'Hamma vaqt' }) clicks: number;
  @ApiProperty({ example: 37, description: 'Hamma vaqt' }) leads: number;
  @ApiProperty({ example: '2026-11-18T09:12:00.000Z' }) createdAt: Date;
}

export class AdminStreamsPageDto {
  @ApiProperty({ type: [AdminStreamDto] }) items: AdminStreamDto[];
  @ApiProperty({ example: 2 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}

/** To‘xtatish: sabab majburiy (TC2), audit va firibgarlik markazi choralarida ko‘rinadi. */
export class AdminStreamStopBodyDto {
  @ApiProperty({ example: 'Aldovli reklama', maxLength: 500 })
  @Transform(trimLeadText)
  @IsString({ message: 'reason sabab majburiy' })
  @MinLength(1, { message: 'reason sabab majburiy' })
  @MaxLength(500, { message: 'reason 500 belgidan oshmasin' })
  @NoNulChar('reason')
  reason: string;
}

export class AdminStreamResumeBodyDto extends AdminStreamStopBodyDto {
  @ApiPropertyOptional({
    example: false,
    description:
      'Firibgarlik qarori bilan to‘xtatilgan sahifani qayta ochishni tasdiqlash (aks holda 409 STREAM_FRAUD_STOPPED)',
  })
  @IsOptional()
  @IsBoolean()
  overrideFraud?: boolean;
}

/** RPC: STOP. */
export interface AdminStreamStopRpc {
  actorId: string;
  streamId: string;
  reason: string;
}

/** RPC: RESUME. */
export interface AdminStreamResumeRpc extends AdminStreamStopRpc {
  overrideFraud?: boolean;
}

/** RPC javobi: yangi holat va o‘zgarishdan oldingisi (audit `before`, bir qulf ichida o‘qilgan). */
export interface AdminStreamChangeResult {
  stream: AdminStreamDto;
  before: {
    status: AffiliateStreamStatus;
    stop: AdminStreamStopInfoDto | null;
  };
}
