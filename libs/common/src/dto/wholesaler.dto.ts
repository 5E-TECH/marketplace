import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ShopStatus, WholesalerLegalType } from '../enums';
import {
  WholesalerBankChangeViewDto,
  WholesalerRequisitesChangeViewDto,
} from './wholesaler-change-request.dto';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/**
 * BE-07 (OPT-1): optovikni admin kiritadi (FE-25), foydalanuvchisiz. Rekvizitlar formati O‘zbekiston bo‘yicha:
 * STIR 9 raqam, hisob raqami 20 raqam, bank MFO 5 raqam.
 */
export class CreateWholesalerDto {
  @ApiProperty({ example: 'Gadget Trade MChJ' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name: string;

  /**
   * BE-25 (FE-23 §1, FE-25 §2): rahbar F.I.Sh. Bo‘sh satr — kiritilmagan (`null`); tahrirda `''` — o‘chiradi.
   * Kabinet foydalanuvchisi ismi (identity) bundan olinmaydi.
   */
  @ApiPropertyOptional({
    example: 'Karimov Akmal Botirovich',
    maxLength: 255,
    description: 'Rahbar (F.I.Sh.); bo‘sh satr — yo‘q (tahrirda o‘chiradi)',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(255)
  directorName?: string;

  @ApiProperty({
    enum: WholesalerLegalType,
    example: WholesalerLegalType.LEGAL_ENTITY,
  })
  @IsEnum(WholesalerLegalType)
  legalType: WholesalerLegalType;

  @ApiProperty({ example: '305123456', description: 'STIR, 9 raqam' })
  @Matches(/^\d{9}$/, { message: 'STIR 9 raqamdan iborat bo‘lishi kerak' })
  tin: string;

  @ApiProperty({ example: 'Kapitalbank' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  bankName: string;

  @ApiProperty({
    example: '20208000900123456001',
    description: 'Hisob raqami, 20 raqam',
  })
  @Matches(/^\d{20}$/, {
    message: 'Hisob raqami 20 raqamdan iborat bo‘lishi kerak',
  })
  bankAccount: string;

  @ApiProperty({ example: '01158', description: 'Bank MFO, 5 raqam' })
  @Matches(/^\d{5}$/, { message: 'MFO 5 raqamdan iborat bo‘lishi kerak' })
  bankMfo: string;

  @ApiProperty({
    example: 'K-2026/014',
    description: 'Komissiya shartnomasi raqami',
  })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  contractNumber: string;

  @ApiProperty({
    example: '2026-11-20',
    description: 'Shartnoma sanasi (YYYY-MM-DD)',
  })
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'contractDate YYYY-MM-DD bo‘lishi kerak',
  })
  contractDate: string;

  @ApiPropertyOptional({ example: '+998901234567' })
  @IsOptional()
  @Matches(/^\+998\d{9}$/, {
    message: "phone +998XXXXXXXXX formatida bo'lishi kerak",
  })
  phone?: string;

  @ApiPropertyOptional({ example: 'Toshkent, Chilonzor 5' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  address?: string;

  @ApiPropertyOptional({ example: 'Maishiy texnika optovigi' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}

/** `null` qabul qilinmaydi (`skipNullProperties: false`): shartnoma yoki nomni bo‘sh qilib bo‘lmaydi. */
export class UpdateWholesalerDto extends PartialType(CreateWholesalerDto, {
  skipNullProperties: false,
}) {
  @ApiPropertyOptional({
    enum: [ShopStatus.ACTIVE, ShopStatus.SUSPENDED],
    description: 'To‘xtatilgan optovik offerlari sotuvdan olinadi',
  })
  @IsOptional()
  @IsIn([ShopStatus.ACTIVE, ShopStatus.SUSPENDED])
  status?: ShopStatus.ACTIVE | ShopStatus.SUSPENDED;

  /**
   * BE-25 (FE-25 §8, FE-23 §1): to‘xtatish sababi — `status: SUSPENDED` ga o‘tishda majburiy (400 `details[reason]`).
   * Holat `SUSPENDED` ga o‘tmasa — e’tiborsiz [taklif]; qayta faollashtirishda sabab tozalanadi.
   */
  @ApiPropertyOptional({
    example: 'Sertifikat muddati o‘tgan — yangisini kutamiz',
    minLength: 1,
    maxLength: 500,
    description:
      'To‘xtatish sababi: `status: SUSPENDED` ga o‘tishda majburiy, boshqa holda e’tiborsiz',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason?: string;
}

/** Ichki: gateway → catalog `catalog.wholesaler.admin-update` (kim o‘zgartirdi — holat tarixi uchun). */
export interface UpdateWholesalerInput {
  id: string;
  dto: UpdateWholesalerDto;
  actorId?: string | null;
}

export class AdminWholesalersQueryDto {
  @ApiPropertyOptional({
    example: 'gadget',
    description: 'Nom yoki STIR bo‘yicha',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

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
}

/** BE-25 (FE-23 §1, FE-25 §4): kabinet — kirish raqami, admin taklifi, birinchi va oxirgi kirish (identity dan). */
export class WholesalerCabinetDto {
  @ApiProperty({
    example: '+998901110015',
    description: 'Kabinetga SMS kod bilan kiradigan raqam (identity)',
  })
  phone: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-11-28T05:05:00.000Z',
    description:
      'Admin kabinetga taklif qilgan vaqt (`POST …/owner`); o‘zi ro‘yxatdan o‘tganda null [taklif]',
  })
  invitedAt: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-11-28T09:12:00.000Z',
    description: 'Birinchi kirish (sessiya) — hali kirmagan bo‘lsa null',
  })
  openedAt: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-12-07T08:40:00.000Z',
    description:
      'Oxirgi kirish yoki sessiya yangilanishi (aniqligi ~1 soat — access token muddati)',
  })
  lastActiveAt: string | null;
}

/** BE-25 (FE-23 §2): admin arizani ko‘rib chiqishda qo‘shimcha hujjat so‘radi. */
export class WholesalerDocumentRequestDto {
  @ApiProperty({ example: 'Guvohnomaning ikkinchi beti ham kerak' })
  note: string;
  @ApiProperty({ example: '2026-12-07T06:30:00.000Z' }) at: string;
}

export class WholesalerDto {
  @ApiProperty({ example: '15' }) id: string;
  @ApiProperty({ example: 'Gadget Trade MChJ' }) name: string;
  @ApiProperty({ example: 'gadget-trade-mchj-15' }) slug: string;
  @ApiProperty({ enum: ShopStatus }) status: ShopStatus;
  @ApiProperty({ enum: WholesalerLegalType, nullable: true })
  legalType: WholesalerLegalType | null;
  @ApiProperty({ example: '305123456', nullable: true, type: String }) tin:
    string | null;
  @ApiProperty({ example: 'Kapitalbank', nullable: true, type: String })
  bankName: string | null;
  @ApiProperty({
    example: '20208000900123456001',
    nullable: true,
    type: String,
  })
  bankAccount: string | null;
  @ApiProperty({ example: '01158', nullable: true, type: String }) bankMfo:
    string | null;
  @ApiProperty({ example: 'K-2026/014', nullable: true, type: String })
  contractNumber: string | null;
  @ApiProperty({ example: '2026-11-20', nullable: true, type: String })
  contractDate: string | null;
  @ApiProperty({ example: '+998901234567', nullable: true, type: String })
  phone: string | null;
  @ApiProperty({ nullable: true, type: String }) address: string | null;
  @ApiProperty({ nullable: true, type: String }) description: string | null;
  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description: 'Optovik kabineti foydalanuvchisi (BE-30)',
  })
  ownerUserId: string | null;
  @ApiProperty({
    example: '1.0',
    nullable: true,
    type: String,
    description:
      'Elektron shartnoma versiyasi (o‘zi ro‘yxatdan o‘tgan optovik, BE-30); qog‘oz shartnomada null',
  })
  contractVersion: string | null;
  @ApiProperty({ nullable: true, type: String })
  contractAcceptedAt: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Ro‘yxat rad etilgan sabab (BE-30)',
  })
  moderationNote: string | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Karimov Akmal Botirovich',
    description: 'Rahbar (F.I.Sh.) — BE-25 (FE-23 §1)',
  })
  directorName: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2027-01-12T11:40:00.000Z',
    description:
      'Holat oxirgi marta o‘zgargan vaqt (kiritish, tasdiq/rad, to‘xtatish, qayta faollashtirish, qayta yuborish)',
  })
  statusChangedAt: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Nodira Karimova',
    description:
      'Holatni o‘zgartirgan foydalanuvchi ismi — faqat admin javobida; optovik kabinetida doim null',
  })
  statusChangedBy: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description:
      'To‘xtatish sababi (`SUSPENDED`); qayta faollashtirilganda null',
  })
  suspendReason: string | null;
  @ApiProperty({
    type: WholesalerDocumentRequestDto,
    nullable: true,
    description:
      'Admin so‘ragan qo‘shimcha hujjat (`PENDING` ariza); yangi KYC hujjat, tasdiq yoki raddan keyin null',
  })
  documentRequest: WholesalerDocumentRequestDto | null;
  @ApiPropertyOptional({
    type: WholesalerCabinetDto,
    nullable: true,
    description:
      'Kabinet (identity): `GET /wholesaler/profile`, `POST /wholesaler/profile`, `POST /wholesaler/contract/accept`, ' +
      '`GET /admin/wholesalers`, `GET /admin/wholesalers/{id}` da. Kabinet egasi yo‘q yoki identity javob bermasa — null',
  })
  cabinet?: WholesalerCabinetDto | null;
  /**
   * BE-25 13-tur (FE-23 §10): kalit kabinet va admin javoblarida doim bor (so‘rov yo‘q — null; frontend kalit borligiga
   * qaraydi). Ichki RPC (`catalog.wholesaler.me` bayroqsiz, shartnoma PDF) da yo‘q bo‘lishi mumkin.
   */
  @ApiPropertyOptional({
    type: WholesalerRequisitesChangeViewDto,
    nullable: true,
    description:
      'Rekvizit o‘zgarishi so‘rovi. Kabinet: `PENDING` yoki rad etilgan (`REJECTED`, 30 kun, yopilmagan); admin: faqat `PENDING`. Yo‘q — null',
  })
  requisitesChangeRequest?: WholesalerRequisitesChangeViewDto | null;
  @ApiPropertyOptional({
    type: WholesalerBankChangeViewDto,
    nullable: true,
    description:
      'Bank hisobi o‘zgarishi so‘rovi (SMS kod bilan tasdiqlangan). Kabinet: `PENDING` yoki rad etilgan (`REJECTED`, 30 kun, yopilmagan); admin: faqat `PENDING`. Tasdiqlanguncha to‘lovlar joriy hisobga. Yo‘q — null',
  })
  bankChangeRequest?: WholesalerBankChangeViewDto | null;
}

/**
 * Ichki (catalog → gateway, admin RPC lari): holatni o‘zgartirgan foydalanuvchi ID si. Gateway uni ismga almashtiradi
 * (`statusChangedBy`) va javobdan olib tashlaydi.
 */
export type WholesalerRecord = WholesalerDto & {
  statusChangedById?: string | null;
};

export class WholesalerPageDto {
  @ApiProperty({ type: [WholesalerDto] }) items: WholesalerDto[];
  @ApiProperty({ example: 3 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}

/**
 * finance → catalog (BE-33): bank to‘lov fayli uchun optovik (oluvchi) rekvizitlari. Faqat ichki RPC — rekvizitlar
 * ochiq javoblarga chiqmaydi (BE-07 `select: false`).
 */
export const CATALOG_WHOLESALER_PAYMENT_DETAILS =
  'catalog.wholesaler.payment-details';

export interface WholesalerPaymentDetails {
  id: string;
  name: string;
  tin: string | null;
  bankName: string | null;
  bankAccount: string | null;
  bankMfo: string | null;
  /** Komissiya shartnomasi — to‘lov maqsadi matnida. */
  contractNumber: string | null;
  /** YYYY-MM-DD */
  contractDate: string | null;
}
