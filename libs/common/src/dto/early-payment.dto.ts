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
  MinLength,
} from 'class-validator';
import { MAX_MONEY } from '../database/money.transformer';

/**
 * BE-120 (TZ 6.8 MOL-10): optovikka erta to‘lov — haftalik aktdan oldin, foiz evaziga, platforma puli hisobidan.
 * So‘raldi → Tasdiqlandi → Bank faylida → To‘landi; Rad etildi (moliya) yoki Bekor qilindi (optovik).
 * Foiz va limit — superadmin sozlamasi (`early_payment_fee_percent`, `early_payment_limit`); biri kiritilmagan yoki
 * 0 bo‘lsa — o‘chiq.
 */
export enum EarlyPaymentStatus {
  REQUESTED = 'REQUESTED',
  APPROVED = 'APPROVED',
  /** Bank fayli olingan — pul bankda ketgan bo‘lishi mumkin: rad va bekor qilish yo‘q, keyingi aktdan ayriladi. */
  EXPORTED = 'EXPORTED',
  PAID = 'PAID',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED',
}

/** Foizning yuqori chegarasi, % [taklif]: ortiqcha noldan himoya. */
export const EARLY_PAYMENT_FEE_MAX_PERCENT = 20;

/** So‘rov (va bank hujjati) raqami: `ET-000012`. */
export const earlyPaymentNumber = (id: string): string =>
  `ET-${id.padStart(6, '0')}`;

/** Foiz, butun so‘m, yuqoriga yaxlitlab — qoldiq platformaga (2.5-7 qoidasi) [taklif]. */
export const earlyPaymentFee = (amount: number, percent: number): number =>
  Math.ceil((amount * percent) / 100);

/** `POST /wholesaler/early-payments` qoida xatolari — 400, har biri o‘z kodi bilan. Tekshiruv tartibi shu. */
export enum EarlyPaymentRuleCode {
  /** Foiz yoki limit kiritilmagan. */
  DISABLED = 'EARLY_PAYMENT_DISABLED',
  /** Moliya hali ko‘rib chiqmagan so‘rov bor. */
  REQUEST_OPEN = 'EARLY_PAYMENT_REQUEST_OPEN',
  OVER_LIMIT = 'EARLY_PAYMENT_OVER_LIMIT',
  OVER_AVAILABLE = 'EARLY_PAYMENT_OVER_AVAILABLE',
  /** Foizdan keyin optovikka pul qolmaydi. */
  TOO_SMALL = 'EARLY_PAYMENT_TOO_SMALL',
}

export const EARLY_PAYMENT_RPC = {
  MINE: 'finance.early-payment.mine',
  CREATE: 'finance.early-payment.create',
  CANCEL: 'finance.early-payment.cancel',
  LIST: 'finance.early-payment.list',
  GET: 'finance.early-payment.get',
  APPROVE: 'finance.early-payment.approve',
  REJECT: 'finance.early-payment.reject',
  BANK_FILE: 'finance.early-payment.bank-file',
  PAID: 'finance.early-payment.paid',
} as const;

export class EarlyPaymentTermsDto {
  @ApiProperty({ example: true, description: 'Erta to‘lov yoqilganmi' })
  enabled: boolean;

  @ApiProperty({
    example: 2,
    nullable: true,
    type: Number,
    description: 'Foiz, %; so‘rov yuborilgan paytdagisi muhrlanadi',
  })
  feePercent: number | null;

  @ApiProperty({
    example: 50_000_000,
    nullable: true,
    type: Number,
    description:
      'Bir optovikning hali aktda ayirilmagan erta to‘lovlari jami shundan oshmaydi, so‘m',
  })
  limit: number | null;

  @ApiProperty({
    example: 0,
    description:
      'Limitdan band: ochiq so‘rovlar, aktda hali ayirilmagan erta to‘lovlar va yopilmagan qarz, so‘m',
  })
  limitUsed: number;

  @ApiProperty({
    example: 12_400_000,
    description:
      'Mavjud summa: Elchi puli kelgan, hali to‘lanmagan tovarlar; saqlash haqi, qarz, bank faylidagi aktlar, ' +
      'ochiq so‘rovlar va qaytarish so‘ralgan buyurtmalar ayirilgan, so‘m',
  })
  available: number;

  @ApiProperty({
    example: 12_400_000,
    description:
      'Hozir so‘rash mumkin bo‘lgan eng katta summa (0 — mumkin emas)',
  })
  maxAmount: number;

  @ApiProperty({
    enum: EarlyPaymentRuleCode,
    nullable: true,
    example: null,
    description: 'Nega so‘rov yuborib bo‘lmaydi; null — mumkin',
  })
  blockReason: EarlyPaymentRuleCode | null;
}

export class EarlyPaymentApprovalDto {
  @ApiProperty({ example: '7' }) approvedBy: string;
  @ApiProperty({ example: '2027-01-06T08:00:00.000Z' }) approvedAt: Date;
}

export class EarlyPaymentSettlementDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty({ example: 'AS-000012' }) number: string;
}

export class EarlyPaymentDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty({ example: 'ET-000012' }) number: string;
  @ApiProperty({ example: '501' }) wholesalerId: string;

  @ApiProperty({
    example: 10_000_000,
    description: 'So‘ralgan summa — keyingi haftalik aktdan shuncha ayriladi',
  })
  amount: number;

  @ApiProperty({ example: 2, description: 'So‘rov paytidagi foiz, %' })
  feePercent: number;

  @ApiProperty({ example: 200_000, description: 'Platforma haqi, so‘m' })
  feeAmount: number;

  @ApiProperty({ example: 9_800_000, description: 'O‘tkaziladigan summa' })
  netAmount: number;

  @ApiProperty({
    enum: EarlyPaymentStatus,
    example: EarlyPaymentStatus.REQUESTED,
  })
  status: EarlyPaymentStatus;

  @ApiProperty({
    example: 2,
    description:
      'Optovikning ochiq erta to‘lovlari (shu so‘rov bilan) 5 mln so‘mdan oshsa — ikki xil xodim tasdig‘i',
  })
  requiredApprovals: number;

  @ApiProperty({
    type: [EarlyPaymentApprovalDto],
    description: 'Tasdiqlar; optovikka bo‘sh qaytadi',
  })
  approvals: EarlyPaymentApprovalDto[];

  @ApiProperty({ example: '2027-01-06T07:00:00.000Z' }) createdAt: Date;
  @ApiProperty({ example: null, nullable: true, type: Date })
  exportedAt: Date | null;
  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description: 'Bank faylini birinchi olgan xodim; optovikka null',
  })
  exportedBy: string | null;
  @ApiProperty({ example: null, nullable: true, type: Date })
  paidAt: Date | null;
  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description: 'Moliya xodimi; optovikka null',
  })
  paidBy: string | null;

  @ApiProperty({
    example: null,
    nullable: true,
    type: Date,
    description: 'Rad etilgan yoki bekor qilingan vaqt',
  })
  closedAt: Date | null;
  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description: 'Rad etgan yoki bekor qilgan foydalanuvchi; optovikka null',
  })
  closedBy: string | null;
  @ApiProperty({ example: null, nullable: true, type: String })
  rejectReason: string | null;

  @ApiProperty({
    type: EarlyPaymentSettlementDto,
    nullable: true,
    description: 'Ayiriladigan akt; null — hali aktga kirmagan',
  })
  settlement: EarlyPaymentSettlementDto | null;
}

export class EarlyPaymentPageDto {
  @ApiProperty({ type: [EarlyPaymentDto] }) items: EarlyPaymentDto[];
  @ApiProperty({ example: 1 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}

export class WholesalerEarlyPaymentsDto extends EarlyPaymentPageDto {
  @ApiProperty({ type: EarlyPaymentTermsDto }) terms: EarlyPaymentTermsDto;
}

export class EarlyPaymentQueryDto {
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

  @ApiPropertyOptional({ enum: EarlyPaymentStatus })
  @IsOptional()
  @IsEnum(EarlyPaymentStatus)
  status?: EarlyPaymentStatus;
}

export class AdminEarlyPaymentQueryDto extends EarlyPaymentQueryDto {
  @ApiPropertyOptional({ example: '501' })
  @IsOptional()
  @Matches(/^[1-9]\d{0,18}$/)
  wholesalerId?: string;
}

export class CreateEarlyPaymentDto {
  @ApiProperty({
    example: 10_000_000,
    minimum: 1,
    description: 'Butun so‘m, foiz ichida: optovikka `amount` − foiz o‘tadi',
  })
  @IsInt()
  @Min(1)
  @Max(MAX_MONEY)
  amount: number;
}

export class RejectEarlyPaymentDto {
  @ApiProperty({ example: 'Qaytarishlar ko‘paygan', minLength: 3 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

/** Akt-sverkadagi erta to‘lov qatori. */
export class SettlementEarlyPaymentLineDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty({ example: 'ET-000012' }) number: string;
  @ApiProperty({
    example: '2027-01-06T09:00:00.000Z',
    description: 'Bank fayli olingan vaqt',
  })
  exportedAt: Date;
  @ApiProperty({
    example: null,
    nullable: true,
    type: Date,
    description: '«To‘landi» bosilgan vaqt; null — to‘lov kutilmoqda',
  })
  paidAt: Date | null;
  @ApiProperty({ example: 10_000_000, description: 'Aktdan ayriladigan summa' })
  amount: number;
  @ApiProperty({ example: 200_000, description: 'Shundan platforma foizi' })
  feeAmount: number;
  @ApiProperty({ example: 9_800_000, description: 'Optovikka o‘tkaziladigani' })
  netAmount: number;
}
