import { BadRequestException } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { tashkentDate } from './fulfillment.dto';
import { isLeadBigintId } from './lead.dto';
import { WholesalerStockRowDto } from './wholesaler-cabinet.dto';
import { WHOLESALER_RETURN_STAGES } from './wholesaler-stock.dto';
import { isSalesDay } from './wholesaler-sales.dto';

/**
 * BE-25 (FE-23 §7): optovik mahsulot kartasi — «Qaytganlar» bloki (`GET /wholesaler/products/{id}/returns`). Hozirgi
 * holat, eng yangisi tepada: qaytish yo‘lidagi posilkalar (checkout, holat bo‘yicha — qoldiq sahifasi «qaytmoqda» bilan
 * bitta qoida `WHOLESALER_RETURN_STAGES`), saralanib omborga qaytgani (inventory saralash natijasi), mijoz qaytargani —
 * teskari yozilgan pul (moliya hisobi) va brak (panel bilan bir hisob). Har manba faqat shu optovik qatorlari bilan.
 */
export const WHOLESALER_RETURNS_RPC = {
  /** checkout: shu optovik qatorlari qaytish yo‘lida (Elchi’da, saralanmoqda) va oynada saralangan buyurtmalar. */
  ORDERS: 'checkout.wholesaler.product-returns',
  /** inventory: saralash natijasi (buyurtma + variant juftlari bo‘yicha) va mahsulot braki (panel hisobi). */
  INSPECTIONS: 'inventory.wholesaler.product-returns',
  /** finance: oynada teskari yozilgan bazaviy qatorlar — buyurtma bo‘yicha. */
  REVERSALS: 'finance.wholesaler.product-reversals',
} as const;

/**
 * Yopilgan voqealar (`RESTOCKED`, `REFUNDED`) oynasi — bugun bilan oxirgi 30 Toshkent kuni (karta «Sotuv» blokining
 * 30 kunlik davri bilan bir xil) [taklif]. Ochiq holatlar (`AT_COURIER`, `SORTING`) oynasiz — doim.
 */
export const WHOLESALER_PRODUCT_RETURNS_DAYS = 30;
/** Javobdagi qatorlar chegarasi; ochiq holat qatori doim kiradi, qolgani — eng yangi yopilgan voqealar [taklif]. */
export const WHOLESALER_PRODUCT_RETURNS_LIMIT = 50;
/** Ichki: checkout oynada saralangan buyurtmalardan eng yangi shunchasini beradi (inventory so‘rovi chegarasi). */
export const WHOLESALER_PRODUCT_RETURNS_GRADED_LIMIT = 200;

export enum WholesalerProductReturnState {
  /** Saralandi, yaroqli qismi omborga qaytdi (sotuvda) — buyurtma bo‘yicha. */
  RESTOCKED = 'RESTOCKED',
  /** Omborning «qaytganlar» navbatida, saralanmoqda (buyurtma `RETURNING`). */
  SORTING = 'SORTING',
  /** Mijoz olmadi, posilka Elchi’da (buyurtma `REFUSED`). */
  AT_COURIER = 'AT_COURIER',
  /** Mijoz qaytardi — moliyada teskari yozilgan (buyurtma bo‘yicha). */
  REFUNDED = 'REFUNDED',
}

/** Ochiq holat — buyurtma holati (`WHOLESALER_RETURN_STAGES`, qoldiq sahifasi «qaytmoqda» bilan bitta qoida). */
export const WHOLESALER_OPEN_RETURN_STATES = [
  {
    state: WholesalerProductReturnState.SORTING,
    statuses: WHOLESALER_RETURN_STAGES.SORTING,
  },
  {
    state: WholesalerProductReturnState.AT_COURIER,
    statuses: WHOLESALER_RETURN_STAGES.AT_COURIER,
  },
] as const;

/** Maydon xatosi — gateway javobida `details[{field, error}]`. */
function fieldError(field: string, error: string): never {
  throw new BadRequestException({
    message: error,
    details: [{ field, error }],
  });
}

/** Oyna boshi — Toshkent kuni (`YYYY-MM-DD`): bugun bilan oxirgi 30 kun, ya’ni bugundan 29 kun oldin. */
export function wholesalerReturnsSince(now: Date = new Date()): string {
  const date = new Date(`${tashkentDate(now)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - (WHOLESALER_PRODUCT_RETURNS_DAYS - 1));
  return date.toISOString().slice(0, 10);
}

/** Ichki: gateway → checkout / finance / inventory. Optovik — mahsulot egasi (catalog tekshirgan). */
export interface WholesalerProductReturnsInput {
  wholesalerId: string;
  productId: string;
  /** Oyna boshi — Toshkent kuni (kiradi). */
  since: string;
}

/** Ichki RPC kirishi: ID lar va oyna boshi — aks holda 400 `details[field]`. */
export function wholesalerReturnsInput(
  input: unknown,
): WholesalerProductReturnsInput {
  const data = (input ?? {}) as Partial<Record<string, unknown>>;
  if (!isLeadBigintId(data.wholesalerId))
    fieldError('wholesalerId', 'Optovik ID si noto‘g‘ri');
  if (!isLeadBigintId(data.productId))
    fieldError('productId', 'Mahsulot ID si noto‘g‘ri');
  if (!isSalesDay(data.since))
    fieldError('since', 'since YYYY-MM-DD sana bo‘lishi kerak');
  return {
    wholesalerId: data.wholesalerId,
    productId: data.productId,
    since: data.since,
  };
}

/** checkout → gateway: ochiq holat — bitta qator (buyurtmalar yangisi tepada, `LIMIT` tagacha; dona — hammasidan). */
export interface WholesalerOpenReturn {
  state:
    | WholesalerProductReturnState.SORTING
    | WholesalerProductReturnState.AT_COURIER;
  orders: string[];
  /** Shu holatga eng oldin kirgan buyurtma vaqti (holat jurnali). */
  at: string;
  quantity: number;
}

/** checkout → gateway: oynada saralangan buyurtma va undagi shu optovik mahsulot qatorlari variantlari. */
export interface WholesalerGradedReturn {
  orderId: string;
  orderNumber: string;
  variantIds: string[];
}

export interface WholesalerProductReturnOrdersResult {
  open: WholesalerOpenReturn[];
  graded: WholesalerGradedReturn[];
}

/** gateway → inventory: brak — panel hisobi (shu mahsulot variantlari), saralash — buyurtma + variant juftlari. */
export interface WholesalerReturnInspectionsInput extends WholesalerProductReturnsInput {
  variants: Array<
    Pick<
      WholesalerStockRowDto,
      'productId' | 'productName' | 'variantId' | 'sku'
    >
  >;
  lines: Array<{ orderRef: string; variantId: string }>;
}

/** inventory → gateway: oynada saralangan, yaroqli qismi bor buyurtmalar (yangisi tepada) va brak. */
export interface WholesalerReturnInspectionsResult {
  restocked: Array<{ orderRef: string; quantity: number; at: string }>;
  defective: number;
}

/** finance → gateway: oynada teskari yozilgan (buyurtma bo‘yicha, yangisi tepada). */
export interface WholesalerProductReversal {
  orderNumber: string;
  at: string;
  quantity: number;
  /** Teskari yozilgan bazaviy summa (musbat), butun so‘m. */
  amount: number;
}

export class WholesalerProductReturnDto {
  @ApiProperty({
    enum: WholesalerProductReturnState,
    enumName: 'WholesalerProductReturnState',
    example: WholesalerProductReturnState.SORTING,
    description:
      '`AT_COURIER` — mijoz olmadi, posilka Elchi’da (buyurtma `REFUSED`); `SORTING` — omborning «qaytganlar» navbatida, saralanmoqda (`RETURNING`); `RESTOCKED` — saralandi, yaroqli qismi omborga qaytdi; `REFUNDED` — mijoz qaytardi, pul teskari yozildi',
  })
  state: WholesalerProductReturnState;

  @ApiProperty({
    type: [String],
    example: ['L-1044', 'L-1056'],
    description:
      'Buyurtmalar `L-…`: ochiq holatda — shu holatdagi hamma buyurtma (yangisi tepada, 50 tagacha), yopilgan voqeada — bitta',
  })
  orders: string[];

  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2027-01-14T09:43:00.000Z',
    description:
      'Ochiq holatda — shu holatga eng oldin kirgan buyurtma vaqti; `RESTOCKED` — saralangan vaqt; `REFUNDED` — teskari yozilgan vaqt',
  })
  at: string;

  @ApiProperty({
    example: 2,
    description:
      'Dona: ochiq holatda — shu buyurtmalardagi shu mahsulot qatorlari (faqat o‘z qatorlari); `RESTOCKED` — yaroqli deb saralangani; `REFUNDED` — teskari yozilgani',
  })
  quantity: number;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: null,
    description:
      '`REFUNDED` — teskari yozilgan bazaviy summa (moliya hisobidagi aynan o‘sha qatorlar), butun so‘m; boshqa holatda null',
  })
  amount: number | null;
}

/** `GET /wholesaler/products/{id}/returns` javobi (FE-23 §7). */
export class WholesalerProductReturnsDto {
  @ApiProperty({
    type: [WholesalerProductReturnDto],
    description:
      'Eng yangisi tepada, 50 tagacha: ochiq holatlar (`AT_COURIER`, `SORTING`) — doim, holat bo‘yicha bitta qator; yopilgan voqealar (`RESTOCKED`, `REFUNDED`) — oxirgi 30 kun, buyurtma bo‘yicha',
  })
  items: WholesalerProductReturnDto[];

  @ApiProperty({
    example: 2,
    description:
      'Hali qaytarilmagan brak — panel `stock[].defective` bilan bir hisob (qabuldagi brak + qaytgan posilkani saralashdagi brak)',
  })
  defective: number;
}

const count = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
};

/** ISO vaqt; yaroqsiz qiymat — null (frontend `at` ni doim sana deb o‘qiydi — bunday qator chiqmaydi). */
const iso = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null;
  const time = new Date(value as string).getTime();
  return Number.isNaN(time) ? null : new Date(time).toISOString();
};

const RANK: Record<WholesalerProductReturnState, number> = {
  [WholesalerProductReturnState.SORTING]: 0,
  [WholesalerProductReturnState.AT_COURIER]: 1,
  [WholesalerProductReturnState.REFUNDED]: 2,
  [WholesalerProductReturnState.RESTOCKED]: 3,
};

const newestFirst = (
  a: WholesalerProductReturnDto,
  b: WholesalerProductReturnDto,
) =>
  b.at.localeCompare(a.at) ||
  RANK[a.state] - RANK[b.state] ||
  b.orders.join().localeCompare(a.orders.join());

/**
 * Gateway javobi: ochiq holatlar (checkout) doim; yopilgan voqealar — saralanib omborga qaytgani (inventory, buyurtma
 * raqami checkout dagi saralangan buyurtmadan; checkout bermagan buyurtma chiqmaydi) va teskari yozilgani (moliya);
 * eng yangisi tepada, jami `WHOLESALER_PRODUCT_RETURNS_LIMIT` tagacha. `amount` faqat `REFUNDED` da.
 */
export function productReturnsView(
  orders: WholesalerProductReturnOrdersResult,
  inspections: WholesalerReturnInspectionsResult,
  reversals: WholesalerProductReversal[],
): WholesalerProductReturnsDto {
  const open: WholesalerProductReturnDto[] = [];
  for (const row of orders?.open ?? []) {
    const at = iso(row?.at);
    const list = (row?.orders ?? []).map(String);
    if (!at || !list.length) continue;
    if (
      row.state !== WholesalerProductReturnState.SORTING &&
      row.state !== WholesalerProductReturnState.AT_COURIER
    )
      continue;
    open.push({
      state: row.state,
      orders: list.slice(0, WHOLESALER_PRODUCT_RETURNS_LIMIT),
      at,
      quantity: count(row.quantity),
      amount: null,
    });
  }
  const numbers = new Map(
    (orders?.graded ?? []).map((row) => [
      String(row.orderId),
      String(row.orderNumber),
    ]),
  );
  const closed: WholesalerProductReturnDto[] = [];
  for (const row of inspections?.restocked ?? []) {
    const number = numbers.get(String(row?.orderRef));
    const at = iso(row?.at);
    const quantity = count(row?.quantity);
    if (!number || !at || quantity === 0) continue;
    closed.push({
      state: WholesalerProductReturnState.RESTOCKED,
      orders: [number],
      at,
      quantity,
      amount: null,
    });
  }
  for (const row of reversals ?? []) {
    const at = iso(row?.at);
    if (!row?.orderNumber || !at) continue;
    closed.push({
      state: WholesalerProductReturnState.REFUNDED,
      orders: [String(row.orderNumber)],
      at,
      quantity: count(row.quantity),
      amount: count(row.amount),
    });
  }
  const room = Math.max(0, WHOLESALER_PRODUCT_RETURNS_LIMIT - open.length);
  return {
    items: [...open, ...closed.sort(newestFirst).slice(0, room)].sort(
      newestFirst,
    ),
    defective: count(inspections?.defective),
  };
}
