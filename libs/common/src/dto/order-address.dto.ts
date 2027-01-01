import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { CheckoutDeliveryDestination } from './cart.dto';

/**
 * BE-143 (FE-74, FE-26): buyurtma manzilini Elchi’ga topshirilgunga qadar tuzatish.
 * Gateway → checkout → elchi-integration (posilka so‘rovi va Elchi’dagi posilka).
 */
export const ORDER_ADDRESS_RPC = {
  UPDATE: 'checkout.admin.order-address',
  PARCEL_RECIPIENT: 'integration.parcel.update-recipient',
} as const;

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** `PATCH /admin/orders/{id}/address` tanasi (FE-26 taklifidagi shakl). */
export class UpdateOrderAddressDto {
  @ApiProperty({ example: '1726' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  regionSoato: string;

  @ApiProperty({ example: '1726266' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  districtSoato: string;

  @ApiProperty({ example: 'Turkiston ko‘chasi, 27-uy' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  addressLine: string;

  @ApiPropertyOptional({
    enum: CheckoutDeliveryDestination,
    description:
      'Yetkazish turi. Buyurtmadagidan farq qilsa — 409: tur narxni o‘zgartiradi, mijoz eski summaga rozi bo‘lgan [taklif]',
  })
  @IsOptional()
  @IsEnum(CheckoutDeliveryDestination)
  whereDeliver?: CheckoutDeliveryDestination;

  @ApiProperty({
    example: 'Mijoz qo‘ng‘iroq qilib tumanni to‘g‘riladi',
    description: 'Sabab — majburiy, auditga yoziladi',
  })
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export interface OrderRecipientAddress {
  regionSoato: string;
  districtSoato: string;
  addressLine: string;
}

/** Posilka so‘rovida manzil qanday yangilandi. */
export const PARCEL_ADDRESS_ACTIONS = [
  /** Elchi’ga hali yuborilmagan: navbatdagi so‘rov yangilandi. */
  'QUEUED',
  /** Elchi’da yaratilgan: Elchi’da ham yangilandi. */
  'ELCHI_UPDATED',
  /** Rad etilgan: yangi manzil bilan qayta yuboriladi. */
  'RESENT',
] as const;
export type ParcelAddressAction = (typeof PARCEL_ADDRESS_ACTIONS)[number];

export const PARCEL_ADDRESS_REFUSALS = [
  'ADDRESS_INVALID',
  'NOT_QUEUED',
  'SENDING',
  'CANCELLED',
  'ELCHI_REFUSED',
  'ELCHI_UNAVAILABLE',
] as const;
export type ParcelAddressRefusal = (typeof PARCEL_ADDRESS_REFUSALS)[number];

export interface ParcelRecipientUpdateInput {
  orderId: string;
  recipient: OrderRecipientAddress;
}

export type ParcelRecipientUpdateResult =
  | {
      ok: true;
      parcels: Array<{
        seq: number;
        /** FAILED qator: checkout uni qayta yuboradi (`RESENT`). */
        action: 'QUEUED' | 'ELCHI_UPDATED' | 'FAILED';
      }>;
    }
  | { ok: false; code: ParcelAddressRefusal; message: string };

export class OrderAddressValueDto {
  @ApiProperty({ example: '1726' }) regionSoato: string;
  @ApiProperty({ example: '1726266' }) districtSoato: string;
  @ApiProperty({ example: 'Turkiston ko‘chasi, 27-uy' }) addressLine: string;
}

export class OrderAddressParcelDto {
  @ApiProperty({ example: 1 }) seq: number;
  @ApiProperty({ enum: PARCEL_ADDRESS_ACTIONS, example: 'ELCHI_UPDATED' })
  action: ParcelAddressAction;
}

export class OrderAddressUpdateDto {
  @ApiProperty({ example: '7001' }) orderId: string;
  @ApiProperty({
    example: true,
    description:
      'false — yangi manzil eskisi bilan bir xil, hech narsa o‘zgarmadi',
  })
  changed: boolean;
  @ApiProperty({ type: OrderAddressValueDto }) previous: OrderAddressValueDto;
  @ApiProperty({ type: OrderAddressValueDto }) current: OrderAddressValueDto;
  @ApiProperty({ type: [OrderAddressParcelDto] })
  parcels: OrderAddressParcelDto[];
  @ApiProperty({
    example: false,
    description:
      'Buyurtma qadoqlangan: yorliqda eski manzil qolgan bo‘lishi mumkin — qayta chop eting [taklif]',
  })
  reprintLabel: boolean;
  @ApiProperty({
    example: true,
    description:
      '«Manzil noto‘g‘ri» belgisi «Hal qilindi» deb yopildi (FE-74 §2)',
  })
  problemResolved: boolean;
}
