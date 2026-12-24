import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, Matches } from 'class-validator';
import { IsLeadBigintId, PHONE_UZ_PATTERN } from './lead.dto';

/**
 * BE-136 (SAYT-2, DZ-09, SF-05): «Qaytganda xabar bering» — tugagan mahsulotga telefon bilan obuna. Telefon SMS kod
 * bilan tasdiqlanadi (identity, `OtpGuardService`), obuna va SMS — notification-service da, qoldiq qaytgani — ombordan.
 */
export const BACK_IN_STOCK_RPC = {
  /** gateway → identity: SMS kod yuborish. */
  OTP_SEND: 'identity.back-in-stock.otp.send',
  /** gateway → identity: kod to‘g‘ri bo‘lsa — obuna hodisasi (outbox). */
  CONFIRM: 'identity.back-in-stock.confirm',
  /** gateway → notification: obunani bekor qilish. */
  UNSUBSCRIBE: 'notification.back-in-stock.unsubscribe',
  /** gateway va notification → catalog: saytda sotuvdagilar va ularning qoldig‘i (sotuvda bo‘lmagani javobda yo‘q). */
  AVAILABILITY: 'storefront.products.availability',
} as const;

/**
 * SMS kod maqsadi — kirish kodlaridan alohida: bu kod bilan kabinetga kirib bo‘lmaydi, kirish kodi bilan obuna
 * bo‘lmaydi; xato hisobi va blok ham alohida.
 */
export const BACK_IN_STOCK_OTP_PURPOSE = 'BACK_IN_STOCK';

/** Bitta raqamga kod chegarasi [taklif]: daqiqasiga 1 ta, sutkasiga 10 ta (mijoz kabineti bilan bir xil). */
export const BACK_IN_STOCK_OTP_SEND_LIMITS: ReadonlyArray<{
  windowSeconds: number;
  max: number;
}> = [
  { windowSeconds: 60, max: 1 },
  { windowSeconds: 86_400, max: 10 },
];

/** Qoldiq qaytmasa obuna shuncha kundan keyin tugaydi va raqam o‘chadi [taklif]. */
export const BACK_IN_STOCK_TTL_DAYS = 90;

/** Bir so‘rovda tekshiriladigan mahsulotlar. */
export const BACK_IN_STOCK_AVAILABILITY_LIMIT = 200;

/** identity → notification (outbox): telefon SMS kod bilan tasdiqlandi. Kodsiz bu hodisa yozilmaydi. */
export const BACK_IN_STOCK_CONFIRMED_EVENT = 'identity.back-in-stock.confirmed';

export interface BackInStockConfirmedEvent {
  eventId: string;
  productId: string;
  phone: string;
  /** SHA-256(bekor qilish tokeni) — tokenning o‘zi faqat mijozda. */
  tokenHash: string;
}

export interface StorefrontAvailability {
  productId: string;
  name: string;
  /** null — ombor javob bermadi. */
  inStock: boolean | null;
}

const PHONE_MESSAGE = {
  message: 'phone +998XXXXXXXXX formatida bo‘lishi kerak',
};

export class BackInStockCodeDto {
  @ApiProperty({ example: '12', description: 'Tugagan mahsulot' })
  @IsLeadBigintId('productId')
  productId: string;

  @ApiProperty({ example: '+998901234567' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @Matches(PHONE_UZ_PATTERN, PHONE_MESSAGE)
  phone: string;
}

export class BackInStockSubscribeDto extends BackInStockCodeDto {
  @ApiProperty({ example: '305918' })
  @Matches(/^\d{6}$/, { message: 'code 6 raqamdan iborat' })
  code: string;
}

export class BackInStockUnsubscribeDto {
  @ApiProperty({
    description: 'Obuna javobidagi `unsubscribeToken`',
    example: 'c0535e4be2b79ffd93291305436bf889314e4a3faec05ecffcbb7df31ad9e51a',
  })
  @IsString()
  @Matches(/^[0-9a-f]{64}$/, { message: 'token noto‘g‘ri' })
  token: string;
}

export class BackInStockStatusDto {
  @ApiProperty({
    example: false,
    description:
      '`false` — SMS o‘chiq: sayt «Qaytganda xabar bering» tugmasini ko‘rsatmaydi',
  })
  enabled: boolean;
}

export class BackInStockSubscribedDto {
  @ApiProperty({ example: true }) subscribed: true;
  @ApiProperty({
    example: 'c0535e4be2b79ffd93291305436bf889314e4a3faec05ecffcbb7df31ad9e51a',
    description:
      'Obunani bekor qilish kaliti — brauzerda saqlanadi; yo‘qolsa, kod bilan qayta obuna bo‘lganda yana beriladi',
  })
  unsubscribeToken: string;
}

export class BackInStockUnsubscribedDto {
  @ApiProperty({
    example: false,
    description: 'Doim `false`: bunday obuna bo‘lmasa ham javob bir xil',
  })
  subscribed: false;
}
