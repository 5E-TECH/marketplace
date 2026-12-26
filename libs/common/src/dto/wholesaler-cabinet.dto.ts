import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PickType,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsJWT,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { CreateWholesalerDto, WholesalerDto } from './wholesaler.dto';
import { DeclareInboundDto } from './warehouse-inbound.dto';
import { IsLeadBigintId, trimLeadText } from './lead.dto';
import { MAX_MONEY } from '../database/money.transformer';

/**
 * BE-30 (TZ 6.9 OPT-1–4, 6.6 OMB-1, 6.13 NRX-2): optovik kabineti — o‘zi ro‘yxatdan o‘tadi (SMS kod, rekvizitlar,
 * elektron komissiya shartnomasi), mahsulot taklif qiladi, postavka arizasini yuboradi, panelda ombor va pulni,
 * o‘z mahsulotining narx hisobini ko‘radi. Yopiq hujjatlar (KYC, sertifikat, shartnoma) — imzolangan havola bilan.
 */
export const WHOLESALER_CABINET_RPC = {
  /** identity: SMS tasdiqlangan raqamga WHOLESALER foydalanuvchisi (shartnoma va rozilik qabul qilinadi). */
  REGISTER_USER: 'auth.register.wholesaler',
  /** identity: admin bog‘laydigan raqamga WHOLESALER foydalanuvchisi (bor bo‘lsa — o‘sha). */
  ENSURE_USER: 'identity.wholesaler.ensure-user',
  /** identity: kabinetda ro‘yxatni yakunlash — shartnoma va rozilikni qabul qilish (joriy versiyalar). */
  ACCEPT_DOCUMENTS: 'identity.wholesaler.accept-documents',
  /**
   * BE-25 (FE-23 §1, FE-25 §4): kabinet ma’lumoti — kirish raqami, admin taklifi, birinchi va oxirgi kirish. Bir so‘rovda
   * `WHOLESALER_CABINET_INFO_LIMIT` tagacha.
   */
  CABINET_INFO: 'identity.wholesaler.cabinet-info',
  TIN_FREE: 'catalog.wholesaler.tin-free',
  SELF_REGISTER: 'catalog.wholesaler.self-register',
  REVIEW: 'catalog.wholesaler.admin-review',
  LINK_OWNER: 'catalog.wholesaler.admin-link-owner',
  ME: 'catalog.wholesaler.me',
  PRODUCT_CREATE: 'catalog.wholesaler.product.create',
  PRODUCT_LIST: 'catalog.wholesaler.product.list',
  PRODUCT_GET: 'catalog.wholesaler.product.get',
  PRICING: 'catalog.wholesaler.pricing',
  /** BE-25 (FE-23 §5): taklif formasida — mahsulot yaratilmasdan narx hisobi. */
  PRICING_PREVIEW: 'catalog.wholesaler.pricing-preview',
  VARIANTS: 'catalog.wholesaler.variants',
  DOCUMENT_ADD: 'catalog.wholesaler.document.add',
  DOCUMENT_LIST: 'catalog.wholesaler.document.list',
  DOCUMENT_GET: 'catalog.wholesaler.document.get',
  /** BE-25 (FE-23 §2): admin hujjat havolasini birinchi ochgani — `reviewedAt` (bir marta yoziladi). */
  DOCUMENT_REVIEWED: 'catalog.wholesaler.document.reviewed',
  CONTRACT_PDF: 'catalog.wholesaler.contract-pdf',
  /** BE-25 (FE-23 §3): kabinetda joriy elektron shartnomani imzolash (admin kiritgan yoki yangi versiya). */
  CONTRACT_ACCEPT: 'catalog.wholesaler.contract-accept',
  PRIVATE_UPLOAD_POLICY: 'file.private.upload-policy',
  PRIVATE_VERIFY: 'file.private.verify',
  PRIVATE_GET: 'file.private.get',
  STOCK_SUMMARY: 'inventory.wholesaler.summary',
  BALANCE: 'finance.wholesaler.balance',
  /** finance: panel «sotilgan» — yetkazilgan va teskari yozilmagan dona (mahsulot bo‘yicha), pul bilan bir hisob. */
  SOLD_UNITS: 'finance.wholesaler.sold-units',
} as const;

/** Ichki: `identity.wholesaler.cabinet-info` bir so‘rovdagi eng ko‘p qator (admin ro‘yxati sahifasi ≤ 100). */
export const WHOLESALER_CABINET_INFO_LIMIT = 100;

/** Ichki: gateway → identity — optovik va uning kabinet egasi. */
export interface WholesalerCabinetInfoInput {
  wholesalerId: string;
  userId: string;
}

/** Ichki: identity javobi qatori; foydalanuvchi topilmasa — qator yo‘q (kabinet null). */
export interface WholesalerCabinetInfo {
  wholesalerId: string;
  userId: string;
  phone: string;
  invitedAt: string | null;
  openedAt: string | null;
  lastActiveAt: string | null;
}

/** Ichki: `finance.wholesaler.sold-units` javobi qatori — mahsulot bo‘yicha sotilgan dona. */
export interface WholesalerSoldUnit {
  productId: string;
  quantity: number;
}

/** Elektron komissiya shartnomasi raqami (OPT-1) — o‘zi ro‘yxatdan o‘tgan optovikda [taklif, egaga savol 3]. */
export const SELF_CONTRACT_PREFIX = 'OPT-E-';

/** Yopiq hujjat hajmi chegarasi, bayt [taklif, egaga savol 5]. */
export const PRIVATE_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
/** Imzolangan havola amal muddati, soniya [taklif, egaga savol 5]. */
export const SIGNED_LINK_TTL_SECONDS = 600;
export const PRIVATE_DOCUMENT_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
] as const;
export type PrivateDocumentContentType =
  (typeof PRIVATE_DOCUMENT_TYPES)[number];

export enum WholesalerDocumentKind {
  /** Ro‘yxat hujjatlari (guvohnoma, litsenziya va h.k.). */
  KYC = 'KYC',
  /** Mahsulot sertifikati (OPT-2). */
  CERTIFICATE = 'CERTIFICATE',
}

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** Optovik o‘zi kiritadigan rekvizitlar (OPT-1) — admin kiritishdagi maydonlar, shartnomasiz (u elektron). */
export class WholesalerProfileInputDto extends PickType(CreateWholesalerDto, [
  'name',
  'directorName',
  'legalType',
  'tin',
  'bankName',
  'bankAccount',
  'bankMfo',
  'address',
  'description',
] as const) {}

/** `POST /auth/register/wholesaler` — SMS tasdig‘idan keyin. */
export class RegisterWholesalerDto extends WholesalerProfileInputDto {
  @ApiProperty({ description: 'OTP tasdig‘idan keyingi bir martalik token' })
  @IsJWT()
  registrationToken: string;

  @ApiProperty({
    example: '1.0',
    description: 'Qabul qilingan komissiya shartnomasi versiyasi',
  })
  @IsString()
  @MaxLength(20)
  contractVersion: string;

  @ApiProperty({
    example: '1.0',
    description: 'Shaxsiy ma’lumotlarga rozilik versiyasi',
  })
  @IsString()
  @MaxLength(20)
  consentVersion: string;
}

/** `POST /wholesaler/profile` — ro‘yxatni kabinetda yakunlash (rekvizitlar va hujjatlar). */
export class CompleteWholesalerProfileDto extends WholesalerProfileInputDto {
  @ApiProperty({ example: '1.0' })
  @IsString()
  @MaxLength(20)
  contractVersion: string;

  @ApiProperty({ example: '1.0' })
  @IsString()
  @MaxLength(20)
  consentVersion: string;
}

/** identity `auth.register.wholesaler` — gateway faqat token va versiyalarni beradi. */
export type RegisterWholesalerUserInput = Pick<
  RegisterWholesalerDto,
  'registrationToken' | 'contractVersion' | 'consentVersion'
> & { name: string };

/** catalog `catalog.wholesaler.self-register` (identity foydalanuvchini yaratgandan keyin). */
export interface SelfRegisterWholesalerInput extends WholesalerProfileInputDto {
  ownerUserId: string;
  phone: string;
  contractVersion: string;
}

/**
 * Arizani ko‘rib chiqish qarori. `REQUEST_DOCUMENTS` (BE-25, FE-23 §2) — qo‘shimcha hujjat so‘rash: holat `PENDING`
 * qoladi, optovik kabinetida `documentRequest` chiqadi.
 */
export const WHOLESALER_REVIEW_DECISIONS = [
  'APPROVE',
  'REJECT',
  'REQUEST_DOCUMENTS',
] as const;
export type WholesalerReviewDecision =
  (typeof WHOLESALER_REVIEW_DECISIONS)[number];

export class ReviewWholesalerDto {
  @ApiProperty({
    enum: WHOLESALER_REVIEW_DECISIONS,
    example: 'APPROVE',
    description:
      '`APPROVE` — ACTIVE, `REJECT` — REJECTED, `REQUEST_DOCUMENTS` — qo‘shimcha hujjat so‘rash (holat PENDING qoladi; takror — matn va vaqt yangilanadi)',
  })
  @IsIn(WHOLESALER_REVIEW_DECISIONS as unknown as string[])
  decision: WholesalerReviewDecision;

  @ApiPropertyOptional({
    example: 'STIR soliq bazasida topilmadi',
    maxLength: 1000,
    description:
      'Rad etishda va hujjat so‘rashda majburiy (400 `details[note]`)',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class LinkWholesalerOwnerDto {
  @ApiProperty({
    example: '+998901110015',
    description: 'Optovik kabinetiga SMS kod bilan kiradigan raqam',
  })
  @Transform(trim)
  @Matches(/^\+998\d{9}$/, {
    message: 'Telefon +998XXXXXXXXX formatida bo‘lishi kerak',
  })
  phone: string;

  @ApiProperty({ example: 'Akmal Karimov' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;
}

/** Optovik kabineti profili — admin ko‘radigan yozuvning o‘zi (rekvizitlar va shartnoma bilan). */
export class WholesalerProfileDto extends WholesalerDto {}

export class PrivateUploadPolicyDto {
  @ApiProperty({ enum: WholesalerDocumentKind })
  @IsEnum(WholesalerDocumentKind)
  kind: WholesalerDocumentKind;

  @ApiProperty({ example: 'guvohnoma.pdf' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fileName: string;

  @ApiProperty({ enum: PRIVATE_DOCUMENT_TYPES })
  @IsIn(PRIVATE_DOCUMENT_TYPES as unknown as string[])
  contentType: PrivateDocumentContentType;

  @ApiProperty({ example: 524288, description: 'Bayt' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PRIVATE_DOCUMENT_MAX_BYTES)
  size: number;
}

export class PrivateUploadPolicyResultDto {
  @ApiProperty() url: string;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } })
  fields: Record<string, string>;
  @ApiProperty({ example: 'private-uploads/15/1f0c….pdf' }) objectKey: string;
  @ApiProperty() expiresAt: string;
  @ApiProperty() maxSize: number;
}

export class ConfirmWholesalerDocumentDto {
  @ApiProperty({ enum: WholesalerDocumentKind })
  @IsEnum(WholesalerDocumentKind)
  kind: WholesalerDocumentKind;

  @ApiProperty({ example: 'private-uploads/15/1f0c….pdf' })
  @IsString()
  @MaxLength(300)
  objectKey: string;

  @ApiProperty({ example: 'guvohnoma.pdf' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fileName: string;

  @ApiPropertyOptional({
    example: '42',
    description: 'Sertifikat qaysi mahsulotga (CERTIFICATE da majburiy)',
  })
  @IsOptional()
  @Matches(/^\d+$/, { message: 'productId musbat son bo‘lishi kerak' })
  productId?: string;
}

/** file-service `file.private.verify` natijasi — yopiq joyga ko‘chirilgan fayl. */
export interface PrivateFileVerified {
  objectKey: string;
  contentType: PrivateDocumentContentType;
  size: number;
}

export class WholesalerDocumentDto {
  @ApiProperty({ example: '7' }) id: string;
  @ApiProperty({ example: '15' }) wholesalerId: string;
  @ApiProperty({ enum: WholesalerDocumentKind }) kind: WholesalerDocumentKind;
  @ApiProperty({ example: '42', nullable: true, type: String })
  productId: string | null;
  @ApiProperty({ example: 'guvohnoma.pdf' }) fileName: string;
  @ApiProperty({ enum: PRIVATE_DOCUMENT_TYPES }) contentType: string;
  @ApiProperty({ example: 524288 }) size: number;
  @ApiProperty() createdAt: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-12-07T06:30:00.000Z',
    description:
      'Admin (ADMIN/SUPERADMIN) hujjatni birinchi ochgan vaqt (imzolangan havola); hali ko‘rmagan — null [taklif]',
  })
  reviewedAt: string | null;
}

/** Ichki (gateway ↔ catalog): havola uchun saqlash kaliti. */
export interface WholesalerDocumentRecord extends WholesalerDocumentDto {
  objectKey: string;
}

export class SignedLinkDto {
  @ApiProperty({ example: '/api/v1/signed-files/eyJ….c2ln' }) url: string;
  @ApiProperty() expiresAt: string;
}

export class WholesalerShipmentDeclareDto extends OmitType(DeclareInboundDto, [
  'wholesalerId',
] as const) {}

/**
 * BE-25 (FE-23 §3): kabinetda elektron komissiya shartnomasini imzolash — joriy shartnoma va rozilik versiyasi
 * (`GET /legal/wholesaler-contract`, `GET /legal/personal-data-consent`).
 */
export class AcceptWholesalerContractDto extends PickType(
  CompleteWholesalerProfileDto,
  ['contractVersion', 'consentVersion'] as const,
) {}

/** BE-25 (FE-23 §6.3): hali jo‘natilmagan (`DECLARED`) arizani tahrirlash — tana e’lon bilan bir xil. */
export class WholesalerShipmentUpdateDto extends WholesalerShipmentDeclareDto {}

/** BE-25 (FE-23 §6.2): qabulgacha bekor qilish — sabab majburiy. */
export class WholesalerShipmentCancelDto {
  @ApiProperty({
    example: 'Mahsulot ishlab chiqaruvchida tugadi',
    minLength: 1,
    maxLength: 500,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1, { message: 'reason — bekor qilish sababi majburiy' })
  @MaxLength(500)
  reason: string;
}

/**
 * BE-25 (FE-23 §4): optovik mahsulotlar ro‘yxati yorlig‘i — kabinet tablari bilan bir qoida. To‘xtatilgan (`isBlocked`)
 * holatdan ustun (arxivdagidan tashqari); qoldig‘i tugagan (`OUT_OF_STOCK`) — «Sotuvda».
 */
export enum WholesalerProductTab {
  PENDING_REVIEW = 'PENDING_REVIEW',
  /** `ACTIVE` yoki `OUT_OF_STOCK`, to‘xtatilmagan. */
  ACTIVE = 'ACTIVE',
  REJECTED = 'REJECTED',
  /** Admin to‘xtatgan yoki yashirgan (`isBlocked`), arxivda emas. */
  BLOCKED = 'BLOCKED',
  DRAFT = 'DRAFT',
  ARCHIVED = 'ARCHIVED',
}

/** Yorliqlar soni: har kalit doim bor (0 bilan); `ALL` — arxivsiz hammasi. */
export type WholesalerProductCounts = Record<
  'ALL' | WholesalerProductTab,
  number
>;

export class WholesalerProductsQueryDto {
  @ApiPropertyOptional({ example: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ example: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({
    enum: WholesalerProductTab,
    description:
      'BE-25 (FE-23 §4): yorliq. `ACTIVE` — sotuvda va qoldig‘i tugagan (to‘xtatilmagan); `BLOCKED` — admin ' +
      'to‘xtatgan (arxivdan tashqari); qolganlari — o‘sha holat, to‘xtatilmagan. Berilmasa — hammasi, arxiv ham (avvalgidek; «Hammasi» soni `counts.ALL` — arxivsiz)',
  })
  @IsOptional()
  @IsEnum(WholesalerProductTab, {
    message: `status — ${Object.values(WholesalerProductTab).join(', ')} dan biri`,
  })
  status?: WholesalerProductTab;

  @ApiPropertyOptional({
    example: 'termos',
    maxLength: 255,
    description:
      'Qidiruv: nomi (qismi), shtrix-kod (aniq) yoki SKU (qismi); bo‘sh — filtrsiz',
  })
  @IsOptional()
  @Transform(trimLeadText)
  @IsString({ message: 'q matn bo‘lishi kerak' })
  @MaxLength(255, { message: 'q 255 belgidan oshmasin' })
  q?: string;

  @ApiPropertyOptional({
    example: '3',
    description: 'Aynan shu kategoriya (ichki kategoriyalarsiz)',
  })
  @IsOptional()
  @IsLeadBigintId('categoryId')
  categoryId?: string;
}

/** Panel: bitta variant bo‘yicha ombor raqamlari (OPT-3). */
export class WholesalerStockRowDto {
  @ApiProperty({ example: '42' }) productId: string;
  @ApiProperty({ example: 'Simsiz quloqchin' }) productName: string;
  @ApiProperty({ example: '901' }) variantId: string;
  @ApiProperty({ example: 'Q-1' }) sku: string;
  @ApiProperty({ example: 120, description: 'Omborda (jismonan)' })
  onHand: number;
  @ApiProperty({ example: 8, description: 'Bandda' }) reserved: number;
  @ApiProperty({
    example: 110,
    description: 'Sotuvda bor (omborda − band − muddati sabab to‘silgan)',
  })
  available: number;
  @ApiProperty({
    example: 50,
    description: 'Yo‘lda — e’lon qilingan, hali qabul qilinmagan postavka',
  })
  inTransit: number;
  @ApiProperty({
    example: 6,
    description:
      'Mijozga yo‘lda — Elchi’ga topshirilgan, taqdiri hali aniq emas (yetkazilmagan yoki qaytib kelmoqda): topshirilgan − sotilgan − qaytgan (sotiladigan va brak) [taklif]',
  })
  outForDelivery: number;
  @ApiProperty({
    example: 34,
    description:
      'Sotilgan — yetkazilgan va teskari yozilmagan dona, moliya hisobidan: pul (ushlab turilgan, to‘lanadigan, to‘langan) shu sotuvlardan',
  })
  sold: number;
  @ApiProperty({ example: 3, description: 'Qaytgan (saralangan)' })
  returned: number;
  @ApiProperty({
    example: 2,
    description: 'Brak (qabulda va qaytgan saralashda)',
  })
  defective: number;
}

export type WholesalerStockTotals = Omit<
  WholesalerStockRowDto,
  'productId' | 'productName' | 'variantId' | 'sku'
>;

export class WholesalerStockTotalsDto extends OmitType(WholesalerStockRowDto, [
  'productId',
  'productName',
  'variantId',
  'sku',
] as const) {}

export class WholesalerMoneyDto {
  @ApiProperty({
    example: 1_250_000,
    description: 'Ushlab turilgan — Elchi puli hali kelmagan sotuvlar',
  })
  held: number;
  @ApiProperty({
    example: 980_000,
    description:
      'To‘lanadigan (saqlash xizmati va erta to‘lovlar ayirilgan); manfiy — optovik qarzi',
  })
  payable: number;
  @ApiProperty({ example: 4_300_000, description: 'To‘langan' })
  paid: number;
  @ApiProperty({
    example: 35_000,
    description:
      'BE-118: saqlash xizmati uchun jami yechilgan (`GET /wholesaler/services`)',
  })
  storageFees: number;
  @ApiProperty({
    example: 0,
    description:
      'BE-120: erta to‘lovlar jami, foizi bilan (`GET /wholesaler/early-payments`); `paid` ga kirmaydi',
  })
  earlyPayments: number;
}

export class WholesalerDashboardDto {
  @ApiProperty({ type: [WholesalerStockRowDto] })
  stock: WholesalerStockRowDto[];
  @ApiProperty({ type: WholesalerStockTotalsDto })
  stockTotals: WholesalerStockTotals;
  @ApiProperty({ type: WholesalerMoneyDto }) money: WholesalerMoneyDto;
}

/** Ichki: gateway → identity admin bog‘lashi. */
export type EnsureWholesalerUserInput = LinkWholesalerOwnerDto;

/** Ichki: gateway → catalog rad/tasdiq/hujjat so‘rash; `actorId` — admin (holat va so‘rov tarixi uchun). */
export type ReviewWholesalerInput = ReviewWholesalerDto & {
  wholesalerId: string;
  actorId?: string | null;
};

/** BE-25 (FE-23 §5): taklif formasidagi narx hisobi — mahsulot hali yo‘q. */
export class WholesalerPricingPreviewQueryDto {
  @ApiProperty({
    example: 140000,
    minimum: 1,
    description: 'Bazaviy narx, so‘m',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_MONEY)
  basePrice: number;

  @ApiProperty({ example: 450, minimum: 1, description: 'Og‘irlik, gramm' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  weightGrams: number;

  @ApiPropertyOptional({
    example: '5',
    description: 'Kategoriya — narx siyosati qatlami (berilmasa — global)',
  })
  @IsOptional()
  @Matches(/^[1-9]\d{0,18}$/, {
    message: 'categoryId musbat son bo‘lishi kerak',
  })
  categoryId?: string;
}

export class WholesalerPricingQueryDto {
  @ApiPropertyOptional({
    example: 251000,
    description: 'Shu narxda taqsimot (sukut: tasdiqlangan yoki tavsiya)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  price?: number;
}
