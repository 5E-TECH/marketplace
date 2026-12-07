import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
import { IsLeadBigintId, isLeadBigintId } from './lead.dto';

/**
 * BE-25 (FE-23 §8, §9): optovik kabineti — qoldiq sahifasi. Partiyalar (`GET /wholesaler/stock/lots`), hali
 * qaytarilmagan brak (`GET /wholesaler/stock/defects`) va brak akti PDF (`GET /wholesaler/stock/acts/{id}.pdf`).
 * Optovik — JWT dan; javobda faqat o‘z postavkalari va variantlari.
 */
export const WHOLESALER_STOCK_RPC = {
  /** inventory: optovik partiyalari (qabul qilingan postavka qatorlari). */
  LOTS: 'inventory.wholesaler.lots',
  /** inventory: qabuldagi va qaytgan tovarni saralashdagi brak (gateway variantlarni beradi). */
  DEFECTS: 'inventory.wholesaler.defects',
} as const;

/** Partiyalar ro‘yxati chegarasi — yangisi tepada [taklif]. */
export const WHOLESALER_LOTS_LIMIT = 500;
/** Brak ro‘yxati chegarasi — yangisi tepada [taklif]. */
export const WHOLESALER_DEFECTS_LIMIT = 200;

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

/**
 * `GET /wholesaler/stock/acts/{file}`: `BA-001284.pdf` (yoki `.pdf` siz) → brak akti, buyurtma `1284`. Bu turda faqat
 * BA-; `T-` (kuryerga topshirish) va `OT-` (brakni optovikka topshirish, OMB-6 — M2) hamda noto‘g‘ri qiymat — null.
 */
export function parseStockActFile(
  file: string,
): { kind: 'DEFECT'; orderRef: string } | null {
  const id = String(file ?? '').replace(/\.pdf$/i, '');
  const orderRef = /^BA-0*([1-9]\d{0,18})$/.exec(id)?.[1];
  return orderRef && isLeadBigintId(orderRef)
    ? { kind: 'DEFECT', orderRef }
    : null;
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
      'Ombor partiyasi — admin `GET /admin/inventory/lots` dagi `id`; muddat kuzatilmaydigan qatorda null',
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
      'Shu partiyadan omborda qolgani. Muddatli — ombor partiyasining o‘zi; muddatsiz — SKU qoldig‘i (muddatli partiyalardan tashqari) eng yangi qatorlarga taqsimlanadi (har biri ≤ kelgan − brak): eski partiya avval chiqadi',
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
    description: 'Qabuldagi yacheyka',
  })
  cell: string | null;

  @ApiProperty({
    example: false,
    description:
      'Sotuvda, lekin sotuvdan chiqishiga 14 kun va kamroq qoldi [taklif: FE-23 ochiq savol 4]',
  })
  expiryWarning: boolean;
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

export class WholesalerStockDefectsDto {
  @ApiProperty({
    type: [WholesalerStockDefectDto],
    description:
      'Yangisi tepada, 200 tagacha. Jami — panel `stockTotals.defective` bilan bir xil (brakni qaytarish operatsiyasi hali yo‘q — ro‘yxat faqat o‘sadi)',
  })
  items: WholesalerStockDefectDto[];

  @ApiProperty({
    nullable: true,
    type: Object,
    example: null,
    description:
      'Brakni optovikka topshirish akti (OT-…) — hozir doim null: OMB-6 M2 da (ega savoli 82)',
  })
  returnAct: null;
}
