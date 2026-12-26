import { BadRequestException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { IsLeadBigintId, isLeadBigintId } from './lead.dto';
import { IsSalesDay, isSalesDay } from './wholesaler-sales.dto';

/**
 * BE-133 (FE-24 «Pul harakatlari», OPT-3, MOL): optovik hisobidagi pul harakatlari jurnali —
 * `GET /wholesaler/money/movements`. Shakl — frontend taklifi (Marketplace-FrontEnd `docs/api-taklif/fe-24-optovik-tolovlar.md`
 * §1): kun × mahsulot × holat bo‘yicha jamlangan qatorlar, har qator buyurtmalarga bog‘langan. Manba — moliya hisobi
 * (optovik bazaviy qatorlari `WHOLESALER_BASE`, BE-22/BE-33), panel puli (`dashboard.money`) bilan bir hisob. Saqlash
 * haqi (BE-118) va erta to‘lov (BE-120) kirmaydi — `/wholesaler/services` va `/wholesaler/early-payments`.
 */
export const WHOLESALER_MONEY_RPC = {
  /** finance: optovik hisobi harakatlari (sahifa, jami va tablar soni). */
  MOVEMENTS: 'finance.wholesaler.money-movements',
} as const;

/**
 * Harakat holati:
 * - `HELD` — ushlab turilgan: Elchi puli hali kelmagan sotuv;
 * - `PAYABLE` — to‘lanadigan: Elchi puli kelgan, akt bo‘yicha hali to‘lanmagan (bank fayliga kirgan bo‘lsa ham);
 * - `PAID` — akt bo‘yicha to‘langan («To‘landi») yoki o‘tkazmasiz yopilgan akt (NETTED: qarz, saqlash haqi yoki erta
 *   to‘lov hammasini yopgan) [taklif];
 * - `REVERSED` — teskari yozuv (mijoz qaytargan): manfiy summa, asl sotuv o‘z holatida qoladi.
 */
export enum WholesalerMoneyState {
  HELD = 'HELD',
  PAYABLE = 'PAYABLE',
  REVERSED = 'REVERSED',
  PAID = 'PAID',
}

/** Qatordagi buyurtmalar ro‘yxati boshi (oynada 2 tasi, qolgani «yana N ta»). */
export const WHOLESALER_MONEY_ORDER_PREVIEW = 5;
export const WHOLESALER_MONEY_DEFAULT_LIMIT = 10;
export const WHOLESALER_MONEY_MAX_LIMIT = 100;
/** Qidiruv — buyurtma raqami (`L-1071`, `1071` yoki uning qismi). */
export const WHOLESALER_MONEY_SEARCH_MAX = 32;

export class WholesalerMoneyMovementsQueryDto {
  @ApiPropertyOptional({
    enum: WholesalerMoneyState,
    description: 'Bo‘lmasa — hammasi',
  })
  @IsOptional()
  @IsEnum(WholesalerMoneyState)
  state?: WholesalerMoneyState;

  @ApiPropertyOptional({
    example: 'L-1071',
    description: 'Buyurtma raqami yoki uning qismi',
  })
  @IsOptional()
  @MaxLength(WHOLESALER_MONEY_SEARCH_MAX)
  search?: string;

  @ApiPropertyOptional({
    example: '2027-01-01',
    description:
      'Kun (Toshkent, kiradi): sotuv — yetkazilgan kun, teskari yozuv — qaytarilgan kun',
  })
  @IsOptional()
  @IsSalesDay('from')
  from?: string;

  @ApiPropertyOptional({ example: '2027-01-14' })
  @IsOptional()
  @IsSalesDay('to')
  to?: string;

  @ApiPropertyOptional({ example: '501' })
  @IsOptional()
  @IsLeadBigintId('productId')
  productId?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({
    default: WHOLESALER_MONEY_DEFAULT_LIMIT,
    minimum: 1,
    maximum: WHOLESALER_MONEY_MAX_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(WHOLESALER_MONEY_MAX_LIMIT)
  limit?: number;
}

export class WholesalerMoneyOrderDto {
  @ApiProperty({ example: '1071' }) orderId: string;
  @ApiProperty({ example: 'L-1071' }) orderNumber: string;
  @ApiProperty({
    example: '2027-01-12T06:30:00.000Z',
    description: 'Yetkazilgan vaqt',
  })
  deliveredAt: string;
  @ApiProperty({
    example: 140000,
    description: 'Shu buyurtmaning qatordagi summasi (ishorali)',
  })
  amount: number;
}

export class WholesalerMoneyReversalDto {
  @ApiProperty({ example: 'L-0912' }) orderNumber: string;
  @ApiProperty({ example: '2027-01-10T09:30:00.000Z' }) deliveredAt: string;
  @ApiProperty({
    enum: WholesalerMoneyState,
    description: 'Asl sotuv qaysi holatda (HELD, PAYABLE yoki PAID)',
  })
  stateBefore: WholesalerMoneyState;
  @ApiProperty({ type: String, nullable: true, example: null })
  elchiPaidAt: string | null;
  @ApiProperty({ example: '2027-01-14T06:42:00.000Z' }) reversedAt: string;
  @ApiProperty({
    description:
      'Asl summa aktga kirgan (bank fayli yoki to‘langan) — keyingi aktda qarz sifatida ushlanadi',
  })
  inSettlement: boolean;
}

export class WholesalerMoneyMovementDto {
  @ApiProperty({ example: '2027-01-12:501:PAYABLE:140000' }) id: string;
  @ApiProperty({ example: '2027-01-12' }) day: string;
  @ApiProperty({ example: '501' }) productId: string;
  @ApiProperty({ example: 'Simsiz quloqchinlar' }) productName: string;
  @ApiProperty({ enum: WholesalerMoneyState }) state: WholesalerMoneyState;
  @ApiProperty({ example: 9, description: 'Dona (teskari yozuvda manfiy)' })
  quantity: number;
  @ApiProperty({ example: 140000, description: 'Bir dona bazaviy narxi' })
  unitPrice: number;
  @ApiProperty({ example: 1260000, description: 'Ishorali summa' })
  amount: number;
  @ApiProperty({ example: 9, description: 'Yozuvlar (buyurtmalar) soni' })
  entries: number;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '2027-01-13T11:05:00.000Z',
    description: 'Elchi puli kelgan vaqt (qatordagi eng oxirgisi)',
  })
  elchiPaidAt: string | null;
  @ApiProperty({
    type: String,
    enum: ['MATCHED', 'MISMATCH'],
    nullable: true,
    description:
      'Elchi sverkasi (FE-19): hammasi mos yoki farqi izoh bilan yopilgan — MATCHED; ochiq farq — MISMATCH; hali yo‘q — null',
  })
  reconciliation: 'MATCHED' | 'MISMATCH' | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description: 'Yozuv kirgan akt (`AS-…`)',
  })
  settlementNumber: string | null;
  @ApiProperty({
    type: [WholesalerMoneyOrderDto],
    description: `Birinchi ${WHOLESALER_MONEY_ORDER_PREVIEW} ta buyurtma (yangisi tepada)`,
  })
  orders: WholesalerMoneyOrderDto[];
  @ApiProperty({ type: WholesalerMoneyReversalDto, nullable: true })
  reversal: WholesalerMoneyReversalDto | null;
}

export class WholesalerMoneyCountsDto {
  @ApiProperty({ example: 189 }) ALL: number;
  @ApiProperty({ example: 19 }) HELD: number;
  @ApiProperty({ example: 169 }) PAYABLE: number;
  @ApiProperty({ example: 1 }) REVERSED: number;
  @ApiProperty({ example: 0 }) PAID: number;
}

export class WholesalerMoneyMovementPageDto {
  @ApiProperty({ type: [WholesalerMoneyMovementDto] })
  items: WholesalerMoneyMovementDto[];
  @ApiProperty({ example: 33, description: 'Qatorlar soni (filtrda)' })
  total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 10 }) limit: number;
  @ApiProperty({ example: 4 }) totalPages: number;
  @ApiProperty({
    example: 189,
    description: 'Filtrdagi yozuvlar soni (sahifa emas)',
  })
  entries: number;
  @ApiProperty({
    example: 22500000,
    description: 'Filtrdagi ishorali summa (sahifa emas)',
  })
  amount: number;
  @ApiProperty({
    type: WholesalerMoneyCountsDto,
    description: 'Tablar soni (yozuvlar) — holatdan boshqa filtrlar bilan',
  })
  counts: WholesalerMoneyCountsDto;
}

/** Ichki: gateway → finance. Optovik — foydalanuvchining optovigi, so‘rovdan olinmaydi. */
export interface WholesalerMoneyMovementsInput {
  wholesalerId: string;
  state: WholesalerMoneyState | null;
  /** Buyurtma raqami qismi (`L-` va boshidagi nollarsiz) yoki null. */
  search: string | null;
  from: string | null;
  to: string | null;
  productId: string | null;
  page: number;
  limit: number;
}

/** Finance javobi: mahsulot nomi gatewayda (katalogdan) qo‘shiladi. */
export type WholesalerMoneyMovementRow = Omit<
  WholesalerMoneyMovementDto,
  'productName'
>;
export type WholesalerMoneyMovementsResult = Omit<
  WholesalerMoneyMovementPageDto,
  'items'
> & { items: WholesalerMoneyMovementRow[] };

function fieldError(field: string, error: string): never {
  throw new BadRequestException({
    message: error,
    details: [{ field, error }],
  });
}

/**
 * Qidiruvdagi buyurtma raqami: `L-0912` → `912` (buyurtma ID si qismi bo‘yicha). Bo‘sh — null (filtr yo‘q); raqam
 * bo‘lmagan matn ham qoladi — hech bir buyurtmaga mos kelmaydi (bo‘sh ro‘yxat, 400 emas).
 */
export function wholesalerMoneySearch(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value
    .trim()
    .toUpperCase()
    .replace(/^L-?/, '')
    .slice(0, WHOLESALER_MONEY_SEARCH_MAX);
  if (!text) return null;
  return text.replace(/^0+(?=\d)/, '');
}

/** Ichki RPC kirishi (gateway DTO dan keyin ham, RPC to‘g‘ridan-to‘g‘ri chaqirilsa ham) — aks holda 400. */
export function wholesalerMoneyInput(
  input: unknown,
): WholesalerMoneyMovementsInput {
  const data = (input ?? {}) as Partial<Record<string, unknown>>;
  if (!isLeadBigintId(data.wholesalerId))
    fieldError('wholesalerId', 'Optovik ID si noto‘g‘ri');
  const opt = (v: unknown) =>
    v === undefined || v === null || v === '' ? null : v;
  const state = opt(data.state);
  if (
    state !== null &&
    !Object.values(WholesalerMoneyState).includes(state as WholesalerMoneyState)
  )
    fieldError('state', 'state noto‘g‘ri');
  const from = opt(data.from);
  const to = opt(data.to);
  if (from !== null && !isSalesDay(from))
    fieldError('from', 'from YYYY-MM-DD sana bo‘lishi kerak');
  if (to !== null && !isSalesDay(to))
    fieldError('to', 'to YYYY-MM-DD sana bo‘lishi kerak');
  if (from !== null && to !== null && (from as string) > (to as string))
    fieldError('from', 'from to dan keyin bo‘lmasin');
  const productId = opt(data.productId);
  if (productId !== null && !isLeadBigintId(productId))
    fieldError('productId', 'productId musbat son bo‘lishi kerak');
  const page = Math.max(1, Math.trunc(Number(data.page)) || 1);
  const limit = Math.min(
    WHOLESALER_MONEY_MAX_LIMIT,
    Math.max(
      1,
      Math.trunc(Number(data.limit)) || WHOLESALER_MONEY_DEFAULT_LIMIT,
    ),
  );
  if (!Number.isSafeInteger((page - 1) * limit))
    fieldError('page', 'page juda katta');
  return {
    wholesalerId: data.wholesalerId,
    state: state as WholesalerMoneyState | null,
    search: wholesalerMoneySearch(data.search),
    from: from as string | null,
    to: to as string | null,
    productId: productId as string | null,
    page,
    limit,
  };
}
