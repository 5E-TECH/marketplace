import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { MAX_MONEY } from '../database/money.transformer';

/** C6.2 — panel orqali boshqariladigan platforma sozlamalari. */
export class UpdateAdminSettingsDto {
  @ApiProperty({ example: 5, minimum: 0, maximum: 100 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  commissionPercent: number;

  @ApiProperty({ example: 50000, minimum: 0 })
  @Type(() => Number)
  @IsInt() // BE-01: pul — butun so‘m
  @Min(0)
  @Max(MAX_MONEY)
  minimumOrderAmount: number;

  @ApiProperty({
    example: '+998712000000',
    description: "Bo'sh yoki +998XXXXXXXXX",
  })
  @IsString()
  @Matches(/^(?:|\+998\d{9})$/)
  supportPhone: string;

  @ApiPropertyOptional({
    example: 80,
    minimum: 1,
    maximum: 100,
    description:
      'BE-85: akademiya testidan o‘tish chegarasi, % (belgi uchun). Berilmasa — o‘zgarmaydi',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(100)
  academyPassPercent?: number;

  @ApiPropertyOptional({
    example: 5,
    minimum: 0,
    maximum: 100,
    description:
      'BE-85: bir kurs testiga sutkada urinishlar (Toshkent vaqti); 0 — cheksiz. Berilmasa — o‘zgarmaydi',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  academyDailyAttempts?: number;
}

export class AdminSettingsDto extends UpdateAdminSettingsDto {
  @ApiProperty({
    example: 80,
    description: 'BE-85: akademiya test chegarasi, %',
  })
  academyPassPercent: number;

  @ApiProperty({
    example: 5,
    description: 'BE-85: kuniga urinishlar (0 — cheksiz)',
  })
  academyDailyAttempts: number;

  @ApiProperty({ nullable: true, type: String, example: '17' })
  updatedBy: string | null;

  @ApiProperty({ example: '2026-09-08T12:00:00.000Z' })
  updatedAt: Date;
}
