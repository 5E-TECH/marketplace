import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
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
 * BE-25 (FE-18 §4, dizayn `hujjat-qaytgan-qabul`): Elchi kuryeridan qaytgan posilkalarni qabul qilish akti (`QQ-0020`).
 *
 * Hozirgacha backend posilka omborga qachon kelganini bilmas edi: «Qaytmoqda» — Elchi’da ham, omborda ham. Akt —
 * kuryer kelganda ochiladi, omborchi har posilkani skanerlaydi, oxirida yakunlanadi (yetishmasa — kuryer izohi bilan).
 * Kutilayotgan posilka [taklif] — rad etilgan (`REFUSED`, Elchi’da) yoki qaytmoqda (`RETURNING`) lid buyurtmasi, hali
 * birorta aktda qabul qilinmagan. Skan buyurtma holatini o‘zgartirmaydi (holatni Elchi xabari yuritadi, BE-21).
 */
export const RETURN_RECEIPT_RPC = {
  LIST: 'checkout.warehouse.return-receipts',
  CREATE: 'checkout.warehouse.return-receipt-create',
  SCAN: 'checkout.warehouse.return-receipt-scan',
  FINISH: 'checkout.warehouse.return-receipt-finish',
  CANCEL: 'checkout.warehouse.return-receipt-cancel',
  PDF: 'checkout.warehouse.return-receipt-pdf',
  /** §4.3: ro‘yxatda yo‘q posilka — adminlarga xabar (outbox). */
  ALERT: 'checkout.warehouse.return-alert',
  /** §3.2, §3.4: saralangan buyurtmalar ma’lumoti (QR, Elchi raqami, sabab, qabul akti, tovar nomlari). */
  ORDERS_INFO: 'checkout.warehouse.returned-orders-info',
} as const;

export enum ReturnReceiptStatus {
  OPEN = 'OPEN',
  DONE = 'DONE',
  /** Kuryer ro‘yxatidagidan kam keldi — izoh bilan yakunlangan. */
  SHORT = 'SHORT',
  CANCELLED = 'CANCELLED',
}

export enum ReturnReceiptScanResult {
  ACCEPTED = 'ACCEPTED',
  /** Shu yoki boshqa aktda allaqachon qabul qilingan. */
  DUPLICATE = 'DUPLICATE',
  /** Kutilayotgan qaytish emas (kod topilmadi yoki buyurtma qaytish yo‘lida emas) — qabul qilinmaydi. */
  NOT_LISTED = 'NOT_LISTED',
}

/** Qabul akti raqami: `QQ-0020` (checkout `return_receipt.id`; 4 xonadan uzuni o‘z holicha). */
export const returnReceiptNumber = (id: string) =>
  `QQ-${String(id).padStart(4, '0')}`;

/** `QQ-0020`, `QQ-20` yoki `20` → `20`; noto‘g‘ri — null (yo‘l parametri 404 beradi). */
export function parseReturnReceiptId(value: unknown): string | null {
  const match = /^(?:QQ-)?0*([1-9]\d{0,17})$/i.exec(String(value ?? '').trim());
  return match ? match[1] : null;
}

/** §4.3: ro‘yxatda yo‘q posilka haqida xabar — admin va superadminga panel xabari. */
export const RETURN_PARCEL_ALERT_EVENT =
  'checkout.warehouse.return-parcel-alert';

export interface ReturnParcelAlertEvent {
  alertId: string;
  code: string;
  /** Kod biror lid buyurtmasiga mos kelsa — uning ID si. */
  orderId: string | null;
  receiptId: string | null;
  reportedBy: string;
  occurredAt: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class ReturnReceiptsQueryDto {
  @ApiPropertyOptional({
    example: '2026-12-20',
    description: 'Kuryer kelgan kun (Toshkent); berilmasa — bugun',
  })
  @IsOptional()
  @Matches(DATE, { message: 'date YYYY-MM-DD bo‘lishi kerak' })
  date?: string;
}

export class CreateReturnReceiptDto {
  @ApiPropertyOptional({
    example: 'ELQ-58213',
    description: 'Elchi qaytarish ro‘yxati (kuryer qog‘ozi) raqami',
  })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  elchiListNo?: string;

  @ApiPropertyOptional({
    example: 12,
    description:
      'Kuryer ro‘yxatidagi posilkalar soni [taklif]: berilsa va qabul qilingani kam bo‘lsa, akt `SHORT` bilan yopiladi',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  expectedCount?: number;
}

export class ReturnReceiptScanDto {
  @ApiProperty({
    example: 'b8c1f0e2a7',
    description:
      'Yorliqdagi QR (Elchi `qr_code_token`), Elchi posilka raqami yoki buyurtma raqami (`L-1284` / `1284`)',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  code: string;
}

export class FinishReturnReceiptDto {
  @ApiPropertyOptional({
    example: 'Kuryer 2 ta posilkani ertaga olib keladi',
    description: 'Kuryer izohi — yetishmasa (`SHORT`) yoziladi',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class ReturnReceiptLineDto {
  @ApiProperty({ example: '1284' }) orderId: string;
  @ApiProperty({ example: 'Bolalar konstruktori 120 detal' })
  productName: string;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '4780012345678',
  })
  barcode: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, example: '5512093' })
  shipmentId: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, example: 'b8c1f0e2a7' })
  qrCodeToken: string | null;
  @ApiProperty({ example: '2026-12-20T09:41:00.000Z' }) scannedAt: string;
  @ApiPropertyOptional({ type: String, nullable: true, example: 'Otabek N.' })
  scannedBy: string | null;
}

export class ReturnReceiptDto {
  @ApiProperty({ example: 'QQ-0020' }) id: string;
  @ApiProperty({ enum: ReturnReceiptStatus, example: ReturnReceiptStatus.OPEN })
  status: ReturnReceiptStatus;
  @ApiProperty({
    example: '2026-12-20T09:30:00.000Z',
    description: 'Kuryer kelgan (akt ochilgan) payt',
  })
  arrivedAt: string;
  @ApiPropertyOptional({ type: String, nullable: true, example: null })
  finishedAt: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, example: 'ELQ-58213' })
  elchiListNo: string | null;
  @ApiPropertyOptional({ type: Number, nullable: true, example: 12 })
  expectedCount: number | null;
  @ApiPropertyOptional({ type: String, nullable: true, example: null })
  courierNote: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, example: 'Otabek N.' })
  createdBy: string | null;
  @ApiProperty({ type: [ReturnReceiptLineDto] }) lines: ReturnReceiptLineDto[];
}

export class ReturnReceiptsPageDto {
  @ApiProperty({
    type: [ReturnReceiptDto],
    description: 'Shu kuni ochilgan aktlar, yangisi tepada',
  })
  items: ReturnReceiptDto[];
  @ApiProperty({
    example: 7,
    description:
      'Hali qabul qilinmagan qaytishlar (rad etilgan yoki qaytmoqda, birorta aktda yo‘q) — «Elchi’da qaytayotganlar»',
  })
  atCourier: number;
}

export class ReturnReceiptScanResultDto {
  @ApiProperty({
    enum: ReturnReceiptScanResult,
    example: ReturnReceiptScanResult.ACCEPTED,
  })
  result: ReturnReceiptScanResult;
  @ApiPropertyOptional({ type: String, nullable: true, example: '1284' })
  orderId: string | null;
  @ApiProperty({ type: ReturnReceiptDto }) receipt: ReturnReceiptDto;
}

export class ReturnParcelAlertDto {
  @ApiProperty({ example: 'b8c1f0e2a7', description: 'Skanerlangan kod' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  code: string;

  @ApiPropertyOptional({
    example: 'QQ-0020',
    description: 'Qaysi qabul paytida topildi',
  })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  receiptId?: string;
}

export class ReturnParcelAlertResultDto {
  @ApiProperty({ example: '14' }) id: string;
  @ApiProperty({ example: 'b8c1f0e2a7' }) code: string;
  @ApiPropertyOptional({ type: String, nullable: true, example: null })
  orderId: string | null;
  @ApiProperty({ example: '2026-12-20T09:44:00.000Z' }) createdAt: string;
}

/** checkout → gateway: saralangan buyurtma ma’lumoti (§3.2, §3.4). */
export interface ReturnedOrderInfo {
  orderId: string;
  status: string;
  shipmentId: string | null;
  qrCodeToken: string | null;
  reason: 'REFUSED' | 'CUSTOMER_RETURN';
  reasonAt: string | null;
  arrivedAt: string | null;
  receiptId: string | null;
  /** variant → mahsulot nomi (buyurtma qatoridan). */
  products: Record<string, string>;
}
