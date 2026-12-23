import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  Allow,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { NoNulChar } from './admin-stream.dto';
import { blankAsMissing } from './blank-as-missing';
import { COMPLAINT_LIMITS } from './complaint.dto';
import { LEAD_CAPTCHA_TOKEN_MAX } from './lead-captcha-fields';
import { PHONE_UZ_PATTERN } from './lead.dto';

/** BE-137 (SF-19): saytdan ochiq shikoyat formasi → BE-67 admin ro‘yxati. */

/** Bitta IP dan 10 daqiqada 5 ta [taklif]: forma ochiq, captcha esa hali o‘chiq (EQ-17). */
export const SITE_COMPLAINT_LIMIT = { limit: 5, ttl: 600_000 } as const;
export const SITE_COMPLAINT_NAME_MAX = 100;
/** «L-1284», «l1284» yoki «1284». */
export const SITE_COMPLAINT_ORDER_NUMBER = /^(?:L-?)?([1-9]\d{0,17})$/i;

export class SiteComplaintDto {
  @ApiProperty({
    example: 'Mahsulot saytdagidan kichik keldi',
    maxLength: COMPLAINT_LIMITS.text,
  })
  @Transform(blankAsMissing)
  @IsString({ message: 'text shikoyat matni majburiy' })
  @IsNotEmpty({ message: 'text shikoyat matni majburiy' })
  @MaxLength(COMPLAINT_LIMITS.text)
  @NoNulChar('text')
  text: string;

  @ApiPropertyOptional({
    example: '7001.Zk3vQ1n8xT0aBcDeFgHiJk',
    maxLength: 64,
    description:
      'Buyurtma holati havolasidagi token. Berilsa shikoyat shu buyurtmaga bog‘lanadi, `phone`, `name` va ' +
      '`orderNumber` e’tiborga olinmaydi',
  })
  @Transform(blankAsMissing)
  @IsOptional()
  @IsString()
  @MaxLength(64)
  orderToken?: string;

  @ApiPropertyOptional({
    example: '+998901234567',
    description: 'Aloqa raqami. `orderToken` berilmasa — majburiy',
  })
  @Transform(blankAsMissing)
  @ValidateIf((dto: SiteComplaintDto) => !dto.orderToken)
  @Matches(PHONE_UZ_PATTERN, {
    message: 'phone +998XXXXXXXXX formatida bo‘lishi kerak',
  })
  phone?: string;

  @ApiPropertyOptional({
    example: 'Aziza',
    maxLength: SITE_COMPLAINT_NAME_MAX,
  })
  @Transform(blankAsMissing)
  @IsOptional()
  @IsString()
  @MaxLength(SITE_COMPLAINT_NAME_MAX)
  @NoNulChar('name')
  name?: string;

  @ApiPropertyOptional({
    example: 'L-1284',
    description:
      'Buyurtma yoki ariza raqami, mijoz bilsa. Topilgan-topilmagani javobda aytilmaydi',
  })
  @Transform(blankAsMissing)
  @IsOptional()
  @IsString()
  @Matches(SITE_COMPLAINT_ORDER_NUMBER, {
    message: 'orderNumber «L-1284» ko‘rinishida bo‘lsin',
  })
  orderNumber?: string;

  @ApiPropertyOptional({
    maxLength: LEAD_CAPTCHA_TOKEN_MAX,
    description:
      'Captcha tokeni (BE-86). Captcha yoqilgan va `orderToken` yo‘q bo‘lsa — majburiy (aks holda 428)',
  })
  @Transform(blankAsMissing)
  @IsOptional()
  @IsString()
  @MaxLength(LEAD_CAPTCHA_TOKEN_MAX)
  captchaToken?: string;

  @ApiPropertyOptional({
    type: String,
    description:
      'Yashirin maydon (bot himoyasi): to‘ldirilsa shikoyat yozilmaydi, javob baribir 201',
  })
  @IsOptional()
  @Allow()
  website?: unknown;
}

/** Har doim bir xil: raqam yoki buyurtma topilgan-topilmagani bilinmaydi. */
export class SiteComplaintAcceptedDto {
  @ApiProperty({ example: true }) accepted: boolean;
}
