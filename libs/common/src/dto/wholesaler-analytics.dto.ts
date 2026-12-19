import { BadRequestException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
import { isLeadBigintId, IsLeadBigintId } from './lead.dto';
import { LeadRejectReason } from './lead-operator.dto';
import {
  IsSalesDay,
  WholesalerProductOrdersResult,
  wholesalerSaleRate,
  WholesalerSalesInProgressDto,
  wholesalerSalesPeriod,
} from './wholesaler-sales.dto';

/**
 * BE-99 (TZ 6.9 OPT-5): optovik sotuv tahlili — `GET /wholesaler/analytics?from&to&productId`. Viloyat kesimi, rad
 * sabablari va haftalik dinamika. Buyurtmalar — mahsulot kartasi «Sotuv» (`GET /wholesaler/products/{id}/sales`,
 * BE-25) kogortasi bilan bitta SQL (checkout), sotilish foizi — `wholesalerSaleRate`. Operator rad sabablari — lid
 * servisidan. Mijoz ma’lumoti (ism, telefon, manzil) javobda yo‘q: faqat viloyat.
 */
export const WHOLESALER_ANALYTICS_RPC = {
  /** checkout: `:id/sales` kogortasi viloyat × Toshkent haftasi kesimida (mahsulotlar ro‘yxati bilan). */
  ORDERS: 'checkout.wholesaler.analytics-orders',
  /** lead: davrda kelgan, operator rad etgan lidlar — sabab bo‘yicha. */
  REJECT_REASONS: 'lead.wholesaler.reject-reasons',
} as const;

/**
 * Ichki RPC dagi mahsulotlar chegarasi [taklif]: optovikning hamma mahsuloti bitta so‘rovda (pilotda o‘nlab). Undan
 * ko‘pi — 400 (`productIds`).
 */
export const WHOLESALER_ANALYTICS_MAX_PRODUCTS = 5000;

/** Elchi rad (mijoz posilkani olmadi) — rad sabablari ro‘yxatidagi kalit. */
export const WHOLESALER_ELCHI_REFUSED = 'ELCHI_REFUSED' as const;
export type WholesalerRejectReasonKey =
  LeadRejectReason | typeof WHOLESALER_ELCHI_REFUSED;

/** Rad kimdan: operator qo‘ng‘irog‘ida mijoz rad etdi yoki Elchi kuryeridan olmadi. */
export enum WholesalerRejectSource {
  OPERATOR = 'OPERATOR',
  ELCHI = 'ELCHI',
}

/** Rad sabablari tartibi — doim shu beshta qator (operator sabablari `LeadRejectReason` tartibida, keyin Elchi). */
export const WHOLESALER_REJECT_REASON_KEYS: WholesalerRejectReasonKey[] = [
  ...Object.values(LeadRejectReason),
  WHOLESALER_ELCHI_REFUSED,
];

function fieldError(field: string, error: string): never {
  throw new BadRequestException({
    message: error,
    details: [{ field, error }],
  });
}

/** Mahsulot ID lari: bo‘sh emas, har biri musbat BIGINT, takrorsiz (tartib saqlanadi). */
function productIdsInput(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > WHOLESALER_ANALYTICS_MAX_PRODUCTS ||
    !value.every((id) => isLeadBigintId(id))
  )
    fieldError(
      'productIds',
      `productIds — 1…${WHOLESALER_ANALYTICS_MAX_PRODUCTS} ta mahsulot ID si`,
    );
  return [...new Set(value as string[])];
}

/** Ichki: gateway → checkout. Optovik va mahsulotlar — gateway catalog da egalikni tekshirgandan keyin. */
export interface WholesalerAnalyticsOrdersInput {
  wholesalerId: string;
  productIds: string[];
  from: string;
  to: string;
}

/** Ichki RPC kirishi (checkout): aks holda 400 `details[field]`. */
export function wholesalerAnalyticsOrdersInput(
  input: unknown,
): WholesalerAnalyticsOrdersInput {
  const data = (input ?? {}) as Partial<Record<string, unknown>>;
  if (!isLeadBigintId(data.wholesalerId))
    fieldError('wholesalerId', 'Optovik ID si noto‘g‘ri');
  return {
    wholesalerId: data.wholesalerId,
    productIds: productIdsInput(data.productIds),
    ...wholesalerSalesPeriod(data.from, data.to),
  };
}

/** Ichki: gateway → lead. Mahsulotlar — optovikniki (gateway tekshirgan); lid servisi egani bilmaydi. */
export interface WholesalerRejectReasonsInput {
  productIds: string[];
  from: string;
  to: string;
}

export function wholesalerRejectReasonsInput(
  input: unknown,
): WholesalerRejectReasonsInput {
  const data = (input ?? {}) as Partial<Record<string, unknown>>;
  return {
    productIds: productIdsInput(data.productIds),
    ...wholesalerSalesPeriod(data.from, data.to),
  };
}

/**
 * checkout → gateway: bitta katak — viloyat × hafta. Sonlar `WholesalerProductOrdersResult` guruhlari (bitta SQL);
 * hamma kataklar yig‘indisi — shu davr va mahsulot uchun `:id/sales` dagi son.
 */
export interface WholesalerAnalyticsCell {
  /** Viloyat SOATO kodi (lid buyurtmasida majburiy). */
  regionSoato: string | null;
  /** Toshkent haftasining dushanbasi, YYYY-MM-DD (buyurtma yaratilgan vaqt bo‘yicha). */
  week: string;
  orders: number;
  delivered: number;
  refused: number;
  warehouse: number;
  transit: number;
  cancelled: number;
}

export interface WholesalerAnalyticsOrdersResult {
  cells: WholesalerAnalyticsCell[];
}

/** lead → gateway: har operator sababi doim bor (0 bilan ham), `LeadRejectReason` tartibida. */
export interface WholesalerRejectReasonsResult {
  reasons: Array<{ reason: LeadRejectReason; count: number }>;
}

export class WholesalerAnalyticsQueryDto {
  @ApiProperty({
    example: '2027-01-04',
    description: 'Davr boshi — Toshkent kuni (kiradi)',
  })
  @IsSalesDay('from')
  from: string;

  @ApiProperty({
    example: '2027-01-31',
    description:
      'Davr oxiri — Toshkent kuni (kiradi); `from ≤ to`, ko‘pi bilan 366 kun',
  })
  @IsSalesDay('to')
  to: string;

  @ApiPropertyOptional({
    example: '42',
    description:
      'Bitta o‘z mahsuloti (mahsulot kartasi «Sotuv» bilan bir xil son); berilmasa — hamma o‘z mahsulotlari (o‘chirilganidan tashqari)',
  })
  @IsOptional()
  @IsLeadBigintId('productId')
  productId?: string;
}

export class WholesalerAnalyticsTotalDto {
  @ApiProperty({
    example: 42,
    description:
      'Davrda tasdiqlangan lid buyurtmalari (shu optovik mahsuloti qatori bor; bir buyurtma bir marta) = delivered + refused + inProgress + cancelled',
  })
  orders: number;

  @ApiProperty({
    example: 31,
    description:
      'Mijoz pulini to‘lagan (keyin qaytargani ham) — `:id/sales` `delivered`',
  })
  delivered: number;

  @ApiProperty({
    example: 6,
    description: 'Mijoz olmadi (Elchi rad) — `:id/sales` `refused`',
  })
  refused: number;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 84,
    description:
      'Sotilish foizi: delivered × 100 ÷ (delivered + refused), yaxlitlangan; maxraj 0 — null (`:id/sales` `saleRate`)',
  })
  saleRate: number | null;

  @ApiProperty({ type: WholesalerSalesInProgressDto })
  inProgress: WholesalerSalesInProgressDto;

  @ApiProperty({
    example: 1,
    description: 'Elchi’ga topshirilgunga qadar bekor qilingan',
  })
  cancelled: number;
}

export class WholesalerAnalyticsRegionDto {
  @ApiProperty({
    example: '1726',
    nullable: true,
    type: String,
    description: 'Viloyat SOATO kodi',
  })
  regionSoato: string | null;

  @ApiProperty({
    example: 'Toshkent shahri',
    nullable: true,
    type: String,
    description:
      'Viloyat nomi (Elchi hududlar keshidan); olinmasa — null, sonlar baribir bor',
  })
  regionName: string | null;

  @ApiProperty({
    example: 12,
    description: 'Shu viloyatdagi davr buyurtmalari (hamma holat)',
  })
  orders: number;

  @ApiProperty({ example: 8, description: 'Yetkazildi' })
  delivered: number;

  @ApiProperty({ example: 2, description: 'Mijoz olmadi (Elchi rad)' })
  refused: number;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 80,
    description:
      'delivered × 100 ÷ (delivered + refused); maxraj 0 — null (hali yakunlanmagan)',
  })
  saleRate: number | null;
}

export class WholesalerAnalyticsRejectReasonDto {
  @ApiProperty({
    enum: WHOLESALER_REJECT_REASON_KEYS,
    example: LeadRejectReason.TOO_EXPENSIVE,
    description:
      'Operator rad sababi (`LeadRejectReason`: qimmat, kerak emas, boshqa joydan oldi, boshqa sabab) yoki `ELCHI_REFUSED` — mijoz posilkani olmadi',
  })
  reason: WholesalerRejectReasonKey;

  @ApiProperty({
    enum: WholesalerRejectSource,
    example: WholesalerRejectSource.OPERATOR,
  })
  source: WholesalerRejectSource;

  @ApiProperty({ example: 6 })
  count: number;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 30,
    description:
      'Ulush, % (butun): hamma qatorlar yig‘indisi aniq 100 (eng katta qoldiq usuli); rad umuman yo‘q — null',
  })
  share: number | null;
}

export class WholesalerAnalyticsRejectsDto {
  @ApiProperty({ example: 20, description: 'operator + elchi' })
  total: number;

  @ApiProperty({
    example: 14,
    description:
      'Davrda kelgan, operator «Rad etildi» deb yopgan lidlar (dublikatga qo‘shilgan va o‘chirilgan lid kirmaydi)',
  })
  operator: number;

  @ApiProperty({
    example: 6,
    description: 'Mijoz posilkani olmadi — `total.refused` bilan bir son',
  })
  elchi: number;

  @ApiProperty({
    type: [WholesalerAnalyticsRejectReasonDto],
    description:
      'Doim 5 qator: TOO_EXPENSIVE, NOT_NEEDED, BOUGHT_ELSEWHERE, OTHER, ELCHI_REFUSED',
  })
  items: WholesalerAnalyticsRejectReasonDto[];
}

export class WholesalerAnalyticsWeekDto {
  @ApiProperty({
    example: '2027-01-04',
    description: 'Toshkent haftasining dushanbasi (hafta kaliti)',
  })
  week: string;

  @ApiProperty({
    example: '2027-01-04',
    description: 'Haftaning davr ichidagi birinchi kuni',
  })
  from: string;

  @ApiProperty({
    example: '2027-01-10',
    description: 'Haftaning davr ichidagi oxirgi kuni (kiradi)',
  })
  to: string;

  @ApiProperty({ example: 10 }) orders: number;
  @ApiProperty({ example: 7 }) delivered: number;
  @ApiProperty({ example: 2 }) refused: number;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 78,
    description: 'Shu hafta buyurtmalarining sotilish foizi; maxraj 0 — null',
  })
  saleRate: number | null;
}

/** `GET /wholesaler/analytics` javobi (OPT-5). */
export class WholesalerAnalyticsDto {
  @ApiProperty({ example: '2027-01-04' }) from: string;
  @ApiProperty({ example: '2027-01-31' }) to: string;

  @ApiProperty({
    example: '42',
    nullable: true,
    type: String,
    description: 'So‘ralgan mahsulot; null — hamma o‘z mahsulotlari',
  })
  productId: string | null;

  @ApiProperty({
    example: '2027-02-01T04:10:00.000Z',
    description: 'Sonlar shu vaqtdagi holat (haftalik kesh yozilgan vaqt)',
  })
  generatedAt: string;

  @ApiProperty({
    example: '2027-02-07T19:00:00.000Z',
    description:
      'Keyingi yangilanish — keyingi dushanba 00:00 (Toshkent); shungacha shu so‘rovga shu javob',
  })
  refreshAt: string;

  @ApiProperty({ type: WholesalerAnalyticsTotalDto })
  total: WholesalerAnalyticsTotalDto;

  @ApiProperty({
    type: [WholesalerAnalyticsRegionDto],
    description:
      'Buyurtmasi bor viloyatlar: ko‘p buyurtmali tepada (teng bo‘lsa — SOATO bo‘yicha); yig‘indisi `total`',
  })
  regions: WholesalerAnalyticsRegionDto[];

  @ApiProperty({ type: WholesalerAnalyticsRejectsDto })
  rejectReasons: WholesalerAnalyticsRejectsDto;

  @ApiProperty({
    type: [WholesalerAnalyticsWeekDto],
    description:
      'Davrga tushgan har Toshkent haftasi (dushanba–yakshanba, chetlari davr bilan kesilgan), bo‘sh hafta ham — eskisi tepada; yig‘indisi `total`',
  })
  weeks: WholesalerAnalyticsWeekDto[];
}

const count = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
};

const DAY_MS = 86_400_000;
const TASHKENT_OFFSET_MS = 5 * 3_600_000;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (value: string) => Date.parse(`${value}T00:00:00Z`);

/** Shu kunning haftasi dushanbasi (YYYY-MM-DD). */
export function wholesalerAnalyticsWeek(value: string): string {
  const ms = dayMs(value);
  const sinceMonday = (new Date(ms).getUTCDay() + 6) % 7;
  return day(ms - sinceMonday * DAY_MS);
}

/** Keyingi dushanba 00:00 Toshkent (UTC+5, yozgi vaqt yo‘q) — haftalik kesh chegarasi. */
export function nextTashkentWeek(now: Date): Date {
  const local = now.getTime() + TASHKENT_OFFSET_MS;
  const monday = dayMs(wholesalerAnalyticsWeek(day(local)));
  return new Date(monday + 7 * DAY_MS - TASHKENT_OFFSET_MS);
}

/**
 * Ulushlar, % — butun sonlar, yig‘indisi aniq 100 (eng katta qoldiq usuli; teng qoldiqda oldingi qator). Hammasi 0 —
 * null lar.
 */
export function wholesalerShares(counts: number[]): Array<number | null> {
  const total = counts.reduce((sum, n) => sum + n, 0);
  if (total === 0) return counts.map(() => null);
  const exact = counts.map((n) => (n * 100) / total);
  const shares = exact.map((x) => Math.floor(x));
  let rest = 100 - shares.reduce((sum, n) => sum + n, 0);
  const order = exact
    .map((x, i) => ({ i, left: x - shares[i] }))
    .sort((a, b) => b.left - a.left || a.i - b.i);
  for (const { i } of order) {
    if (rest <= 0) break;
    shares[i] += 1;
    rest -= 1;
  }
  return shares;
}

type Counts = Omit<WholesalerAnalyticsCell, 'regionSoato' | 'week'>;

const zero = (): Counts => ({
  orders: 0,
  delivered: 0,
  refused: 0,
  warehouse: 0,
  transit: 0,
  cancelled: 0,
});

function add(into: Counts, cell: Counts): Counts {
  into.orders += count(cell.orders);
  into.delivered += count(cell.delivered);
  into.refused += count(cell.refused);
  into.warehouse += count(cell.warehouse);
  into.transit += count(cell.transit);
  into.cancelled += count(cell.cancelled);
  return into;
}

/** Jami — `:id/sales` dagi checkout natijasi shaklida (bir xil guruhlar). */
export function wholesalerAnalyticsTotal(
  cells: WholesalerAnalyticsCell[],
): WholesalerProductOrdersResult {
  const sum = cells.reduce(add, zero());
  return {
    orders: sum.orders,
    delivered: sum.delivered,
    refused: sum.refused,
    inProgress: { warehouse: sum.warehouse, transit: sum.transit },
    cancelled: sum.cancelled,
  };
}

/**
 * Gateway javobi: checkout kataklari (viloyat × hafta) + operator rad sabablari. Jami, viloyat va hafta sonlari bitta
 * kataklar to‘plamidan — har biri yig‘indisi `total` ga teng. Sotilish foizi — `wholesalerSaleRate` (`:id/sales`).
 */
export function wholesalerAnalyticsView(input: {
  period: { from: string; to: string };
  productId: string | null;
  cells: WholesalerAnalyticsCell[];
  operatorRejects: WholesalerRejectReasonsResult['reasons'];
  regionName: (soato: string | null) => string | null;
  generatedAt: Date;
  refreshAt: Date;
}): WholesalerAnalyticsDto {
  const { period } = input;
  const cells = input.cells ?? [];
  const totals = wholesalerAnalyticsTotal(cells);

  const byRegion = new Map<string | null, Counts>();
  for (const cell of cells) {
    const key = cell.regionSoato == null ? null : String(cell.regionSoato);
    byRegion.set(key, add(byRegion.get(key) ?? zero(), cell));
  }
  const regions = [...byRegion.entries()]
    .sort(
      ([a, x], [b, y]) =>
        y.orders - x.orders ||
        (a === null ? 1 : b === null ? -1 : a.localeCompare(b)),
    )
    .map(([soato, c]) => ({
      regionSoato: soato,
      regionName: input.regionName(soato),
      orders: c.orders,
      delivered: c.delivered,
      refused: c.refused,
      saleRate: wholesalerSaleRate(c.delivered, c.refused),
    }));

  const byWeek = new Map<string, Counts>();
  for (const cell of cells) {
    const key = String(cell.week);
    byWeek.set(key, add(byWeek.get(key) ?? zero(), cell));
  }
  const weeks: WholesalerAnalyticsWeekDto[] = [];
  const last = dayMs(period.to);
  for (
    let monday = dayMs(wholesalerAnalyticsWeek(period.from));
    monday <= last;
    monday += 7 * DAY_MS
  ) {
    const week = day(monday);
    const c = byWeek.get(week) ?? zero();
    weeks.push({
      week,
      from: week < period.from ? period.from : week,
      to: day(Math.min(monday + 6 * DAY_MS, last)),
      orders: c.orders,
      delivered: c.delivered,
      refused: c.refused,
      saleRate: wholesalerSaleRate(c.delivered, c.refused),
    });
  }

  const operator = new Map<string, number>();
  for (const row of input.operatorRejects ?? [])
    operator.set(
      String(row.reason),
      (operator.get(String(row.reason)) ?? 0) + count(row.count),
    );
  const counts = WHOLESALER_REJECT_REASON_KEYS.map((reason) =>
    reason === WHOLESALER_ELCHI_REFUSED
      ? totals.refused
      : (operator.get(reason) ?? 0),
  );
  const shares = wholesalerShares(counts);
  const operatorTotal = counts.reduce((sum, n) => sum + n, 0) - totals.refused;

  return {
    from: period.from,
    to: period.to,
    productId: input.productId,
    generatedAt: input.generatedAt.toISOString(),
    refreshAt: input.refreshAt.toISOString(),
    total: {
      orders: totals.orders,
      delivered: totals.delivered,
      refused: totals.refused,
      saleRate: wholesalerSaleRate(totals.delivered, totals.refused),
      inProgress: totals.inProgress,
      cancelled: totals.cancelled,
    },
    regions,
    rejectReasons: {
      total: operatorTotal + totals.refused,
      operator: operatorTotal,
      elchi: totals.refused,
      items: WHOLESALER_REJECT_REASON_KEYS.map((reason, i) => ({
        reason,
        source:
          reason === WHOLESALER_ELCHI_REFUSED
            ? WholesalerRejectSource.ELCHI
            : WholesalerRejectSource.OPERATOR,
        count: counts[i],
        share: shares[i],
      })),
    },
    weeks,
  };
}
