import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { IsLeadBigintId } from './lead.dto';
import { WholesalerStockLotReturnRequestDto } from './lot-return-request.dto';

/**
 * BE-98 (TZ 6.6 OMB-8): 90 kundan beri sotilmagan tovar — optovikka haftalik ro‘yxat va «qaytarib olish» taklifi.
 *
 * Ta’rif [taklif, ega tasdiqlaydi]: partiya (qabul qilingan postavka qatori) «sotilmayapti», agar
 * - qoldig‘i bor va sotuvda (`GET /wholesaler/stock/lots` dagi `ON_SALE` — muddati sabab sotuvdan chiqqani BE-58 xabarida);
 * - qabulidan `STALE_LOT_DAYS` kun o‘tgan va shu SKU (variant) ning oxirgi sotuvidan ham `STALE_LOT_DAYS` kun o‘tgan
 *   (sotuv bo‘lmagan bo‘lsa — faqat qabul). Ya’ni sotuvsiz kunlar = bugun − max(qabul kuni, oxirgi sotuv kuni) ≥ 90.
 * Sotuv — omborda Elchi’ga topshirish (`COMMIT` harakati): inventory dagi SKU sotuvining yagona belgisi; partiyalar bir
 * SKU da almashinuvchan (chiqim eski / muddati yaqin partiyadan), shuning uchun sotuv SKU bo‘yicha sanaladi. Kunlar
 * Toshkent kuni bilan.
 *
 * «Qaytarib olish» — mavjud so‘rov yo‘li (BE-25/BE-57): `POST /wholesaler/stock/lots/{id}/return-request`, `id` —
 * ro‘yxatdagi `id`. Yangi qaytarish oqimi yo‘q.
 */
export const STALE_LOT_DAYS = 90;

/** Haftalik xabardagi partiyalar chegarasi (qolgani soni bilan — `lotCount`) [taklif]. */
export const STALE_LOTS_EVENT_LINES = 50;

/** Optovik ro‘yxati chegarasi — `GET /wholesaler/stock/lots` bilan bir xil [taklif]. */
export const WHOLESALER_STALE_LOTS_LIMIT = 500;

export const STALE_LOTS_RPC = {
  /** inventory: optovikning sotilmayotgan partiyalari (gateway JWT dagi optovikni beradi). */
  WHOLESALER: 'inventory.wholesaler.stale-lots',
  /** inventory: admin ro‘yxati — hamma optovik, filtr va sahifa bilan. */
  ADMIN_LIST: 'inventory.admin.stale-lots',
  /** inventory: haftalik xabarni hozir ishga tushirish (cron bilan bir xil, yetakchi qulf ostida; hafta takrori — xabarsiz). */
  NOTIFY: 'inventory.admin.stale-lots.notify',
} as const;

/**
 * BE-98: inventory → notification (outbox) — optovikning shu haftadagi sotilmayotgan partiyalari ro‘yxati. Optovikka
 * haftasiga bitta: `eventId` = `stale-lots:<optovik>:<hafta dushanbasi>`; partiya bir haftada bir marta
 * (`inventory.stale_lot_notice`). Ochiq qaytarib olish so‘rovi bor partiya xabarga kirmaydi.
 */
export const STALE_LOTS_WEEKLY_EVENT = 'inventory.lot.stale-weekly';

export interface StaleLotsWeeklyEventLot {
  /** Kabinet partiyasi — postavka qatori ID si (`return-request` yo‘li shu bilan). */
  lotId: string;
  /** Postavka raqami `PS-…`. */
  lotNumber: string;
  productId: string;
  productName: string;
  sku: string;
  batch: string | null;
  onHand: number;
  /** `YYYY-MM-DD` (Toshkent) */
  receivedOn: string;
  /** `YYYY-MM-DD` (Toshkent); SKU hali sotilmagan — null. */
  lastSaleOn: string | null;
  daysWithoutSale: number;
}

export interface StaleLotsWeeklyEvent {
  /** `stale-lots:<wholesalerId>:<weekStart>` — optovikka haftasiga bitta hodisa. */
  eventId: string;
  wholesalerId: string;
  /** Hafta dushanbasi `YYYY-MM-DD` (Toshkent). */
  weekStart: string;
  staleDays: number;
  /** Xabardagi jami partiya va dona (`lots` — ko‘pi bilan `STALE_LOTS_EVENT_LINES` ta, eng uzoq sotilmagani avval). */
  lotCount: number;
  quantity: number;
  lots: StaleLotsWeeklyEventLot[];
}

/** Haftalik ish natijasi (`STALE_LOTS_RPC.NOTIFY` javobi). */
export class StaleLotsNotifyResultDto {
  @ApiProperty({
    example: true,
    description:
      'false — boshqa nusxa (yoki cron) shu payt ishlayapti, hech narsa yozilmadi',
  })
  ran: boolean;

  @ApiProperty({ example: '2026-12-14', description: 'Hafta dushanbasi' })
  weekStart: string;

  @ApiProperty({
    example: 2,
    description:
      'Shu ishda xabar yozilgan optovik soni (bu hafta xabar olgani qayta sanalmaydi — 0)',
  })
  wholesalers: number;

  @ApiProperty({ example: 5, description: 'Shu ishda xabarga kirgan partiya' })
  lots: number;
}

export class WholesalerStaleLotsQueryDto {
  @ApiPropertyOptional({
    example: '511',
    description:
      'Faqat shu mahsulot partiyalari. Boshqa optovik mahsuloti — bo‘sh ro‘yxat',
  })
  @IsOptional()
  @IsLeadBigintId('productId')
  productId?: string;
}

export class WholesalerStaleLotDto {
  @ApiProperty({
    example: '348',
    description:
      'Kabinet partiyasi — postavka qatori ID si (`GET /wholesaler/stock/lots` dagi `id`). «Qaytarib olish» — `POST /wholesaler/stock/lots/{id}/return-request`',
  })
  id: string;

  @ApiProperty({ example: 'PS-000120', description: 'Postavka raqami' })
  number: string;

  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description:
      'Ombor partiyasi (muddat kuzatiladigan tovarda), aks holda null',
  })
  stockLotId: string | null;

  @ApiProperty({ nullable: true, type: String, example: 'P-2026-08' })
  batch: string | null;

  @ApiProperty({ example: '511' }) productId: string;
  @ApiProperty({ example: 'Termos 1 l' }) productName: string;
  @ApiProperty({ example: 'TRM-1L' }) sku: string;
  @ApiProperty({ example: '1311' }) variantId: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2026-08-20T06:40:00.000Z',
  })
  receivedAt: Date;

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    example: null,
    description:
      'SKU ning oxirgi sotuvi (Elchi’ga topshirish) — hamma partiyalari bo‘yicha; hali sotilmagan — null',
  })
  lastSaleAt: Date | null;

  @ApiProperty({
    example: 121,
    description:
      'Sotuvsiz kunlar: bugun − max(qabul kuni, oxirgi sotuv kuni), Toshkent kuni; ro‘yxatda ≥ 90',
  })
  daysWithoutSale: number;

  @ApiProperty({
    example: 40,
    description:
      'Partiya qoldig‘i — `GET /wholesaler/stock/lots` dagi `onHand` bilan bir hisob (qaytarib olish so‘rovi 1…onHand)',
  })
  onHand: number;

  @ApiProperty({
    example: 40,
    description:
      'BE-118: partiyaning omborda turgan jami donasi — pullik saqlash shu songa. `onHand` ga teng (u ham hamma yacheykalardagi bo‘laklar yig‘indisi)',
  })
  totalOnHand: number;

  @ApiProperty({ nullable: true, type: String, example: null })
  expiryDate: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    example: '2026-12-14T04:00:00.000Z',
    description:
      'Shu partiya kirgan oxirgi haftalik xabar vaqti; hali xabar bo‘lmagan — null',
  })
  notifiedAt: Date | null;

  @ApiProperty({
    nullable: true,
    type: WholesalerStockLotReturnRequestDto,
    example: null,
    description:
      'Ochiq qaytarib olish so‘rovi (`REQUESTED`/`SCHEDULED`) — «so‘rov yuborilgan»; bunday partiya haftalik xabarga kirmaydi',
  })
  returnRequest: WholesalerStockLotReturnRequestDto | null;
}

export class WholesalerStaleLotsDto {
  @ApiProperty({
    example: STALE_LOT_DAYS,
    description: 'Necha kun sotuvsiz — ro‘yxatga kiradi',
  })
  staleDays: number;

  @ApiProperty({
    type: [WholesalerStaleLotDto],
    description: 'Eng uzoq sotilmagani tepada, 500 tagacha',
  })
  items: WholesalerStaleLotDto[];
}

export class AdminStaleLotsQueryDto {
  @ApiPropertyOptional({ example: '15', description: 'Optovik ID si' })
  @IsOptional()
  @IsLeadBigintId('wholesalerId')
  wholesalerId?: string;

  @ApiPropertyOptional({ example: '511', description: 'Mahsulot ID si' })
  @IsOptional()
  @IsLeadBigintId('productId')
  productId?: string;

  @ApiPropertyOptional({ example: 1, default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ example: 20, default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class AdminStaleLotDto extends WholesalerStaleLotDto {
  @ApiProperty({ example: '15' }) wholesalerId: string;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Termos Savdo',
    description: 'Katalogdan; javob bermasa null',
  })
  wholesalerName: string | null;
}

export class AdminStaleLotPageDto {
  @ApiProperty({ example: STALE_LOT_DAYS }) staleDays: number;
  @ApiProperty({ type: [AdminStaleLotDto] }) items: AdminStaleLotDto[];
  @ApiProperty({ example: 1 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
}
