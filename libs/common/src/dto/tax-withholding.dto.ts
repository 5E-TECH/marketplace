import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, Matches } from 'class-validator';
import { WithdrawalOwnerType } from './withdrawal.dto';

/**
 * BE-63 (TZ 8 «Sotuvchilar», 6.8 MOL-8, №277, №279): platforma soliq agenti — har oy har sotuvchi (JShShIR) bo‘yicha
 * to‘langan pul va ushlangan 1% reestri; sotuvchining daromad ma’lumotnomasi (PDF).
 *
 * Manba — faqat BE-22 ledger va BE-23 pul yechish: `WITHDRAWAL_PAID` jurnali (AFFILIATE −summa, TAX +1%,
 * COD_CLEARING +kartaga) va `PAID` holatidagi so‘rov. Rad etilgan (REJECTED), kartaga o‘tmagan (FAILED) va teskari
 * yozilgan to‘lovlar kirmaydi. JShShIR moliyadan faqat shifrlangan holda keladi — gateway ochadi (BE-25 5-tur).
 */
export const TAX_WITHHOLDING_RPC = {
  /** { month } → TaxWithholdingRegistryResult (JShShIR shifrlangan) */
  REGISTRY: 'finance.tax.withholding',
  /** { affiliateId, year } → TaxIncomeStatementResult (faqat o‘z to‘lovlari) */
  STATEMENT: 'finance.tax.income-statement',
} as const;

/** Oy: `YYYY-MM` (Toshkent vaqti bo‘yicha kalendar oyi). */
export const TAX_MONTH_PATTERN = /^(20\d{2})-(0[1-9]|1[0-2])$/;
/** Yil: `YYYY`. */
export const TAX_YEAR_PATTERN = /^20\d{2}$/;
export const TAX_MONTH_INVALID =
  'month: YYYY-MM ko‘rinishida (masalan 2026-12)';
export const TAX_YEAR_INVALID = 'year: YYYY ko‘rinishida (masalan 2026)';

export enum TaxWithholdingExportFormat {
  CSV = 'csv',
  XLSX = 'xlsx',
}

export class TaxWithholdingQueryDto {
  @ApiProperty({
    example: '2026-12',
    description: 'Oy (Toshkent vaqti): to‘lov jurnali shu oyda yozilgan',
  })
  @Matches(TAX_MONTH_PATTERN, { message: TAX_MONTH_INVALID })
  month!: string;
}

export class TaxWithholdingExportQueryDto extends TaxWithholdingQueryDto {
  @ApiPropertyOptional({
    enum: TaxWithholdingExportFormat,
    default: TaxWithholdingExportFormat.XLSX,
  })
  @IsOptional()
  @IsEnum(TaxWithholdingExportFormat, { message: 'format: csv yoki xlsx' })
  format?: TaxWithholdingExportFormat;
}

export class TaxIncomeStatementQueryDto {
  @ApiPropertyOptional({
    example: '2026',
    description: 'Yil (Toshkent vaqti); berilmasa — joriy yil',
  })
  @IsOptional()
  @Matches(TAX_YEAR_PATTERN, { message: TAX_YEAR_INVALID })
  year?: string;
}

// ------------------------------------------------------------------ moliya → gateway (RPC)

/** Reestr qatori: bitta sotuvchi va bitta JShShIR (oy ichida JShShIR almashsa — ikki qator). */
export interface TaxWithholdingRow {
  /** BE-81: YaTT operatordan ham ushlansa (`operator_withdrawal_tax_percent` = 1) — alohida qator. */
  ownerType: WithdrawalOwnerType;
  /** Sotuvchi yoki operator ID si (`ownerType`). */
  affiliateId: string;
  /** To‘lov paytidagi tasdiqlangan ariza (BE-25 5-tur); qo‘lda belgilangan maqomda — `null`. */
  applicationId: string | null;
  fullName: string | null;
  /** AES-256-GCM shifr (`sealPinfl`) — ochiq raqam servislararo xabarda yo‘q. */
  pinflSealed: string | null;
  pinflLast4: string | null;
  /** YaTT operator STIR i (JShShIR o‘rniga); sotuvchida `null`. */
  tin: string | null;
  payments: number;
  /** To‘langan summa — so‘ralgan (brutto, soliqdan oldin). */
  gross: number;
  /** Ushlangan 1% — TAX hisobidagi `WITHDRAWAL_TAX` yozuvlari. */
  tax: number;
  /** Kartaga o‘tkazilgan (brutto − soliq). */
  net: number;
  /** To‘lov sanalari (Toshkent), `YYYY-MM-DD`, o‘sish tartibida. */
  paidDates: string[];
  withdrawalIds: string[];
}

export interface TaxWithholdingTotals {
  sellers: number;
  /** BE-81: soliq ushlangan YaTT operatorlar soni. */
  operators: number;
  payments: number;
  gross: number;
  tax: number;
  net: number;
  /** JShShIRsiz sotuvchi qatorlari (maqom qo‘lda belgilangan) — soliq hisobotida to‘ldirish kerak. */
  withoutPinfl: number;
}

/** Reestr va ledger solishtiruvi (qabul mezoni 1; TC3, TC5). */
export interface TaxWithholdingLedgerCheck {
  /** TAX hisobidagi shu oy yozuvlari yig‘indisi (hamma qator turi, teskari yozuvlar ham). */
  taxEntriesSum: number;
  taxEntries: number;
  /** Shu jurnallardagi sotuvchi va operator hisobidan yechilgan (−`WITHDRAWAL`) summa. */
  withdrawnSum: number;
  /** `|reestr soliq − taxEntriesSum| + |reestr brutto − withdrawnSum|`. */
  diff: number;
  ok: boolean;
  /** TAX hisobi: kesh balansi (hold + available) va hamma yozuvlar yig‘indisi (MOL-1). */
  taxAccountBalance: number;
  taxAccountEntriesSum: number;
  taxAccountOk: boolean;
}

export interface TaxWithholdingRegistryResult {
  month: string;
  rows: TaxWithholdingRow[];
  totals: TaxWithholdingTotals;
  ledger: TaxWithholdingLedgerCheck;
  /** Soliq agenti rekvizitlari (moliya sozlamasi `payer_name`, `payer_tin`). */
  payerName: string | null;
  payerTin: string | null;
}

export interface TaxIncomeStatementMonth {
  /** `YYYY-MM` */
  month: string;
  payments: number;
  gross: number;
  tax: number;
  net: number;
}

export interface TaxIncomeStatementResult {
  affiliateId: string;
  year: string;
  fullName: string | null;
  pinflSealed: string | null;
  pinflLast4: string | null;
  payerName: string | null;
  payerTin: string | null;
  /** Faqat to‘lov bo‘lgan oylar, o‘sish tartibida. */
  months: TaxIncomeStatementMonth[];
  totals: { payments: number; gross: number; tax: number; net: number };
}

// ------------------------------------------------------------------ gateway javobi (JSON)

export class TaxWithholdingRowDto {
  @ApiProperty({
    enum: WithdrawalOwnerType,
    description: 'BE-81: sotuvchi yoki YaTT operator',
  })
  ownerType!: WithdrawalOwnerType;
  @ApiProperty({
    example: '42',
    description: 'Sotuvchi yoki (`ownerType = OPERATOR`) operator ID si',
  })
  affiliateId!: string;
  @ApiProperty({ type: String, nullable: true, example: '7' })
  applicationId!: string | null;
  @ApiProperty({ type: String, nullable: true, example: 'Aliyev Vali' })
  fullName!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '**********1234',
    description:
      'JShShIR niqobi (oxirgi 4 raqam). To‘liq raqam faqat eksportda — yuklash auditga yoziladi',
  })
  pinflMasked!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description: 'BE-81: YaTT operator STIR i; sotuvchida null',
  })
  tin!: string | null;
  @ApiProperty({ example: 1 })
  payments!: number;
  @ApiProperty({ example: 1000000, description: 'To‘langan summa (brutto)' })
  gross!: number;
  @ApiProperty({ example: 10000, description: 'Ushlangan 1%' })
  tax!: number;
  @ApiProperty({ example: 990000, description: 'Kartaga o‘tkazilgan' })
  net!: number;
  @ApiProperty({ type: [String], example: ['2026-12-14'] })
  paidDates!: string[];
  @ApiProperty({ type: [String], example: ['15'] })
  withdrawalIds!: string[];
}

export class TaxWithholdingTotalsDto {
  @ApiProperty() sellers!: number;
  @ApiProperty({ description: 'BE-81: YaTT operatorlar soni' })
  operators!: number;
  @ApiProperty() payments!: number;
  @ApiProperty() gross!: number;
  @ApiProperty() tax!: number;
  @ApiProperty() net!: number;
  @ApiProperty({
    description: 'JShShIRsiz qatorlar (maqom qo‘lda belgilangan)',
  })
  withoutPinfl!: number;
}

export class TaxWithholdingLedgerCheckDto {
  @ApiProperty({ description: 'TAX hisobidagi shu oy yozuvlari yig‘indisi' })
  taxEntriesSum!: number;
  @ApiProperty() taxEntries!: number;
  @ApiProperty({
    description:
      'Shu jurnallarda sotuvchi va operator hisobidan yechilgan summa',
  })
  withdrawnSum!: number;
  @ApiProperty() diff!: number;
  @ApiProperty({ description: 'Reestr jami = TAX hisobidagi oy yozuvlari' })
  ok!: boolean;
  @ApiProperty() taxAccountBalance!: number;
  @ApiProperty() taxAccountEntriesSum!: number;
  @ApiProperty() taxAccountOk!: boolean;
}

export class TaxWithholdingRegistryDto {
  @ApiProperty({ example: '2026-12' })
  month!: string;
  @ApiProperty({ type: [TaxWithholdingRowDto] })
  rows!: TaxWithholdingRowDto[];
  @ApiProperty({ type: TaxWithholdingTotalsDto })
  totals!: TaxWithholdingTotalsDto;
  @ApiProperty({ type: TaxWithholdingLedgerCheckDto })
  ledger!: TaxWithholdingLedgerCheckDto;
  @ApiProperty({ type: String, nullable: true })
  payerName!: string | null;
  @ApiProperty({ type: String, nullable: true })
  payerTin!: string | null;
}
