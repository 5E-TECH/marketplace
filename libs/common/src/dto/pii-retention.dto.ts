import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

/**
 * BE-127 (TZ T8 «Shaxsiy ma’lumot»): saqlash muddati o‘tgan mijoz ismi, telefoni va manzilini niqoblash sozlamasi.
 * Ega qarori 2026-12-22: sukutda O‘CHIQ va muddat bo‘sh — yurist muddatni aytmaguncha (EQ-35) hech bir yozuv
 * o‘zgarmaydi. Sozlama lead-service da, checkout uni RPC bilan oladi.
 */
export const PII_RETENTION_RPC = {
  /** gateway, checkout → lead: joriy sozlama. */
  GET: 'lead.pii-retention.get',
  /** gateway → lead: yangi sozlama (superadmin). */
  SET: 'lead.pii-retention.set',
  /** lead → checkout: shu lidlardan qaysilarining buyurtmasi niqoblangan. */
  MASKED_LEADS: 'checkout.pii-mask.masked-leads',
  /** checkout → lead: shu lidlardan qaysilari nizoli (shikoyat, firibgarlik, qo‘ng‘iroq) — buyurtmasi ham kutadi. */
  HELD_LEADS: 'lead.pii-mask.held-leads',
} as const;

export const PII_RETENTION_AUDIT = {
  UPDATE: 'pii.retention.update',
  RUN: 'pii.mask.run',
} as const;

/** Audit `entityType`. */
export const PII_RETENTION_ENTITY = 'PiiRetention';

/** Niqoblangan lid ustida amal bajarilmaydi (masalan, qayta ochish). */
export const LEAD_PII_MASKED = 'LEAD_PII_MASKED';

/**
 * Eng qisqa muddat [taklif]: telefon va manzil bo‘yicha qidiradigan hamma qoida oynasidan (dublikat 30 kun, firibgarlik
 * sozlamalari ko‘pi bilan 90 kun, qaytarish muddati) kam emas — niqoblash ularning natijasini o‘zgartirmaydi.
 */
export const PII_RETENTION_MIN_DAYS = 90;
export const PII_RETENTION_MAX_DAYS = 3650;

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class UpdatePiiRetentionDto {
  @ApiProperty({
    example: false,
    description:
      'Kunlik jarayon yoqilganmi. `true` uchun kamida bitta muddat berilishi shart. DIQQAT: niqoblash qaytarilmaydi',
  })
  @IsBoolean()
  enabled: boolean;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: null,
    minimum: PII_RETENTION_MIN_DAYS,
    maximum: PII_RETENTION_MAX_DAYS,
    description:
      'Buyurtmasiz yopilgan lid muddati, kun (oxirgi harakatdan). `null` — bu lidlar niqoblanmaydi',
  })
  @ValidateIf((dto: UpdatePiiRetentionDto) => dto.leadRetentionDays !== null)
  @IsInt()
  @Min(PII_RETENTION_MIN_DAYS)
  @Max(PII_RETENTION_MAX_DAYS)
  leadRetentionDays: number | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: null,
    minimum: PII_RETENTION_MIN_DAYS,
    maximum: PII_RETENTION_MAX_DAYS,
    description:
      'Yakunlangan buyurtma va uning lidi muddati, kun (oxirgi holatdan). `null` — buyurtmalar niqoblanmaydi',
  })
  @ValidateIf((dto: UpdatePiiRetentionDto) => dto.orderRetentionDays !== null)
  @IsInt()
  @Min(PII_RETENTION_MIN_DAYS)
  @Max(PII_RETENTION_MAX_DAYS)
  orderRetentionDays: number | null;

  @ApiProperty({
    example: 'EQ-35: yurist xulosasi, 2027-01-10',
    minLength: 3,
    maxLength: 500,
    description: 'Asos majburiy: kim va qaysi qaror bilan (auditga)',
  })
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  comment: string;
}

export class PiiRetentionSettingDto {
  @ApiProperty({ example: false, description: 'Sukut: o‘chiq' })
  enabled: boolean;
  @ApiProperty({ nullable: true, type: Number, example: null })
  leadRetentionDays: number | null;
  @ApiProperty({ nullable: true, type: Number, example: null })
  orderRetentionDays: number | null;
  @ApiProperty({ nullable: true, type: String, example: null })
  comment: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description: 'Kim o‘zgartirgan; hech qachon o‘zgartirilmagan — null',
  })
  updatedBy: string | null;
  @ApiProperty({ nullable: true, type: String, example: null })
  updatedAt: string | null;
}

/** `HELD_LEADS` so‘rovi: `cutoff` — hozir − buyurtma muddati (ISO). */
export interface PiiHeldLeadsInput {
  leadIds: string[];
  cutoff: string;
  now: string;
}

export interface PiiRetentionSetInput extends UpdatePiiRetentionDto {
  actorId: string;
}

export interface PiiRetentionSetResult {
  before: PiiRetentionSettingDto;
  after: PiiRetentionSettingDto;
}

/** Amaldagi muddatlar (kun); `null` — shu qism o‘chiq. */
export interface PiiRetentionTerms {
  leadDays: number | null;
  orderDays: number | null;
}

/**
 * Sozlamadan amaldagi muddatlar. Shubhali har qanday holat — o‘chiq: javob yo‘q, `enabled` aynan `true` emas, muddat
 * bo‘sh, butun son emas yoki chegaradan tashqari.
 */
export function activePiiTerms(setting: unknown): PiiRetentionTerms | null {
  const s = setting as Partial<PiiRetentionSettingDto> | null | undefined;
  if (s?.enabled !== true) return null;
  const leadDays = validDays(s.leadRetentionDays);
  const orderDays = validDays(s.orderRetentionDays);
  return leadDays === null && orderDays === null
    ? null
    : { leadDays, orderDays };
}

function validDays(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= PII_RETENTION_MIN_DAYS &&
    value <= PII_RETENTION_MAX_DAYS
    ? value
    : null;
}
