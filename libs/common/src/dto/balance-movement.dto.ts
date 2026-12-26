import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, Matches, Min } from 'class-validator';
import { STREAM_CODE_PATTERN } from './admin-stream.dto';
import { WithdrawalOwnerType } from './withdrawal.dto';

/**
 * BE-25 / FE-07 §2 (docs/api-taklif/fe-07-sotuvchi-balans.md): sotuvchi «Balans harakatlari» — ledgerdagi sotuvchi
 * (AFFILIATE) hisobining yozuvlari jurnal bo‘yicha: yetkazilgan buyurtma haqi (asosiy + ustama ulushi), qaytarishdagi
 * teskari yozuv va to‘langan pul yechish so‘rovi. Bitta harakat — bitta jurnal; summa ishorali.
 *
 * Holat ledgerdan: `HOLD`/`AVAILABLE`/`REVERSED` — yozuv holati; `REVIEW` — haq firibgarlik tekshiruvida (BE-35
 * `fee_hold` HELD, yozuv HOLD); `CANCELLED` — tekshiruv natijasida bekor qilingan (CANCELLED); `PAID` — pul yechish.
 * Shuning uchun `mavjud = Σ(AVAILABLE) + Σ(PAID)`, `ushlab turilgan = Σ(HOLD + REVIEW + CANCELLED)`, teskari
 * yozilgan haq va uning teskari yozuvi (ikkalasi `REVERSED`) yig‘indisi 0 [taklif].
 */
export const FINANCE_BALANCE_MOVEMENT_RPC = {
  /** FinanceBalanceMovementsQuery → FinanceBalanceMovementsResult */
  LIST: 'finance.affiliate.movements',
  /** { affiliateId, id } → BalanceFile (faqat o‘z `PAID` so‘rovi, boshqasi 404) */
  RECEIPT: 'finance.withdrawal.receipt',
  /** BE-124: { id } → AdminWithdrawalReceiptFile (moliya: istalgan sotuvchining `PAID` so‘rovi, boshqasi 404) */
  ADMIN_RECEIPT: 'finance.withdrawal.receipt.admin',
} as const;

/** lead-service: sotuvchi o‘z sahifasi kodi bo‘yicha ID (o‘chirilgani ham); boshqaniki yoki yo‘q — `{ id: null }`. */
export const LEAD_STREAM_ID_BY_CODE_RPC = 'lead.stream.id-by-code';

export enum BalanceMovementKind {
  /** Yetkazilgan buyurtma haqi (asosiy haq + ustamaning sotuvchi ulushi). */
  FEE = 'FEE',
  /** Qaytarilgan buyurtma haqining teskari yozuvi (manfiy). */
  REVERSAL = 'REVERSAL',
  /** To‘langan pul yechish so‘rovi (manfiy). */
  WITHDRAWAL = 'WITHDRAWAL',
  /** Firibgarlik tekshiruvi natijasida bekor qilingan haq (BE-35 CANCELLED) — sotuvchiga o‘tmaydi. */
  FEE_CANCELLED = 'FEE_CANCELLED',
}

export enum BalanceMovementState {
  HOLD = 'HOLD',
  AVAILABLE = 'AVAILABLE',
  REVERSED = 'REVERSED',
  REVIEW = 'REVIEW',
  CANCELLED = 'CANCELLED',
  PAID = 'PAID',
}

/** `state` filtri (FE-07 §2): `PAID` filtrda yo‘q — pul yechishlar o‘z tabida (`GET /affiliate/withdrawals`). */
export enum BalanceMovementStateFilter {
  HOLD = 'HOLD',
  AVAILABLE = 'AVAILABLE',
  REVERSED = 'REVERSED',
  REVIEW = 'REVIEW',
  CANCELLED = 'CANCELLED',
}

export const BALANCE_MOVEMENTS_DEFAULT_LIMIT = 10;
export const BALANCE_MOVEMENTS_MAX_LIMIT = 100;

/** Toshkent kuni `YYYY-MM-DD`. */
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class BalanceMovementQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({
    default: BALANCE_MOVEMENTS_DEFAULT_LIMIT,
    minimum: 1,
    description: `Sahifa hajmi; ${BALANCE_MOVEMENTS_MAX_LIMIT} dan kattasi ${BALANCE_MOVEMENTS_MAX_LIMIT} ga tushiriladi (javobdagi \`limit\`)`,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @ApiPropertyOptional({
    enum: BalanceMovementStateFilter,
    description: 'Holat; boshqa qiymat — 400 VALIDATION_ERROR',
  })
  @IsOptional()
  @IsEnum(BalanceMovementStateFilter, {
    message: `state: ${Object.values(BalanceMovementStateFilter).join(', ')} dan biri`,
  })
  state?: BalanceMovementStateFilter;

  @ApiPropertyOptional({
    example: 'k7m2qa',
    description:
      'Sahifa kodi (o‘z sahifasi); boshqa sotuvchiniki yoki yo‘q kod — bo‘sh ro‘yxat. Pul yechish yozuvlari sahifaga bog‘lanmagan — filtrda chiqmaydi',
  })
  @IsOptional()
  @Matches(STREAM_CODE_PATTERN, {
    message: 'streamCode: 6 belgili sahifa kodi',
  })
  streamCode?: string;

  @ApiPropertyOptional({
    example: '2027-01-01',
    description: 'Toshkent kuni (kiradi), `at` bo‘yicha',
  })
  @IsOptional()
  @Matches(DAY_PATTERN, { message: 'from: YYYY-MM-DD sana kerak' })
  from?: string;

  @ApiPropertyOptional({
    example: '2027-01-14',
    description: 'Toshkent kuni (kiradi), `at` bo‘yicha',
  })
  @IsOptional()
  @Matches(DAY_PATTERN, { message: 'to: YYYY-MM-DD sana kerak' })
  to?: string;
}

export class BalanceMovementDto {
  @ApiProperty({
    example: '9134',
    description: 'Harakat ID si (ledger jurnali ID si)',
  })
  id: string;

  @ApiProperty({ enum: BalanceMovementKind, example: BalanceMovementKind.FEE })
  kind: BalanceMovementKind;

  @ApiProperty({
    enum: BalanceMovementState,
    example: BalanceMovementState.HOLD,
  })
  state: BalanceMovementState;

  @ApiProperty({
    example: 86250,
    description: 'Ishorali, so‘m: haq +, teskari yozuv va pul yechish −',
  })
  amount: number;

  @ApiProperty({
    example: '2027-01-14T08:42:00.000Z',
    description:
      'Yetkazilgan (haq), qaytarilgan (teskari yozuv) yoki to‘langan (pul yechish) vaqt',
  })
  at: Date;

  @ApiProperty({
    example: 'L-1183',
    nullable: true,
    type: String,
    description:
      'Lid raqami (`L-<lid ID>`, «Lidlar» sahifasidagi raqam); pul yechishda null',
  })
  leadId: string | null;

  @ApiProperty({ example: 'k7m2qa', nullable: true, type: String })
  streamCode: string | null;

  @ApiProperty({
    example: 'Simsiz quloqchinlar',
    nullable: true,
    type: String,
    description: 'Buyurtmaning birinchi tovari (bir nechta bo‘lsa « +N»)',
  })
  productName: string | null;

  @ApiProperty({
    example: 65000,
    nullable: true,
    type: Number,
    description: 'Asosiy haq (haq yozuvida)',
  })
  baseFee: number | null;

  @ApiProperty({
    example: 21250,
    nullable: true,
    type: Number,
    description: 'Ustamaning sotuvchi ulushi; ustama yo‘q — 0 (haq yozuvida)',
  })
  markup: number | null;

  @ApiProperty({
    example: 287000,
    nullable: true,
    type: Number,
    description:
      'Buyurtma bo‘yicha sahifa narxi (soni × narx); ustama = pagePrice − approvedPrice',
  })
  pagePrice: number | null;

  @ApiProperty({
    example: 262000,
    nullable: true,
    type: Number,
    description: 'Buyurtma bo‘yicha tasdiqlangan narx (soni × narx)',
  })
  approvedPrice: number | null;

  @ApiProperty({
    example: null,
    nullable: true,
    type: Date,
    description:
      'Haq «Mavjud» ga o‘tgan vaqt (Elchi pulni o‘tkazgan yoki tekshiruv yopilgan); HOLD da null',
  })
  releasedAt: Date | null;

  @ApiProperty({
    example: null,
    nullable: true,
    type: Number,
    description: 'Teskari yozuvda — asl haq summasi',
  })
  originalAmount: number | null;

  @ApiProperty({
    example: null,
    nullable: true,
    type: Date,
    description: 'Teskari yozuvda — asl haq vaqti (yetkazilgan)',
  })
  originalAt: Date | null;

  @ApiProperty({ example: null, nullable: true, type: String })
  withdrawalId: string | null;

  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description: 'Pul yechishda karta niqobi; qo‘lda to‘langan — null',
  })
  cardMask: string | null;

  @ApiProperty({ example: null, nullable: true, type: Number })
  taxAmount: number | null;

  @ApiProperty({ example: null, nullable: true, type: Number })
  netAmount: number | null;

  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description: 'REVIEW va CANCELLED da — tekshiruv sababi',
  })
  reason: string | null;
}

export class BalanceMovementPageDto {
  @ApiProperty({ type: [BalanceMovementDto] }) items: BalanceMovementDto[];
  @ApiProperty({ example: 14 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 10 }) limit: number;
  @ApiProperty({ example: 2 }) totalPages: number;
}

/** Sahifa va hajm (gateway va finance bir xil hisoblaydi). */
export function balanceMovementPaging(query: {
  page?: number;
  limit?: number;
}): { page: number; limit: number } {
  const page = Math.max(1, Math.trunc(Number(query?.page)) || 1);
  const limit = Math.min(
    BALANCE_MOVEMENTS_MAX_LIMIT,
    Math.max(
      1,
      Math.trunc(Number(query?.limit)) || BALANCE_MOVEMENTS_DEFAULT_LIMIT,
    ),
  );
  return { page, limit };
}

/** gateway → finance: sahifa kodi gateway da sahifa ID siga aylantirilgan. */
export interface FinanceBalanceMovementsQuery {
  affiliateId: string;
  page?: number;
  limit?: number;
  state?: BalanceMovementStateFilter;
  streamId?: string | null;
  from?: string;
  to?: string;
}

/** finance qatori: sahifa kodi va (buyurtma faktida yo‘q bo‘lsa) mahsulot nomini gateway to‘ldiradi. */
export interface FinanceBalanceMovementRow extends Omit<
  BalanceMovementDto,
  'streamCode'
> {
  streamId: string | null;
  /** Birinchi tovar — `productName` yo‘q bo‘lsa katalogdan nom olinadi. */
  productId: string | null;
  /** Buyurtmadagi tovar qatorlari soni (nom « +N» uchun). */
  itemCount: number;
}

export interface FinanceBalanceMovementsResult {
  items: FinanceBalanceMovementRow[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/** PDF fayl RPC javobi (gateway `labelPdf` bilan beradi). */
export interface BalanceFile {
  fileName: string;
  contentType: string;
  base64: string;
}

/** BE-124: moliya kvitansiyasi — fayl va audit uchun so‘rov ma’lumoti (summalar — pul yechish yozuvidan). */
export interface AdminWithdrawalReceiptFile extends BalanceFile {
  withdrawalId: string;
  /** BE-81: `OPERATOR` — YaTT operator so‘rovi (`affiliateId` — uning ID si). */
  ownerType: WithdrawalOwnerType;
  affiliateId: string;
  amount: number;
  taxAmount: number;
  netAmount: number;
}
