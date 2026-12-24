import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { MAX_MONEY } from '../database/money.transformer';

/**
 * BE-27 (ADM-2): moliya sozlamalari — `finance.setting` (kalit, qiymat, kuchga kirish vaqti; BE-22). Qiymat
 * hodisa vaqtidagi amaldagisi bo‘yicha olinadi, shuning uchun kelajak sanasi bilan rejalashtirish mumkin.
 * `return_window_days` — BE-33 sozlamalari endpointida (PR 131), bu yerda emas.
 */
export enum FinanceSettingKey {
  /** Rad etilgan posilka uchun to‘lov, so‘m (seed 20 000 — BE-22, 6-qaror, MOL-3). */
  REFUSAL_FEE = 'refusal_fee',
  /** Minimal pul yechish, so‘m (seed 50 000 — BE-23). */
  WITHDRAWAL_MIN = 'withdrawal_min',
  /** Aylanma solig‘i stavkasi, % (seed 4 — BE-104). */
  TURNOVER_TAX_PERCENT = 'turnover_tax_percent',
  /** QQS chegarasi: yillik platforma ulushi, so‘m (seed 5 mlrd — BE-104). */
  VAT_TURNOVER_LIMIT = 'vat_turnover_limit',
  /** Chegaraning necha foizida ogohlantiriladi (seed 80 — BE-104). */
  VAT_WARNING_PERCENT = 'vat_warning_percent',
  /**
   * BE-118 (OMB-9): 90 kun sotilmagan tovarni saqlash — bir dona, kuniga so‘m. Seed yo‘q: kiritilmaguncha o‘chiq, 0 —
   * o‘chirish. Kun narxi — o‘sha kun boshida (00:00 Toshkent) amaldagisi: yangi qiymat ertangi kundan.
   */
  STORAGE_FEE_PER_UNIT_DAY = 'storage_fee_per_unit_day',
  /**
   * BE-120 (MOL-10): optovikka erta to‘lov foizi, %. Seed yo‘q: foiz va limitdan biri kiritilmagan yoki 0 bo‘lsa — o‘chiq.
   * So‘rovga yuborilgan paytdagi foiz muhrlanadi.
   */
  EARLY_PAYMENT_FEE_PERCENT = 'early_payment_fee_percent',
  /** BE-120: bir optovikning hali aktda ayirilmagan erta to‘lovlari jami, so‘m [taklif]. */
  EARLY_PAYMENT_LIMIT = 'early_payment_limit',
  /**
   * BE-81: YaTT operator haqi — yetkazilgan har buyurtma uchun, so‘m. Seed yo‘q: kiritilmaguncha 0 (haq yozilmaydi).
   * Yetkazilgan paytda amaldagisi olinadi; narxdagi «Qo‘ng‘iroq markazi» qatoridan ortig‘i qabul qilinmaydi.
   */
  OPERATOR_ORDER_FEE = 'operator_order_fee',
  /**
   * BE-81 [taklif, EQ-23]: YaTT operator pul yechganda ushlanadigan soliq, %: 1 — sotuvchidagi kabi (seed), 0 —
   * ushlanmaydi (YaTT soliqni o‘zi to‘laydi). So‘rov yuborilgan paytdagisi muhrlanadi.
   */
  OPERATOR_WITHDRAWAL_TAX_PERCENT = 'operator_withdrawal_tax_percent',
}

/** Foizdagi sozlamalar; qolganlari — butun so‘m. */
export const FINANCE_PERCENT_SETTINGS: ReadonlySet<FinanceSettingKey> = new Set(
  [
    FinanceSettingKey.TURNOVER_TAX_PERCENT,
    FinanceSettingKey.VAT_WARNING_PERCENT,
    FinanceSettingKey.EARLY_PAYMENT_FEE_PERCENT,
    FinanceSettingKey.OPERATOR_WITHDRAWAL_TAX_PERCENT,
  ],
);

/** BE-81: soliq ushlanadi (1%, sotuvchi va reestrdagi stavka) yoki ushlanmaydi (0) — boshqa stavka yo‘q. */
export const OPERATOR_WITHDRAWAL_TAX_MAX_PERCENT = 1;

export const FINANCE_SETTINGS_RPC = {
  LIST: 'finance.settings.list',
  SET: 'finance.settings.set',
  CANCEL: 'finance.settings.cancel',
} as const;

export class FinanceSettingValueDto {
  @ApiProperty({
    example: 20000,
    description: 'Butun so‘m; `*_percent` kalitlarida — butun foiz',
  })
  value: number;
  @ApiProperty({ example: '2026-12-01T00:00:00.000Z' })
  effectiveFrom: string;
  @ApiProperty({
    example: 'user:7',
    nullable: true,
    type: String,
    description: 'Kim kiritdi (`user:<id>` yoki migratsiya)',
  })
  changedBy: string | null;
}

export class FinanceSettingStateDto {
  @ApiProperty({
    enum: FinanceSettingKey,
    example: FinanceSettingKey.REFUSAL_FEE,
  })
  key: FinanceSettingKey;
  @ApiProperty({ type: FinanceSettingValueDto, nullable: true })
  current: FinanceSettingValueDto | null;
  @ApiProperty({
    type: [FinanceSettingValueDto],
    description: 'Kelajakda kuchga kiradiganlar (eng yaqini birinchi)',
  })
  scheduled: FinanceSettingValueDto[];
  @ApiProperty({
    type: [FinanceSettingValueDto],
    description: 'Oldingi qiymatlar, yangisi birinchi (ko‘pi bilan 20)',
  })
  history: FinanceSettingValueDto[];
}

/** `PUT /admin/finance/settings/{key}` — yangi qiymat; izoh — kim so‘radi va nega (audit). */
export class UpdateFinanceSettingDto {
  @ApiProperty({
    example: 20000,
    minimum: 0,
    description:
      'Butun so‘m; `*_percent` kalitlarida — butun foiz (0–100); `storage_fee_per_unit_day` — 0–100 000 so‘m (bir dona, kuniga; 0 — o‘chirish); `early_payment_fee_percent` — 0–20 (0 — o‘chirish)',
  })
  @IsInt()
  @Min(0)
  @Max(MAX_MONEY)
  value: number;

  @ApiPropertyOptional({
    example: '2026-12-01T00:00:00+05:00',
    description:
      'Kuchga kirish vaqti; berilmasa — hozir. Faqat sana — Toshkent kuni boshi. O‘tmish vaqti — 400',
  })
  @IsOptional()
  @IsDateString({ strict: true })
  effectiveFrom?: string;

  @ApiProperty({
    example: 'Moliya bo‘limi so‘rovi (Dilnoza, 2026-11-22): Elchi tarifi oshdi',
    description: 'Izoh majburiy: kim so‘radi va sabab',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  comment: string;
}

export interface FinanceSettingSetInput {
  key: string;
  value: number;
  effectiveFrom?: string;
  actorId: string;
  /** Kim so‘radi va sabab — sozlama qatorida ham saqlanadi (audit yo‘qolsa ham qoladi). */
  comment: string;
}

/** `POST /admin/finance/settings/{key}/cancel` — hali kuchga kirmagan rejalashtirilgan qiymatni bekor qilish. */
export class CancelFinanceSettingDto {
  @ApiProperty({ example: '2026-12-01T00:00:00.000Z' })
  @IsDateString({ strict: true })
  effectiveFrom: string;

  @ApiProperty({ example: 'Xato kiritilgan (Dilnoza, 2026-11-22)' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  comment: string;
}

export interface FinanceSettingCancelInput {
  key: string;
  effectiveFrom: string;
  actorId: string;
  comment: string;
}

export interface FinanceSettingSetResult {
  key: FinanceSettingKey;
  /** Yangi qiymat kuchga kirgan paytda amalda bo‘lgan oldingi qiymat (audit uchun). */
  before: number | null;
  after: number;
  effectiveFrom: string;
  /** Shu vaqtdan keyin rejalashtirilgan qiymatlar — ular kuchga kirganda bu qiymatni almashtiradi. */
  laterScheduled: FinanceSettingValueDto[];
}
