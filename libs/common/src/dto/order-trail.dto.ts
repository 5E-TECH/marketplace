import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * BE-142 (FE-42 §5): buyurtma pul izi — `GET /admin/finance/orders/{number}/trail`.
 * Buyurtma ma’lumoti checkout dan, ledger yozuvlari va Elchi o‘tkazmasi moliyadan, ismlar identity va katalogdan;
 * gateway ularni bitta javobga yig‘adi. Faqat o‘qish.
 */
export const ORDER_TRAIL_RPC = {
  /** checkout: `{ orderId }` → `OrderTrailFacts`; buyurtma yo‘q — 404 `ORDER_NOT_FOUND`. */
  ORDER: 'checkout.admin.order-trail',
  /** finance: `{ orderId }` → `OrderTrailLedger` (yozuvi yo‘q buyurtmada bo‘sh ro‘yxatlar). */
  LEDGER: 'finance.order.trail',
} as const;

/** Raqam shakli noto‘g‘ri bo‘lsa 400 matni. */
export const ORDER_NUMBER_INVALID_MESSAGE =
  'Buyurtma raqami noto‘g‘ri: L-1071 yoki 1071 shaklida bo‘lsin';

/** `L-1071`, `l-1071` yoki `1071` → `1071`; boshqa shakl — null. */
export function parseOrderNumber(raw: unknown): string | null {
  const m = /^(?:[Ll]-)?([1-9]\d{0,17})$/.exec(String(raw ?? '').trim());
  return m ? m[1] : null;
}

/** checkout javobi: buyurtma faktlari (ismlarsiz, optovik nomi gateway da). */
export interface OrderTrailFacts {
  order: {
    id: string;
    number: string;
    status: string;
    productName: string | null;
    goodsAmount: number;
    markup: number;
    deliveryFee: number;
    sellerName: string | null;
    streamCode: string | null;
    deliveryMode: 'FULL' | 'PARTIAL' | 'FREE' | null;
    deliveryPoint: 'CENTER' | 'DOOR' | null;
    weightGrams: number | null;
    createdAt: string | null;
    deliveredAt: string | null;
    refusedAt: string | null;
    returnedAt: string | null;
    statusAt: string | null;
  };
  affiliateId: string | null;
  wholesalerId: string | null;
  streamId: string | null;
  /** Mijozga ko‘ringan yetkazish va narxga yashirilgan qism (`cash` uchun). */
  visibleDelivery: number;
  hiddenDelivery: number;
  /** BE-142: takroriy Elchi hodisalari (yozuv qo‘shilmagan), eskisi birinchi. */
  duplicates?: Array<{ at: string; eventId: string }>;
}

export interface OrderTrailLedgerEntry {
  id: string;
  journalKind: string;
  account: string;
  ownerId: string | null;
  streamId: string | null;
  lineKind: string;
  amount: number;
  state: string;
  reversesEntryId: string | null;
  createdAt: string;
  availableAt: string | null;
  reversedAt: string | null;
}

/** finance javobi. */
export interface OrderTrailLedger {
  /** Vaqt tartibida, texnik COD hisobi (COD_CLEARING) bilan birga. */
  entries: OrderTrailLedgerEntry[];
  balances: Array<{
    account: string;
    ownerId: string | null;
    available: number;
  }>;
  /** Elchi o‘tkazmasidagi oxirgi qator; o‘tkazma kelmagan bo‘lsa null. */
  remittance: {
    collected: number | null;
    elchiFee: number | null;
    refusalFee: number | null;
    paid: number | null;
    receivedAt: string;
  } | null;
}

export class OrderTrailOrderDto {
  @ApiProperty({ example: '1071' }) id!: string;
  @ApiProperty({ example: 'L-1071' }) number!: string;
  @ApiProperty({ example: 'SETTLED' }) status!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Elektr choynak',
    description: 'Birinchi tovar nomi; bir nechta bo‘lsa «… va yana N ta»',
  })
  productName!: string | null;
  @ApiProperty({
    example: 299000,
    description: 'Tovarlar summasi (yetkazishsiz), so‘m',
  })
  goodsAmount!: number;
  @ApiProperty({ example: 0, description: 'Sotuvchi ustamasi (jami), so‘m' })
  markup!: number;
  @ApiProperty({
    example: 30000,
    description: 'Mijoz to‘laydigan yetkazish, so‘m',
  })
  deliveryFee!: number;
  @ApiProperty({ nullable: true, type: String, example: 'Sherzod A.' })
  sellerName!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'm5t8kd' })
  streamCode!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'Namuna Savdo MChJ' })
  wholesalerName!: string | null;
  @ApiProperty({
    nullable: true,
    enum: ['FULL', 'PARTIAL', 'FREE'],
    example: 'PARTIAL',
    description: 'SEPARATE (yetkazish alohida) — FULL',
  })
  deliveryMode!: 'FULL' | 'PARTIAL' | 'FREE' | null;
  @ApiProperty({ nullable: true, enum: ['CENTER', 'DOOR'], example: 'CENTER' })
  deliveryPoint!: 'CENTER' | 'DOOR' | null;
  @ApiProperty({ nullable: true, type: Number, example: 1800 }) weightGrams!:
    number | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  createdAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  deliveredAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  refusedAt!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'Qaytgan tovar omborda baholangan vaqt',
  })
  returnedAt!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'Elchi o‘tkazmasi kelgan vaqt',
  })
  remittedAt!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'Hozirgi holatga o‘tgan vaqt',
  })
  statusAt!: string | null;
}

export class OrderTrailCashDto {
  @ApiProperty({ example: 329000, description: 'Elchi mijozdan yig‘gan' })
  collected!: number;
  @ApiProperty({ example: 40000 }) elchiFee!: number;
  @ApiProperty({ example: 30000 }) visibleDelivery!: number;
  @ApiProperty({ example: 10000 }) hiddenDelivery!: number;
  @ApiProperty({ example: 0 }) refusalFee!: number;
  @ApiProperty({ example: 289000, description: 'Elchi bizga o‘tkazgan' })
  remittance!: number;
}

export class OrderTrailEntryDto {
  @ApiProperty({ example: '5521' }) id!: string;
  @ApiProperty({ example: 'ORDER_DELIVERED' }) journalKind!: string;
  @ApiProperty({ example: 'AFFILIATE' }) account!: string;
  @ApiProperty({ nullable: true, type: String, example: '42' }) ownerId!:
    string | null;
  @ApiProperty({ nullable: true, type: String, example: 'Sherzod A.' })
  ownerName!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'm5t8kd' })
  streamCode!: string | null;
  @ApiProperty({ example: 'AFFILIATE_FEE' }) lineKind!: string;
  @ApiProperty({ example: 45000 }) amount!: number;
  @ApiProperty({
    enum: ['HOLD', 'AVAILABLE', 'REVERSED'],
    example: 'AVAILABLE',
  })
  state!: string;
  @ApiProperty({ nullable: true, type: String }) reversesEntryId!:
    string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  availableAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  reversedAt!: string | null;
}

export class OrderTrailDuplicateDto {
  @ApiProperty({ type: String, format: 'date-time' }) at!: string;
  @ApiProperty({ example: 'elchi:sold:1071' }) eventId!: string;
}

export class OrderTrailBalanceDto {
  @ApiProperty({ example: 'AFFILIATE' }) account!: string;
  @ApiProperty({ nullable: true, type: String, example: '42' }) ownerId!:
    string | null;
  @ApiProperty({ nullable: true, type: String, example: 'Sherzod A.' })
  ownerName!: string | null;
  @ApiProperty({
    example: 120000,
    description: 'Hisobning hozirgi mavjud qoldig‘i',
  })
  available!: number;
}

export class OrderTrailReceiptDto {
  @ApiProperty({ example: 'CH-0161' }) number!: string;
  @ApiProperty({ example: 329000 }) amount!: number;
  @ApiProperty({ type: String, format: 'date-time' }) issuedAt!: string;
  @ApiProperty({ nullable: true, type: String }) issuer!: string | null;
  @ApiProperty({ nullable: true, type: String }) fiscalSign!: string | null;
}

export class OrderTrailDto {
  @ApiProperty({ type: OrderTrailOrderDto }) order!: OrderTrailOrderDto;
  @ApiProperty({
    type: OrderTrailCashDto,
    nullable: true,
    description: 'Elchi o‘tkazmasi kelmagan bo‘lsa (yig‘ishda, yo‘lda) — null',
  })
  cash!: OrderTrailCashDto | null;
  @ApiProperty({
    type: [OrderTrailEntryDto],
    description: 'Vaqt tartibida; texnik COD hisobi (COD_CLEARING) kirmaydi',
  })
  entries!: OrderTrailEntryDto[];
  @ApiProperty({
    example: 0,
    description: 'Hamma yozuvlar yig‘indisi, COD_CLEARING bilan (TC4: doim 0)',
  })
  entriesTotal!: number;
  @ApiProperty({
    type: [OrderTrailDuplicateDto],
    description:
      'Takroriy Elchi hodisalari — hozircha doim bo‘sh (BE-142 ning 2-qismi)',
  })
  duplicates!: OrderTrailDuplicateDto[];
  @ApiProperty({
    type: [OrderTrailBalanceDto],
    description:
      'Shu buyurtma yozuvi bor egali hisoblar (sotuvchi, optovik, operator)',
  })
  balances!: OrderTrailBalanceDto[];
  @ApiPropertyOptional({
    type: OrderTrailReceiptDto,
    nullable: true,
    description: 'Chek ma’lumoti backendda saqlanmaydi — hozircha null',
  })
  receipt!: OrderTrailReceiptDto | null;
}
