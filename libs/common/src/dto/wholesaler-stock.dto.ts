import { BadRequestException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { IsLeadBigintId, isLeadBigintId } from './lead.dto';
import { WholesalerStockLotReturnRequestDto } from './lot-return-request.dto';
import { LeadOrderStatus } from './order-events.dto';
import type { AttentionVariant } from './wholesaler-attention.dto';
import { IsSalesDay, wholesalerSalesPeriod } from './wholesaler-sales.dto';
import { parseWholesalerReturnActRef } from './wholesaler-return.dto';

/**
 * BE-25 (FE-23 §8, §9): optovik kabineti — qoldiq sahifasi. Partiyalar (`GET /wholesaler/stock/lots`), hali
 * qaytarilmagan brak (`GET /wholesaler/stock/defects`), jarayondagi tovar (`GET /wholesaler/stock/in-progress`),
 * harakatlar jurnali (`GET /wholesaler/stock/movements`) va akt PDF (`GET /wholesaler/stock/acts/{id}.pdf` — brak akti
 * BA-, kuryerga topshirish aktidan ko‘chirma T-). Optovik — JWT dan; javobda faqat o‘z postavkalari va variantlari.
 */
export const WHOLESALER_STOCK_RPC = {
  /** inventory: optovik partiyalari (qabul qilingan postavka qatorlari). */
  LOTS: 'inventory.wholesaler.lots',
  /** inventory: qabuldagi va qaytgan tovarni saralashdagi brak (gateway variantlarni beradi). */
  DEFECTS: 'inventory.wholesaler.defects',
  /** inventory: bandni ushlab turgan (HELD) buyurtmalar, mahsulot bo‘yicha (gateway variantlarni beradi). */
  RESERVED_ORDERS: 'inventory.wholesaler.reserved-orders',
  /** checkout: optovik qatorlari qaytish yo‘lida — variant bo‘yicha saralanmoqda / Elchi’da. */
  RETURNING: 'checkout.wholesaler.returning',
  /** inventory: harakatlar jurnali — davr, HQ qoldig‘i (gateway variantlarni beradi). */
  MOVEMENTS: 'inventory.wholesaler.movements',
  /** checkout: optovikning oxirgi topshirish akti va buyurtma → akt (jurnal sahifasiga bitta so‘rov). */
  HANDOVERS: 'checkout.wholesaler.handovers',
  /** checkout: kuryerga topshirish aktidan ko‘chirma PDF (T-…) — faqat shu optovik qatorlari. */
  HANDOVER_ACT_PDF: 'checkout.wholesaler.handover-act-pdf',
} as const;

/** Partiyalar ro‘yxati chegarasi — yangisi tepada [taklif]. */
export const WHOLESALER_LOTS_LIMIT = 500;
/** Brak ro‘yxati chegarasi — yangisi tepada [taklif]. */
export const WHOLESALER_DEFECTS_LIMIT = 200;
/** Bandni ushlagan buyurtmalar — har mahsulotga, yangisi tepada [taklif]. */
export const WHOLESALER_RESERVED_ORDERS_LIMIT = 20;
/** Harakatlar jurnali chegarasi — yangisi tepada; oshsa `truncated` [taklif]. */
export const WHOLESALER_MOVEMENTS_LIMIT = 1000;
/** Harakatlar davri: ko‘pi bilan 92 kun (chorak; `to` ham kiradi) [taklif]. */
export const WHOLESALER_MOVEMENTS_MAX_DAYS = 92;

/**
 * Qaytayotgan posilka bosqichi — lid buyurtmasi holati (T5) bo‘yicha; FE-23 §9 `returning` va §7 mahsulot qaytishlari
 * (`SORTING` / `AT_COURIER`) uchun bitta qoida:
 * - `SORTING` — `RETURNING`: omborning «qaytganlar» navbatida, saralashni kutmoqda (Elchi `returned` xabari yoki
 *   xodim qaytarish so‘rovini tasdiqlagan — BE-44). Saralangach `RETURNED_GRADED` — ro‘yxatdan chiqadi.
 * - `AT_COURIER` — `REFUSED`: mijoz rad etdi (topshirilgandan keyin Elchi `cancelled`), posilka hali Elchi’da.
 * Posilka omborga jismonan kelgani alohida yozilmaydi — bo‘linish holat bo‘yicha [taklif].
 */
export const WHOLESALER_RETURN_STAGES = {
  SORTING: [LeadOrderStatus.RETURNING],
  AT_COURIER: [LeadOrderStatus.REFUSED],
} as const;

/** checkout → gateway: optovik qatorlaridagi qaytayotgan dona — variant bo‘yicha (0 lisi kelmaydi). */
export interface WholesalerReturningVariant {
  variantId: string;
  sorting: number;
  atCourier: number;
}

/**
 * Partiya holati. `COUNTING` (sanalmoqda) bu yo‘lda chiqmaydi: qabul bitta tranzaksiya, sanash jarayoni serverda
 * saqlanmaydi [taklif].
 */
export enum WholesalerLotStatus {
  /** Qoldig‘i bor, sotuvda (muddat kuzatilmaydi yoki sotuvdan chiqish sanasi hali kelmagan). */
  ON_SALE = 'ON_SALE',
  /** Muddatiga 60 kundan kam qolgan — sotuvdan chiqarilgan (OMB-3; band qilishni to‘sadigan shart bilan bir xil). */
  WITHDRAWN = 'WITHDRAWN',
  /** Qoldig‘i 0. */
  EMPTY = 'EMPTY',
}

export enum WholesalerDefectOrigin {
  /** Postavka qabulida topilgan. */
  RECEIVING = 'RECEIVING',
  /** Qaytgan posilkani saralashda topilgan (brak akti BA-…). */
  RETURN = 'RETURN',
}

/** Brak akti raqami (ega savoli 83): buyurtma bo‘yicha — `BA-001284`. */
export const defectActNumber = (orderRef: string) =>
  `BA-${String(orderRef).padStart(6, '0')}`;

/** Partiyani qaytarib olish so‘rovi raqami: `RR-000001` (inventory `lot_return_request.id`). */
export const lotReturnRequestNumber = (requestId: string) =>
  `RR-${String(requestId).padStart(6, '0')}`;

/** Elchi’ga (kuryerga) topshirish akti raqami: `T-0042` (checkout `handover_act.id`; admin buyurtma kartasi bilan bir xil). */
export const handoverActNumber = (actId: string) =>
  `T-${String(actId).padStart(4, '0')}`;

/** `GET /wholesaler/stock/acts/{file}` dagi akt: brak akti (buyurtma bo‘yicha) yoki topshirish akti. */
export type StockActFile =
  | { kind: 'DEFECT'; orderRef: string }
  | { kind: 'HANDOVER'; actId: string }
  | { kind: 'RETURN_TO_SUPPLIER'; actId: string };

/**
 * `GET /wholesaler/stock/acts/{file}`: `BA-001284.pdf` (yoki `.pdf` siz) → brak akti, buyurtma `1284`; `T-0042.pdf` →
 * topshirish akti `42`; `OT-000001.pdf` → optovikka topshirish akti `1` (BE-57, `parseWholesalerReturnActRef` bilan
 * bir xil qoida, faqat `OT-` bilan). Noto‘g‘ri qiymat — null (404).
 */
export function parseStockActFile(file: string): StockActFile | null {
  const id = String(file ?? '').replace(/\.pdf$/i, '');
  if (id.startsWith('OT-')) {
    const actId = parseWholesalerReturnActRef(id);
    return actId ? { kind: 'RETURN_TO_SUPPLIER', actId } : null;
  }
  const match = /^(BA|T)-0*([1-9]\d{0,18})$/.exec(id);
  const ref = match?.[2];
  if (!match || !ref || !isLeadBigintId(ref)) return null;
  return match[1] === 'BA'
    ? { kind: 'DEFECT', orderRef: ref }
    : { kind: 'HANDOVER', actId: ref };
}

export class WholesalerStockLotsQueryDto {
  @ApiPropertyOptional({
    example: '511',
    description:
      'Faqat shu mahsulot partiyalari (mahsulot kartasi). Boshqa optovik mahsuloti — bo‘sh ro‘yxat',
  })
  @IsOptional()
  @IsLeadBigintId('productId')
  productId?: string;
}

export class WholesalerStockLotDto {
  @ApiProperty({
    example: '348',
    description:
      'Partiya ID si — postavka qatori (`items[].id`): har qabul qilingan qatorda bor, muddatsizida ham. Qaytarib olish so‘rovi shu ID bilan',
  })
  id: string;

  @ApiProperty({
    example: 'PS-000120',
    description:
      'Postavka raqami (`GET /wholesaler/shipments` dagi `number`); bitta postavkada bir mahsulot — bitta qator',
  })
  number: string;

  @ApiProperty({
    nullable: true,
    type: String,
    example: '31',
    description:
      'Ombor partiyasi — admin `GET /admin/inventory/lots` dagi `id`; muddat kuzatilmaydigan qatorda null. Partiya yacheykalarga bo‘lingan bo‘lsa — qoldig‘i bor eng eski bo‘lak',
  })
  stockLotId: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'P-2026-11',
    description:
      'Ishlab chiqaruvchi partiyasi (e’londa yoki qabulda kiritilgan; admin «Muddat» ro‘yxatidagi `batch`)',
  })
  batch: string | null;

  @ApiProperty({ example: '120' }) shipmentId: string;
  @ApiProperty({ example: '511' }) productId: string;
  @ApiProperty({
    example: 'Vitamin kompleksi',
    description: 'E’londagi nom (qabul akti bilan bir xil)',
  })
  productName: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2026-10-05T06:40:00.000Z',
  })
  receivedAt: Date;

  @ApiProperty({ example: 60, description: 'E’lon qilingan' })
  declared: number;
  @ApiProperty({ example: 60, description: 'Kelgan (brak bilan birga)' })
  received: number;
  @ApiProperty({ example: 0, description: 'Brak' }) defective: number;

  @ApiProperty({
    example: 60,
    description:
      'Shu partiyadan omborda qolgani. Muddatli — ombor partiyasining o‘zi (yacheykalarga bo‘lingan bo‘lsa — hamma bo‘laklar yig‘indisi); muddatsiz — SKU qoldig‘i (muddatli partiyalardan tashqari) eng yangi qatorlarga taqsimlanadi (har biri ≤ kelgan − brak): eski partiya avval chiqadi',
  })
  onHand: number;

  @ApiProperty({
    enum: WholesalerLotStatus,
    example: WholesalerLotStatus.WITHDRAWN,
  })
  status: WholesalerLotStatus;

  @ApiProperty({
    nullable: true,
    type: String,
    example: '2027-02-02',
    description: 'Yaroqlilik muddati — faqat muddati kuzatiladigan partiyada',
  })
  expiryDate: string | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 50,
    description:
      'Muddatgacha qolgan kun (Toshkent bugungi kunidan); o‘tgan bo‘lsa — manfiy',
  })
  daysLeft: number | null;

  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-12-04',
    description: 'Sotuvdan chiqish sanasi: muddat − 60 kun',
  })
  saleUntil: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'D-01-2',
    description: 'Qabuldagi yacheyka (keyingi ko‘chirishda o‘zgarmaydi)',
  })
  cell: string | null;

  @ApiProperty({
    example: false,
    description:
      'Sotuvda, lekin sotuvdan chiqishiga 14 kun va kamroq qoldi [taklif: FE-23 ochiq savol 4]',
  })
  expiryWarning: boolean;

  @ApiProperty({
    nullable: true,
    type: WholesalerStockLotReturnRequestDto,
    example: null,
    description:
      'Shu partiya bo‘yicha ochiq qaytarib olish so‘rovi (`REQUESTED` yoki `SCHEDULED`; bitta partiyada bittadan ko‘p emas) — «so‘rov yuborilgan»; yo‘q yoki yopilgan — null',
  })
  returnRequest: WholesalerStockLotReturnRequestDto | null;
}

export class WholesalerStockLotsDto {
  @ApiProperty({ type: [WholesalerStockLotDto] })
  items: WholesalerStockLotDto[];
}

export class WholesalerStockActRefDto {
  @ApiProperty({
    example: 'BA-001284',
    description: '`GET /wholesaler/stock/acts/{id}.pdf` ga',
  })
  id: string;
  @ApiProperty({ example: 'BA-001284' }) number: string;
}

export class WholesalerStockDefectDto {
  @ApiProperty({
    example: 'RCV-348',
    description:
      'Ro‘yxat kaliti: `RCV-<postavka qatori>` yoki `RET-<saralash qatori>`',
  })
  id: string;
  @ApiProperty({ example: '503' }) productId: string;
  @ApiProperty({ example: 'Bolalar termos shishasi' }) productName: string;
  @ApiProperty({ example: 2 }) quantity: number;
  @ApiProperty({
    enum: WholesalerDefectOrigin,
    example: WholesalerDefectOrigin.RECEIVING,
  })
  origin: WholesalerDefectOrigin;
  @ApiProperty({ nullable: true, type: String, example: '98' })
  shipmentId: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'PS-000098' })
  shipmentNumber: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description: 'Qaytgan posilka buyurtmasi (`L-1284`) — `RETURN` da',
  })
  orderNumber: string | null;
  @ApiProperty({
    nullable: true,
    type: WholesalerStockActRefDto,
    example: null,
    description:
      'Brak akti (BA-…) — `RETURN` da; qabuldagi brak postavka qabul aktida (`shipmentId`)',
  })
  act: WholesalerStockActRefDto | null;
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2026-12-01T06:40:00.000Z',
    description: 'Qabul yoki saralash vaqti',
  })
  at: Date;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2 ta shishaning qopqog‘i singan',
    description: 'Omborchi izohi (postavka yoki posilka bo‘yicha bitta)',
  })
  comment: string | null;
}

/**
 * FE-23 §9 `returnAct` (BE-57, OMB-6): optovikka topshirish akti (OT-…) — imzo kutayotgan, brak qatorlari bor eng eski
 * akt; vakil olib ketgach (`HANDED`) yoki akt bekor qilinsa — null.
 */
export class WholesalerStockReturnActDto {
  @ApiProperty({
    example: 'OT-000001',
    description: '`GET /wholesaler/stock/acts/{id}.pdf` ga',
  })
  id: string;
  @ApiProperty({ example: 'OT-000001' }) number: string;
  @ApiProperty({
    example: '2026-12-07T09:00:00.000Z',
    description: 'Akt tuzilgan vaqt (ISO)',
  })
  readyAt: string;
  @ApiProperty({
    example: 4,
    description:
      'Aktdagi brak donasi (qabul va qaytgan; qaytarib olish so‘rovi qatorlari kirmaydi)',
  })
  quantity: number;
}

export class WholesalerStockDefectsDto {
  @ApiProperty({
    type: [WholesalerStockDefectDto],
    description:
      'Hali optovikka topshirilmagan brak: yangisi tepada, 200 tagacha; `quantity` — brak − topshirish aktlari (OT, `HANDED`) bilan qaytarilgan, 0 bo‘lgan qator chiqmaydi. Jami — panel `stockTotals.defective` bilan bir xil',
  })
  items: WholesalerStockDefectDto[];

  @ApiProperty({
    nullable: true,
    type: WholesalerStockReturnActDto,
    example: null,
    description:
      'Brakni optovikka topshirish akti (OT-…) — imzo kutayotgan eng eski akt (brak qatorlari bilan); yo‘q — null',
  })
  returnAct: WholesalerStockReturnActDto | null;
}

export class WholesalerStockReturningDto {
  @ApiProperty({ example: '501' }) productId: string;
  @ApiProperty({
    example: 3,
    description:
      'Omborda saralanmoqda — buyurtma `RETURNING` (qaytganlar navbatida, saralanmagan)',
  })
  sorting: number;
  @ApiProperty({
    example: 2,
    description:
      'Elchi’da — mijoz rad etgan (`REFUSED`), omborga hali qaytmagan',
  })
  atCourier: number;
}

export class WholesalerStockReceivingDto {
  @ApiProperty({ example: '112' }) shipmentId: string;
  @ApiProperty({ example: 'PS-000112' }) number: string;
  @ApiProperty({ example: '501' }) productId: string;
  @ApiProperty({ example: 'Simsiz quloqchin' }) productName: string;
  @ApiProperty({ example: 100 }) declared: number;
  @ApiProperty({ example: 98 }) counted: number;
  @ApiProperty({ example: 2 }) defective: number;
}

export class WholesalerStockReservedOrdersDto {
  @ApiProperty({ example: '504' }) productId: string;
  @ApiProperty({
    type: [String],
    example: ['L-1232'],
    description:
      'Bandni ushlab turgan buyurtmalar (`L-…`), yangisi tepada, 20 tagacha',
  })
  orders: string[];
}

export class WholesalerStockInProgressDto {
  @ApiProperty({
    type: [WholesalerStockReturningDto],
    description:
      'Mijoz olmagan posilkalardagi o‘z tovari — mahsulot bo‘yicha (o‘chirilgan mahsulot ham); ikkalasi 0 bo‘lgan mahsulot chiqmaydi',
  })
  returning: WholesalerStockReturningDto[];

  @ApiProperty({
    type: [WholesalerStockReceivingDto],
    example: [],
    description:
      'Hozir sanalayotgan postavka qatorlari — doim bo‘sh: ombor sanash jarayonini saqlamaydi (qabul bitta tranzaksiya, FE-16) [taklif]',
  })
  receiving: WholesalerStockReceivingDto[];

  @ApiProperty({
    type: [WholesalerStockReservedOrdersDto],
    description:
      'Bandni ushlab turgan (HELD) buyurtmalar — mahsulot bo‘yicha; band yo‘q mahsulot chiqmaydi',
  })
  reservedOrders: WholesalerStockReservedOrdersDto[];
}

/**
 * Checkout variant qatorlari → mahsulot (catalog variantlari tartibida, o‘chirilganlari ham). Katalogda yo‘q variant va
 * ikkalasi 0 bo‘lgan mahsulot chiqmaydi.
 */
export function stockReturningByProduct(
  variants: ReadonlyArray<{ productId: string; variantId: string }>,
  rows: ReadonlyArray<WholesalerReturningVariant>,
): WholesalerStockReturningDto[] {
  const byVariant = new Map(rows.map((row) => [String(row.variantId), row]));
  const byProduct = new Map<string, WholesalerStockReturningDto>();
  for (const variant of variants) {
    const row = byVariant.get(String(variant.variantId));
    if (!row) continue;
    byVariant.delete(String(variant.variantId));
    const productId = String(variant.productId);
    const entry = byProduct.get(productId) ?? {
      productId,
      sorting: 0,
      atCourier: 0,
    };
    entry.sorting += Math.max(0, Number(row.sorting) || 0);
    entry.atCourier += Math.max(0, Number(row.atCourier) || 0);
    byProduct.set(productId, entry);
  }
  return [...byProduct.values()].filter(
    (entry) => entry.sorting + entry.atCourier > 0,
  );
}

/**
 * FE-23 §9 harakat turi. Ombor turidan (`stock_movement.type`): `INBOUND` → `RECEIVED` (postavka qabuli yoki qo‘lda
 * kirim), `RESERVE` → `RESERVED`, `RELEASE` → `RELEASED`, `COMMIT` → `SHIPPED` (Elchi’ga topshirildi), `RETURN` →
 * `RETURNED`, `DEFECT` → `DEFECT` (qaytganni saralashda; qabuldagi brak harakat yozmaydi — postavka qatoridan),
 * `RETURN_TO_SUPPLIER` (BE-57: optovikka OT-akt bilan topshirildi) → `WRITTEN_OFF`, `ADJUST` va boshqa tuzatishlar:
 * musbat — `RECEIVED`, manfiy — `WRITTEN_OFF`.
 */
export enum WholesalerMovementType {
  RECEIVED = 'RECEIVED',
  RESERVED = 'RESERVED',
  RELEASED = 'RELEASED',
  SHIPPED = 'SHIPPED',
  RETURNED = 'RETURNED',
  DEFECT = 'DEFECT',
  WRITTEN_OFF = 'WRITTEN_OFF',
}

/**
 * Harakat manbasi: postavka (PS-…), buyurtma (L-…), qaytgan posilka (L-…), topshirish akti (Elchi’ga T-… yoki optovikka
 * OT-…), ombor tuzatishi.
 */
export enum WholesalerMovementSourceKind {
  SHIPMENT = 'SHIPMENT',
  ORDER = 'ORDER',
  RETURN = 'RETURN',
  HANDOVER = 'HANDOVER',
  ADJUSTMENT = 'ADJUSTMENT',
}

/** Harakat hujjati: qabul akti (postavka), brak akti (BA-…), topshirish akti (T-… yoki optovikka OT-…). */
export enum WholesalerMovementActKind {
  RECEIVING = 'RECEIVING',
  DEFECT = 'DEFECT',
  HANDOVER = 'HANDOVER',
}

const MOVEMENT_TYPE_ERROR = `type — ${Object.values(WholesalerMovementType).join(', ')} dan biri`;

export class WholesalerStockMovementsQueryDto {
  @ApiProperty({
    example: '2027-01-08',
    description: 'Davr boshi — Toshkent kuni (kiradi)',
  })
  @IsSalesDay('from')
  from: string;

  @ApiProperty({
    example: '2027-01-14',
    description: `Davr oxiri — Toshkent kuni (kiradi); \`from ≤ to\`, ko‘pi bilan ${WHOLESALER_MOVEMENTS_MAX_DAYS} kun [taklif]`,
  })
  @IsSalesDay('to')
  to: string;

  @ApiPropertyOptional({
    enum: WholesalerMovementType,
    example: WholesalerMovementType.SHIPPED,
    description: 'Faqat shu turdagi harakatlar',
  })
  @IsOptional()
  @IsEnum(WholesalerMovementType, { message: MOVEMENT_TYPE_ERROR })
  type?: WholesalerMovementType;

  @ApiPropertyOptional({
    example: '501',
    description:
      'Faqat shu mahsulot harakatlari. Boshqa optovik mahsuloti — bo‘sh ro‘yxat',
  })
  @IsOptional()
  @IsLeadBigintId('productId')
  productId?: string;
}

export class WholesalerMovementSourceDto {
  @ApiProperty({
    enum: WholesalerMovementSourceKind,
    example: WholesalerMovementSourceKind.HANDOVER,
  })
  kind: WholesalerMovementSourceKind;

  @ApiProperty({
    example: 'T-0042',
    description:
      '`SHIPMENT` — postavka ID si, `ORDER` va `RETURN` — buyurtma ID si, `HANDOVER` — akt (`T-…` yoki optovikka topshirish `OT-…`, `act.id` bilan bir xil), `ADJUSTMENT` — harakat ID si',
  })
  id: string;

  @ApiProperty({
    example: 'T-0042',
    description:
      'Ko‘rinadigan raqam: `PS-…`, `L-…`, `T-…`, `OT-…`; ombor tuzatishi — `#<harakat ID si>`',
  })
  number: string;
}

export class WholesalerMovementActDto {
  @ApiProperty({
    enum: WholesalerMovementActKind,
    example: WholesalerMovementActKind.HANDOVER,
  })
  kind: WholesalerMovementActKind;

  @ApiProperty({
    example: 'T-0042',
    description:
      '`RECEIVING` — postavka ID si (`GET /wholesaler/shipments/{id}/act.pdf`); `DEFECT` (BA-…) va `HANDOVER` (T-… yoki OT-…) — `GET /wholesaler/stock/acts/{id}.pdf` ga',
  })
  id: string;

  @ApiProperty({ example: 'T-0042' }) number: string;
}

export class WholesalerStockMovementDto {
  @ApiProperty({
    example: '90412',
    description:
      'Ro‘yxat kaliti: ombor harakati ID si; qabuldagi brak — `RCV-<postavka qatori>` (`/stock/defects` dagi `id` bilan bir xil)',
  })
  id: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2027-01-13T10:10:00.000Z',
  })
  at: Date;

  @ApiProperty({
    enum: WholesalerMovementType,
    example: WholesalerMovementType.SHIPPED,
  })
  type: WholesalerMovementType;

  @ApiProperty({ example: '501' }) productId: string;
  @ApiProperty({ example: 'Simsiz quloqchinlar' }) productName: string;

  @ApiProperty({
    example: -2,
    description:
      'Ishorali: kirim, band, qaytish, brak — musbat; band bo‘shashi, chiqim, hisobdan chiqarish — manfiy',
  })
  quantity: number;

  @ApiProperty({
    example: 88,
    description: 'Harakatdan keyin omborda (HQ, SKU bo‘yicha)',
  })
  onHand: number;

  @ApiProperty({ example: 3, description: 'Harakatdan keyin bandda' })
  reserved: number;

  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description:
      'Partiya (postavka raqami `PS-…`) — kirim, qabuldagi brak va optovikka topshirish (OT: qabuldagi brak yoki qaytarib olingan partiya qatori); boshqa harakatda qaysi partiyadan chiqqani yozilmaydi — null',
  })
  lotNumber: string | null;

  @ApiProperty({ type: WholesalerMovementSourceDto })
  source: WholesalerMovementSourceDto;

  @ApiProperty({
    nullable: true,
    type: WholesalerMovementActDto,
    example: {
      kind: WholesalerMovementActKind.HANDOVER,
      id: 'T-0042',
      number: 'T-0042',
    },
    description:
      'Hujjat: kirim va qabuldagi brak — qabul akti, qaytgan brak — brak akti, Elchi’ga topshirish — topshirish akti (T-…), optovikka topshirish (`WRITTEN_OFF`) — OT-akt; band, band bo‘shashi, qaytish, boshqa hisobdan chiqarish — null',
  })
  act: WholesalerMovementActDto | null;
}

export class WholesalerHandoverLastDto {
  @ApiProperty({ example: 'T-0042' }) number: string;
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2027-01-13T10:10:00.000Z',
  })
  at: Date;
  @ApiProperty({
    example: 12,
    description:
      'Aktdagi shu optovik tovari donasi (boshqa optovik qatorlari kirmaydi)',
  })
  quantity: number;
  @ApiProperty({
    example: 9,
    description: 'Aktdagi shu optovik tovari bor posilkalar',
  })
  parcels: number;
}

export class WholesalerStockHandoverDto {
  @ApiProperty({
    nullable: true,
    type: WholesalerHandoverLastDto,
    example: null,
    description:
      'Optovik tovari bor oxirgi topshirish akti (davrdan qat’i nazar); hali topshirilmagan — null',
  })
  last: WholesalerHandoverLastDto | null;

  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description:
      'Bugungi ochiq akt — doim null: akt skanerda bitta tranzaksiyada tuziladi, «ochiq akt» yo‘q',
  })
  openNumber: string | null;
}

export class WholesalerStockMovementsDto {
  @ApiProperty({
    type: [WholesalerStockMovementDto],
    description: `Yangisi tepada, ${WHOLESALER_MOVEMENTS_LIMIT} tagacha`,
  })
  items: WholesalerStockMovementDto[];

  @ApiProperty({ type: WholesalerStockHandoverDto })
  handover: WholesalerStockHandoverDto;

  @ApiProperty({
    example: false,
    description: `Davrda ${WHOLESALER_MOVEMENTS_LIMIT} tadan ko‘p harakat — eng yangilari qaytdi (davrni qisqartiring)`,
  })
  truncated: boolean;
}

/** gateway → inventory: harakatlar jurnali (variantlar — catalog attention-variants, o‘chirilgan mahsulotniki ham). */
export interface WholesalerMovementsInput {
  wholesalerId: string;
  variants: AttentionVariant[];
  from: string;
  to: string;
  type?: WholesalerMovementType | null;
  productId?: string | null;
}

/** inventory → gateway: `SHIPPED` qatorida manba hali buyurtma (`ORDER`) — akt checkout dan qo‘yiladi. */
export interface WholesalerMovementsResult {
  items: WholesalerStockMovementDto[];
  truncated: boolean;
}

/** gateway → checkout: oxirgi akt — o‘z mahsulotlari qatorlari bo‘yicha; `orderIds` — jurnal sahifasidagi chiqimlar. */
export interface WholesalerHandoversInput {
  wholesalerId: string;
  productIds: string[];
  orderIds: string[];
}

/** checkout → gateway: son va posilka — faqat shu optovik qatorlari (upsell bilan aralash buyurtmada ham). */
export interface WholesalerHandoversResult {
  last: {
    actId: string;
    at: string;
    quantity: number;
    parcels: number;
  } | null;
  orders: Array<{ orderId: string; actId: string }>;
}

/** gateway → checkout: topshirish aktidan ko‘chirma. */
export interface WholesalerHandoverActPdfInput {
  wholesalerId: string;
  actId: string;
}

function fieldError(field: string, error: string): never {
  throw new BadRequestException({
    message: error,
    details: [{ field, error }],
  });
}

/**
 * Ichki RPC kirishi (inventory): optovik ID si, davr (gateway bilan bir qoida — Toshkent kunlari, `from ≤ to`, ko‘pi
 * bilan 92 kun), tur va mahsulot. Noto‘g‘ri — 400 `details[field]`.
 */
export function wholesalerMovementsInput(
  input: unknown,
): Required<WholesalerMovementsInput> {
  const data = (input ?? {}) as Partial<Record<string, unknown>>;
  if (!isLeadBigintId(data.wholesalerId))
    fieldError('wholesalerId', 'Optovik ID si noto‘g‘ri');
  const period = wholesalerSalesPeriod(
    data.from,
    data.to,
    WHOLESALER_MOVEMENTS_MAX_DAYS,
  );
  const type = data.type ?? null;
  if (
    type !== null &&
    !Object.values<unknown>(WholesalerMovementType).includes(type)
  )
    fieldError('type', MOVEMENT_TYPE_ERROR);
  const productId = data.productId ?? null;
  if (productId !== null && !isLeadBigintId(productId))
    fieldError('productId', 'productId musbat son bo‘lishi kerak');
  return {
    wholesalerId: data.wholesalerId,
    variants: Array.isArray(data.variants)
      ? (data.variants as AttentionVariant[])
      : [],
    ...period,
    type: type as WholesalerMovementType | null,
    productId,
  };
}

/** Jurnal sahifasidagi chiqimlar (`SHIPPED`, manbasi hali buyurtma) — checkout dan akt so‘raladigan buyurtmalar. */
export function shippedOrderIds(
  items: ReadonlyArray<WholesalerStockMovementDto>,
): string[] {
  return [
    ...new Set(
      items
        .filter(
          (item) =>
            item.type === WholesalerMovementType.SHIPPED &&
            item.source.kind === WholesalerMovementSourceKind.ORDER,
        )
        .map((item) => String(item.source.id)),
    ),
  ];
}

/**
 * Jurnal javobi: buyurtmasi topshirish aktida bo‘lgan chiqim — manba va hujjat `T-…` (aktsiz — buyurtma `L-…`
 * qoladi); `handover.last` — checkout dan, `openNumber` — doim null. Checkout javob bermasa (`handovers` null) —
 * chiqimlar buyurtma bilan, `last` null.
 */
export function movementsView(
  result: WholesalerMovementsResult,
  handovers: WholesalerHandoversResult | null,
): WholesalerStockMovementsDto {
  const acts = new Map(
    (handovers?.orders ?? []).map((row) => [
      String(row.orderId),
      handoverActNumber(String(row.actId)),
    ]),
  );
  const items = (result?.items ?? []).map((item) => {
    const number =
      item.type === WholesalerMovementType.SHIPPED &&
      item.source.kind === WholesalerMovementSourceKind.ORDER
        ? acts.get(String(item.source.id))
        : undefined;
    return number
      ? {
          ...item,
          source: {
            kind: WholesalerMovementSourceKind.HANDOVER,
            id: number,
            number,
          },
          act: { kind: WholesalerMovementActKind.HANDOVER, id: number, number },
        }
      : item;
  });
  const last = handovers?.last ?? null;
  return {
    items,
    handover: {
      last: last
        ? {
            number: handoverActNumber(String(last.actId)),
            at: new Date(last.at),
            quantity: Number(last.quantity) || 0,
            parcels: Number(last.parcels) || 0,
          }
        : null,
      openNumber: null,
    },
    truncated: result?.truncated === true,
  };
}
