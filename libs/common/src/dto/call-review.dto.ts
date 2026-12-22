import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { IsLeadBigintId } from './lead.dto';

/**
 * BE-89 (TZ TEL-12): qo‘ng‘iroq sifatini baholash varaqasi va haftalik kvota. Varaqa shablonini (mezon, og‘irlik) admin
 * kiritadi va o‘zgartiradi (ega qarori 2026-12-22, EQ-25 kutilmaydi) — har o‘zgarish yangi versiya, eski baholar o‘z
 * versiyasi bilan qoladi. Nazoratchi yozuvni baholaydi; ball operator reytingiga qo‘shiladi; har operatorga haftasiga
 * kamida 5 baho (Toshkent haftasi, dushanba–yakshanba).
 */

/** TZ TEL-12: har operatorga haftasiga kamida shuncha baho. */
export const CALL_REVIEW_WEEKLY_QUOTA = 5;

export const CALL_REVIEW_RPC = {
  TEMPLATE_GET: 'lead.call-review.template-get',
  TEMPLATE_VERSIONS: 'lead.call-review.template-versions',
  TEMPLATE_SET: 'lead.call-review.template-set',
  CREATE: 'lead.call-review.create',
  LIST: 'lead.call-review.list',
  GET: 'lead.call-review.get',
  QUOTA: 'lead.call-review.quota',
} as const;

export enum CallReviewErrorCode {
  /** Varaqa shabloni hali kiritilmagan — admin kiritadi. */
  TEMPLATE_MISSING = 'CALL_REVIEW_TEMPLATE_MISSING',
  /** Baho yuborilgan shablon versiyasi eskirgan (admin o‘zgartirgan) — varaqa qayta ochiladi. */
  TEMPLATE_CHANGED = 'CALL_REVIEW_TEMPLATE_CHANGED',
  /** Qo‘ng‘iroqda suhbat yoki yozuv yo‘q — baholab bo‘lmaydi. */
  NOT_REVIEWABLE = 'CALL_NOT_REVIEWABLE',
  /** Bu qo‘ng‘iroq allaqachon baholangan (bir qo‘ng‘iroq — bitta baho). */
  EXISTS = 'CALL_REVIEW_EXISTS',
}

const CRITERION_KEY = /^[a-z][a-z0-9_]{0,39}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Varaqa mezoni (admin kiritadi). */
export class CallReviewCriterionInputDto {
  @ApiProperty({
    example: 'greeting',
    description:
      'Mezon kaliti: lotin kichik harf, raqam, `_` (1–40); versiyalar orasida bir xil mezon — bir xil kalit',
  })
  @IsString()
  @Matches(CRITERION_KEY, {
    message: 'Kalit: lotin kichik harf bilan boshlanadi, 1–40 belgi (a-z0-9_)',
  })
  key: string;

  @ApiProperty({ example: 'Salomlashish va o‘zini tanishtirish' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  title: string;

  @ApiProperty({
    example: 20,
    description:
      'Og‘irlik (1–100): umumiy balldagi ulushi — og‘irlik / jami og‘irlik',
  })
  @IsInt()
  @Min(1)
  @Max(100)
  weight: number;

  @ApiProperty({
    example: 5,
    description:
      'Eng yuqori ball (1–10): nazoratchi 0 dan shu songacha qo‘yadi',
  })
  @IsInt()
  @Min(1)
  @Max(10)
  maxScore: number;
}

export class CallReviewCriterionDto extends CallReviewCriterionInputDto {}

/** PUT /admin/call-review-template — yangi versiya (eski baholar eski versiya bilan qoladi). */
export class SetCallReviewTemplateDto {
  @ApiProperty({
    type: [CallReviewCriterionInputDto],
    minItems: 1,
    maxItems: 20,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => CallReviewCriterionInputDto)
  criteria: CallReviewCriterionInputDto[];
}

export class CallReviewTemplateDto {
  @ApiProperty({ example: '3' }) id: string;
  @ApiProperty({ example: 3, description: 'Versiya raqami (1, 2, …)' })
  version: number;
  @ApiProperty({ type: [CallReviewCriterionDto] })
  criteria: CallReviewCriterionDto[];
  @ApiProperty({ example: 100, description: 'Jami og‘irlik' })
  totalWeight: number;
  @ApiProperty({ example: true, description: 'Hozirgi (eng yangi) versiya' })
  current: boolean;
  @ApiProperty({ example: '5', nullable: true, type: String })
  createdBy: string | null;
  @ApiProperty({ example: '2026-12-22T09:00:00.000Z' })
  createdAt: string;
}

export class CallReviewScoreInputDto {
  @ApiProperty({ example: 'greeting' })
  @IsString()
  @Matches(CRITERION_KEY)
  key: string;

  @ApiProperty({ example: 4, description: '0 dan mezonning `maxScore` igacha' })
  @IsInt()
  @Min(0)
  @Max(10)
  score: number;
}

/** POST /calls/{id}/review — nazoratchi bahosi: hozirgi shablonning har mezoniga ball. */
export class CreateCallReviewDto {
  @ApiProperty({
    example: '3',
    description:
      'Varaqa ochilgandagi shablon `id` si (majburiy). Shablon o‘zgargan bo‘lsa — 409 `CALL_REVIEW_TEMPLATE_CHANGED` ' +
      '(eski varaqa bilan baho yozilmaydi: ball boshqa maxScore/og‘irlik bilan hisoblanib ketmasin)',
  })
  @IsLeadBigintId('templateId')
  templateId: string;

  @ApiProperty({ type: [CallReviewScoreInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => CallReviewScoreInputDto)
  scores: CallReviewScoreInputDto[];

  @ApiPropertyOptional({
    example: 'Mijozga narxni aniq aytmadi',
    maxLength: 1000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class CallReviewScoreDto extends CallReviewCriterionDto {
  @ApiProperty({ example: 4 }) score: number;
}

export class CallReviewDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty({ example: '901' }) callId: string;
  @ApiProperty({ example: '5501' }) leadId: string;
  @ApiProperty({ example: '41', description: 'Baholangan operator' })
  operatorId: string;
  @ApiProperty({ example: '7', description: 'Baholagan nazoratchi (admin)' })
  reviewerId: string;
  @ApiProperty({ example: '3' }) templateId: string;
  @ApiProperty({ example: 3 }) templateVersion: number;
  @ApiProperty({
    type: [CallReviewScoreDto],
    description: 'Baho yozilgan versiya mezonlari va qo‘yilgan ball',
  })
  scores: CallReviewScoreDto[];
  @ApiProperty({
    example: 86.5,
    description:
      'Umumiy ball, 0–100: Σ(ball / maxScore × og‘irlik) / Σ og‘irlik × 100, 2 xona [taklif]',
  })
  total: number;
  @ApiProperty({
    example: 'Mijozga narxni aniq aytmadi',
    nullable: true,
    type: String,
  })
  comment: string | null;
  @ApiProperty({
    example: '2026-12-21',
    description: 'Baho hisoblangan hafta dushanbasi (Toshkent)',
  })
  weekStart: string;
  @ApiProperty({ example: '2026-12-22T09:00:00.000Z' }) createdAt: string;
  @ApiProperty({
    example: '2026-12-21T07:10:00.000Z',
    nullable: true,
    type: String,
  })
  callAt: string | null;
}

export class CallReviewPageDto {
  @ApiProperty({ type: [CallReviewDto] }) items: CallReviewDto[];
  @ApiProperty({ example: 1 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}

export class CallReviewListQueryDto {
  @ApiPropertyOptional({ example: '41' })
  @IsOptional()
  @IsLeadBigintId('operatorId')
  operatorId?: string;

  @ApiPropertyOptional({
    example: '2026-12-21',
    description:
      'Shu kun tushgan hafta (Toshkent, dushanba–yakshanba) baholari',
  })
  @IsOptional()
  @Matches(DAY, { message: 'week — YYYY-MM-DD' })
  week?: string;

  @ApiPropertyOptional({ example: 1, maximum: 100000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page?: number;

  @ApiPropertyOptional({ example: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class OperatorCallReviewListQueryDto {
  @ApiPropertyOptional({ example: '2026-12-21' })
  @IsOptional()
  @Matches(DAY, { message: 'week — YYYY-MM-DD' })
  week?: string;

  @ApiPropertyOptional({ example: 1, maximum: 100000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page?: number;

  @ApiPropertyOptional({ example: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class CallReviewQuotaQueryDto {
  @ApiPropertyOptional({
    example: '2026-12-21',
    description: 'Shu kun tushgan hafta; berilmasa — joriy hafta (Toshkent)',
  })
  @IsOptional()
  @Matches(DAY, { message: 'week — YYYY-MM-DD' })
  week?: string;

  @ApiPropertyOptional({ example: '41' })
  @IsOptional()
  @IsLeadBigintId('operatorId')
  operatorId?: string;
}

export class CallReviewQuotaRowDto {
  @ApiProperty({ example: '41' }) operatorId: string;
  @ApiProperty({ example: 4, description: 'Shu haftada yozilgan baholar' })
  reviews: number;
  @ApiProperty({ example: 5 }) required: number;
  @ApiProperty({ example: false, description: 'Kvota bajarildi (≥ required)' })
  done: boolean;
  @ApiProperty({ example: 1, description: 'Yetishmayotgan baholar' })
  missing: number;
  @ApiProperty({
    example: 82.4,
    nullable: true,
    type: Number,
    description: 'Shu hafta baholarining o‘rtacha umumiy balli (0–100)',
  })
  averageScore: number | null;
  @ApiProperty({
    example: 12,
    description: 'Shu haftada suhbat bo‘lgan (ANSWERED) qo‘ng‘iroqlari',
  })
  answeredCalls: number;
  @ApiProperty({
    example: true,
    description: 'Hafta tugagan va kvota bajarilmagan — ogohlantirish',
  })
  warning: boolean;
}

export class CallReviewQuotaDto {
  @ApiProperty({ example: '2026-12-21' }) weekStart: string;
  @ApiProperty({ example: '2026-12-27' }) weekEnd: string;
  @ApiProperty({ example: 5 }) required: number;
  @ApiProperty({ example: false, description: 'Hafta tugaganmi (Toshkent)' })
  closed: boolean;
  @ApiProperty({
    type: [CallReviewQuotaRowDto],
    description:
      'Shu haftada suhbat bo‘lgan qo‘ng‘iroqi yoki bahosi bor operatorlar [taklif] (avval bajarilmaganlar)',
  })
  operators: CallReviewQuotaRowDto[];
  @ApiProperty({ example: 6 }) operatorsTotal: number;
  @ApiProperty({ example: 4 }) operatorsDone: number;
}

/** `lead.call-review.quota-shortfall` — hafta tugadi, kvota bajarilmagan operatorlar (nazoratchi va adminga). */
export interface CallReviewQuotaShortfallEvent {
  eventId: string;
  weekStart: string;
  weekEnd: string;
  required: number;
  operators: Array<{ operatorId: string; reviews: number }>;
  at: string;
}
