import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, Matches } from 'class-validator';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * BE-110 (TZ 6.11 SAYT-5): takroriy xarid — narx (BE-09 «takroriy» rejimi) va mijozni olib kelgan sotuvchiga ulush
 * (BE-22). Ega qarori (2026-12-23): 3%, birinchi xariddan 12 oy. Foiz — catalog-service sozlamasi, sukut 0 = o‘chiq
 * (takroriy rejim yoqilmaydi, eski xatti-harakat). Hujjat: docs/BE-110-TAKRORIY-XARID.md, yoqish — docs/BE-109-TAKRORIY-KAMPANIYA.md.
 */
export const REPEAT_PURCHASE_SHARE_PERCENT_ENV =
  'REPEAT_PURCHASE_SHARE_PERCENT';

/**
 * `catalog.order.snapshot*` javobidagi takroriy narx (so‘rovda `repeat: true` bo‘lsa va taklif bo‘lsa). Bir dona,
 * butun so‘m. Yo‘q — buyurtma odatiy narxda (ulush o‘chiq, qizil yoki arzon emas).
 */
export interface CatalogRepeatQuote {
  /** Takroriy narx (mijoz to‘laydi) — shu buyurtmaning tasdiqlangan narxi sifatida muhrlanadi. */
  price: number;
  /** Odatiy tasdiqlangan narx (shu rejimda). */
  normalPrice: number;
  /** Asl sotuvchi ulushi — buyurtma qatorining `affiliate_fee` i. */
  share: number;
  sharePercent: number;
  /** Takroriy narxdagi platforma xizmati (qoldiq). */
  platformService: number;
}

/** `order.status.changed` dagi takroriy xarid belgisi (faqat SITE buyurtmasida; eski hodisalarda yo‘q). */
export interface OrderRepeatPurchase {
  /** Mijozni olib kelgan sotuvchi — shu telefonning birinchi yetkazilgan buyurtmasi sotuvchisi [taklif]. */
  affiliateId: string;
  /** O‘sha birinchi yetkazilgan buyurtma. */
  firstOrderId: string;
  sharePercent: number;
}

/** gateway → finance: sotuvchi statistikasi «Takroriy xarid ulushi». */
export const FINANCE_REPEAT_SHARE_RPC = {
  /** FinanceRepeatShareQuery → RepeatShareStatsDto */
  STATS: 'finance.affiliate.repeat-share',
} as const;

export interface FinanceRepeatShareQuery {
  affiliateId: string;
  /** Toshkent kuni `YYYY-MM-DD` (yetkazilgan kun), ikkalasi ham kiradi; bo‘sh — butun davr. */
  from?: string;
  to?: string;
}

export class RepeatShareStatsDto {
  @ApiProperty({
    example: 4,
    description: 'Takroriy buyurtmalar soni (yetkazilgan; qaytarilganlari ham)',
  })
  orders: number;

  @ApiProperty({
    example: 18_000,
    description: 'Ulush yig‘indisi, so‘m (asl yozuvlar; qaytarilganlari ham)',
  })
  total: number;

  @ApiProperty({
    example: 6_000,
    description: 'HOLD — Elchi pulni o‘tkazmagan (mavjud qoidalar bo‘yicha)',
  })
  hold: number;

  @ApiProperty({ example: 6_000, description: 'AVAILABLE — yechishga tayyor' })
  available: number;

  @ApiProperty({
    example: 6_000,
    description: 'Qaytarilgan buyurtmalar ulushi (teskari yozuv bilan bekor)',
  })
  reversed: number;

  @ApiProperty({
    type: Number,
    example: 3,
    nullable: true,
    description:
      'Joriy ulush foizi emas — oxirgi takroriy buyurtmadagi foiz; buyurtma yo‘q bo‘lsa null',
  })
  lastSharePercent: number | null;
}

/** `GET /affiliate/stats/repeat-share` so‘rovi. */
export class RepeatShareQueryDto {
  @ApiPropertyOptional({
    example: '2027-01-01',
    description: 'Toshkent kuni (kiradi), yetkazilgan kun bo‘yicha',
  })
  @IsOptional()
  @Matches(DAY, { message: 'from: YYYY-MM-DD sana kerak' })
  from?: string;

  @ApiPropertyOptional({
    example: '2027-01-31',
    description: 'Toshkent kuni (kiradi), yetkazilgan kun bo‘yicha',
  })
  @IsOptional()
  @Matches(DAY, { message: 'to: YYYY-MM-DD sana kerak' })
  to?: string;
}
