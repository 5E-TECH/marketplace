import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { IsLeadBigintId } from './lead.dto';

/**
 * BE-97 (TZ 6.6 OMB-7): HQ ombor inventarizatsiyasi — oyiga bir to‘liq va har kuni tanlab sanash, farq 0,5% dan oshsa
 * admin va superadminga xabar, farqni tasdiqlash `ADJUST` harakati bilan.
 *
 * Tartib:
 * 1. Vazifa ochiladi (admin yoki avtomatik): har SKU qatori uchun yacheyka, qoldiq snapshoti va snapshot paytidagi oxirgi
 *    harakat ID si yoziladi. Qoldiq qulflanmaydi — band qilish va Elchi’ga topshirish sanash paytida ham ishlaydi.
 * 2. Omborchi sanaganini kiritadi. Kutilgan qoldiq = snapshot + snapshotdan keyingi harakatlar (kiritish paytidagi qoldiq);
 *    farq = sanalgan − kutilgan. Qayta kiritish mumkin (vazifa ochiq ekan).
 * 3. Hamma qator sanalgach farq tekshiriladi: SKU da |farq| / kutilgan > 0,5% yoki jami Σ|farq| / Σkutilgan > 0,5% —
 *    admin va superadminga bitta xabar (outbox, vazifaga bir marta).
 * 4. Admin vazifani yopadi (sabab bilan): har farqli qator uchun `ADJUST` harakati (`quantityDelta` = farq), keyin audit.
 */
export const STOCK_COUNT_ALERT_PERCENT = 0.5;

/** Kunlik tanlab sanashdagi SKU soni [taklif]: eng uzoq sanalmagan SKU lar birinchi. */
export const STOCK_COUNT_SAMPLE_SIZE = 20;

/** Bitta kiritishdagi qatorlar chegarasi. */
export const STOCK_COUNT_RECORD_LIMIT = 500;

export enum StockCountKind {
  /** Oylik to‘liq sanash — ombordagi hamma SKU. */
  FULL = 'FULL',
  /** Kunlik tanlab sanash — N ta SKU. */
  SAMPLE = 'SAMPLE',
}

export enum StockCountStatus {
  OPEN = 'OPEN',
  CLOSED = 'CLOSED',
  CANCELLED = 'CANCELLED',
}

export const STOCK_COUNT_RPC = {
  CREATE: 'inventory.stock-count.create',
  LIST: 'inventory.stock-count.list',
  GET: 'inventory.stock-count.get',
  RECORD: 'inventory.stock-count.record',
  CLOSE: 'inventory.stock-count.close',
  CANCEL: 'inventory.stock-count.cancel',
} as const;

/** inventory → notification (outbox): vazifadagi farq chegaradan oshdi — admin va superadminga. */
export const STOCK_COUNT_DISCREPANCY_EVENT =
  'inventory.stock-count.discrepancy';

export interface StockCountDiscrepancyEvent {
  /** `stock-count:<id>:discrepancy` */
  eventId: string;
  countId: string;
  number: string;
  kind: StockCountKind;
  /** Chegaradan oshgan SKU qatorlari soni. */
  linesOverLimit: number;
  /** Σ|farq| */
  diffQuantity: number;
  /** Σ|farq| / Σkutilgan × 100, 2 xona; kutilgan 0 bo‘lsa — null. */
  diffPercent: number | null;
}

export class CreateStockCountDto {
  @ApiProperty({ enum: StockCountKind })
  @IsEnum(StockCountKind)
  kind: StockCountKind;

  @ApiPropertyOptional({
    description: `Faqat SAMPLE: nechta SKU (sukut ${STOCK_COUNT_SAMPLE_SIZE}) [taklif]`,
    minimum: 1,
    maximum: 200,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  size?: number;
}

export class StockCountRecordLineDto {
  @ApiProperty({ example: '901' })
  @IsLeadBigintId('variantId')
  variantId: string;

  @ApiProperty({ minimum: 0, example: 12 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  counted: number;
}

export class RecordStockCountDto {
  @ApiProperty({ type: [StockCountRecordLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(STOCK_COUNT_RECORD_LIMIT)
  @ValidateNested({ each: true })
  @Type(() => StockCountRecordLineDto)
  lines: StockCountRecordLineDto[];
}

export class CloseStockCountDto {
  @ApiProperty({
    description: 'Farqni tasdiqlash sababi (ADJUST harakatiga yoziladi)',
    example: 'Oylik inventarizatsiya, farq qayta sanab tasdiqlandi',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class StockCountListQueryDto {
  @ApiPropertyOptional({ enum: StockCountStatus })
  @IsOptional()
  @IsEnum(StockCountStatus)
  status?: StockCountStatus;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class StockCountLineDto {
  @ApiProperty() variantId: string;
  @ApiProperty({ nullable: true, type: String }) sku: string | null;
  @ApiProperty({ nullable: true, type: String }) productName: string | null;
  @ApiProperty({ nullable: true, type: String }) cell: string | null;
  @ApiProperty({ description: 'Vazifa ochilgandagi qoldiq' })
  snapshotOnHand: number;
  @ApiProperty({ nullable: true, type: Number }) counted: number | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description:
      'Kiritish paytidagi tizim qoldig‘i (snapshot + keyingi harakatlar)',
  })
  expected: number | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Snapshotdan kiritishgacha qoldiq o‘zgarishi',
  })
  movedSinceSnapshot: number | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'sanalgan − kutilgan',
  })
  diff: number | null;
  @ApiProperty({ nullable: true, type: Number }) diffPercent: number | null;
  @ApiProperty() overLimit: boolean;
  @ApiProperty({ nullable: true, type: String }) countedAt: string | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Yopishda yozilgan ADJUST miqdori',
  })
  adjusted: number | null;
}

export class StockCountTotalsDto {
  @ApiProperty() lines: number;
  @ApiProperty() countedLines: number;
  @ApiProperty() expected: number;
  @ApiProperty() counted: number;
  @ApiProperty({ description: 'Σ|farq|' }) diffQuantity: number;
  @ApiProperty({ nullable: true, type: Number }) diffPercent: number | null;
  @ApiProperty() linesOverLimit: number;
  @ApiProperty({ description: 'SKU yoki jami farq 0,5% dan oshdi' })
  overLimit: boolean;
}

export class StockCountSummaryDto {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'INV-000001' }) number: string;
  @ApiProperty({ enum: StockCountKind }) kind: StockCountKind;
  @ApiProperty({ enum: StockCountStatus }) status: StockCountStatus;
  @ApiProperty() createdAt: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'null — avtomatik',
  })
  createdBy: string | null;
  @ApiProperty({ nullable: true, type: String }) closedAt: string | null;
  @ApiProperty({ nullable: true, type: String }) closedBy: string | null;
  @ApiProperty({ nullable: true, type: String }) closeReason: string | null;
  @ApiProperty({ nullable: true, type: String }) notifiedAt: string | null;
  @ApiProperty({ type: StockCountTotalsDto }) totals: StockCountTotalsDto;
}

export class StockCountDto extends StockCountSummaryDto {
  @ApiProperty({ type: [StockCountLineDto] }) lines: StockCountLineDto[];
}

export class StockCountPageDto {
  @ApiProperty({ type: [StockCountSummaryDto] }) items: StockCountSummaryDto[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
  @ApiProperty() totalPages: number;
}
