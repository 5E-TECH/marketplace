import { BadRequestException } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { ValidateBy } from 'class-validator';
import { isLeadBigintId } from './lead.dto';
import { LeadOrderStatus } from './order-events.dto';

/**
 * BE-25 (FE-23 §7): optovik mahsulot kartasi — «Sotuv» bloki (`GET /wholesaler/products/{id}/sales?from&to`).
 * Buyurtmalar checkout dan (davrda tasdiqlangan lid buyurtmalari, hozirgi holati bo‘yicha), pul moliya hisobidan
 * (optovik bazaviy qatorlari). Ichki RPC lar optovik va mahsulot ID si bilan — FE-25 admin kartasi ham ishlata oladi.
 */
export const WHOLESALER_SALES_RPC = {
  /** checkout: davr kogortasi — mahsulot qatori shu optovikniki bo‘lgan lid buyurtmalari, hozirgi holat bo‘yicha. */
  ORDERS: 'checkout.wholesaler.product-orders',
  /** finance: davrda optovikka yozilgani (keyin qaytarilganlar bilan) va pilot boshidan sotilgani. */
  CREDITED: 'finance.wholesaler.product-credited',
} as const;

/** Davr chegarasi: bir so‘rovda ko‘pi bilan 366 kun (`to` ham kiradi) — platforma ko‘rsatkichlari bilan bir xil. */
export const WHOLESALER_SALES_MAX_DAYS = 366;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Buyurtma natijasi — hozirgi holat (T5, `LeadOrderStatus`) bo‘yicha; har holat aynan bitta guruhda, beshta guruh
 * yig‘indisi `orders` ga teng:
 * - `WAREHOUSE` — omborda: tasdiqlangan, yig‘ilmoqda, qadoqlangan;
 * - `TRANSIT` — Elchi’ga topshirilgan, yo‘lda;
 * - `DELIVERED` — mijoz pulini to‘lagan: yetkazilgan, Elchi pulni o‘tkazgan, hisob-kitob qilingan va qaytarish
 *   so‘ralgan (mijozda, qaror kutilmoqda);
 * - `REFUSED` — mijoz olmadi (topshirilgandan keyin Elchi `cancelled`);
 * - `RETURN_PATH` — qaytish yo‘li (`RETURNING`, `RETURNED_GRADED`) ikki tarmoqdan keladi: rad etilgan posilka
 *   (`REFUSED → RETURNING`) va yetkazilgandan keyin mijoz qaytargani (`RETURN_REQUESTED → RETURNING`, BE-44). Holat
 *   jurnalida qabul qilingan `REFUSED` o‘tishi bo‘lsa — rad, aks holda — yetkazilgan (pul qaytgani `credited` dagi
 *   `reversedOrders` da);
 * - `CANCELLED` — Elchi’ga topshirilgunga qadar bekor qilingan.
 */
export const WHOLESALER_SALES_STATUSES = {
  WAREHOUSE: [
    LeadOrderStatus.CONFIRMED,
    LeadOrderStatus.PICKING,
    LeadOrderStatus.PACKED,
  ],
  TRANSIT: [LeadOrderStatus.HANDED_TO_ELCHI, LeadOrderStatus.IN_TRANSIT],
  DELIVERED: [
    LeadOrderStatus.DELIVERED,
    LeadOrderStatus.REMITTED,
    LeadOrderStatus.RETURN_REQUESTED,
    LeadOrderStatus.SETTLED,
  ],
  REFUSED: [LeadOrderStatus.REFUSED],
  RETURN_PATH: [LeadOrderStatus.RETURNING, LeadOrderStatus.RETURNED_GRADED],
  CANCELLED: [LeadOrderStatus.CANCELLED],
} as const;

/** Maydon xatosi — gateway javobida `details[{field, error}]`. */
function fieldError(field: string, error: string, message = error): never {
  throw new BadRequestException({ message, details: [{ field, error }] });
}

/**
 * Haqiqiy kalendar sanasi `YYYY-MM-DD` (2027-02-30 — yo‘q). `0000` yil JS da bor, PostgreSQL `date` da yo‘q — so‘rov
 * 500 bilan yiqilmasin, 400 `details` qaytsin.
 */
export function isSalesDay(value: unknown): value is string {
  if (typeof value !== 'string' || !DAY.test(value) || value < '0001-01-01') {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

const dayError = (field: 'from' | 'to') =>
  `${field} YYYY-MM-DD sana bo‘lishi kerak`;

/**
 * So‘rov maydoni: bitta xabar (format ham, mavjud bo‘lmagan sana ham) — `details` da bir qator. Davr so‘rovlari (sotuv,
 * qoldiq harakatlari) uchun bir xil.
 */
export function IsSalesDay(field: 'from' | 'to'): PropertyDecorator {
  return ValidateBy({
    name: 'isSalesDay',
    validator: {
      validate: (value) => isSalesDay(value),
      defaultMessage: () => dayError(field),
    },
  });
}

function validDay(value: unknown, field: 'from' | 'to'): string {
  if (!isSalesDay(value)) fieldError(field, dayError(field));
  return value;
}

/**
 * Davr — Toshkent kunlari, ikkalasi ham kiradi: haqiqiy sana, `from ≤ to`, ko‘pi bilan `maxDays` (sotuvda 366) kun. Aks
 * holda 400 `details[field]`. Gateway (so‘rov) va ichki RPC lar (checkout, finance, inventory) bitta qoida bilan
 * tekshiradi.
 */
export function wholesalerSalesPeriod(
  from: unknown,
  to: unknown,
  maxDays: number = WHOLESALER_SALES_MAX_DAYS,
): { from: string; to: string } {
  const start = validDay(from, 'from');
  const end = validDay(to, 'to');
  if (start > end)
    fieldError(
      'from',
      'from to dan keyin bo‘lmasin',
      'Davr noto‘g‘ri: from to dan keyin',
    );
  const days =
    (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) /
      86_400_000 +
    1;
  if (days > maxDays) fieldError('to', `Davr ${maxDays} kundan oshmasin`);
  return { from: start, to: end };
}

/** Ichki: gateway → checkout / finance. Optovik — mahsulot egasi (catalog tekshirgan), so‘rovdan olinmaydi. */
export interface WholesalerProductSalesInput {
  wholesalerId: string;
  productId: string;
  from: string;
  to: string;
}

/** Ichki RPC kirishi: ID lar va davr — aks holda 400 `details[field]`. */
export function wholesalerSalesInput(
  input: unknown,
): WholesalerProductSalesInput {
  const data = (input ?? {}) as Partial<Record<string, unknown>>;
  if (!isLeadBigintId(data.wholesalerId))
    fieldError('wholesalerId', 'Optovik ID si noto‘g‘ri');
  if (!isLeadBigintId(data.productId))
    fieldError('productId', 'Mahsulot ID si noto‘g‘ri');
  return {
    wholesalerId: data.wholesalerId,
    productId: data.productId,
    ...wholesalerSalesPeriod(data.from, data.to),
  };
}

/** checkout → gateway: davr kogortasi (buyurtmalar soni, hozirgi holat bo‘yicha). */
export interface WholesalerProductOrdersResult {
  orders: number;
  delivered: number;
  refused: number;
  inProgress: { warehouse: number; transit: number };
  cancelled: number;
}

/** finance → gateway: `unitPrice` — davrda yozilgan dona bo‘lmasa null (gateway mahsulotning bazaviy narxini qo‘yadi). */
export interface WholesalerProductCreditResult {
  credited: {
    amount: number;
    units: number;
    unitPrice: number | null;
    reversedOrders: string[];
  };
  lifetime: { units: number; amount: number };
}

export class WholesalerProductSalesQueryDto {
  @ApiProperty({
    example: '2027-01-08',
    description: 'Davr boshi — Toshkent kuni (kiradi)',
  })
  @IsSalesDay('from')
  from: string;

  @ApiProperty({
    example: '2027-01-14',
    description:
      'Davr oxiri — Toshkent kuni (kiradi); `from ≤ to`, ko‘pi bilan 366 kun',
  })
  @IsSalesDay('to')
  to: string;
}

export class WholesalerSalesInProgressDto {
  @ApiProperty({
    example: 3,
    description: 'Omborda: tasdiqlangan, yig‘ilmoqda, qadoqlangan',
  })
  warehouse: number;

  @ApiProperty({ example: 1, description: 'Elchi’ga topshirilgan, yo‘lda' })
  transit: number;
}

export class WholesalerSalesCreditedDto {
  @ApiProperty({
    example: 4200000,
    description:
      'Davrda yetkazilib optovikka yozilgan bazaviy summa (dona × bazaviy narx), keyin qaytarilganlari ayirilgan; butun so‘m',
  })
  amount: number;

  @ApiProperty({ example: 30, description: 'Shu summadagi dona' })
  units: number;

  @ApiProperty({
    example: 140000,
    description:
      'Bir dona bazaviy narxi: hamma qatorda bir xil bo‘lsa — o‘sha, aks holda amount ÷ units (yaxlitlangan); dona yo‘q bo‘lsa — mahsulotning joriy bazaviy narxi',
  })
  unitPrice: number;

  @ApiProperty({
    type: [String],
    example: ['L-1031'],
    description:
      'Davrda yozilib keyin qaytarilgan (teskari yozilgan) buyurtmalar, yangisi tepada',
  })
  reversedOrders: string[];
}

export class WholesalerSalesLifetimeDto {
  @ApiProperty({
    example: 187,
    description:
      'Pilot boshidan sotilgan dona — panel `stock[].sold` bilan bir hisob (qaytarilgani ayirilgan)',
  })
  units: number;

  @ApiProperty({
    example: 26180000,
    description: 'Shu donaning bazaviy summasi',
  })
  amount: number;
}

/** `GET /wholesaler/products/{id}/sales` javobi (FE-23 §7). Buyurtma — tasdiqlangan lid, bir buyurtma bir marta. */
export class WholesalerProductSalesDto {
  @ApiProperty({ example: '2027-01-08' }) from: string;
  @ApiProperty({ example: '2027-01-14' }) to: string;

  @ApiProperty({
    example: 42,
    description:
      'Davrda tasdiqlangan lid buyurtmalari (shu mahsulot qatori bor) = delivered + refused + inProgress + cancelled',
  })
  orders: number;

  @ApiProperty({
    example: 31,
    description:
      'Mijoz pulini to‘lagan (keyin qaytargani ham — pul qaytgani credited.reversedOrders da)',
  })
  delivered: number;

  @ApiProperty({
    example: 6,
    description: 'Mijoz olmadi (rad) — optovikka yozuv yo‘q',
  })
  refused: number;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 84,
    description:
      'delivered × 100 ÷ (delivered + refused), yaxlitlangan; maxraj 0 bo‘lsa — null',
  })
  saleRate: number | null;

  @ApiProperty({ type: WholesalerSalesInProgressDto })
  inProgress: WholesalerSalesInProgressDto;

  @ApiProperty({
    example: 1,
    description: 'Elchi’ga topshirilgunga qadar bekor qilingan',
  })
  cancelled: number;

  @ApiProperty({ type: WholesalerSalesCreditedDto })
  credited: WholesalerSalesCreditedDto;

  @ApiProperty({ type: WholesalerSalesLifetimeDto })
  lifetime: WholesalerSalesLifetimeDto;
}

const count = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
};

/**
 * Sotilish foizi — mahsulot kartasi «Sotuv» ta’rifi: yetkazilgan × 100 ÷ (yetkazilgan + rad), yaxlitlangan; maxraj 0 —
 * null. BE-99 optovik tahlili (viloyat, hafta, jami) ham shu funksiya bilan — boshqa formula yo‘q.
 */
export function wholesalerSaleRate(
  delivered: number,
  refused: number,
): number | null {
  const closed = delivered + refused;
  return closed === 0 ? null : Math.round((delivered * 100) / closed);
}

/**
 * Gateway javobi: checkout kogortasi + moliya yozuvlari. `saleRate` — yetkazilgan ÷ (yetkazilgan + rad); `unitPrice`
 * — davrda dona bo‘lmasa mahsulotning joriy bazaviy narxi (u ham yo‘q bo‘lsa 0): frontend uni doim son deb chizadi.
 */
export function productSalesView(
  period: { from: string; to: string },
  orders: WholesalerProductOrdersResult,
  credit: WholesalerProductCreditResult,
  basePrice: number | null,
): WholesalerProductSalesDto {
  const delivered = count(orders?.delivered);
  const refused = count(orders?.refused);
  return {
    from: period.from,
    to: period.to,
    orders: count(orders?.orders),
    delivered,
    refused,
    saleRate: wholesalerSaleRate(delivered, refused),
    inProgress: {
      warehouse: count(orders?.inProgress?.warehouse),
      transit: count(orders?.inProgress?.transit),
    },
    cancelled: count(orders?.cancelled),
    credited: {
      amount: count(credit?.credited?.amount),
      units: count(credit?.credited?.units),
      unitPrice: count(credit?.credited?.unitPrice ?? basePrice),
      reversedOrders: (credit?.credited?.reversedOrders ?? []).map(String),
    },
    lifetime: {
      units: count(credit?.lifetime?.units),
      amount: count(credit?.lifetime?.amount),
    },
  };
}
