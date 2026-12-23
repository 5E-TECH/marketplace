import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { NoNulChar } from './admin-stream.dto';
import { IsLeadBigintId, trimLeadText } from './lead.dto';

/**
 * BE-67: mijoz shikoyatlari (TZ 7-bo‘lim «Aldovli reklama»; №109, №178). Mijoz aldovli reklama yoki va’da haqida
 * aytsa, operator yoki nazoratchi shikoyatni yozadi; admin uni sotuvchi sahifasi va kreativga bog‘lab chora ko‘radi.
 * Yo‘llar va qarorlar — docs/BE-67-MIJOZ-SHIKOYATLARI.md. Eski `support/tickets` (xaridor yo‘li) bu yerda ishlatilmaydi.
 */

export const LEAD_COMPLAINT_RPC = {
  CREATE: 'lead.complaint.create',
  LIST: 'lead.complaint.list',
  GET: 'lead.complaint.get',
  REVIEW: 'lead.complaint.review',
  CLOSE: 'lead.complaint.close',
  /** BE-137: saytdagi ochiq forma (aktorsiz). */
  SITE_CREATE: 'lead.complaint.site-create',
} as const;

/** Shikoyat matni va yopish izohi chegaralari. */
export const COMPLAINT_LIMITS = { text: 2000, comment: 1000 } as const;

/** Qayerdan keldi. */
export enum ComplaintSource {
  /** Operator mijoz bilan gaplashayotganda (lid kartasidan). */
  OPERATOR_CALL = 'OPERATOR_CALL',
  /** Nazoratchi (yoki admin) yozdi. */
  SUPERVISOR = 'SUPERVISOR',
  /** [taklif] Sayt aloqa formasi: `POST /storefront/complaints` (BE-137) yoki admin qo‘lda kiritgani. */
  SITE_FORM = 'SITE_FORM',
}

export enum ComplaintStatus {
  NEW = 'NEW',
  /** Admin ko‘rib chiqmoqda. */
  IN_REVIEW = 'IN_REVIEW',
  /** Izoh (va bo‘lsa, chora) bilan yopildi. */
  CLOSED = 'CLOSED',
}

/** Yopishdagi choralar (bir nechtasi birga; bo‘sh — chorasiz yopish). */
export enum ComplaintMeasure {
  /** Kreativni o‘chirish — offerdan chiqadi (BE-08). Shikoyatda kreativ bo‘lishi shart. */
  REMOVE_CREATIVE = 'REMOVE_CREATIVE',
  /** Firibgarlik markazida MISLEADING_AD hodisasi ochiq qoladi — keyingi jazo (ogohlantirish, to‘xtatish) o‘sha yerda. */
  MISLEADING_AD = 'MISLEADING_AD',
  /** Sotuvchini bloklash (BE-27/BE-35 yo‘li): sahifalar to‘xtaydi, ushlangan haq bekor, akkaunt bloklanadi. */
  BLOCK_AFFILIATE = 'BLOCK_AFFILIATE',
}

/** Shikoyat API sining o‘z xato kodlari (`errorCode`). */
export enum ComplaintErrorCode {
  /** Lid sotuvchi sahifasidan emas (sotuvchisi yo‘q) — shikoyat sotuvchiga bog‘lanmaydi — 409. */
  COMPLAINT_NO_AFFILIATE = 'COMPLAINT_NO_AFFILIATE',
  /** Holat bu amalga mos emas (yopilgan shikoyatni yopish, «ko‘rilmoqda»ni qayta olish) — 409. */
  COMPLAINT_STATUS_CONFLICT = 'COMPLAINT_STATUS_CONFLICT',
  /** Chora shikoyatga mos emas (kreativsiz yoki sotuvchisiz shikoyatda) — 400. */
  COMPLAINT_MEASURE_NOT_APPLICABLE = 'COMPLAINT_MEASURE_NOT_APPLICABLE',
}

export class CreateComplaintDto {
  @ApiPropertyOptional({
    example: '1242',
    description: 'Lid (lid kartasidan). `leadId` yoki `orderId` — bittasi',
  })
  @IsOptional()
  @IsLeadBigintId('leadId')
  leadId?: string;

  @ApiPropertyOptional({
    example: '8801',
    description:
      'Liddan yaratilgan buyurtma (mijoz yetkazilgandan keyin qo‘ng‘iroq qilsa)',
  })
  @IsOptional()
  @IsLeadBigintId('orderId')
  orderId?: string;

  @ApiPropertyOptional({
    example: '31',
    description:
      'Shikoyat qilingan kreativ (ixtiyoriy) — lid mahsulotining kreativi bo‘lishi kerak',
  })
  @IsOptional()
  @IsLeadBigintId('creativeId')
  creativeId?: string;

  @ApiPropertyOptional({
    enum: ComplaintSource,
    description:
      'Faqat ADMIN/SUPERADMIN uchun (sukut SUPERVISOR). Operator — doim OPERATOR_CALL, nazoratchi — doim SUPERVISOR',
  })
  @IsOptional()
  @IsEnum(ComplaintSource)
  source?: ComplaintSource;

  @ApiProperty({
    example:
      'Reklamada «3 ta oling — 1 tasi bepul» deyilgan, sahifada bunday taklif yo‘q ekan',
    maxLength: COMPLAINT_LIMITS.text,
  })
  @Transform(trimLeadText)
  @IsString()
  @IsNotEmpty({ message: 'text shikoyat matni majburiy' })
  @MaxLength(COMPLAINT_LIMITS.text)
  @NoNulChar('text')
  text: string;
}

export class ComplaintQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ enum: ComplaintStatus })
  @IsOptional()
  @IsEnum(ComplaintStatus)
  status?: ComplaintStatus;

  @ApiPropertyOptional({ example: '42', description: 'Sotuvchi' })
  @IsOptional()
  @IsLeadBigintId('affiliateId')
  affiliateId?: string;

  @ApiPropertyOptional({
    enum: ['true', 'false'],
    description:
      '`true` — xodim yozgan yoki havola tokeni bilan kelgan; `false` — saytdan tokensiz (ochiq forma, BE-137)',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  verified?: 'true' | 'false';

  @ApiPropertyOptional({
    example: '2027-01-08',
    description: 'Yozilgan kun (Toshkent), shu kundan',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    example: '2027-01-14',
    description: 'Yozilgan kun (Toshkent), shu kungacha (kiradi)',
  })
  @IsOptional()
  @IsDateString()
  to?: string;
}

export class CloseComplaintDto {
  @ApiProperty({
    example:
      'Yozuv tinglandi: reklamadagi aksiya sahifada yo‘q. Kreativ olib tashlandi, sotuvchi ogohlantiriladi',
    maxLength: COMPLAINT_LIMITS.comment,
  })
  @Transform(trimLeadText)
  @IsString({ message: 'comment izoh majburiy' })
  @IsNotEmpty({ message: 'comment izoh majburiy' })
  @MaxLength(COMPLAINT_LIMITS.comment)
  @NoNulChar('comment')
  comment: string;

  @ApiPropertyOptional({
    enum: ComplaintMeasure,
    isArray: true,
    example: [ComplaintMeasure.REMOVE_CREATIVE],
    description:
      'Choralar; bo‘sh yoki berilmasa — chorasiz yopiladi (asossiz yoki tushuntirildi). Har chora firibgarlik tarixida',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsEnum(ComplaintMeasure, { each: true })
  measures?: ComplaintMeasure[];
}

export class ComplaintStreamRefDto {
  @ApiProperty({ example: '9' }) id: string;
  @ApiProperty({ example: 'k7Qm2x', description: 'Sotuvchi sahifasi kodi' })
  code: string;
}

export class ComplaintDto {
  @ApiProperty({ example: '15' }) id: string;
  @ApiProperty({ enum: ComplaintStatus }) status: ComplaintStatus;
  @ApiProperty({ enum: ComplaintSource }) source: ComplaintSource;
  @ApiProperty({
    example: 'Reklamada «3 ta oling — 1 tasi bepul» deyilgan, sahifada yo‘q',
  })
  text: string;

  @ApiProperty({
    example: '1242',
    nullable: true,
    type: String,
    description:
      'null — faqat saytdan (SITE_FORM): forma ma’lumoti bo‘yicha lid topilmadi yoki bir nechta',
  })
  leadId: string | null;
  @ApiProperty({ example: '8801', nullable: true, type: String })
  orderId: string | null;

  @ApiProperty({
    example: true,
    description:
      'false — saytdan havola tokenisiz yuborilgan: kim yozgani tasdiqlanmagan, lid telefon bo‘yicha topilgan. Bunday ' +
      'shikoyat firibgarlik signaliga kirmaydi (BE-137)',
  })
  verified: boolean;

  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description: 'Mijoz sayt formasida yozgan buyurtma raqami (tekshirilmagan)',
  })
  claimedOrderNumber: string | null;

  @ApiProperty({
    example: 'Aziza',
    nullable: true,
    type: String,
    description:
      'Liddagi ism; lidsiz shikoyatda — formadagi (yozilmagan — null)',
  })
  customerName: string | null;
  @ApiProperty({
    example: '****4567',
    description: 'Mijoz raqami — niqoblangan (oxirgi 4 raqam)',
  })
  customerPhone: string;

  @ApiProperty({
    example: '501',
    nullable: true,
    type: String,
    description: 'null — lidsiz shikoyat',
  })
  productId: string | null;
  @ApiProperty({ example: 'Simsiz quloqchinlar', nullable: true, type: String })
  productName: string | null;

  @ApiProperty({
    example: '42',
    nullable: true,
    type: String,
    description:
      'Sotuvchi. null — faqat saytdan (SITE_FORM): asosiy sayt buyurtmasi yoki lidsiz shikoyat; sotuvchiga choralar ' +
      'qo‘llanmaydi (400 COMPLAINT_MEASURE_NOT_APPLICABLE)',
  })
  affiliateId: string | null;

  @ApiProperty({ example: 'Jasur Tursunov', nullable: true, type: String })
  affiliateName: string | null;

  @ApiProperty({
    type: ComplaintStreamRefDto,
    nullable: true,
    description: 'Sotuvchi sahifasi (oqim); API orqali kelgan lidda bo‘sh',
  })
  stream: ComplaintStreamRefDto | null;

  @ApiProperty({ example: '31', nullable: true, type: String })
  creativeId: string | null;

  @ApiProperty({
    example: '41',
    nullable: true,
    type: String,
    description: 'Kim yozdi; null — mijozning o‘zi, sayt formasidan',
  })
  createdBy: string | null;
  @ApiProperty({ example: 'Dilnoza', nullable: true, type: String })
  createdByName: string | null;

  @ApiProperty({ example: '2027-01-14T09:20:00.000Z' }) createdAt: Date;
  @ApiProperty({ example: null, nullable: true, type: String })
  reviewedBy: string | null;

  @ApiProperty({ example: null, nullable: true, type: String })
  reviewedAt: Date | null;

  @ApiProperty({ example: null, nullable: true, type: String })
  closedBy: string | null;

  @ApiProperty({ example: null, nullable: true, type: String })
  closedByName: string | null;

  @ApiProperty({ example: null, nullable: true, type: String })
  closedAt: Date | null;

  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description: 'Yopish izohi (majburiy)',
  })
  closeComment: string | null;

  @ApiProperty({ enum: ComplaintMeasure, isArray: true, example: [] })
  measures: ComplaintMeasure[];

  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description:
      'Firibgarlik markazidagi MISLEADING_AD hodisasi (chora bilan yopilganda)',
  })
  fraudIncidentId: string | null;
}

export class ComplaintPageDto {
  @ApiProperty({ type: [ComplaintDto] }) items: ComplaintDto[];
  @ApiProperty({ example: 8 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}

/** RPC yuklamalari (gateway → lead-service). */
export interface ComplaintCreateInput {
  actorId: string;
  source: ComplaintSource;
  leadId?: string;
  orderId?: string;
  creativeId?: string;
  text: string;
}

export interface ComplaintCloseInput {
  id: string;
  actorId: string;
  comment: string;
  measures: ComplaintMeasure[];
}
