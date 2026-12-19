import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { MAX_MONEY } from '../database/money.transformer';
import { PriceStatus } from '../pricing/price-calculator';

/**
 * BE-100 (TZ 6.9 OPT-6, 6.13 NRX-6): optovik sotuvdagi mahsulotining bazaviy narxini (B) o‘zgartirishni so‘raydi, admin
 * «Moderatsiya → Bazaviy narx» navbatida tasdiqlaydi yoki sabab bilan rad etadi. Tasdiqda yangi narx qarori
 * (`price_decision`) yoziladi; yangi bazaviy va mijoz narxi faqat yangi buyurtmalarga — yaratilganlari o‘z nusxasini
 * saqlaydi (NRX-10). So‘rovlar — catalog (`catalog.base_price_request`).
 */

/** `PENDING` — admin navbatida; `APPROVED` — bazaviy narx almashdi; `REJECTED` — rad etildi (sabab bilan). */
export enum BasePriceRequestStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

/** gateway → catalog. */
export const BASE_PRICE_RPC = {
  /** Optovik: so‘rov yoki oldindan ko‘rish (`preview: true` — saqlanmaydi). */
  REQUEST: 'catalog.base-price.request',
  /** Optovik: mahsulotning oxirgi so‘rovi (yo‘q — null). */
  LATEST: 'catalog.base-price.latest',
  /** Admin: ochiq so‘rovlar navbati. */
  QUEUE: 'catalog.base-price.queue',
  /** Admin: tasdiq (`preview: true` — hisob, saqlanmaydi). */
  APPROVE: 'catalog.base-price.approve',
  REJECT: 'catalog.base-price.reject',
} as const;

/**
 * catalog → notification-service (outbox, BE-68): admin so‘rovni tasdiqladi yoki rad etdi — optovik kabinetiga xabar;
 * tasdiqda mijoz narxi o‘zgargan bo‘lsa — shu mahsulotda sahifasi bor sotuvchilarga «narx o‘zgardi» [taklif].
 */
export const BASE_PRICE_REVIEWED_EVENT = 'catalog.base-price.reviewed';

export interface BasePriceReviewedEvent {
  /** BE-68: `base-price-request:<so‘rov ID>` — bir marta. */
  eventId: string;
  requestId: string;
  productId: string;
  productName: string;
  wholesalerId: string;
  /** Optovik kabinet egasi (yo‘q — optovikka xabar yo‘q). */
  ownerUserId: string | null;
  decision: BasePriceRequestStatus.APPROVED | BasePriceRequestStatus.REJECTED;
  currentBasePrice: number;
  newBasePrice: number;
  /** Rad sababi yoki tasdiq izohi. */
  note: string | null;
  /** Mijoz narxi qarordan oldin va keyin (rad etilganda ikkalasi bir xil). */
  previousApprovedPrice: number | null;
  approvedPrice: number | null;
  at: string;
}

const money = (min: number) => [
  Type(() => Number),
  IsInt(),
  Min(min),
  Max(MAX_MONEY),
];
const apply =
  (...decorators: PropertyDecorator[]): PropertyDecorator =>
  (target, key) =>
    decorators.forEach((d) => d(target, key));
const trimmed = Transform(({ value }) =>
  typeof value === 'string' ? value.trim() : value,
);

/** `POST /wholesaler/products/:id/price-change`. */
export class BasePriceChangeDto {
  @ApiProperty({
    example: 150000,
    description:
      'Yangi bazaviy narx (B), butun so‘m; joriysidan farq qilishi kerak',
  })
  @apply(...money(1))
  newBasePrice: number;

  @ApiPropertyOptional({
    example: 'Yetkazib beruvchi narxi 7% oshdi',
    description:
      'Sabab, 3–1000 belgi. So‘rovda majburiy; oldindan ko‘rishda (`preview: true`) shart emas',
  })
  @ValidateIf((dto: BasePriceChangeDto) => dto.preview !== true)
  @trimmed
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason?: string;

  @ApiPropertyOptional({
    example: false,
    description:
      'true — so‘rov yaratilmaydi, faqat yangi narx bilan hisob (BE-09)',
  })
  @IsOptional()
  @IsBoolean()
  preview?: boolean;
}

/** `POST /admin/moderation/base-prices/:requestId/approve`. */
export class BasePriceApproveDto {
  @ApiPropertyOptional({
    example: 262000,
    description:
      'Mijoz narxi (yangi narx qarori). Berilmasa — joriy tasdiqlangan narx (mijoz narxi o‘zgarmaydi), u ham bo‘lmasa — yangi tavsiya narx [taklif]',
  })
  @IsOptional()
  @apply(...money(1))
  price?: number;

  @ApiPropertyOptional({
    example: 65000,
    description: 'Sotuvchi haqi (NRX-3); berilmasa — mahsulotdagi',
  })
  @IsOptional()
  @apply(...money(0))
  affiliateFee?: number;

  @ApiPropertyOptional({
    example: 'Raqobatchi narxi past, pilot uchun',
    description: 'Izoh; to‘q sariq holatda majburiy (NRX-6)',
  })
  @IsOptional()
  @trimmed
  @IsString()
  @MaxLength(1000)
  reason?: string;

  @ApiPropertyOptional({
    example: false,
    description:
      'true — hech narsa saqlanmaydi, yangi bazaviy narx bilan hisob',
  })
  @IsOptional()
  @IsBoolean()
  preview?: boolean;
}

/** `POST /admin/moderation/base-prices/:requestId/reject`. */
export class BasePriceRejectDto {
  @ApiProperty({
    example: 'Narx oshishi hujjat bilan tasdiqlanmagan',
    description: 'Sabab majburiy, 3–1000 belgi (optovik kabinetida ko‘rinadi)',
  })
  @trimmed
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason: string;
}

/** Optovik kabinetidagi so‘rov (xodim ID lari berilmaydi). */
export class BasePriceRequestViewDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty({ example: '42' }) productId: string;
  @ApiProperty({ enum: BasePriceRequestStatus })
  status: BasePriceRequestStatus;
  @ApiProperty({
    example: 140000,
    description: 'So‘rov paytidagi bazaviy narx',
  })
  currentBasePrice: number;
  @ApiProperty({ example: 150000 }) newBasePrice: number;
  @ApiProperty({ example: 'Yetkazib beruvchi narxi 7% oshdi' })
  reason: string;
  @ApiProperty({ example: '2026-12-25T09:00:00.000Z' }) requestedAt: string;
  @ApiProperty({ nullable: true, type: String, example: null })
  decidedAt: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description: 'Rad sababi yoki tasdiq izohi',
  })
  decisionNote: string | null;
}

/** Admin navbatidagi qisqa hisob — yangi bazaviy narx bilan. Hisoblab bo‘lmasa — null. */
export class BasePriceQueuePricingDto {
  @ApiProperty({ example: 272000, description: 'Yangi tavsiya narx' })
  recommended: number;
  @ApiProperty({ example: 261379 }) yellowFrom: number;
  @ApiProperty({
    example: 246025,
    description: 'Saqlab bo‘ladigan eng kichik narx (undan pasti — qizil)',
  })
  orangeFrom: number;
  @ApiProperty({
    example: 262000,
    description:
      'Sukut tasdiq narxi: joriy tasdiqlangan narx, bo‘lmasa yangi tavsiya',
  })
  price: number;
  @ApiProperty({
    enum: PriceStatus,
    example: PriceStatus.YELLOW,
    description:
      '`price` ning yangi bazaviy narxdagi holati (qizil — tasdiqlanmaydi)',
  })
  status: PriceStatus;
}

export class BasePriceQueueItemDto extends BasePriceRequestViewDto {
  @ApiProperty({ example: 'Simsiz quloqchin' }) productName: string;
  @ApiProperty({ example: '15' }) wholesalerId: string;
  @ApiProperty({ example: 'Gadget Trade MChJ' }) wholesalerName: string;
  @ApiProperty({ example: '7001' }) requestedBy: string;
  @ApiProperty({ nullable: true, type: Number, example: 262000 })
  approvedPrice: number | null;
  @ApiProperty({
    enum: PriceStatus,
    nullable: true,
    example: PriceStatus.GREEN,
  })
  priceStatus: PriceStatus | null;
  @ApiProperty({ nullable: true, type: Number, example: 65000 })
  affiliateFee: number | null;
  @ApiProperty({ type: BasePriceQueuePricingDto, nullable: true })
  pricing: BasePriceQueuePricingDto | null;
}

export class BasePriceQueueDto {
  @ApiProperty({ type: [BasePriceQueueItemDto] })
  items: BasePriceQueueItemDto[];
  @ApiProperty({ example: 1 }) total: number;
}

/** gateway → catalog. */
export interface BasePriceRequestInput {
  ownerUserId: string;
  productId: string;
  dto: BasePriceChangeDto;
}

export interface BasePriceApproveInput {
  requestId: string;
  actorId: string;
  dto: BasePriceApproveDto;
}

export interface BasePriceRejectInput {
  requestId: string;
  actorId: string;
  dto: BasePriceRejectDto;
}
