import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * BE-59 (TZ 6.6 OMB-2): ombor SKU va yacheykalari — yacheyka ma’lumotnomasi, kod skani (SKU, shtrix-kod yoki
 * yacheyka), yacheykadan yacheykaga ko‘chirish va SKU yorlig‘i (Code128, termo 100×60 mm — ega qarori 2026-12-22).
 *
 * Joylashuv modeli: `stock.cell` — SKU ning asosiy yacheykasi (BE-17 qabulda yoziladi); boshqa yacheykalardagi dona
 * `inventory.stock_cell` da. Asosiy yacheykadagi dona = omborda − boshqa yacheykalar (qoldiq o‘zgarishi — chiqim,
 * tuzatish, qaytish — joyni bilmaydi, shuning uchun asosiy yacheykaga tushadi) [taklif].
 */
export const WAREHOUSE_SKU_RPC = {
  /** Kod skani: avval yacheyka, keyin SKU / shtrix-kod (catalog). */
  LOOKUP: 'inventory.warehouse.sku-lookup',
  MOVE: 'inventory.warehouse.sku-move',
  LABEL: 'inventory.warehouse.sku-label',
  CELLS_LIST: 'inventory.warehouse.cells-list',
  CELL_CREATE: 'inventory.warehouse.cell-create',
  CELL_UPDATE: 'inventory.warehouse.cell-update',
  LABEL_SETTINGS_GET: 'inventory.warehouse.label-settings-get',
  LABEL_SETTINGS_SET: 'inventory.warehouse.label-settings-set',
} as const;

/** inventory → catalog: SKU yoki shtrix-kod bo‘yicha aniq qidiruv (o‘chirilmagan variantlar). */
export const CATALOG_VARIANT_BY_CODE = 'catalog.variant.by-code';

export interface CatalogVariantByCode {
  variantId: string;
  productId: string;
  productName: string;
  variantName: string | null;
  sku: string;
  barcode: string | null;
  wholesalerId: string;
}

/** Yacheyka kodi: harf yoki raqam bilan boshlanadi, keyin harf, raqam, `-` (BE-17 qabuldagi qoida); katta harfda saqlanadi. */
export const WAREHOUSE_CELL_CODE = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
export const WAREHOUSE_ZONE = /^[A-Za-z0-9][A-Za-z0-9 -]{0,31}$/;

/** Yorliq o‘lchami (mm): sukut — termo 100×60 (ega qarori); chegaralar [taklif]. */
export const SKU_LABEL_DEFAULT = { widthMm: 100, heightMm: 60 } as const;
export const SKU_LABEL_LIMITS = { min: 30, max: 150 } as const;
/** Bir so‘rovda nusxalar chegarasi [taklif]. */
export const SKU_LABEL_MAX_COPIES = 100;
/** Kod skanida oxirgi harakatlar soni [taklif]. */
export const SKU_LOOKUP_MOVEMENTS = 10;
/** Harakat jurnalida yacheyka ko‘chirishi (`TRANSFER`, qoldiq o‘zgarmaydi). */
export const CELL_MOVE_REFERENCE = 'CELL_MOVE';

const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;
const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class WarehouseCellCreateDto {
  @ApiProperty({
    example: 'A-01',
    description: 'Yacheyka kodi (katta harfga o‘tkaziladi), takrori — 409',
  })
  @Transform(upper)
  @IsString()
  @Matches(WAREHOUSE_CELL_CODE, {
    message: 'Yacheyka kodi: harf, raqam va «-», 32 belgigacha (masalan A-01)',
  })
  code: string;

  @ApiPropertyOptional({
    example: 'A',
    description: 'Zona; berilmasa — koddagi birinchi «-» gacha qism',
  })
  @IsOptional()
  @Transform(upper)
  @IsString()
  @Matches(WAREHOUSE_ZONE, { message: 'Zona: harf, raqam, 32 belgigacha' })
  zone?: string;
}

export class WarehouseCellUpdateDto {
  @ApiPropertyOptional({
    example: 'A-02',
    description:
      'Yangi kod — SKU larning asosiy yacheykasi ham yangilanadi; takrori — 409',
  })
  @IsOptional()
  @Transform(upper)
  @IsString()
  @Matches(WAREHOUSE_CELL_CODE, {
    message: 'Yacheyka kodi: harf, raqam va «-», 32 belgigacha (masalan A-01)',
  })
  code?: string;

  @ApiPropertyOptional({ example: 'A' })
  @IsOptional()
  @Transform(upper)
  @IsString()
  @Matches(WAREHOUSE_ZONE, { message: 'Zona: harf, raqam, 32 belgigacha' })
  zone?: string;

  @ApiPropertyOptional({
    example: false,
    description: 'false — yangi joylash va qabul bu yacheykaga bo‘lmaydi',
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class WarehouseCellsQueryDto {
  @ApiPropertyOptional({ example: 'A-0', description: 'Kod bo‘yicha qidiruv' })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(32)
  search?: string;

  @ApiPropertyOptional({ example: 'A' })
  @IsOptional()
  @Transform(upper)
  @IsString()
  @MaxLength(32)
  zone?: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @Transform(({ value }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  active?: boolean;

  @ApiPropertyOptional({ example: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ example: 50, default: 50, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class WarehouseSkuLookupQueryDto {
  @ApiPropertyOptional({
    enum: ['sku', 'cell'],
    description:
      'Kod turi aniq bo‘lsa; berilmasa — avval yacheyka, keyin SKU/shtrix-kod',
  })
  @IsOptional()
  @IsIn(['sku', 'cell'])
  type?: 'sku' | 'cell';
}

export class WarehouseSkuMoveDto {
  @ApiProperty({ example: 'A-01', description: 'Qaysi yacheykadan' })
  @Transform(upper)
  @IsString()
  @Matches(WAREHOUSE_CELL_CODE, { message: 'fromCell — yacheyka kodi' })
  fromCell: string;

  @ApiProperty({ example: 'B-02', description: 'Qaysi yacheykaga (faol)' })
  @Transform(upper)
  @IsString()
  @Matches(WAREHOUSE_CELL_CODE, { message: 'toCell — yacheyka kodi' })
  toCell: string;

  @ApiProperty({ example: 10, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  quantity: number;

  @ApiPropertyOptional({
    example: '42',
    description:
      'Partiya (muddatli tovar): shu partiya ham yangi yacheykaga o‘tadi (qisman bo‘lsa — partiya ikkiga bo‘linadi)',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[1-9]\d{0,18}$/, { message: 'lotId — musbat butun son' })
  lotId?: string;
}

export class WarehouseSkuLabelQueryDto {
  @ApiPropertyOptional({ example: 1, default: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SKU_LABEL_MAX_COPIES)
  copies?: number;

  @ApiPropertyOptional({
    example: 'A-01',
    description: 'Yorliqdagi yacheyka; berilmasa — SKU ning asosiy yacheykasi',
  })
  @IsOptional()
  @Transform(upper)
  @IsString()
  @Matches(WAREHOUSE_CELL_CODE, { message: 'cell — yacheyka kodi' })
  cell?: string;
}

export class SkuLabelSettingsDto {
  @ApiProperty({ example: 100, minimum: 30, maximum: 150 })
  @Type(() => Number)
  @IsInt()
  @Min(SKU_LABEL_LIMITS.min)
  @Max(SKU_LABEL_LIMITS.max)
  widthMm: number;

  @ApiProperty({ example: 60, minimum: 30, maximum: 150 })
  @Type(() => Number)
  @IsInt()
  @Min(SKU_LABEL_LIMITS.min)
  @Max(SKU_LABEL_LIMITS.max)
  heightMm: number;
}

export interface WarehouseCellView {
  id: string;
  code: string;
  zone: string | null;
  isActive: boolean;
  /** Yacheykadagi jami dona (hamma SKU). */
  quantity: number;
  /** Yacheykadagi SKU soni (dona > 0). */
  skuCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface WarehouseCellPage {
  items: WarehouseCellView[];
  total: number;
  page: number;
  limit: number;
}

export interface WarehouseSkuCellQty {
  code: string;
  zone: string | null;
  quantity: number;
  /** SKU ning asosiy yacheykasi (qabulda yozilgan / yig‘ish ro‘yxatidagi). */
  primary: boolean;
}

export interface WarehouseSkuLot {
  id: string;
  batch: string | null;
  expiryDate: string;
  sellableUntil: string;
  quantity: number;
  /** Partiya yacheykasi; null — asosiy yacheykada. */
  cell: string | null;
  /** Muddati sabab sotuvdan chiqqan (OMB-3). */
  blocked: boolean;
}

export interface WarehouseSkuMovement {
  id: string;
  type: string;
  quantity: number;
  onHandAfter: number;
  reason: string | null;
  referenceType: string | null;
  referenceId: string | null;
  actorId: string | null;
  createdAt: string;
}

export interface WarehouseSkuView {
  variantId: string;
  productId: string | null;
  productName: string | null;
  variantName: string | null;
  sku: string | null;
  barcode: string | null;
  /** Yig‘ish skaneri taniydigan kod (BE-19: shtrix-kod bo‘lsa — u, bo‘lmasa SKU); yorliqda shu. */
  scanCode: string | null;
  onHand: number;
  reserved: number;
  /** Muddati sabab sotuvdan chiqqan dona. */
  blocked: number;
  available: number;
  cell: string | null;
  cells: WarehouseSkuCellQty[];
  lots: WarehouseSkuLot[];
  movements: WarehouseSkuMovement[];
}

export interface WarehouseCellItem {
  variantId: string;
  productName: string | null;
  sku: string | null;
  quantity: number;
  primary: boolean;
  lots: WarehouseSkuLot[];
}

export type WarehouseCodeLookup =
  | { type: 'SKU'; code: string; sku: WarehouseSkuView }
  | {
      type: 'CELL';
      code: string;
      cell: WarehouseCellView;
      items: WarehouseCellItem[];
    };
