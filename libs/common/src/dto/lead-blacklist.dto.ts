import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { toPlainText } from '../text/plain-text';
import { PHONE_UZ_PATTERN } from './lead.dto';

/**
 * BE-64: qora ro‘yxat yozuvlari va qo‘lda chiqarish. Qoida o‘zgarmaydi (BE-12, BE-35; TZ 7): raqamning rad etilgan
 * asosiy lidlari ≥ 2 — qora ro‘yxatda. Admin chiqarsa, o‘sha paytdagi rad etilgan lidlar hisobdan chiqadi; keyingi
 * rad etishlar yana sanaladi.
 */
export const LEAD_BLACKLIST_RPC = {
  LIST: 'lead.blacklist.list',
  RELEASE: 'lead.blacklist.release',
} as const;

export class BlacklistQueryDto {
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

  @ApiPropertyOptional({
    example: '+998901234567',
    description: 'Aniq raqam bo‘yicha qidirish (ro‘yxatda raqam niqoblangan)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.replace(/[\s()-]/g, '') : value,
  )
  @Matches(PHONE_UZ_PATTERN, {
    message: "phone +998XXXXXXXXX formatida bo'lishi kerak",
  })
  phone?: string;
}

export class BlacklistEntryDto {
  @ApiProperty({
    example: '812',
    description:
      'Raqamning oxirgi rad etilgan lidi — chiqarish shu ID bilan (`POST /admin/fraud/blacklist/{leadId}/release`)',
  })
  leadId: string;

  @ApiProperty({ example: '****4567' }) phoneMasked: string;

  @ApiProperty({
    example: 'Gulchehra',
    description: 'Oxirgi rad etilgan liddagi ism',
  })
  customerName: string;

  @ApiProperty({
    example: 2,
    description: 'Hisobdagi rad etishlar (oxirgi chiqarishdan keyingi)',
  })
  rejections: number;

  @ApiProperty({ type: [String], example: ['640', '812'] })
  rejectedLeadIds: string[];

  @ApiProperty({
    example: '2026-12-18T10:00:00.000Z',
    nullable: true,
    type: String,
    description:
      'Oxirgi rad etilgan vaqt (lid tarixidan; tarixsiz eski lidda — lid yangilangan vaqt)',
  })
  lastRejectedAt: string | null;
}

export class BlacklistPageDto {
  @ApiProperty({ type: [BlacklistEntryDto] }) items: BlacklistEntryDto[];
  @ApiProperty({ example: 1 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}

export class ReleaseBlacklistDto {
  @ApiProperty({
    example: 'Mijoz qo‘ng‘iroq qildi: oldingi rad etishlar xato kiritilgan',
    description: 'Chiqarish sababi (auditda)',
  })
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty({ message: 'reason sabab majburiy' })
  @MinLength(3, { message: 'reason kamida 3 belgi' })
  @MaxLength(500)
  reason: string;
}

export class BlacklistReleaseDto {
  @ApiProperty({ example: '4' }) id: string;
  @ApiProperty({ example: '812' }) leadId: string;
  @ApiProperty({ example: '****4567' }) phoneMasked: string;
  @ApiProperty({
    example: 2,
    description: 'Chiqarilgan paytdagi rad etishlar soni',
  })
  rejections: number;
  @ApiProperty({
    type: [String],
    example: ['640', '812'],
    description: 'Hisobdan chiqarilgan rad etilgan lidlar',
  })
  releasedLeadIds: string[];
  @ApiProperty({ example: 'Mijoz qo‘ng‘iroq qildi' }) reason: string;
  @ApiProperty({ example: '2026-12-18T10:00:00.000Z' }) releasedAt: string;
}
