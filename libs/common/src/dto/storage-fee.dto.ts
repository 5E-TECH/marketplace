import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

/**
 * BE-118 (TZ 6.6 OMB-9; ega qarori 2026-12-23): 90 kundan beri sotilmagan tovar uchun pullik saqlash — bir dona, kuniga
 * so‘mda (`FinanceSettingKey.STORAGE_FEE_PER_UNIT_DAY`; kiritilmagan yoki 0 — o‘chiq).
 *
 * inventory har kuni partiyalarni BE-98 ta’rifi (`STALE_LOT_DAYS`) bilan sanaydi va optovik bo‘yicha bitta hodisa
 * yuboradi; finance shu kun boshida (00:00 Toshkent) amalda bo‘lgan narx bilan optovik hisobidan yechadi. Hodisada narx
 * yo‘q: summa moliyada, bir kun uchun doim bir xil chiqadi — hodisa kech yoki qayta kelsa ham.
 */
export const STORAGE_DAILY_EVENT = 'inventory.storage.daily';

/** Bir dona, kuniga — eng ko‘p so‘m [taklif]: ortiqcha nol yozib yuborishdan himoya. */
export const STORAGE_FEE_MAX = 100_000;

export interface StorageDailyEventLot {
  /** Kabinet partiyasi — postavka qatori ID si (`GET /wholesaler/stock/stale-lots` dagi `id`). */
  lotId: string;
  /** Postavka raqami `PS-…`. */
  lotNumber: string;
  productId: string;
  productName: string;
  sku: string;
  /** Shu kuni omborda turgan dona (band qilingani ham). */
  quantity: number;
}

export interface StorageDailyEvent {
  /** `storage:<wholesalerId>:<day>` — optovikka kuniga bitta. */
  eventId: string;
  wholesalerId: string;
  /** Saqlangan kun `YYYY-MM-DD` (Toshkent). */
  day: string;
  staleDays: number;
  /** Hamma partiyalar (chegarasiz) — pul shu ro‘yxatdan hisoblanadi. */
  lots: StorageDailyEventLot[];
}

/** Optovik va kun — hodisa ID si va ledger jurnali manbasi (`reference_id`). */
export const storageReference = (wholesalerId: string, day: string): string =>
  `storage:${wholesalerId}:${day}`;

export const WHOLESALER_SERVICES_RPC = {
  /** finance: optovikka ko‘rsatilgan xizmatlar (gateway JWT dagi optovikni beradi). */
  LIST: 'finance.wholesaler.services',
} as const;

/** Optovikdan haq olinadigan xizmat turi. */
export enum WholesalerServiceType {
  STORAGE = 'STORAGE',
}

/** Aktdagi «saqlash xizmati» qatori: bitta partiya, bir xil dona va narx bilan turgan kunlar. */
export class SettlementStorageLineDto {
  @ApiProperty({
    example: '348',
    description: 'Partiya — `GET /wholesaler/stock/stale-lots` dagi `id`',
  })
  lotId: string;

  @ApiProperty({ example: 'PS-000120', description: 'Postavka raqami' })
  lotNumber: string;

  @ApiProperty({ example: '511' }) productId: string;
  @ApiProperty({ example: 'Termos 1 l' }) productName: string;
  @ApiProperty({ example: 'TRM-1L' }) sku: string;

  @ApiProperty({ example: '2027-01-04', description: 'Birinchi kun' })
  from: string;

  @ApiProperty({ example: '2027-01-10', description: 'Oxirgi kun' })
  to: string;

  @ApiProperty({
    example: 7,
    description: 'Haq olingan kunlar soni (oraliqda bo‘sh kun bo‘lishi mumkin)',
  })
  days: number;

  @ApiProperty({ example: 100, description: 'Kuniga dona' }) quantity: number;
  @ApiProperty({ example: 50, description: 'Bir dona, kuniga — so‘m' })
  unitPrice: number;

  @ApiProperty({
    example: 35_000,
    description: 'quantity × days × unitPrice, so‘m',
  })
  amount: number;
}

export class WholesalerServicesQueryDto {
  @ApiPropertyOptional({
    example: '12',
    description:
      'Faqat shu aktga kirganlari (akt `id` si); `amount` — aktdagi `storageAmount` ga teng',
  })
  @IsOptional()
  @Matches(/^[1-9]\d{0,18}$/, { message: 'settlementId musbat son bo‘lsin' })
  settlementId?: string;

  @ApiPropertyOptional({
    example: '2027-01-01',
    description: 'Shu kundan (Toshkent)',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from: YYYY-MM-DD sana kerak' })
  from?: string;

  @ApiPropertyOptional({
    example: '2027-01-31',
    description: 'Shu kungacha, o‘zi ham kiradi',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to: YYYY-MM-DD sana kerak' })
  to?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/** Ichki: gateway → finance. */
export type WholesalerServicesInput = WholesalerServicesQueryDto & {
  wholesalerId: string;
};

export class WholesalerServiceLotDto {
  @ApiProperty({ example: '348' }) lotId: string;
  @ApiProperty({ example: 'PS-000120' }) lotNumber: string;
  @ApiProperty({ example: '511' }) productId: string;
  @ApiProperty({ example: 'Termos 1 l' }) productName: string;
  @ApiProperty({ example: 'TRM-1L' }) sku: string;
  @ApiProperty({ example: 100 }) quantity: number;
  @ApiProperty({ example: 5_000 }) amount: number;
}

export class WholesalerServiceSettlementDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty({ example: 'AS-000012' }) number: string;
}

/** Xizmatlar ro‘yxati qatori: bitta kun. */
export class WholesalerServiceDto {
  @ApiProperty({ enum: WholesalerServiceType }) type: WholesalerServiceType;
  @ApiProperty({ example: '2027-01-04', description: 'Kun (Toshkent)' })
  day: string;

  @ApiProperty({ example: 100, description: 'Shu kuni haq olingan dona' })
  quantity: number;

  @ApiProperty({ example: 50, description: 'Bir dona, kuniga — so‘m' })
  unitPrice: number;

  @ApiProperty({ example: 5_000, description: 'quantity × unitPrice, so‘m' })
  amount: number;

  @ApiProperty({
    type: WholesalerServiceSettlementDto,
    nullable: true,
    description: 'Kirgan akti; hali aktga kirmagan — null',
  })
  settlement: WholesalerServiceSettlementDto | null;

  @ApiProperty({ type: [WholesalerServiceLotDto] })
  lots: WholesalerServiceLotDto[];
}

export class WholesalerServicesDto {
  @ApiProperty({
    example: 50,
    nullable: true,
    type: Number,
    description:
      'Bugun amaldagi narx: bir dona, kuniga — so‘m; null — pullik saqlash o‘chiq',
  })
  unitPrice: number | null;

  @ApiProperty({
    example: 90,
    description: 'Necha kun sotuvsiz tovar uchun olinadi (BE-98 ro‘yxati)',
  })
  staleDays: number;

  @ApiProperty({
    example: 35_000,
    description: 'Filtrdagi hamma kunlar jami (sahifa emas), so‘m',
  })
  amount: number;

  @ApiProperty({
    example: 5_000,
    description: 'Shundan hali aktga kirmagani, so‘m',
  })
  notInActAmount: number;

  @ApiProperty({
    type: [WholesalerServiceDto],
    description: 'Yangi kun tepada',
  })
  items: WholesalerServiceDto[];

  @ApiProperty({ example: 7, description: 'Kunlar soni' }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}
