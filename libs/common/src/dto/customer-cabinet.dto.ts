import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsObject,
  IsOptional,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { PHONE_UZ_PATTERN, type LeadStatus } from './lead.dto';
import type { LeadOrderStatus } from './order-events.dto';
import { SiteConfirmMode, SiteOrderDto } from './storefront.dto';

/**
 * BE-107 (TZ 6.11 SAYT-3): mijoz kabineti. Mijoz identity foydalanuvchisi emas (T01:140) — kabinet egasi SMS kod bilan
 * tasdiqlangan telefon raqami.
 */

/** Ichki RPC nomlari. `phone` doim gateway da mijoz tokenidan olinadi, so‘rovdan emas. */
export const CUSTOMER_CABINET_RPC = {
  /** gateway → identity: SMS kod yuborish. */
  OTP_SEND: 'identity.customer.otp.send',
  /** gateway → identity: kodni tekshirish → mijoz tokeni. */
  OTP_VERIFY: 'identity.customer.otp.verify',
  /** gateway → lead: raqamning arizalari (sahifalab). */
  LEADS: 'lead.customer.list',
  /** gateway → lead: bitta ariza; boshqa raqamniki — 404. */
  LEAD: 'lead.customer.get',
  /** gateway → lead: «Qayta buyurtma» → sayt lidi (BE-34). */
  REPEAT: 'lead.customer.repeat',
  /** gateway → checkout: shu arizalarning buyurtmalari (raqam yana tekshiriladi). */
  ORDERS: 'checkout.customer.orders',
} as const;

/**
 * SMS kod maqsadi. Ochiq `OtpPurpose` ga qo‘shilmaydi: `/auth/otp/*` bilan olingan kod mijoz kabinetida, mijoz kodi esa
 * sotuvchi va optovik kirishida ishlamaydi; xato hisobi va blok ham alohida.
 */
export const CUSTOMER_OTP_PURPOSE = 'CUSTOMER_LOGIN';

/**
 * Bitta raqamga SMS kod chegarasi [taklif]: daqiqasiga 1 ta, sutkasiga 10 ta. Yo‘l ochiq va har raqamga SMS yuboradi:
 * IP chegarasi ko‘p IP dan kelgan SMS toshqinini va kodni kunlab taxmin qilishni to‘xtatmaydi.
 */
export const CUSTOMER_OTP_SEND_LIMITS: ReadonlyArray<{
  windowSeconds: number;
  max: number;
}> = [
  { windowSeconds: 60, max: 1 },
  { windowSeconds: 86_400, max: 10 },
];

/** 409: shu tovar bo‘yicha arizalar 24 soatda 3 marta rad etilgan (10-qoida spam to‘sig‘i, BE-141) — qo‘ng‘iroq qilinmaydi. */
export const CUSTOMER_REPEAT_REJECTED = 'ORDER_RECENTLY_REJECTED';

const PHONE_MESSAGE = {
  message: 'phone +998XXXXXXXXX formatida bo‘lishi kerak',
};

export class CustomerOtpSendDto {
  @ApiProperty({ example: '+998901234567' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @Matches(PHONE_UZ_PATTERN, PHONE_MESSAGE)
  phone: string;
}

export class CustomerOtpVerifyDto extends CustomerOtpSendDto {
  @ApiProperty({ example: '305918' })
  @Matches(/^\d{6}$/, { message: 'code 6 raqamdan iborat' })
  code: string;
}

export class CustomerSessionDto {
  @ApiProperty({
    description:
      'Mijoz tokeni — faqat `/customer/*` yo‘llarida (`Authorization: Bearer`). Boshqa yo‘llarda 401',
  })
  accessToken: string;
  @ApiProperty({
    example: 3600,
    description:
      'Token necha soniya amal qiladi. Yangilash yo‘q — muddat tugasa SMS kod bilan qayta kiriladi',
  })
  expiresIn: number;
}

/** Mijozga ko‘rinadigan holat: ichki pul va ombor holatlari (REMITTED, SETTLED, RETURNED_GRADED) alohida aytilmaydi. */
export enum CustomerOrderStatus {
  /** Ariza qabul qilindi, hali tasdiqlanmagan. */
  PENDING = 'PENDING',
  CONFIRMED = 'CONFIRMED',
  /** Omborda yig‘ilmoqda. */
  PREPARING = 'PREPARING',
  IN_TRANSIT = 'IN_TRANSIT',
  DELIVERED = 'DELIVERED',
  RETURN_REQUESTED = 'RETURN_REQUESTED',
  /** Posilka olinmadi yoki qaytarildi. */
  RETURNED = 'RETURNED',
  CANCELLED = 'CANCELLED',
  /** Operator mijoz bilan bog‘lana olmadi. */
  NO_CONTACT = 'NO_CONTACT',
}

export class CustomerOrdersQueryDto {
  @ApiPropertyOptional({ type: Number, example: 1, default: 1, maximum: 1000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  page: number = 1;

  @ApiPropertyOptional({ type: Number, example: 20, default: 20, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 20;
}

export class CustomerOrderItemDto {
  @ApiProperty({ example: '12' }) productId: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'Simsiz quloqchin X1',
    description:
      'null — nom hozir olinmadi (faqat `orderNumber` null bo‘lganda)',
  })
  name: string | null;
  @ApiProperty({ example: 1 }) quantity: number;
  @ApiProperty({ example: 249000, description: 'Bir dona narxi, so‘m' })
  unitPrice: number;
  @ApiProperty({ example: 249000 }) lineTotal: number;
}

export class CustomerOrderParcelDto {
  @ApiProperty({
    type: String,
    nullable: true,
    example: '880145',
    description:
      'Elchi trek raqami (SMS dagi bilan bir xil); null — posilka hali ochilmagan',
  })
  trackingNumber: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'https://elchi.uz/track/880145',
  })
  trackingUrl: string | null;
}

/**
 * Mijozning bitta buyurtmasi. Sotuvchi, optovik, bazaviy va tasdiqlangan narx, haq va taqsimot yo‘q (TC4). Ism va
 * manzil ham yo‘q [taklif]: raqam operatorda boshqa odamga o‘tgan bo‘lishi mumkin.
 */
export class CustomerOrderDto {
  @ApiProperty({
    example: '7001',
    description:
      'Ariza raqami — `POST /storefront/orders` javobidagi `leadId` bilan bir xil; `:id` shu',
  })
  id: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'L-1284',
    description: 'Buyurtma raqami (SMS dagi); null — buyurtma hali ochilmagan',
  })
  orderNumber: string | null;
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2026-12-22T10:00:00.000Z',
  })
  createdAt: string;
  @ApiProperty({
    enum: CustomerOrderStatus,
    example: CustomerOrderStatus.IN_TRANSIT,
  })
  status: CustomerOrderStatus;
  @ApiProperty({ type: [CustomerOrderItemDto] }) items: CustomerOrderItemDto[];
  @ApiProperty({
    example: 249000,
    description: 'Tovarlar jami, so‘m (yetkazishsiz)',
  })
  itemsAmount: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 30000,
    description: 'Yetkazish, so‘m; null — buyurtma hali ochilmagan',
  })
  deliveryFee: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 279000,
    description:
      'Jami to‘lanadigan summa, so‘m; null — buyurtma hali ochilmagan',
  })
  totalAmount: number | null;
  @ApiProperty({
    type: [CustomerOrderParcelDto],
    description:
      'Posilkalar (og‘ir buyurtmada ikkita bo‘lishi mumkin); buyurtma ochilmagan bo‘lsa bo‘sh',
  })
  parcels: CustomerOrderParcelDto[];
}

export class CustomerOrdersPageDto {
  @ApiProperty({ type: [CustomerOrderDto] }) items: CustomerOrderDto[];
  @ApiProperty({ example: 2 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}

/** Yetkazish ma’lumoti — sayt buyurtmasi (BE-34) bilan bir xil qoida. */
export class CustomerRepeatContactDto extends PickType(SiteOrderDto, [
  'name',
  'regionSoato',
  'districtSoato',
  'addressLine',
  'whereDeliver',
] as const) {}

/** `POST /customer/orders/:id/repeat`: tovarlar — o‘sha buyurtmadan, telefon — tokendan. */
export class RepeatCustomerOrderDto extends PickType(SiteOrderDto, [
  'confirmMode',
  'consentVersion',
  'deviceId',
] as const) {
  @ApiPropertyOptional({
    type: CustomerRepeatContactDto,
    description:
      'Ism va manzil. Berilmasa — o‘sha buyurtmadagi manzil olinadi va tasdiqlash doim CALL: operator manzilni mijoz ' +
      'bilan tekshiradi',
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => CustomerRepeatContactDto)
  contact?: CustomerRepeatContactDto;
}

export class CustomerOrderRepeatedDto {
  @ApiProperty({
    example: '7050',
    description: 'Ariza raqami — `GET /customer/orders/:id` uchun',
  })
  id: string;
  @ApiProperty({
    enum: SiteConfirmMode,
    description: 'Haqiqiy tasdiqlash usuli (BE-34 qoidalari)',
  })
  confirmMode: SiteConfirmMode;
  @ApiProperty({
    example: false,
    description:
      'true — ochiq ariza yoki buyurtma bor: yangisi ochilmadi, `id` — o‘shaniki; yuborilgan `contact` unga qo‘llanmaydi',
  })
  merged: boolean;
}

/** lead-service javobidagi ariza (ichki). Sotuvchi, sahifa, ism va manzil bu yerga ham chiqarilmaydi. */
export interface CustomerLeadRow {
  id: string;
  status: LeadStatus;
  orderStatus: LeadOrderStatus | null;
  createdAt: string;
  items: CustomerItemRow[];
}

export interface CustomerItemRow {
  productId: string;
  name: string | null;
  quantity: number;
  unitPrice: number;
}

export interface CustomerLeadPage {
  items: CustomerLeadRow[];
  total: number;
}

/** checkout-service javobidagi buyurtma (ichki). */
export interface CustomerOrderRow {
  leadId: string;
  orderNumber: string;
  status: LeadOrderStatus;
  deliveryFee: number;
  totalAmount: number;
  items: CustomerItemRow[];
  parcels: CustomerOrderParcelDto[];
}

/** `lead.customer.repeat` kirishi. */
export interface CustomerRepeatInput {
  phone: string;
  id: string;
  dto: RepeatCustomerOrderDto;
  ip: string | null;
  userAgent: string | null;
}
