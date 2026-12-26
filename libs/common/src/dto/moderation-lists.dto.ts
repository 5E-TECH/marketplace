import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { toPlainText } from '../text/plain-text';
import { IsLeadBigintId } from './lead.dto';
import {
  ModerationCheckCode,
  ModerationRulePlace,
} from './moderation-rules.dto';

/**
 * BE-25 (FE-45 §1–§2, `Marketplace-FrontEnd` `docs/api-taklif/fe-45-taqiqlangan.md`): admin «Taqiqlangan» sahifasi
 * so‘ragan shakl — `admin/moderation/banned-goods` va `admin/moderation/ad-rules`. Ma’lumot BE-64 jadvallarining o‘zi
 * (`banned_item`, `moderation_check_item`); bu yo‘llar faqat frontend nomlari va har o‘zgarishga sabab (audit) bilan.
 *
 * Moslik: `basis` ↔ `sourceDocument`; qo‘shishdagi `reason` ↔ yozuvning «nega taqiqlangan» sababi (BE-64 `reason`);
 * tahrir va o‘chirishdagi `reason` — faqat auditga. `badOnly` ↔ `scope: BAD`, `position` ↔ `sortOrder`.
 */

const toTextOrNull = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() || null : value;

/** Har o‘zgarish sababi (FE-45: 1–500 belgi), audit `meta.reason`. */
export class ModerationChangeReasonDto {
  @ApiProperty({ example: 'Yurist xulosasi, 2026-12-20', maxLength: 500 })
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty({ message: 'reason sabab majburiy' })
  @MaxLength(500)
  reason: string;
}

export class BannedGoodsDto {
  @ApiProperty({ example: '3' }) id: string;
  @ApiProperty({ example: 'Tamaki va elektron sigaretlar' }) name: string;
  @ApiProperty({
    example: 'Sigaret, vape va suyuqliklari',
    nullable: true,
    type: String,
    description: '«Nimalar kiradi»',
  })
  scope: string | null;
  @ApiProperty({
    example: 'Reklama to‘g‘risidagi qonun, 18-modda',
    description: '«Asos»',
  })
  basis: string;
  @ApiProperty({ example: '12', nullable: true, type: String })
  categoryId: string | null;
  @ApiProperty({ example: 'Tamaki mahsulotlari', nullable: true, type: String })
  categoryName: string | null;
  @ApiProperty({ example: '2026-12-20T09:00:00.000Z' }) createdAt: string;
  @ApiProperty({ example: '7', nullable: true, type: String })
  createdBy: string | null;
  @ApiProperty({ example: 'Dilshod U.', nullable: true, type: String })
  createdByName: string | null;
  @ApiProperty({
    example: '2026-12-20T09:00:00.000Z',
    nullable: true,
    type: String,
  })
  updatedAt: string | null;
}

export class BannedGoodsListDto {
  @ApiProperty({
    type: [BannedGoodsDto],
    description: 'Faol yozuvlar, `createdAt` bo‘yicha',
  })
  items: BannedGoodsDto[];
}

export class CreateBannedGoodsDto extends ModerationChangeReasonDto {
  @ApiProperty({ example: 'Tamaki va elektron sigaretlar', maxLength: 200 })
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty({ message: 'name nomi majburiy' })
  @MaxLength(200)
  name: string;

  @ApiPropertyOptional({
    example: 'Sigaret, vape va suyuqliklari',
    nullable: true,
    type: String,
    maxLength: 500,
  })
  @IsOptional()
  @Transform(toTextOrNull)
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(500)
  scope?: string | null;

  @ApiProperty({
    example: 'Reklama to‘g‘risidagi qonun, 18-modda',
    maxLength: 300,
  })
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty({ message: 'basis asos majburiy' })
  @MaxLength(300)
  basis: string;

  @ApiPropertyOptional({ example: '12', nullable: true, type: String })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsLeadBigintId('categoryId')
  categoryId?: string | null;
}

export class UpdateBannedGoodsDto extends ModerationChangeReasonDto {
  @ApiPropertyOptional({
    example: 'Tamaki va elektron sigaretlar',
    maxLength: 200,
  })
  @IsOptional()
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty({ message: 'name bo‘sh bo‘lmasin' })
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 500 })
  @IsOptional()
  @Transform(toTextOrNull)
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(500)
  scope?: string | null;

  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty({ message: 'basis bo‘sh bo‘lmasin' })
  @MaxLength(300)
  basis?: string;

  @ApiPropertyOptional({ example: '12', nullable: true, type: String })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsLeadBigintId('categoryId')
  categoryId?: string | null;
}

export class AdRuleDto {
  @ApiProperty({ example: '1' }) id: string;
  @ApiProperty({
    enum: ModerationCheckCode,
    nullable: true,
    example: ModerationCheckCode.NOT_MEDICINE,
    description:
      'Tizim qoidasi (o‘chirilmaydi, `badOnly` o‘zgarmaydi, `places` ida `PRODUCT` qoladi); qo‘lda qo‘shilgan — null',
  })
  code: ModerationCheckCode | null;
  @ApiProperty({ example: 'Kasallikni davolash va’dasi yo‘q' }) title: string;
  @ApiProperty({ example: null, nullable: true, type: String })
  description: string | null;
  @ApiProperty({
    enum: ModerationRulePlace,
    isArray: true,
    example: [ModerationRulePlace.PRODUCT],
  })
  places: ModerationRulePlace[];
  @ApiProperty({
    example: false,
    description: 'Faqat BAD toifasidagi tovarlarga',
  })
  badOnly: boolean;
  @ApiProperty({ example: 0 }) position: number;
  @ApiProperty({ example: '2026-12-20T09:00:00.000Z' }) createdAt: string;
  @ApiProperty({ example: 'Dilshod U.', nullable: true, type: String })
  createdByName: string | null;
  @ApiProperty({
    example: '2026-12-20T09:00:00.000Z',
    nullable: true,
    type: String,
  })
  updatedAt: string | null;
}

export class AdRuleListDto {
  @ApiProperty({
    type: [AdRuleDto],
    description: 'Faol qoidalar, `position` bo‘yicha',
  })
  items: AdRuleDto[];
}

export class CreateAdRuleDto extends ModerationChangeReasonDto {
  @ApiProperty({ example: 'Kasallikni davolash va’dasi yo‘q', maxLength: 200 })
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty({ message: 'title majburiy' })
  @MaxLength(200)
  title: string;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 500 })
  @IsOptional()
  @Transform(toTextOrNull)
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiProperty({
    enum: ModerationRulePlace,
    isArray: true,
    example: [ModerationRulePlace.PRODUCT],
  })
  @IsArray()
  @ArrayMinSize(1, { message: 'places kamida bitta joy' })
  @ArrayMaxSize(3)
  @ArrayUnique()
  @IsEnum(ModerationRulePlace, { each: true })
  places: ModerationRulePlace[];

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  badOnly?: boolean;
}

export class UpdateAdRuleDto extends ModerationChangeReasonDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty({ message: 'title bo‘sh bo‘lmasin' })
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ nullable: true, type: String, maxLength: 500 })
  @IsOptional()
  @Transform(toTextOrNull)
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional({ enum: ModerationRulePlace, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: 'places kamida bitta joy' })
  @ArrayMaxSize(3)
  @ArrayUnique()
  @IsEnum(ModerationRulePlace, { each: true })
  places?: ModerationRulePlace[];

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  badOnly?: boolean;
}

export class ModerationListDeletedDto {
  @ApiProperty({ example: true }) deleted: true;
}
