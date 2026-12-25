import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  Allow,
  IsIn,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateBy,
  ValidationOptions,
} from 'class-validator';
import { blankAsMissing } from './blank-as-missing';
import { CheckoutDeliveryDestination } from './cart.dto';
import {
  LeadCaptchaTokenField,
  LeadCaptchaUnavailableField,
} from './lead-captcha-fields';
import { DeliveryDisplayMode } from '../pricing/price-calculator';
import {
  MarketingConsentFlagField,
  MarketingConsentVersionField,
} from './marketing-consent-fields';

// Lid-sotuv: sotuvchi sahifasi (oqim), klik va lid qabul qilish (BE-25 shartnomasi).
// Real kod: BE-10 (lead-service), BE-11 (sahifa va klik), BE-12 (POST /leads), BE-38 (manzil).
// Manzil kaliti — SOATO (ega javobi 2026-11-16, EQ-06): `regionSoato`/`districtSoato`
// `/regions` javobidagi `satoCode` qiymatlari, Elchi ID emas.
// Yetkazish turi — mavjud CheckoutDeliveryDestination (CENTER = markazgacha, ADDRESS = eshikkacha).

/**
 * Tekshiruvga tushish sababi (BE-12 bot himoyasi, LID-5). Chegaralar — firibgarlik sozlamasida (BE-65, BE-53).
 * Ikkala qoida bir arizada oshsa — `IP_RATE` (eski qoida ustun; qurilma ham oshgani lid tarixida va firibgarlik
 * markazida alohida hodisa bo‘lib ko‘rinadi) [taklif, EQ-17].
 */
export enum LeadReviewReason {
  /** Bir IP dan `spam_ip_window_minutes` ichida `spam_ip_max_leads` tadan ortiq (sukut: 10 daqiqada 5). */
  IP_RATE = 'IP_RATE',
  /** BE-53: bir qurilmadan (`deviceId`) `spam_device_window_minutes` ichida `spam_device_max_leads` tadan ortiq. */
  DEVICE_RATE = 'DEVICE_RATE',
}

/** S1/S3 sinovi varianti (LID-8). Operator, sotuvchi va admin javoblarida ko‘rsatilmaydi. */
export enum LeadVariant {
  S1 = 's1',
  S3 = 's3',
}

/** Lid holatlari (TZ 5-bo‘lim, 8 holat; content-spec.md). */
export enum LeadStatus {
  NEW = 'NEW',
  BOOKED = 'BOOKED',
  CALLBACK = 'CALLBACK',
  CONFIRMED = 'CONFIRMED',
  REJECTED = 'REJECTED',
  INVALID = 'INVALID',
  MERGED = 'MERGED',
  NO_CONTACT = 'NO_CONTACT',
}

/** Lid manbasi (BUY-1: lid, sayt, API). LANDING — sotuvchi sahifasi. */
export enum LeadSource {
  LANDING = 'LANDING',
  SITE = 'SITE',
  API = 'API',
}

/** Sotuvchi sahifasi shabloni (SOT-3). */
export enum StreamTemplate {
  STANDART = 'STANDART',
  VIDEO = 'VIDEO',
}

/**
 * Sotuvchi sahifasining mijozga ko‘rinadigan holati (BE-11): ochiq, vaqtincha yo‘q (qoldiq 0),
 * bu havola orqali qabul qilinmaydi (admin to‘xtatgan yoki sotuvchi bloklangan), sotuvdan olingan.
 */
export enum LandingPageState {
  OPEN = 'OPEN',
  OUT_OF_STOCK = 'OUT_OF_STOCK',
  NOT_ACCEPTED = 'NOT_ACCEPTED',
  WITHDRAWN = 'WITHDRAWN',
}

const PHONE_UZ = /^\+998\d{9}$/;
/** BE-34: sayt buyurtmasi formasida ham shu qoida. */
export const PHONE_UZ_PATTERN = PHONE_UZ;
/** BIGINT ID satr ko‘rinishida (repo namunasi: cart.dto.ts `cartItemIds`). */
export const LEAD_BIGINT_ID = /^[1-9]\d{0,18}$/;
/** PostgreSQL BIGINT eng kattasi: undan katta ID bazada 22003 (500) beradi. */
const LEAD_BIGINT_MAX = BigInt('9223372036854775807');

/** Musbat BIGINT ID: 1 … 9223372036854775807, satr ko‘rinishida. */
export function isLeadBigintId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    LEAD_BIGINT_ID.test(value) &&
    BigInt(value) <= LEAD_BIGINT_MAX
  );
}

/** DTO maydoni uchun: noto‘g‘ri ID 400 bo‘ladi, bazaga yetib 500 bermaydi. */
export function IsLeadBigintId(
  field: string,
  options?: ValidationOptions,
): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isLeadBigintId',
      validator: {
        validate: (value) => isLeadBigintId(value),
        defaultMessage: () => `${field} musbat son bo‘lishi kerak`,
      },
    },
    options,
  );
}
/** Bo‘shliqdan iborat qiymat «bo‘sh» hisoblanadi (namuna: product.dto.ts HideProductDto). */
export const trimLeadText = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/**
 * BE-53 (LID-5): mijoz qurilmasi identifikatori formati [taklif]. Sahifa yoki sayt uni brauzerda bir marta yaratib
 * saqlaydi (masalan `crypto.randomUUID()` yoki barmoq izi kutubxonasining `visitorId` si): 8–64 belgi — lotin harfi,
 * raqam, `-` yoki `_`. 64 — firibgarlik choralari jurnalidagi `target_id` sig‘imi.
 */
export const LEAD_DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * `deviceId` maydoni (`POST /leads`, `POST /storefront/orders`): ixtiyoriy; bo‘sh — yuborilmagan; noto‘g‘ri format —
 * 400 maydon nomi bilan. Yuborilmasa qurilma qoidasi qo‘llanmaydi (TC2), IP qoidasi esa ishlaydi.
 */
export function LeadDeviceIdField(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      type: String,
      example: '3f9c2b7e-8d41-4c6a-9e0f-52a1d7b4c3e8',
      pattern: LEAD_DEVICE_ID_PATTERN.source,
      minLength: 8,
      maxLength: 64,
      description:
        'Mijoz qurilmasi identifikatori (BE-53, LID-5): brauzerda bir marta yaratiladi va saqlanadi. 8–64 belgi — ' +
        'lotin harfi, raqam, `-`, `_`. Bir qurilmadan qisqa vaqtda ko‘p ariza (sukut: 10 daqiqada 5 tadan ortiq) — ' +
        'ariza tekshiruvga tushadi (`DEVICE_RATE`), yo‘qolmaydi. Bo‘sh yoki yuborilmasa — qurilma qoidasi qo‘llanmaydi',
    }),
    Transform(blankAsMissing),
    IsOptional(),
    IsString({ message: 'deviceId satr bo‘lishi kerak' }),
    Matches(LEAD_DEVICE_ID_PATTERN, {
      message:
        'deviceId 8–64 belgidan iborat bo‘lishi kerak: lotin harfi, raqam, - yoki _',
    }),
  );
}

/** Sotuvchi sahifasidagi kreativ (rasm yoki video). */
export class LandingPageCreativeDto {
  @ApiProperty({ example: '9001' }) id: string;
  @ApiProperty({ enum: ['IMAGE', 'VIDEO'], example: 'VIDEO' }) type:
    'IMAGE' | 'VIDEO';
  @ApiProperty({ example: 'https://cdn.example.uz/creatives/9001.mp4' })
  url: string;
}

/** Xususiyat qatori: «Aloqa — Bluetooth» (holat-matnlari.md standart-1 «Xususiyatlar»). */
export class LandingPageSpecDto {
  @ApiProperty({ example: 'Og‘irlik' }) name: string;
  @ApiProperty({ example: '0.3 kg' }) value: string;
}

export class LandingPageProductDto {
  @ApiProperty({ example: '501' }) id: string;
  @ApiProperty({ example: 'Simsiz quloqchinlar' }) name: string;

  @ApiProperty({
    example: 'Bluetooth, quvvatlovchi g‘ilof bilan',
    nullable: true,
    type: String,
  })
  subtitle: string | null;

  @ApiProperty({
    type: [String],
    example: ['https://cdn.example.uz/p/501/1.jpg'],
  })
  images: string[];

  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description:
      'Mahsulot videosi; bo‘lmasa admin kreativlaridagi birinchi video (Video shabloni)',
  })
  videoUrl: string | null;

  @ApiProperty({
    type: [LandingPageCreativeDto],
    description: 'Admin yuklagan kreativlar: rasm va video (BE-08, SOT-9)',
  })
  creatives: LandingPageCreativeDto[];

  @ApiProperty({
    example: 'Telefonga Bluetooth orqali ulanadi. Ixcham g‘ilofda saqlanadi.',
    nullable: true,
    type: String,
    description: 'Mahsulot tavsifi (katalogdagi `description`; SF-02)',
  })
  description: string | null;

  @ApiProperty({
    type: [String],
    example: [
      'Telefonga Bluetooth orqali ulanadi',
      'Ixcham g‘ilofda saqlanadi va quvvatlanadi',
    ],
    description:
      'Afzalliklar — «… haqida» bloki (holat-matnlari.md standart-1, standart-8). ' +
      'Qayerda kiritilishi [taklif]: offer sozlamasi (BE-11), ega tasdig‘i kerak',
  })
  highlights: string[];

  @ApiProperty({
    type: [String],
    example: ['Quloqchinlar (juft)', 'Quvvatlovchi g‘ilof', 'Quvvat kabeli'],
    description:
      '«Qutida» bloki (holat-matnlari.md standart-1, standart-8). Qayerda kiritilishi [taklif]: offer sozlamasi (BE-11)',
  })
  boxContents: string[];

  @ApiProperty({
    type: [LandingPageSpecDto],
    example: [
      { name: 'Aloqa', value: 'Bluetooth' },
      { name: 'Og‘irlik', value: '0.3 kg' },
      { name: 'Kategoriya', value: 'Elektronika' },
    ],
    description:
      '«Xususiyatlar»: mahsulot atributlari, og‘irlik va kategoriya [taklif] (holat-matnlari.md standart-1)',
  })
  specs: LandingPageSpecDto[];

  @ApiProperty({
    example: false,
    description: '«Dori vositasi emas» belgisi (BE-07)',
  })
  isBad: boolean;
}

export class LandingPagePriceDto {
  @ApiProperty({ example: 262000, description: 'Tovar narxi, so‘m' })
  salePrice: number;

  @ApiProperty({
    example: 30000,
    description: 'Markazgacha yetkazish, so‘m; 0 — bepul (BE-09)',
  })
  centerDeliveryFee: number;

  @ApiProperty({
    example: 50000,
    description: 'Eshikkacha yetkazish, so‘m (BE-09)',
  })
  addressDeliveryFee: number;
  @ApiPropertyOptional({
    enum: DeliveryDisplayMode,
    description:
      'BE-102: sahifa yetkazish rejimi sinovida bo‘lsa — shu sahifaning rejimi (narx va yetkazish shunga mos); sinovsiz — maydon yo‘q',
  })
  deliveryMode?: DeliveryDisplayMode;
}

/** GET /landing/:code — sotuvchi sahifasi uchun ochiq javob (BE-11). Bazaviy narx, haq va optovik ma’lumoti yo‘q. */
export class LandingPageDto {
  @ApiProperty({ example: 'k7Qm2x' }) code: string;
  @ApiProperty({ enum: LandingPageState, example: LandingPageState.OPEN })
  state: LandingPageState;

  @ApiProperty({ enum: StreamTemplate, example: StreamTemplate.STANDART })
  template: StreamTemplate;

  @ApiProperty({ type: LandingPageProductDto }) product: LandingPageProductDto;
  @ApiProperty({ type: LandingPagePriceDto }) price: LandingPagePriceDto;

  @ApiProperty({ example: '1234567890', nullable: true, type: String })
  metaPixelId: string | null;

  @ApiProperty({ example: null, nullable: true, type: String })
  tiktokPixelId: string | null;

  /**
   * BE-116 (LID-7): sotuvchining tasdiqlangan landing bloklari (matn va rasm); tasdiqlangan versiya yo‘q — null.
   * Narx, yetkazish va forma bloklarga bog‘liq emas.
   */
  @ApiProperty({
    nullable: true,
    type: 'array',
    items: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['TEXT', 'IMAGE'] },
        text: { type: 'string' },
        imageUrl: { type: 'string' },
        caption: { type: 'string' },
      },
    },
    example: [{ type: 'TEXT', text: 'Nega aynan shu kostyum?' }],
  })
  blocks: Array<{
    type: 'TEXT' | 'IMAGE';
    text?: string;
    imageUrl?: string;
    caption?: string;
  }> | null;
}

/** Reklama parametrlari: klik va lid uchun bir xil (LID-3, T02:39). */
export class LeadTrackingDto {
  @ApiPropertyOptional({ enum: LeadVariant, example: LeadVariant.S1 })
  @IsOptional()
  @IsEnum(LeadVariant)
  variant?: LeadVariant;

  @ApiPropertyOptional({ example: 'kampaniya-1' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  sub1?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  sub2?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  sub3?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  sub4?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  sub5?: string;

  @ApiPropertyOptional({ example: 'facebook' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  utmSource?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  utmMedium?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  utmCampaign?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  utmContent?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  utmTerm?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(512)
  fbclid?: string;
}

/** POST /clicks — sotuvchi sahifasi serveri yuboradi; IP va user agent so‘rov sarlavhasidan (BE-11). */
export class CreateLandingClickDto extends LeadTrackingDto {
  @ApiProperty({ example: 'k7Qm2x', description: 'Sotuvchi sahifasi kodi' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  code: string;

  @ApiPropertyOptional({ description: 'Meta `_fbp` cookie' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  fbp?: string;

  @ApiPropertyOptional({ description: 'Meta `_fbc` cookie' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  fbc?: string;

  @ApiPropertyOptional({
    description:
      'TikTok klik ID si: sahifa havolasidagi `ttclid` parametri (BE-111)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  ttclid?: string;

  @ApiPropertyOptional({ description: 'TikTok `_ttp` cookie (BE-111)' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  ttp?: string;
}

export class LandingClickCreatedDto {
  @ApiProperty({ example: '90311' }) clickId: string;
}

/**
 * POST /leads — sotuvchi sahifasi formasi (LID-2, LID-3, BE-12, BE-38).
 * Ism, telefon va manzil majburiy; «Markazgacha» tanlansa ham ko‘cha/uy majburiy (ega javobi 2026-11-16).
 */
export class CreateLeadDto extends LeadTrackingDto {
  @ApiProperty({ example: 'k7Qm2x', description: 'Sotuvchi sahifasi kodi' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  code: string;

  @ApiProperty({ example: 'Aziza' })
  @Transform(trimLeadText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @ApiProperty({
    example: '+998901234567',
    description: 'Operator kodi tekshiruvi BE-12 da',
  })
  @Matches(PHONE_UZ, {
    message: "phone +998XXXXXXXXX formatida bo'lishi kerak",
  })
  phone: string;

  @ApiProperty({ example: '1726', description: 'Viloyat SOATO kodi' })
  @Transform(trimLeadText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  regionSoato: string;

  @ApiProperty({
    example: '1726266',
    description: 'Tuman yoki shahar SOATO kodi',
  })
  @Transform(trimLeadText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  districtSoato: string;

  @ApiProperty({
    example: 'Turkiston ko‘chasi, 27-uy',
    description: 'Ko‘cha, uy; faqat bo‘shliq — bo‘sh hisoblanadi',
  })
  @Transform(trimLeadText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  addressLine: string;

  @ApiProperty({
    enum: CheckoutDeliveryDestination,
    example: CheckoutDeliveryDestination.CENTER,
    description: 'CENTER — markazgacha, ADDRESS — eshikkacha (P-1)',
  })
  @IsEnum(CheckoutDeliveryDestination)
  whereDeliver: CheckoutDeliveryDestination;

  @ApiProperty({
    example: '2026-11-16',
    description:
      'Mijoz rozi bo‘lgan oferta va maxfiylik matni versiyasi (SF-07)',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  consentVersion: string;

  @MarketingConsentFlagField()
  marketingConsent?: boolean;

  @MarketingConsentVersionField()
  marketingConsentVersion?: string;

  @ApiPropertyOptional({
    enum: ['CALL', 'SMS'],
    description:
      'BE-34: SMS bilan tasdiq faqat asosiy saytda; sotuvchi sahifasi lidini har doim operator tasdiqlaydi — qiymat ' +
      'e’tiborga olinmaydi (TC8)',
  })
  @IsOptional()
  @IsIn(['CALL', 'SMS'])
  confirmMode?: 'CALL' | 'SMS';

  @ApiPropertyOptional({ example: '90311', description: 'POST /clicks javobi' })
  @IsOptional()
  @IsLeadBigintId('clickId')
  clickId?: string;

  @LeadDeviceIdField()
  deviceId?: string;

  @LeadCaptchaTokenField()
  captchaToken?: string;

  @LeadCaptchaUnavailableField()
  captchaUnavailable?: boolean;

  @ApiPropertyOptional({
    type: String,
    description:
      'Yashirin maydon (bot himoyasi): bo‘sh bo‘lishi kerak; to‘ldirilsa lid yozilmaydi, javob baribir 201. ' +
      'Har qanday qiymat qabul qilinadi — tekshiruv 400 bilan maydonni oshkor qilmaydi (BE-12)',
  })
  @IsOptional()
  @Allow()
  website?: unknown;
}

/**
 * POST /partner/leads — sotuvchi o‘z saytidan (BE-43, SOT-6). Sarlavhalar: `X-Api-Key` (majburiy),
 * `Idempotency-Key` (takror so‘rov o‘sha lidni qaytaradi). Manzil: to‘rtala maydon birga yoki hech biri
 * (EQ-04 javobigacha ixtiyoriy; berilmasa operator qo‘ng‘iroqda yozadi va tasdiqlaydi — OPR-4).
 */
export class PartnerLeadDto {
  @ApiProperty({
    example: 'k7Qm2x',
    description: 'Kalit egasining sotuvchi sahifasi kodi',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  code: string;

  @ApiProperty({ example: 'Aziza' })
  @Transform(trimLeadText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @ApiProperty({ example: '+998901234567' })
  @Matches(PHONE_UZ, {
    message: "phone +998XXXXXXXXX formatida bo'lishi kerak",
  })
  phone: string;

  @ApiPropertyOptional({ example: '1726' })
  @IsOptional()
  @Transform(trimLeadText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  regionSoato?: string;

  @ApiPropertyOptional({ example: '1726266' })
  @IsOptional()
  @Transform(trimLeadText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  districtSoato?: string;

  @ApiPropertyOptional({ example: 'Turkiston ko‘chasi, 27-uy' })
  @IsOptional()
  @Transform(trimLeadText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  addressLine?: string;

  @ApiPropertyOptional({ enum: CheckoutDeliveryDestination })
  @IsOptional()
  @IsEnum(CheckoutDeliveryDestination)
  whereDeliver?: CheckoutDeliveryDestination;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  sub1?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  sub2?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  sub3?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  sub4?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  sub5?: string;
}

export class LeadCreatedDto {
  @ApiProperty({ example: '7001', description: 'Piksel eventID sifatida ham' })
  leadId: string;

  @ApiProperty({
    example: false,
    description:
      'Shu raqam va mahsulotga shu sotuvchidan avval ariza bo‘lgan: ariza avvalgi lidga qo‘shildi (9-qoida). Boshqa sotuvchidan bo‘lsa — yangi lid, false (BE-141)',
  })
  duplicate: boolean;
}

/** GET /regions/tree — JS o‘chiq formadagi bitta guruhlangan ro‘yxat (BE-38, ega javobi 2026-11-16). */
export class LeadDistrictOptionDto {
  @ApiProperty({ example: '1726266' }) satoCode: string;
  @ApiProperty({ example: 'Yunusobod tumani' }) name: string;
}

export class LeadRegionGroupDto {
  @ApiProperty({ example: '1726' }) satoCode: string;
  @ApiProperty({ example: 'Toshkent shahri' }) name: string;
  @ApiProperty({ type: [LeadDistrictOptionDto] })
  districts: LeadDistrictOptionDto[];
}

/**
 * integration.geo.resolve-address javobi (BE-38). Elchi geo keshida qidiriladi:
 * tuman shu viloyatga bog‘langan bo‘lishi kerak; Elchi bormaydigan tuman keshda yo‘q (EQ-06).
 * `error` maydon nomi bilan boshlanadi — gateway uni `details[].field` ga chiqaradi.
 */
export type LeadAddressResolution =
  | {
      ok: true;
      regionSoato: string;
      regionName: string;
      districtSoato: string;
      districtName: string;
      /** Elchi ID lari: posilka yaratishda kerak (BE-20). */
      elchiRegionId: string;
      elchiDistrictId: string;
    }
  | { ok: false; field: 'regionSoato' | 'districtSoato'; error: string };

/** `catalog.offer.quote` javobi (BE-09; BE-25 — hisob izohi, FE-09). */
export interface CatalogOfferQuote {
  deliveryFee: number;
  elchiTariff: number;
  deliveryMode: DeliveryDisplayMode;
  weightGrams: number;
  deliveryOptions: Record<CheckoutDeliveryDestination, number>;
  /** deliveryFee = base + extraKg × perExtraKg; bepul rejimda null. */
  deliveryFormula: {
    base: number;
    extraKg: number;
    perExtraKg: number;
    baseWeightGrams: number;
  } | null;
}

/**
 * lead-service ← catalog-service: offer ma’lumoti (BE-11). lead-service shu shaklni kutadi;
 * katalog tomoni (handlerlar) — BE-07 va BE-09, Dilshod. Pul — so‘m, butun son.
 */
export const LEAD_CATALOG_RPC = {
  /** { productId } → CatalogOfferSnapshot | null */
  OFFER_GET: 'catalog.offer.get',
  /**
   * CatalogOfferListQuery → CatalogOfferSnapshot[]. `productIds` berilsa — har mavjud mahsulot holatidan qat’i nazar
   * (cpaAvailable/withdrawn/approvedPrice o‘z holicha; «Mening sahifalarim» nomlari uchun). `search`/`categoryId` bilan
   * katalog faqat sotuvchilarga ochiqlarini qaytarishi mumkin; lead-service baribir qayta saralaydi.
   */
  OFFER_LIST: 'catalog.offer.list',
  /**
   * { productId, quantity, whereDeliver, deliveryMode? } → { deliveryFee } — og‘irlikka qarab ko‘rinadigan yetkazish
   * (BE-09; FE-09 TC3); `deliveryMode` — BE-102 sinovidagi lid rejimi.
   */
  OFFER_QUOTE: 'catalog.offer.quote',
} as const;

export interface CatalogOfferSnapshot {
  productId: string;
  name: string;
  subtitle: string | null;
  description: string | null;
  images: string[];
  videoUrl: string | null;
  categoryId: string | null;
  categoryName: string | null;
  /** Mahsulot atributlari: «Aloqa — Bluetooth». */
  attributes: Array<{ name: string; value: string }>;
  weightGrams: number | null;
  /** «Dori vositasi emas» (BE-07). */
  isBad: boolean;
  /** Offer sotuvchilarga ochiq: cpa_enabled, faol, bloklanmagan, kamida bitta video (BE-07, BE-27). */
  cpaAvailable: boolean;
  /** Sotuvdan olingan (o‘chirilgan yoki olib tashlangan) — sahifa holati WITHDRAWN. */
  withdrawn: boolean;
  /** Tasdiqlangan narx (BE-09); bo‘sh — hali tasdiqlanmagan, sahifa ochilmaydi. */
  approvedPrice: number | null;
  /**
   * Sahifadagi eng katta narx (NRX-4, BE-09): kategoriya ustamasi, bozor narxi chegarasi va yaxlitlash katalogda.
   * Bo‘sh — ustama yo‘q, faqat tasdiqlangan narx.
   */
  maxSalePrice: number | null;
  /** Sotuvchi haqi (BE-07). */
  affiliateFee: number | null;
  /** Ko‘rinadigan yetkazish: markazgacha va eshikkacha (BE-09). */
  centerDeliveryFee: number;
  addressDeliveryFee: number;
  /** Band qilinmagan qoldiq, dona; null — noma’lum (inventory javob bermadi): lid qabul ochiq, yangi sahifa yopiq. */
  stock: number | null;
  /** Admin yuklagan kreativlar (BE-08 fayl servisi). */
  creatives: Array<{
    id: string;
    type: 'IMAGE' | 'VIDEO';
    url: string;
    /** Kutubxonaga qo‘shilgan vaqt (BE-08). */
    createdAt?: string;
  }>;
  /** BE-45: admin belgilagan upsell juftligi (operator qo‘ng‘iroqda taklif qiladi); yo‘q — null. Eski katalogda yo‘q. */
  upsellProductId?: string | null;
  /**
   * BE-102: yetkazish rejimi sinovi uchun har rejimda sahifa qiymatlari (narx tasdiqlangan bo‘lsa). `priceAdd` — tovar
   * narxiga qo‘shiladigan farq (yashirilgan yetkazish o‘zgargani, manfiy bo‘lishi mumkin). Eski katalogda yo‘q.
   */
  deliveryModes?: Partial<
    Record<DeliveryDisplayMode, CatalogDeliveryModeView>
  > | null;
  createdAt: string;
}

/** BE-102: bitta rejimdagi sahifa qiymatlari (bir dona). */
export interface CatalogDeliveryModeView {
  priceAdd: number;
  centerDeliveryFee: number;
  addressDeliveryFee: number;
}

export interface CatalogOfferListQuery {
  search?: string;
  categoryId?: string;
  productIds?: string[];
}
