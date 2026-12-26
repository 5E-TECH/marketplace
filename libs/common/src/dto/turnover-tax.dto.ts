import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';
import { LedgerLineKind } from './finance-accounts.dto';
import { TAX_MONTH_INVALID, TAX_MONTH_PATTERN } from './tax-withholding.dto';

/**
 * BE-104 (TZ 6.8 MOL-8, 8-bo‘lim «Soliq rejimi»; ega qarori 2026-12-23): platformaning oylik aylanma solig‘i hisoboti va
 * yillik tushum kuzatuvi. Baza — platforma ulushi (`PLATFORM_SERVICE` hisobi, BE-22 ledger), tovar aylanmasi (GMV) emas.
 * Sotuvchidan ushlangan 1% (`TAX` hisobi, BE-63) — boshqa soliq: hisobotda alohida ko‘rsatiladi, qo‘shilmaydi.
 */
export const TURNOVER_TAX_RPC = {
  /** { month } → TurnoverTaxReportDto */
  REPORT: 'finance.tax.turnover',
} as const;

/** finance → notification: yillik tushum ogohlantirish chegarasiga yetdi (yiliga bir marta). */
export const TURNOVER_THRESHOLD_EVENT = 'finance.tax.turnover-threshold';

export interface TurnoverThresholdEvent {
  /** `turnover-threshold:<yil>` */
  eventId: string;
  /** Yil (Toshkent), `YYYY`. */
  year: string;
  /** Yil boshidan platforma ulushi, so‘m. */
  revenue: number;
  /** QQS chegarasi, so‘m. */
  limit: number;
  /** Ogohlantirish foizi (sozlama). */
  warningPercent: number;
}

export class TurnoverTaxQueryDto {
  @ApiProperty({
    example: '2026-12',
    description: 'Oy (Toshkent vaqti); kelajak oy — 400',
  })
  @Matches(TAX_MONTH_PATTERN, { message: TAX_MONTH_INVALID })
  month!: string;
}

/** Yillik tushum holati (QQS chegarasiga nisbatan). */
export enum TurnoverYearStatus {
  OK = 'OK',
  /** Ogohlantirish chegarasiga yetdi (sukut 80%). */
  WARNING = 'WARNING',
  /** Chegaradan oshdi — QQS kerak. */
  EXCEEDED = 'EXCEEDED',
}

export class TurnoverTaxLineDto {
  @ApiProperty({
    enum: LedgerLineKind,
    example: LedgerLineKind.PLATFORM_SERVICE,
    description: 'Ledger qator turi (`PLATFORM_SERVICE` hisobi)',
  })
  lineKind!: LedgerLineKind;
  @ApiProperty({ example: 10500000, description: 'Shu oyda hisoblangan' })
  accrued!: number;
  @ApiProperty({
    example: -500000,
    description: 'Shu oyda qaytarilgan (teskari yozuvlar), manfiy yoki 0',
  })
  reversed!: number;
  @ApiProperty({ example: 10000000, description: 'accrued + reversed' })
  amount!: number;
}

export class TurnoverTaxExcludedDto {
  @ApiProperty({
    example: -40000,
    description:
      'Rad etilgan posilkalar uchun Elchi’ga to‘lov (`REFUSAL_FEE`) — xarajat, bazani kamaytirmaydi',
  })
  refusalFee!: number;
  @ApiProperty({
    example: 1200000,
    description:
      'Qo‘ng‘iroq markazi haqi (narxdagi qator, shu oy, qaytarishlar ayirilgan) — platforma ulushi emas',
  })
  callCenter!: number;
  @ApiProperty({
    example: 300000,
    description:
      'BE-81: shundan YaTT operatorlarga yozilgan haq (`OPERATOR` hisobi)',
  })
  operatorFee!: number;
}

export class TurnoverTaxLateEntriesDto {
  @ApiProperty({ example: 0 })
  count!: number;
  @ApiProperty({ example: 0, description: 'Ularning bazadagi summasi' })
  amount!: number;
}

export class TurnoverTaxWithholdingDto {
  @ApiProperty({ example: 3, description: '«To‘landi» pul yechishlar soni' })
  payments!: number;
  @ApiProperty({ example: 2350050, description: 'To‘langan summa (brutto)' })
  gross!: number;
  @ApiProperty({ example: 23501, description: 'Ushlangan 1%' })
  tax!: number;
}

export class TurnoverTaxCheckDto {
  @ApiProperty({ example: 9960000, description: 'Hisobotdagi summa' })
  report!: number;
  @ApiProperty({
    example: 9960000,
    description: 'Ledger hisobidagi shu oy yozuvlari (hammasi)',
  })
  ledger!: number;
  @ApiProperty({ example: 0 })
  diff!: number;
  @ApiProperty({
    example: true,
    description:
      'Farq 0 va hisob balansi hamma yozuvlari yig‘indisiga teng (MOL-1)',
  })
  ok!: boolean;
}

export class TurnoverTaxReconciliationDto {
  @ApiProperty({
    type: TurnoverTaxCheckDto,
    description:
      '`TAX` hisobi: sotuvchidan ushlangan 1% (BE-63 reestri bilan bir xil)',
  })
  tax!: TurnoverTaxCheckDto;
  @ApiProperty({
    type: TurnoverTaxCheckDto,
    description: '`PLATFORM_SERVICE` hisobi: soliq bazasi + rad to‘lovi',
  })
  platform!: TurnoverTaxCheckDto;
  @ApiProperty({
    example: 0,
    description:
      'Shu oyda ledgerga yozilmay qolgan (xato bo‘lgan) yetkazildi yoki qaytarildi buyurtmalari — 0 bo‘lmasa baza to‘liq emas',
  })
  failedOrders!: number;
  @ApiProperty({
    example: true,
    description: 'Ikkala hisob mos va `failedOrders` 0',
  })
  ok!: boolean;
}

export class TurnoverTaxMonthDto {
  @ApiProperty({ example: '2026-12' })
  month!: string;
  @ApiProperty({ example: 10000000, description: 'Platforma ulushi' })
  base!: number;
  @ApiProperty({ example: 4 })
  ratePercent!: number;
  @ApiProperty({ example: 400000 })
  tax!: number;
}

export class TurnoverTaxYearDto {
  @ApiProperty({ example: '2026' })
  year!: string;
  @ApiProperty({
    type: [TurnoverTaxMonthDto],
    description: 'Yanvardan hisobot oyigacha, bo‘sh oylar ham',
  })
  months!: TurnoverTaxMonthDto[];
  @ApiProperty({
    example: 4100000000,
    description: 'Yil boshidan hisobot oyi oxirigacha platforma ulushi',
  })
  revenue!: number;
  @ApiProperty({ example: 5000000000, description: 'QQS chegarasi, so‘m' })
  limit!: number;
  @ApiProperty({ example: 80 })
  warningPercent!: number;
  @ApiProperty({ example: 4000000000 })
  warningAmount!: number;
  @ApiProperty({
    example: 82,
    description: 'Tushum chegaraning necha foizi (1 kasr, pastga)',
  })
  usedPercent!: number;
  @ApiProperty({ enum: TurnoverYearStatus, example: TurnoverYearStatus.OK })
  status!: TurnoverYearStatus;
  @ApiProperty({
    example: false,
    description:
      'Yil ichida chegaradan oshgan oy bor — QQS kerak. QQS summasi hisoblanmaydi (buxgalter shakli kutilmoqda)',
  })
  vatRequired!: boolean;
  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description: 'Jami tushum chegaradan birinchi marta oshgan oy',
  })
  exceededMonth!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description: 'Shu yil uchun ogohlantirish yozilgan vaqt (yiliga bir marta)',
  })
  alertedAt!: string | null;
}

export class TurnoverTaxReportDto {
  @ApiProperty({ example: '2026-12' })
  month!: string;
  @ApiProperty({ example: true, description: 'Oy tugagan (Toshkent vaqti)' })
  closed!: boolean;
  @ApiProperty({ type: [TurnoverTaxLineDto] })
  lines!: TurnoverTaxLineDto[];
  @ApiProperty({
    example: 10000000,
    description:
      'Soliq bazasi — platforma ulushi (qatorlar jami); qaytarish ko‘p oyda manfiy bo‘lishi mumkin',
  })
  base!: number;
  @ApiProperty({
    example: 4,
    description: 'Oy oxirida (ochiq oyda — hozir) amaldagi stavka, %',
  })
  ratePercent!: number;
  @ApiProperty({
    example: 400000,
    description:
      'Aylanma solig‘i, butun so‘m (yuqoriga yaxlitlab); baza manfiy bo‘lsa — 0',
  })
  tax!: number;
  @ApiProperty({ type: TurnoverTaxExcludedDto })
  excluded!: TurnoverTaxExcludedDto;
  @ApiProperty({
    type: TurnoverTaxLateEntriesDto,
    description:
      'Shu oyga tegishli, lekin oy tugagandan keyin yozilgan baza qatorlari — oldin yuklangan fayldan farq shundan',
  })
  lateEntries!: TurnoverTaxLateEntriesDto;
  @ApiProperty({
    type: TurnoverTaxWithholdingDto,
    description:
      'Sotuvchidan ushlangan 1% — alohida soliq, aylanma solig‘iga qo‘shilmaydi',
  })
  withholding!: TurnoverTaxWithholdingDto;
  @ApiProperty({ type: TurnoverTaxReconciliationDto })
  reconciliation!: TurnoverTaxReconciliationDto;
  @ApiProperty({ type: TurnoverTaxYearDto })
  year!: TurnoverTaxYearDto;
  @ApiProperty({ type: String, nullable: true })
  payerName!: string | null;
  @ApiProperty({ type: String, nullable: true })
  payerTin!: string | null;
}
