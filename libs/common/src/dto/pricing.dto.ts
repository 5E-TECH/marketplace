import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PickType,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { MAX_MONEY } from '../database/money.transformer';
import { DeliveryDisplayMode, PriceStatus } from '../pricing/price-calculator';

const money = (min = 0) => [
  Type(() => Number),
  IsInt(),
  Min(min),
  Max(MAX_MONEY),
];
const apply =
  (...decorators: PropertyDecorator[]): PropertyDecorator =>
  (target, key) =>
    decorators.forEach((d) => d(target, key));

/** `GET /admin/products/:id/pricing` — admin kiritayotgan narx va sotuvchi haqi (bo‘sh — tasdiqlangan yoki tavsiya). */
export class PricingQueryDto {
  @ApiPropertyOptional({ example: 255000 })
  @IsOptional()
  @apply(...money(1))
  price?: number;

  @ApiPropertyOptional({ example: 65000 })
  @IsOptional()
  @apply(...money())
  affiliateFee?: number;
}

/** `POST /admin/products/:id/price-decision` — narxni tasdiqlash (NRX-6). */
export class PriceDecisionDto {
  @ApiProperty({
    example: 262000,
    description: 'Mijoz ko‘radigan tovar narxi (tavsiya yoki admin narxi)',
  })
  @apply(...money(1))
  price: number;

  @ApiPropertyOptional({
    example: 65000,
    description: 'Sotuvchi haqi (NRX-3, NRX-13); berilmasa — mahsulotdagi',
  })
  @IsOptional()
  @apply(...money())
  affiliateFee?: number;

  @ApiPropertyOptional({
    example: 'Raqobatchi narxi past, pilot uchun',
    description: 'To‘q sariq holatda majburiy',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

/** `POST /admin/products/:id/market-check` — NRX-5: raqobatchida mijoz jami to‘laydigan summa. */
export class MarketCheckDto {
  @ApiProperty({ example: 290000 })
  @apply(...money(1))
  competitorTotal: number;

  @ApiPropertyOptional({
    example: 'Uzum Market, 2026-12-01',
    description: 'BE-25 (FE-13): qayerda ko‘rildi',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(300)
  source?: string;

  @ApiPropertyOptional({
    example: false,
    description: 'BE-25 (FE-13): true — natija saqlanmaydi (oldindan ko‘rish)',
  })
  @IsOptional()
  @IsBoolean()
  preview?: boolean;
}

/**
 * Narx parametrlari (ADM-2). Kategoriya va mahsulot darajasida `null` — yuqori darajadan olinadi; global darajada
 * bo‘sh qoldirib bo‘lmaydi.
 */
export class PricePolicyDto {
  @ApiProperty({
    example: 'Superadmin so‘rovi (Shodiyor, 2026-11-22): Elchi tarifi oshdi',
    description:
      'BE-27 (ADM-6): izoh majburiy — kim so‘radi va sabab (kamida 3 belgi); faqat auditga yoziladi, izohsiz — 400',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  comment: string;

  @ApiPropertyOptional({
    type: Number,
    example: 29688,
    nullable: true,
    description: 'K, sotilish 70% (2 xonagacha kasr)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_MONEY)
  kSale70?: number | null;

  @ApiPropertyOptional({
    type: Number,
    example: 15232,
    nullable: true,
    description: 'K, sotilish 100% (2 xonagacha kasr)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_MONEY)
  kSale100?: number | null;

  @ApiPropertyOptional({
    type: Number,
    example: 9000,
    nullable: true,
    description: 'M',
  })
  @IsOptional()
  @apply(...money())
  targetMargin?: number | null;

  @ApiPropertyOptional({ type: Number, example: 0.04, nullable: true })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(0.5)
  taxRate?: number | null;

  @ApiPropertyOptional({ type: Number, example: 0.0185, nullable: true })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(0.5)
  paymentRate?: number | null;

  @ApiPropertyOptional({ type: Number, example: 12000, nullable: true })
  @IsOptional()
  @apply(...money())
  callCenterFee?: number | null;

  @ApiPropertyOptional({ type: Number, example: 1.29, nullable: true })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(100)
  affiliateCoef?: number | null;

  @ApiPropertyOptional({
    type: Number,
    example: 50420,
    nullable: true,
    description: 'Sotuvchining reklama xarajati',
  })
  @IsOptional()
  @apply(...money())
  adCost?: number | null;

  @ApiPropertyOptional({
    type: Number,
    example: 10,
    nullable: true,
    description: 'Ustama chegarasi, %',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  markupCapPercent?: number | null;

  @ApiPropertyOptional({ enum: DeliveryDisplayMode, nullable: true })
  @IsOptional()
  @IsEnum(DeliveryDisplayMode)
  deliveryMode?: DeliveryDisplayMode | null;

  @ApiPropertyOptional({
    type: Number,
    example: 30000,
    nullable: true,
    description: 'Ko‘rinadigan yetkazish, markazgacha',
  })
  @IsOptional()
  @apply(...money())
  visibleCenter?: number | null;

  @ApiPropertyOptional({
    type: Number,
    example: 50000,
    nullable: true,
    description: 'Ko‘rinadigan yetkazish, eshikkacha',
  })
  @IsOptional()
  @apply(...money())
  visibleAddress?: number | null;
}

/** `POST /admin/pricing/elchi-tariffs` — yangi Elchi tarifi (NRX-7), kuchga kirish vaqti bilan. */
export class ElchiTariffDto {
  @ApiProperty({
    example: 'Superadmin so‘rovi (Shodiyor, 2026-11-22): Elchi tarifi oshdi',
    description:
      'BE-27 (ADM-6): izoh majburiy — kim so‘radi va sabab (kamida 3 belgi); faqat auditga yoziladi, izohsiz — 400',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  comment: string;

  @ApiProperty({ example: 40000 })
  @apply(...money())
  centerBase: number;

  @ApiProperty({ example: 3000 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  baseWeightGrams: number;

  @ApiProperty({ example: 4000 })
  @apply(...money())
  perExtraKg: number;

  @ApiProperty({ example: 20000 })
  @apply(...money())
  addressExtra: number;

  @ApiPropertyOptional({
    example: '2026-12-01T00:00:00+05:00',
    description:
      'Berilmasa — hozirdan. BE-25 (FE-14 §3) [taklif]: o‘tgan vaqt (1 daqiqadan ko‘p) — 400 (o‘tgan buyurtmalar eski tarif bilan qoladi)',
  })
  @IsOptional()
  @IsDateString()
  effectiveFrom?: string;
}

/** Katalogga ketadigan narx parametrlari — izoh (`comment`) faqat gateway auditida qoladi. */
export type PricePolicyValues = Omit<PricePolicyDto, 'comment'>;

/** Katalogga ketadigan Elchi tarifi — izohsiz (izoh faqat auditda). */
export type ElchiTariffValues = Omit<ElchiTariffDto, 'comment'>;

/** Misol: TZ 2.6 chegaralari (B = 140 000, A = 65 000, qisman) — 249 000 to‘q sariq (235 828 dan 251 183 gacha). */
export class PriceDecisionViewDto {
  @ApiProperty({ example: '58' }) id: string;
  @ApiProperty({ example: '42' }) productId: string;
  @ApiProperty({ example: 249000 }) price: number;
  @ApiProperty({ example: 140000 }) basePrice: number;
  @ApiProperty({ example: 65000 }) affiliateFee: number;
  @ApiProperty({ example: 262000 }) recommended: number;
  @ApiProperty({ enum: PriceStatus, example: PriceStatus.ORANGE })
  status: PriceStatus;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Raqobatchi narxi past, pilot uchun',
  })
  reason: string | null;
  @ApiProperty({ example: '3' }) decidedBy: string;
  @ApiProperty({ example: '2026-11-21T10:02:00.000Z' }) createdAt: Date;
}

/**
 * `PUT /admin/products/:id/price-policy` — admin mahsulot uchun faqat yetkazish ko‘rinishini tanlaydi (TZ 2.4);
 * K, M, foizlar va boshqa pul parametrlari — superadmin sozlamasi (TZ 3: «Narx kalkulyatori … sozlamalari»).
 */
export class ProductPricePolicyDto extends PickType(PricePolicyDto, [
  'deliveryMode',
  'visibleCenter',
  'visibleAddress',
  'comment',
] as const) {}

// ── BE-25 (FE-14): narx sozlamasini rejalashtirish, ta’sir hisobi, kelgusi Elchi tarifi ──

/** BE-25 (FE-14): yangi katalog RPC lari (mavjudlari — `catalog.pricing.*` satrlari). */
export const PRICING_SETTINGS_RPC = {
  POLICY_CANCEL: 'catalog.pricing.policy-cancel',
  POLICY_PREVIEW: 'catalog.pricing.policy-preview',
  TARIFF_UPDATE: 'catalog.pricing.tariff-update',
  TARIFF_CANCEL: 'catalog.pricing.tariff-cancel',
} as const;

const trimmed = () =>
  Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

/**
 * `PUT /admin/pricing/policy` — global daraja. BE-25 (FE-14 §1): `effectiveFrom` berilsa qiymat shu paytdan kuchga
 * kiradi (kategoriya va mahsulot darajasida rejalashtirish yo‘q — FE-48 taklifi alohida).
 */
export class GlobalPricePolicyDto extends PricePolicyDto {
  @ApiPropertyOptional({
    example: '2027-01-01T00:00:00+05:00',
    description:
      'BE-25 (FE-14 §1): kuchga kirish vaqti (kelajak). Berilmasa yoki hozirdan ko‘pi bilan 1 daqiqa oldin — darhol; ' +
      'o‘tgan vaqt — 400; shu vaqtga rejalashtirilgan sozlama bor — 409. Rejalashtirilganda faqat berilgan maydonlar saqlanadi',
  })
  @IsOptional()
  @IsDateString()
  effectiveFrom?: string;
}

/** Katalogga ketadigan global sozlama: izohsiz qiymatlar va kuchga kirish vaqti (izoh rejalashtirilgan qatorda ham). */
export type GlobalPricePolicyValues = Omit<GlobalPricePolicyDto, 'comment'>;

/** `GET /admin/pricing/policy` → `scheduled[]`: rejalashtirilgan global sozlama — faqat o‘zgargan maydonlar. */
export class PolicyScheduledDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { targetMargin: 10000, visibleCenter: 25000 },
    description: 'Faqat o‘zgargan maydonlar (`PricePolicyDto` nomlari)',
  })
  values: Partial<PricePolicyValues>;

  @ApiProperty({ example: '2026-12-31T19:00:00.000Z' })
  effectiveFrom: string;

  @ApiProperty({ type: String, nullable: true, example: '1' })
  changedBy: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'Superadmin Shodiyor',
    description: 'Identity javob bermasa — null',
  })
  changedByName?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'Yangi yildan M oshadi',
  })
  comment?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '2026-12-19T09:00:00.000Z',
  })
  createdAt?: string | null;
}

/** `POST /admin/pricing/policy/scheduled/cancel` — hali kuchga kirmagan rejalashtirilgan global sozlamani bekor qilish. */
export class CancelPolicyScheduleDto {
  @ApiProperty({
    example: '2026-12-31T19:00:00.000Z',
    description:
      'Rejalashtirilgan yozuvning `effectiveFrom` i (aynan shu vaqt)',
  })
  @IsDateString()
  effectiveFrom: string;

  @ApiProperty({
    example: 'Yangi yil aksiyasi bekor bo‘ldi',
    description: 'Izoh majburiy (3–500) — auditga',
  })
  @trimmed()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  comment: string;
}

/** `catalog.pricing.policy-cancel` yuklamasi. */
export interface PolicyScheduleCancelInput {
  effectiveFrom: string;
  comment: string;
  actorId: string;
}

/** Ta’sir hisobidagi sozlama qiymatlari — global ustiga (saqlanmaydi); `null` — globaldagi qiymat. */
export class PolicyPreviewParamsDto extends OmitType(PricePolicyDto, [
  'comment',
] as const) {}

/** Ta’sir hisobi namunasi. */
export class PolicyPreviewSampleDto {
  @ApiProperty({ example: 140000, description: 'Optovik narxi (B)' })
  @apply(...money(1))
  basePrice: number;

  @ApiPropertyOptional({
    example: 65000,
    description: 'Sotuvchi haqi; berilmasa — tavsiya (reklama × koeffitsient)',
  })
  @IsOptional()
  @apply(...money())
  affiliateFee?: number;

  @ApiPropertyOptional({
    example: 3000,
    description: 'Og‘irlik, g; berilmasa — Elchi tarifining bazaviy og‘irligi',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  weightGrams?: number;

  @ApiPropertyOptional({
    enum: DeliveryDisplayMode,
    description: 'Berilmasa — sozlamadagi rejim',
  })
  @IsOptional()
  @IsEnum(DeliveryDisplayMode)
  deliveryMode?: DeliveryDisplayMode;
}

/** `POST /admin/pricing/policy/preview` — tahrirdagi qiymatlar bilan namunalar hisobi (hech narsa saqlanmaydi). */
export class PolicyPreviewDto {
  @ApiPropertyOptional({
    type: () => PolicyPreviewParamsDto,
    description:
      'Global sozlama ustiga qo‘yiladigan qiymatlar (tahrirdagi); bo‘sh — joriy',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => PolicyPreviewParamsDto)
  params?: PolicyPreviewParamsDto;

  @ApiProperty({
    type: () => [PolicyPreviewSampleDto],
    minItems: 1,
    maxItems: 20,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => PolicyPreviewSampleDto)
  samples: PolicyPreviewSampleDto[];
}

/**
 * `PUT /admin/pricing/elchi-tariffs/:id` — hali kuchga kirmagan tarifni tuzatish: hamma qiymat va kuchga kirish
 * vaqti (kelajak, majburiy); izoh majburiy (BE-27).
 */
export class UpdateElchiTariffDto extends OmitType(ElchiTariffDto, [
  'effectiveFrom',
] as const) {
  @ApiProperty({
    example: '2027-02-01T00:00:00+05:00',
    description: 'Kelajak vaqt; o‘tgan — 400',
  })
  @IsDateString()
  effectiveFrom: string;
}

/** `POST /admin/pricing/elchi-tariffs/:id/cancel` — izoh ixtiyoriy (FE-14 §3), berilsa 3–500 belgi. */
export class CancelElchiTariffDto {
  @ApiPropertyOptional({ example: 'Elchi yangi tarifni kechiktirdi' })
  @IsOptional()
  @trimmed()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  comment?: string;
}

/** `catalog.pricing.tariff-update` yuklamasi (izohsiz — izoh faqat auditda). */
export type ElchiTariffUpdateValues = Omit<UpdateElchiTariffDto, 'comment'>;
