import { BadRequestException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import { IsLeadBigintId, isLeadBigintId } from './lead.dto';
import { LeadOrderStatus } from './order-events.dto';
import {
  IsSalesDay,
  isSalesDay,
  WHOLESALER_SALES_STATUSES,
} from './wholesaler-sales.dto';
import { WholesalerReturnActStatus } from './wholesaler-return.dto';
import { defectActNumber } from './wholesaler-stock.dto';

/**
 * BE-61 (TZ 6.9 OPT-3): optovik kabineti — «Buyurtmalar» (tovar taqdiri, `GET /wholesaler/orders`) va «Qaytganlar»
 * (`GET /wholesaler/returns`). Qator — buyurtmadagi optovikning bitta mahsuloti (o‘z qatorlari yig‘indisi): upsell bilan
 * aralash buyurtmada boshqa optovik tovari, puli va izohi kirmaydi (BE-25 12-tur qoidasi — qator optovigi). Mijoz ismi,
 * telefoni, manzili va tumani javobda yo‘q; viloyat — mijoz shaxsiy ma’lumoti emas [taklif]. Optovik — JWT dan.
 */
export const WHOLESALER_ORDERS_RPC = {
  /** checkout: optovik qatorlari bor lid buyurtmalari — yorliq, davr, mahsulot, sahifa; yorliqlar soni va donasi. */
  ORDERS: 'checkout.wholesaler.orders',
  /** checkout: qaytish yo‘lidagi (mijoz olmagan, mijoz qaytargan) buyurtmalar — tur, davr, mahsulot, sahifa. */
  RETURNS: 'checkout.wholesaler.returns',
  /** inventory: saralash natijasi — (buyurtma, variant) juftlari bo‘yicha, optovikka topshirilgani (OT-akt) bilan. */
  INSPECTIONS: 'inventory.wholesaler.order-inspections',
  /** inventory: optovikning OT-aktlari (BE-57) — imzo kutayotgan va topshirilgan, yangisi tepada. */
  RETURN_ACTS: 'inventory.wholesaler.return-acts',
} as const;

/**
 * «Buyurtmalar» yorlig‘i — buyurtmaning hozirgi holati (T5) bo‘yicha, har holat aynan bitta yorliqda. Mahsulot kartasi
 * «Sotuv» guruhlari (`WHOLESALER_SALES_STATUSES`) bilan bitta qoida, bitta farq: yetkazilgandan keyin mijoz qaytargani
 * `DELIVERED` da emas, alohida `RETURNED` da — `DELIVERED` panel «sotilgan» bilan bir son (moliyada teskari yozilmagan
 * yetkazilgan qatorlar).
 */
export enum WholesalerOrderTab {
  /** Omborda: tasdiqlangan, yig‘ilmoqda, qadoqlangan. */
  WAREHOUSE = 'WAREHOUSE',
  /** Elchi’ga topshirilgan, yo‘lda. */
  TRANSIT = 'TRANSIT',
  /** Yetkazilgan: yetkazildi, Elchi pulni o‘tkazdi, hisob-kitob qilindi, qaytarish so‘ralgan (qaror kutilmoqda). */
  DELIVERED = 'DELIVERED',
  /** Mijoz olmadi: posilka Elchi’da, qaytmoqda yoki saralangan (holat jurnalida qabul qilingan `REFUSED`). */
  REFUSED = 'REFUSED',
  /** Yetkazilgandan keyin mijoz qaytardi (qaytarish tasdiqlangan — pul teskari yozilgan): qaytmoqda yoki saralangan. */
  RETURNED = 'RETURNED',
  /** Elchi’ga topshirilgunga qadar bekor qilingan. */
  CANCELLED = 'CANCELLED',
}

/** Yorliqning holatlari; `RETURN_PATH` (qaytish yo‘li) holat jurnali bo‘yicha `REFUSED` yoki `RETURNED` ga bo‘linadi. */
export const WHOLESALER_ORDER_TAB_STATUSES = {
  WAREHOUSE: WHOLESALER_SALES_STATUSES.WAREHOUSE,
  TRANSIT: WHOLESALER_SALES_STATUSES.TRANSIT,
  DELIVERED: WHOLESALER_SALES_STATUSES.DELIVERED,
  REFUSED: WHOLESALER_SALES_STATUSES.REFUSED,
  RETURN_PATH: WHOLESALER_SALES_STATUSES.RETURN_PATH,
  CANCELLED: WHOLESALER_SALES_STATUSES.CANCELLED,
} as const;

/** «Qaytganlar» turi: mijoz olmagan posilka yoki yetkazilgandan keyin mijoz qaytargani. */
export enum WholesalerReturnKind {
  REFUSED = 'REFUSED',
  CUSTOMER_RETURN = 'CUSTOMER_RETURN',
}

/**
 * «Qaytganlar» bosqichi — qoldiq sahifasi «qaytmoqda» (`WHOLESALER_RETURN_STAGES`) va mahsulot kartasi «Qaytganlar» bilan
 * bitta qoida: `AT_COURIER` — mijoz olmadi, posilka Elchi’da (`REFUSED`), `SORTING` — omborda saralanmoqda
 * (`RETURNING`), `SORTED` — saralandi (`RETURNED_GRADED`, natija `sorting` da).
 */
export enum WholesalerReturnStage {
  AT_COURIER = 'AT_COURIER',
  SORTING = 'SORTING',
  SORTED = 'SORTED',
}

export const WHOLESALER_RETURN_STAGE_STATUS: Record<
  WholesalerReturnStage,
  LeadOrderStatus
> = {
  [WholesalerReturnStage.AT_COURIER]: LeadOrderStatus.REFUSED,
  [WholesalerReturnStage.SORTING]: LeadOrderStatus.RETURNING,
  [WholesalerReturnStage.SORTED]: LeadOrderStatus.RETURNED_GRADED,
};

/** Sahifa: standart va eng ko‘p qator. */
export const WHOLESALER_ORDERS_DEFAULT_LIMIT = 20;
export const WHOLESALER_ORDERS_MAX_LIMIT = 100;
/** Javobdagi OT-aktlar — yangisi tepada [taklif]. */
export const WHOLESALER_RETURN_ACTS_LIMIT = 50;
/** Viloyat nomlari (integration geo) kutish chegarasi — javob bermasa nom null, ro‘yxat ochilaveradi. */
export const WHOLESALER_ORDERS_GEO_TIMEOUT_MS = 1_500;

/** Maydon xatosi — gateway javobida `details[{field, error}]`. */
function fieldError(field: string, error: string): never {
  throw new BadRequestException({
    message: error,
    details: [{ field, error }],
  });
}

const dayError = (field: 'from' | 'to') =>
  `${field} YYYY-MM-DD sana bo‘lishi kerak`;

/**
 * Ixtiyoriy davr — Toshkent kunlari, ikkalasi ham kiradi; bittasi yoki ikkalasi bo‘lmasa — o‘sha tomondan chegarasiz.
 * Ikkalasi bo‘lsa `from ≤ to`, aks holda 400 `details[from]`. Sahifalangan ro‘yxat — uzunlik chegarasi yo‘q.
 */
export function wholesalerOrdersPeriod(
  from: unknown,
  to: unknown,
): { from: string | null; to: string | null } {
  const start =
    from === undefined || from === null || from === '' ? null : from;
  const end = to === undefined || to === null || to === '' ? null : to;
  if (start !== null && !isSalesDay(start))
    fieldError('from', dayError('from'));
  if (end !== null && !isSalesDay(end)) fieldError('to', dayError('to'));
  if (start !== null && end !== null && start > end)
    fieldError('from', 'from to dan keyin bo‘lmasin');
  return { from: start, to: end };
}

function pageOf(raw: unknown, fallback: number, max: number, field: string) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max)
    fieldError(field, `${field} 1…${max} butun son bo‘lsin`);
  return n;
}

/** Ichki: gateway → checkout. Optovik — JWT foydalanuvchisining optovigi, so‘rovdan olinmaydi. */
export interface WholesalerOrdersInput {
  wholesalerId: string;
  status: WholesalerOrderTab | null;
  productId: string | null;
  from: string | null;
  to: string | null;
  page: number;
  limit: number;
}

/** Ichki: gateway → checkout (qaytganlar). */
export interface WholesalerReturnsInput {
  wholesalerId: string;
  kind: WholesalerReturnKind | null;
  productId: string | null;
  from: string | null;
  to: string | null;
  page: number;
  limit: number;
}

function commonInput(input: unknown) {
  const data = (input ?? {}) as Partial<Record<string, unknown>>;
  if (!isLeadBigintId(data.wholesalerId))
    fieldError('wholesalerId', 'Optovik ID si noto‘g‘ri');
  const productId =
    data.productId === undefined ||
    data.productId === null ||
    data.productId === ''
      ? null
      : data.productId;
  if (productId !== null && !isLeadBigintId(productId))
    fieldError('productId', 'productId musbat son bo‘lishi kerak');
  return {
    data,
    wholesalerId: data.wholesalerId,
    productId,
    ...wholesalerOrdersPeriod(data.from, data.to),
    page: pageOf(data.page, 1, 1_000_000, 'page'),
    limit: pageOf(
      data.limit,
      WHOLESALER_ORDERS_DEFAULT_LIMIT,
      WHOLESALER_ORDERS_MAX_LIMIT,
      'limit',
    ),
  };
}

function enumOf<T extends string>(
  values: Record<string, T>,
  raw: unknown,
  field: string,
): T | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const allowed = Object.values(values);
  if (!allowed.includes(raw as T))
    fieldError(field, `${field} — ${allowed.join(', ')} dan biri`);
  return raw as T;
}

/** Ichki RPC kirishi (checkout): ID, yorliq, davr va sahifa — aks holda 400 `details[field]`. */
export function wholesalerOrdersInput(input: unknown): WholesalerOrdersInput {
  const { data, ...rest } = commonInput(input);
  return {
    ...rest,
    status: enumOf(WholesalerOrderTab, data.status, 'status'),
  };
}

/** Ichki RPC kirishi (checkout, qaytganlar). */
export function wholesalerReturnsListInput(
  input: unknown,
): WholesalerReturnsInput {
  const { data, ...rest } = commonInput(input);
  return {
    ...rest,
    kind: enumOf(WholesalerReturnKind, data.kind, 'kind'),
  };
}

// ---------------------------------------------------------------- so‘rovlar

const STATUS_ERROR = `status — ${Object.values(WholesalerOrderTab).join(', ')} dan biri`;
const KIND_ERROR = `kind — ${Object.values(WholesalerReturnKind).join(', ')} dan biri`;

class WholesalerOrdersFilterDto {
  @ApiPropertyOptional({
    example: '2027-01-01',
    description: 'Davr boshi — Toshkent kuni (kiradi); berilmasa — boshidan',
  })
  @IsOptional()
  @IsSalesDay('from')
  from?: string;

  @ApiPropertyOptional({
    example: '2027-01-31',
    description:
      'Davr oxiri — Toshkent kuni (kiradi); berilmasa — bugungacha. Ikkalasi bo‘lsa `from ≤ to`',
  })
  @IsOptional()
  @IsSalesDay('to')
  to?: string;

  @ApiPropertyOptional({
    example: '42',
    description:
      'Faqat shu mahsulot qatorlari. Boshqa optovik mahsuloti — bo‘sh ro‘yxat',
  })
  @IsOptional()
  @IsLeadBigintId('productId')
  productId?: string;

  @ApiPropertyOptional({ example: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'page butun son bo‘lsin' })
  @Min(1, { message: 'page kamida 1' })
  @Max(1_000_000, { message: 'page juda katta' })
  page?: number;

  @ApiPropertyOptional({
    example: WHOLESALER_ORDERS_DEFAULT_LIMIT,
    minimum: 1,
    maximum: WHOLESALER_ORDERS_MAX_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'limit butun son bo‘lsin' })
  @Min(1, { message: 'limit kamida 1' })
  @Max(WHOLESALER_ORDERS_MAX_LIMIT, {
    message: `limit ${WHOLESALER_ORDERS_MAX_LIMIT} dan oshmasin`,
  })
  limit?: number;
}

export class WholesalerOrdersQueryDto extends WholesalerOrdersFilterDto {
  @ApiPropertyOptional({
    enum: WholesalerOrderTab,
    description:
      'Yorliq (hozirgi holat). Berilmasa — hammasi. `counts` va `units` — yorliqsiz, davr va mahsulot bo‘yicha',
  })
  @IsOptional()
  @IsEnum(WholesalerOrderTab, { message: STATUS_ERROR })
  status?: WholesalerOrderTab;
}

export class WholesalerReturnsQueryDto extends WholesalerOrdersFilterDto {
  @ApiPropertyOptional({
    enum: WholesalerReturnKind,
    description:
      '`REFUSED` — mijoz olmagan posilka, `CUSTOMER_RETURN` — yetkazilgandan keyin mijoz qaytargani. Berilmasa — ikkalasi. Davr — qaytish yo‘liga kirgan kun',
  })
  @IsOptional()
  @IsEnum(WholesalerReturnKind, { message: KIND_ERROR })
  kind?: WholesalerReturnKind;
}

// ---------------------------------------------------------------- javoblar

/** checkout → gateway: «Buyurtmalar» qatori (javob bilan bir xil). */
export class WholesalerOrderRowDto {
  @ApiProperty({ example: '1284', description: 'Buyurtma ID si' })
  orderId: string;

  @ApiProperty({ example: 'L-1284' })
  orderNumber: string;

  @ApiProperty({
    example: '2027-01-10T10:00:00.000Z',
    description:
      'Buyurtma sanasi — liddan buyurtma yaratilgan (tasdiqlangan) vaqt; admin buyurtmalar ro‘yxati bilan bir sana',
  })
  createdAt: string;

  @ApiProperty({ example: '42' })
  productId: string;

  @ApiProperty({
    example: 'Simsiz quloqchin',
    description: 'Buyurtma paytidagi nom (narx nusxasi)',
  })
  productName: string;

  @ApiProperty({
    example: 2,
    description:
      'Shu buyurtmadagi shu mahsulotning optovikka tegishli donasi (o‘z qatorlari yig‘indisi)',
  })
  quantity: number;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Samarqand viloyati',
    description:
      'Yetkazish viloyati [taklif — mijoz shaxsiy ma’lumoti emas]. Tuman, manzil, mijoz ismi va telefoni yo‘q. Geo javob bermasa — null',
  })
  regionName: string | null;

  @ApiProperty({
    enum: WholesalerOrderTab,
    example: WholesalerOrderTab.DELIVERED,
  })
  status: WholesalerOrderTab;

  @ApiProperty({
    enum: LeadOrderStatus,
    example: LeadOrderStatus.DELIVERED,
    description: 'Buyurtmaning aniq holati (T5) — yorliq ichidagi belgi uchun',
  })
  orderStatus: LeadOrderStatus;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 280000,
    description:
      'Optovikka summa: bazaviy narx × dona, butun so‘m (moliya taqsimoti bilan bir formula). Yetkazilganda yoziladi, mijoz olmasa yoki bekor bo‘lsa yozilmaydi, mijoz qaytarsa teskari yoziladi. Narx nusxasi yo‘q eski qatorda — null',
  })
  amount: number | null;
}

/** Yorliqlar bo‘yicha qator va dona soni: har kalit doim bor (0 bilan). */
export class WholesalerOrderCountsDto {
  @ApiProperty({ example: 12 }) ALL: number;
  @ApiProperty({ example: 2 }) WAREHOUSE: number;
  @ApiProperty({ example: 1 }) TRANSIT: number;
  @ApiProperty({ example: 6 }) DELIVERED: number;
  @ApiProperty({ example: 1 }) REFUSED: number;
  @ApiProperty({ example: 1 }) RETURNED: number;
  @ApiProperty({ example: 1 }) CANCELLED: number;
}

export type WholesalerOrderCounts = Record<'ALL' | WholesalerOrderTab, number>;

export class WholesalerOrdersPageDto {
  @ApiProperty({ type: [WholesalerOrderRowDto] })
  items: WholesalerOrderRowDto[];

  @ApiProperty({ example: 6, description: 'Tanlangan yorliqdagi qatorlar' })
  total: number;

  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;

  @ApiProperty({
    type: WholesalerOrderCountsDto,
    description:
      'Qatorlar soni yorliq bo‘yicha (yorliq filtrisiz; davr va mahsulot bo‘yicha)',
  })
  counts: WholesalerOrderCountsDto;

  @ApiProperty({
    type: WholesalerOrderCountsDto,
    description:
      'Dona yorliq bo‘yicha. Filtrsiz `units.DELIVERED` = panel `stockTotals.sold` (yetkazilgan va teskari yozilmagan dona)',
  })
  units: WholesalerOrderCountsDto;
}

/** inventory → gateway: saralash natijasi — buyurtma va variant bo‘yicha. */
export interface WholesalerOrderInspection {
  orderRef: string;
  variantId: string;
  sellable: number;
  defective: number;
  inspectedAt: string;
  /** Shu brakdan optovikka topshirilgan dona (faqat topshirilgan OT-aktlar). */
  handed: number;
  /** Shu brak qatori kirgan imzo kutayotgan yoki topshirilgan eng oxirgi OT-akt raqami. */
  act: string | null;
}

export class WholesalerReturnSortingDto {
  @ApiProperty({
    example: 1,
    description: 'Yaroqli — omborga qaytdi, yana sotuvda',
  })
  restocked: number;

  @ApiProperty({ example: 1, description: 'Brak' })
  defective: number;

  @ApiProperty({ example: '2027-01-12T07:30:00.000Z' })
  sortedAt: string;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'BA-001284',
    description:
      'Brak akti (brak bo‘lsa) — PDF `GET /wholesaler/stock/acts/{defectAct}.pdf`',
  })
  defectAct: string | null;

  @ApiProperty({
    example: 1,
    description:
      'Shu brakdan optovikka topshirilgani (BE-57, topshirilgan OT-akt bilan)',
  })
  handedToWholesaler: number;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'OT-000003',
    description:
      'Shu brak kirgan OT-akt (imzo kutayotgan yoki topshirilgan) — PDF `GET /wholesaler/stock/acts/{act}.pdf`',
  })
  returnAct: string | null;
}

/** checkout → gateway: «Qaytganlar» qatori; `variantIds` — ichki (saralash natijasi uchun), javobga chiqmaydi. */
export interface WholesalerReturnOrderRow {
  orderId: string;
  orderNumber: string;
  kind: WholesalerReturnKind;
  stage: WholesalerReturnStage;
  returnedAt: string;
  productId: string;
  productName: string;
  quantity: number;
  regionName: string | null;
  amount: number | null;
  variantIds: string[];
}

export class WholesalerReturnRowDto {
  @ApiProperty({ example: '1284' }) orderId: string;
  @ApiProperty({ example: 'L-1284' }) orderNumber: string;

  @ApiProperty({ enum: WholesalerReturnKind })
  kind: WholesalerReturnKind;

  @ApiProperty({ enum: WholesalerReturnStage })
  stage: WholesalerReturnStage;

  @ApiProperty({
    example: '2027-01-11T09:00:00.000Z',
    description:
      'Qaytish yo‘liga kirgan vaqt: mijoz olmagani (`REFUSED`) yoki mijoz qaytarishi tasdiqlangani (`RETURNING`)',
  })
  returnedAt: string;

  @ApiProperty({ example: '42' }) productId: string;
  @ApiProperty({ example: 'Simsiz quloqchin' }) productName: string;

  @ApiProperty({
    example: 2,
    description: 'Buyurtmadagi shu mahsulotning optovikka tegishli donasi',
  })
  quantity: number;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Samarqand viloyati',
    description: 'Viloyat [taklif]; tuman va mijoz ma’lumoti yo‘q',
  })
  regionName: string | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 280000,
    description:
      '`CUSTOMER_RETURN` — teskari yoziladigan bazaviy summa (bazaviy narx × dona, butun so‘m); `REFUSED` — null (optovikka yozilmagan)',
  })
  amount: number | null;

  @ApiProperty({
    type: WholesalerReturnSortingDto,
    nullable: true,
    description:
      'Saralash natijasi — faqat `SORTED` da (ombor natijasi topilmasa ham null)',
  })
  sorting: WholesalerReturnSortingDto | null;
}

export class WholesalerReturnCountsDto {
  @ApiProperty({ example: 4 }) ALL: number;
  @ApiProperty({ example: 3 }) REFUSED: number;
  @ApiProperty({ example: 1 }) CUSTOMER_RETURN: number;
}

export type WholesalerReturnCounts = Record<
  'ALL' | WholesalerReturnKind,
  number
>;

/** checkout → gateway: «Qaytganlar» sahifasi (ichki qatorlar bilan). */
export interface WholesalerReturnOrdersPage {
  items: WholesalerReturnOrderRow[];
  total: number;
  page: number;
  limit: number;
  counts: WholesalerReturnCounts;
}

/** inventory → gateway va javob: optovikning OT-akti (BE-57). */
export class WholesalerCabinetReturnActDto {
  @ApiProperty({
    example: 'OT-000003',
    description: 'PDF — `GET /wholesaler/stock/acts/{id}.pdf`',
  })
  id: string;

  @ApiProperty({ example: 'OT-000003' }) number: string;

  @ApiProperty({
    enum: [
      WholesalerReturnActStatus.AWAITING_SIGNATURE,
      WholesalerReturnActStatus.HANDED,
    ],
  })
  status: WholesalerReturnActStatus;

  @ApiProperty({ example: '2027-01-12T09:00:00.000Z', description: 'Tuzilgan' })
  createdAt: string;

  @ApiProperty({
    nullable: true,
    type: String,
    example: '2027-01-13T11:00:00.000Z',
    description: 'Vakilga topshirilgan (imzo kutilayotganda null)',
  })
  handedAt: string | null;

  @ApiProperty({ example: 5, description: 'Jami dona' })
  quantity: number;

  @ApiProperty({
    example: 3,
    description: 'Shundan brak (qabuldagi va qaytgan saralashdagi)',
  })
  defective: number;

  @ApiProperty({
    example: 2,
    description: 'Shundan qaytarib olish so‘rovi (sotuvdagi partiya, RR-…)',
  })
  lotReturn: number;

  @ApiProperty({ example: 3, description: 'Akt qatorlari' })
  lines: number;

  @ApiProperty({
    example: true,
    description: 'Imzolangan skan yuklangan',
  })
  signed: boolean;
}

export class WholesalerReturnsPageDto {
  @ApiProperty({ type: [WholesalerReturnRowDto] })
  items: WholesalerReturnRowDto[];

  @ApiProperty({ example: 4 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;

  @ApiProperty({
    type: WholesalerReturnCountsDto,
    description:
      'Tur bo‘yicha qatorlar (tur filtrisiz; davr va mahsulot bo‘yicha)',
  })
  counts: WholesalerReturnCountsDto;

  @ApiProperty({
    type: [WholesalerCabinetReturnActDto],
    description: `Brak va qaytarib olish aktlari (OT-…, BE-57) — imzo kutayotgan va topshirilgan, yangisi tepada, ${WHOLESALER_RETURN_ACTS_LIMIT} tagacha; filtrlarga bog‘liq emas`,
  })
  acts: WholesalerCabinetReturnActDto[];
}

const sumBy = (
  rows: WholesalerOrderInspection[],
  pick: (row: WholesalerOrderInspection) => number,
) => rows.reduce((sum, row) => sum + pick(row), 0);

/**
 * Gateway javobi: checkout qatorlari + saralash natijasi. `sorting` — faqat `SORTED` qatorda, shu buyurtmadagi shu
 * mahsulot variantlari bo‘yicha yig‘indi (boshqa optovik tovari kirmaydi — juftlar checkout dagi o‘z qatorlaridan).
 * Ichki `variantIds` javobga chiqmaydi.
 */
export function wholesalerReturnsView(
  page: WholesalerReturnOrdersPage,
  inspections: WholesalerOrderInspection[],
  acts: WholesalerCabinetReturnActDto[],
): WholesalerReturnsPageDto {
  const byPair = new Map<string, WholesalerOrderInspection>();
  for (const row of inspections ?? [])
    byPair.set(`${String(row.orderRef)}:${String(row.variantId)}`, row);
  return {
    items: (page?.items ?? []).map((row): WholesalerReturnRowDto => {
      const own =
        row.stage === WholesalerReturnStage.SORTED
          ? (row.variantIds ?? [])
              .map((variantId) => byPair.get(`${row.orderId}:${variantId}`))
              .filter((x): x is WholesalerOrderInspection => Boolean(x))
          : [];
      const defective = sumBy(own, (x) => Number(x.defective));
      const acts = own
        .map((x) => x.act)
        .filter((x): x is string => Boolean(x))
        .sort();
      return {
        orderId: row.orderId,
        orderNumber: row.orderNumber,
        kind: row.kind,
        stage: row.stage,
        returnedAt: row.returnedAt,
        productId: row.productId,
        productName: row.productName,
        quantity: row.quantity,
        regionName: row.regionName,
        amount: row.amount,
        sorting: own.length
          ? {
              restocked: sumBy(own, (x) => Number(x.sellable)),
              defective,
              sortedAt: own
                .map((x) => x.inspectedAt)
                .sort()
                .at(-1)!,
              defectAct: defective > 0 ? defectActNumber(row.orderId) : null,
              handedToWholesaler: sumBy(own, (x) => Number(x.handed)),
              returnAct: acts.at(-1) ?? null,
            }
          : null,
      };
    }),
    total: page?.total ?? 0,
    page: page?.page ?? 1,
    limit: page?.limit ?? WHOLESALER_ORDERS_DEFAULT_LIMIT,
    counts: {
      ALL: page?.counts?.ALL ?? 0,
      REFUSED: page?.counts?.REFUSED ?? 0,
      CUSTOMER_RETURN: page?.counts?.CUSTOMER_RETURN ?? 0,
    },
    acts: acts ?? [],
  };
}
