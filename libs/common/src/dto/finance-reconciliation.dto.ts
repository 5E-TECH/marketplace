import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/**
 * BE-46 (FE-19, DZ-07 «Elchi sverkasi»): Elchi o‘tkazmasi sverkasi — kunlar, posilkalar, farqni izoh bilan yopish.
 * Manba — BE-22 `finance.remittance_item` (Elchi webhooki, BE-21). Bir buyurtmaning farqi buyurtma bo‘yicha
 * hisoblanadi, shuning uchun ro‘yxatda har buyurtma kun ichidagi oxirgi o‘tkazma qatori bilan chiqadi.
 */
export const FINANCE_RECONCILIATION_RPC = {
  DAYS: 'finance.reconciliation.days',
  ITEMS: 'finance.reconciliation.items',
  RESOLVE: 'finance.reconciliation.resolve',
  /** FE-19 §3: o‘tkazmasi hali kelmagan (kutilayotgan) kunlar. */
  AWAITING: 'finance.reconciliation.awaiting',
  AWAITING_ITEMS: 'finance.reconciliation.awaiting-items',
  /** FE-19 §4: kechikkan posilkalar jami. */
  LATE: 'finance.reconciliation.late',
  /** FE-19 §6: kun eksporti (CSV/PDF). */
  EXPORT: 'finance.reconciliation.export',
} as const;

/** Ko‘rinish holati (DZ-07 tablari): Farq bor, Hal qilindi, Mos, Kutilmoqda. */
export enum RemittanceViewState {
  DIFF = 'DIFF',
  RESOLVED = 'RESOLVED',
  MATCHED = 'MATCHED',
  PENDING = 'PENDING',
}

/**
 * Posilkalar tabi filtri (FE-19 §2): ko‘rinish holatlari + PARTIAL (ochiq qisman o‘tkazma) va LATE (kechikkan).
 * DIFF — faqat ochiq MISMATCH (qisman o‘tkazma — PARTIAL tabida); qator `state` i esa ochiq qismanda ham DIFF.
 */
export enum RemittanceItemFilter {
  DIFF = 'DIFF',
  RESOLVED = 'RESOLVED',
  MATCHED = 'MATCHED',
  PENDING = 'PENDING',
  PARTIAL = 'PARTIAL',
  LATE = 'LATE',
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class RemittanceDaysQueryDto {
  @ApiProperty({ example: '2027-01-11', description: 'Toshkent kuni (kiradi)' })
  @Matches(DAY)
  from: string;

  @ApiProperty({ example: '2027-01-14', description: 'Toshkent kuni (kiradi)' })
  @Matches(DAY)
  to: string;
}

export class RemittanceDayDto {
  @ApiProperty({ example: '2027-01-13' }) day: string;
  @ApiProperty({
    enum: RemittanceViewState,
    description:
      'Kun holati: ochiq farq bo‘lsa DIFF, aks holda kutilayotgan bo‘lsa PENDING, hal qilingan bo‘lsa RESOLVED, aks holda MATCHED',
  })
  state: RemittanceViewState;

  @ApiProperty({ example: 16, description: 'Buyurtmalar (posilkalar) soni' })
  orders: number;

  @ApiProperty({
    example: 1,
    description:
      'Ochiq farq (MISMATCH) soni; qisman o‘tkazma kirmaydi — `partialCount`',
  })
  diffCount: number;

  @ApiProperty({ example: 1 }) resolvedCount: number;
  @ApiProperty({ example: 14 }) matchedCount: number;
  @ApiProperty({ example: 0 }) pendingCount: number;
  @ApiProperty({ example: 3303000, description: 'Yig‘ilgan (Elchi), so‘m' })
  collected: number;

  @ApiProperty({ example: 504000, description: 'Elchi haqi, so‘m' })
  elchiFee: number;

  @ApiProperty({ example: 80000, description: 'Rad to‘lovi, so‘m' })
  refusalFee: number;

  @ApiProperty({
    example: 2719000,
    description: 'Elchi hisobi: o‘tkazma (yetkazilgan) − rad to‘lovi, so‘m',
  })
  elchiTotal: number;

  @ApiProperty({
    example: 2723000,
    description:
      'Tizim hisobi: kutilgan o‘tkazma (yetkazilgan) − rad to‘lovi, so‘m — kunning hamma qatorlari (Elchi o‘tkazmasidagi posilkalar va shu kunga qo‘shilgan, o‘tkazmaga kirmagan yetkazilganlar): systemTotal = o‘tkazmadagi posilkalar tizim hisobi + `notIncludedExpected`',
  })
  systemTotal: number;

  @ApiProperty({
    example: -4000,
    description:
      'Ochiq (hal qilinmagan) farq, so‘m: Elchi − tizim; faqat MISMATCH, qisman o‘tkazma kirmaydi — `partialRemaining`',
  })
  openDiff: number;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2027-01-13T11:05:00.000Z',
    description:
      'Elchi o‘tkazmasi vaqti: kun qatorlaridagi paid/partly_paid o‘tkazmaning eng kechi; kunda faqat rad to‘lovi yoki «closed» qatorlar bo‘lsa null — o‘tkazma hali kelmagan',
  })
  transferAt: Date | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 3303000,
    description:
      'Tizim hisobi: yig‘ilishi kerak (buyurtma COD si) — Elchi o‘tkazmasidagi posilkalar bo‘yicha (`collected` bilan bir xil qatorlar; o‘tkazmaga kirmaganlar — `notIncludedCollected`); biror yetkazilgan posilkada fakt bo‘lmasa yoki jurnali hali kelmagan qator bo‘lsa null',
  })
  systemCollected: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 500000,
    description:
      'Tizim hisobi: Elchi haqi (buyurtmaga muhrlangan tarif) — Elchi o‘tkazmasidagi posilkalar bo‘yicha (`elchiFee` bilan bir xil qatorlar; o‘tkazmaga kirmaganlar — `notIncludedElchiFee`); fakt yetishmasa null',
  })
  systemElchiFee: number | null;

  @ApiProperty({
    example: 80000,
    description:
      'Tizim hisobi: rad to‘lovi (sozlama bo‘yicha), so‘m — Elchi o‘tkazmasidagi posilkalar bo‘yicha',
  })
  systemRefusalFee: number;

  @ApiProperty({
    example: 2,
    description:
      'O‘tkazmaga kirmagan (Elchi hali xabar bermagan) yetkazilgan posilkalar soni — kutilgan o‘tkazma kuni shu kun (yakunlangan kun + 1); `orders` ga kiradi',
  })
  notIncludedCount: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 582000,
    description:
      'O‘tkazmaga kirmagan (Elchi hali xabar bermagan) yetkazilgan posilkalar: Σ yig‘ilishi kerak (COD), so‘m; biror posilkada fakt bo‘lmasa null',
  })
  notIncludedCollected: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 80000,
    description:
      'O‘tkazmaga kirmagan (Elchi hali xabar bermagan) yetkazilgan posilkalar: Σ Elchi haqi (muhrlangan tarif), so‘m; fakt yetishmasa null',
  })
  notIncludedElchiFee: number | null;

  @ApiProperty({
    example: 502000,
    description:
      'O‘tkazmaga kirmagan (Elchi hali xabar bermagan) yetkazilgan posilkalar: Σ kutilgan o‘tkazma, so‘m; `systemTotal` ga kiradi (systemTotal − notIncludedExpected = o‘tkazmadagi posilkalar tizim hisobi)',
  })
  notIncludedExpected: number;

  @ApiProperty({
    example: 0,
    description:
      'Ochiq qisman o‘tkazma (PARTIAL) soni — `diffCount` ga kirmaydi; tab `items?state=PARTIAL`',
  })
  partialCount: number;

  @ApiProperty({
    example: 0,
    description:
      'Ochiq qisman qoldig‘i + o‘tkazmaga kirmagan yetkazilgan posilkalar kutilgani, so‘m (≥ 0); qaytarilgan buyurtma kirmaydi',
  })
  partialRemaining: number;

  @ApiProperty({
    example: 0,
    description:
      'Kechikkan posilkalar: yetkazilganiga 2 kundan oshgan (Toshkent kalendar kuni), puli to‘liq kelmagan — ochiq qisman yoki kutilmoqda; farq (MISMATCH), hal qilingan, rad etilgan va qaytarilgan kirmaydi [taklif]',
  })
  lateCount: number;

  @ApiProperty({
    example: 0,
    description: 'Kechikkanlar qoldig‘i (kutilgan − o‘tkazilgan), so‘m',
  })
  lateAmount: number;

  @ApiProperty({
    example: 14,
    description:
      'Puli ochilgan (HOLD → AVAILABLE) yetkazilgan buyurtmalar: o‘tkazma mos kelgan (MATCHED); ushlab turilgan haq qisman qolsa ham sanaladi',
  })
  releasedCount: number;
}

export class RemittanceItemsQueryDto {
  @ApiPropertyOptional({ example: '2027-01-13', description: 'Toshkent kuni' })
  @IsOptional()
  @Matches(DAY)
  day?: string;

  @ApiPropertyOptional({
    enum: RemittanceItemFilter,
    description:
      'Tab: DIFF — ochiq farq (MISMATCH), PARTIAL — ochiq qisman o‘tkazma, LATE — kechikkan, qolgani — ko‘rinish holati',
  })
  @IsOptional()
  @IsEnum(RemittanceItemFilter)
  state?: RemittanceItemFilter;

  @ApiPropertyOptional({
    example: '1049',
    description: 'Buyurtma ID si, raqami yoki trek (aniq)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  search?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ example: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class RemittanceResolutionDto {
  @ApiProperty({
    example: 'Elchi 1 kg ortiqcha hisoblagan — Elchi bilan kelishildi',
  })
  comment: string;

  @ApiProperty({ example: '17', description: 'Kim yopdi (foydalanuvchi ID)' })
  by: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'Gulnora Saidova',
    description:
      'FE-19 §2: yopgan xodimning ismi (gateway identity’dan to‘ldiradi); topilmasa yoki identity javob bermasa — null',
  })
  byName?: string | null;

  @ApiProperty({ example: '2027-01-14T06:20:00.000Z' }) at: Date;
}

export class RemittanceItemDto {
  @ApiProperty({
    example: '311',
    description:
      'O‘tkazma qatori ID si; o‘tkazmaga kirmagan posilkada `awaiting-<orderId>` (yopib bo‘lmaydi)',
  })
  id: string;

  @ApiProperty({ example: '9001' }) orderId: string;
  @ApiProperty({ example: 'L-1049', nullable: true, type: String })
  orderNumber: string | null;

  @ApiProperty({ example: '55102', nullable: true, type: String })
  shipmentId: string | null;

  @ApiProperty({
    example: 'paid',
    nullable: true,
    type: String,
    description: 'Elchi holati; o‘tkazmaga kirmagan posilkada null',
  })
  elchiStatus: string | null;

  @ApiProperty({
    example: 'DELIVERED',
    nullable: true,
    type: String,
    description:
      'DELIVERED — yetkazilgan (o‘tkazma), REFUSED — rad (rad to‘lovi); jurnal hali yo‘q bo‘lsa null',
  })
  kind: 'DELIVERED' | 'REFUSED' | null;

  @ApiProperty({ example: 292000, nullable: true, type: Number })
  collectedFromCustomer: number | null;

  @ApiProperty({ example: 44000, nullable: true, type: Number })
  elchiFee: number | null;

  @ApiProperty({
    example: 248000,
    nullable: true,
    type: Number,
    description: 'Elchi o‘tkazgan',
  })
  marketPaidAmount: number | null;

  @ApiProperty({ example: null, nullable: true, type: Number })
  refusalFee: number | null;

  @ApiProperty({
    example: 252000,
    nullable: true,
    type: Number,
    description: 'Tizim hisobi',
  })
  expectedAmount: number | null;

  @ApiProperty({
    example: -4000,
    nullable: true,
    type: Number,
    description:
      'Elchi − tizim, o‘tkazma ma’nosida: rad to‘lovi ko‘p ushlansa manfiy (DZ-07)',
  })
  diff: number | null;

  @ApiProperty({
    example: 'MISMATCH',
    description: 'BE-22 holati: PENDING, MATCHED, PARTIAL, MISMATCH',
  })
  matchState: string;

  @ApiProperty({ enum: RemittanceViewState }) state: RemittanceViewState;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2027-01-13T11:05:00.000Z',
    description:
      'O‘tkazma qatori kelgan vaqt; o‘tkazmaga kirmagan posilkada null',
  })
  receivedAt: Date | null;

  @ApiProperty({ type: RemittanceResolutionDto, nullable: true })
  resolution: RemittanceResolutionDto | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'Simsiz quloqchin +1',
    description:
      'Posilka tavsifi: buyurtmaning birinchi tovari, ko‘p qatorlida « +N»; fakt yo‘q bo‘lsa null',
  })
  productName: string | null;

  @ApiProperty({
    enum: ['CENTER', 'DOOR'],
    type: String,
    nullable: true,
    example: 'CENTER',
    description: 'Yetkazish: markazgacha yoki eshikkacha; noma’lum — null',
  })
  deliveryMode: 'CENTER' | 'DOOR' | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2027-01-12T14:30:00.000Z',
    description:
      'Yetkazildi yoki rad etildi (tizimga yozilgan vaqt); jurnal hali kelmagan bo‘lsa null',
  })
  finishedAt: Date | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 292000,
    description:
      'Tizim: yig‘ilishi kerak (COD); rad etilganda 0; fakt yoki jurnal yo‘q — null',
  })
  systemCollected: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 40000,
    description:
      'Tizim: Elchi haqi (buyurtmaga muhrlangan tarif), faqat yetkazilganda',
  })
  systemElchiFee: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: null,
    description: 'Tizim: rad to‘lovi, faqat rad etilganda',
  })
  systemRefusalFee: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 350 })
  weightGrams: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: null,
    description:
      'Kechikkan bo‘lsa — yakunlanganidan beri Toshkent kalendar kuni (≥ 3); kechikmagan qatorda null',
  })
  lateDays: number | null;
}

export class RemittanceItemPageDto {
  @ApiProperty({ type: [RemittanceItemDto] }) items: RemittanceItemDto[];
  @ApiProperty({ example: 16 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 10 }) limit: number;
  @ApiProperty({ example: 2 }) totalPages: number;
}

/** FE-19 §3: o‘tkazmasi kelishi kerak bo‘lgan, lekin kunlar ro‘yxatida yo‘q kun (hamma summalar — tizim hisobi). */
export class AwaitingDayDto {
  @ApiProperty({
    example: '2027-01-15',
    description: 'Kutilgan o‘tkazma kuni (Toshkent) = yakunlangan kun + 1',
  })
  day: string;

  @ApiProperty({ example: '2027-01-14', description: 'Yakunlangan kun' })
  finishedOn: string;

  @ApiProperty({
    example: true,
    description: 'Kun o‘tdi (bugundan oldin), o‘tkazma kelmadi',
  })
  missed: boolean;

  @ApiProperty({ example: 11 }) orders: number;
  @ApiProperty({ example: 8 }) delivered: number;
  @ApiProperty({ example: 3 }) refused: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 2279000,
    description: 'Σ COD (yetkazilganlar); biror buyurtmada fakt bo‘lmasa null',
  })
  collected: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 320000,
    description: 'Σ Elchi tarifi (yetkazilganlar); fakt yetishmasa null',
  })
  elchiFee: number | null;

  @ApiProperty({ example: 60000, description: 'Σ rad to‘lovi, so‘m' })
  refusalFee: number;

  @ApiProperty({
    example: 1899000,
    description: 'Kutilgan o‘tkazma: Σ kutilgan (yetkazilgan) − Σ rad to‘lovi',
  })
  expectedTotal: number;

  @ApiProperty({
    example: 0,
    description: 'Kechikkan posilkalar (kunlar ro‘yxatidagi qoida bilan)',
  })
  lateCount: number;

  @ApiProperty({ example: 0, description: 'Kechikkanlar kutilgani, so‘m' })
  lateAmount: number;
}

export class AwaitingItemsQueryDto {
  @ApiProperty({
    example: '2027-01-15',
    description: 'Kutilgan o‘tkazma kuni (Toshkent)',
  })
  @Matches(DAY)
  day: string;

  @ApiPropertyOptional({
    example: 'L-1110',
    description: 'Buyurtma ID si, raqami yoki trek (aniq)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  search?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ example: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/** FE-19 §4: kechikkan posilkalar jami (hamma kunlar). */
export class LateSummaryDto {
  @ApiProperty({ example: 2 }) count: number;
  @ApiProperty({
    example: 299000,
    description: 'Qoldiq (kutilgan − o‘tkazilgan), so‘m',
  })
  amount: number;
}

export class ResolveRemittanceDto {
  @ApiProperty({
    example: 'Elchi 1 kg ortiqcha hisoblagan — Elchi bilan kelishildi',
    description: 'Izoh majburiy (FE-19 TC2)',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  comment: string;
}

/** FE-19 §6: kun eksporti formati. */
export enum RemittanceExportFormat {
  CSV = 'csv',
  PDF = 'pdf',
}

/** FE-19 §6: faylga kiradigan qismlar; fayldagi tartib doim shu (posilkalar, kun jami, farqlar). */
export enum RemittanceExportPart {
  ITEMS = 'items',
  TOTALS = 'totals',
  DIFFS = 'diffs',
}

/** `parts=items,totals,diffs` yoki takroriy parametr → ro‘yxat (takrori olib tashlanadi); bo‘sh — xato. */
const toPartList = ({ value }: { value: unknown }): unknown => {
  if (value === undefined || value === null) return undefined;
  const list = (Array.isArray(value) ? value : [value])
    .flatMap((item) => String(item).split(','))
    .map((item) => item.trim())
    .filter(Boolean);
  return [...new Set(list)];
};

export class RemittanceExportQueryDto {
  @ApiProperty({ enum: RemittanceExportFormat, example: 'csv' })
  @IsEnum(RemittanceExportFormat, { message: 'format: csv yoki pdf' })
  format: RemittanceExportFormat;

  @ApiProperty({
    type: String,
    example: 'items,totals,diffs',
    description:
      'Vergul bilan: items (posilkalar), totals (kun jami), diffs (farqlar va izohlar) — kamida bittasi; fayldagi tartib doim shu',
  })
  @Transform(toPartList)
  @IsArray({ message: 'parts: items, totals yoki diffs (kamida bittasi)' })
  @ArrayMinSize(1, {
    message: 'parts: items, totals yoki diffs (kamida bittasi)',
  })
  @ArrayMaxSize(3, {
    message: 'parts: items, totals yoki diffs (kamida bittasi)',
  })
  @IsIn(Object.values(RemittanceExportPart), {
    each: true,
    message: 'parts: items, totals yoki diffs (kamida bittasi)',
  })
  parts: RemittanceExportPart[];
}

/** FE-19 §6: eksport RPC javobi (gateway faylni `labelPdf` bilan beradi); `rows` — kun posilkalari soni (audit). */
export interface RemittanceExportFile {
  fileName: string;
  contentType: string;
  base64: string;
  rows: number;
}
