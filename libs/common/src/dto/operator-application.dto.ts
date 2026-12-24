import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  AcceptAgreementDto,
  LegalDocumentType,
  RegisterAffiliateDto,
} from './affiliate-auth.dto';
import { trimLeadText } from './lead.dto';
import { PRIVATE_DOCUMENT_TYPES } from './wholesaler-cabinet.dto';

// BE-80 (TZ 1-bo‘lim 7-qaror; ega qarori 2026-12-23): uydan ishlaydigan operator YaTT — SMS kod bilan o‘zi ro‘yxatdan
// o‘tadi, YaTT ma’lumotini yuboradi, admin tasdiqlaydi. Qarorlar: docs/BE-80-YATT-OPERATOR.md.

/** Operatorning ish turi: BE-81 haqni shu belgi bo‘yicha hisoblaydi. */
export enum OperatorEmployment {
  /** Shtatdagi operator — superadmin qo‘shadi, telefon va parol bilan kiradi. */
  STAFF = 'STAFF',
  /** Shtatdan tashqari (YaTT) — o‘zi ro‘yxatdan o‘tadi, admin tasdiqlamaguncha lid yo‘q. */
  FREELANCE = 'FREELANCE',
}

export const OPERATOR_APPLICATION_RPC = {
  /** gateway → identity */
  REGISTER: 'auth.register.operator',
  MINE: 'identity.operator-application.mine',
  SUBMIT: 'identity.operator-application.submit',
  AGREEMENT_ACCEPT: 'identity.operator-application.agreement.accept',
  LIST: 'identity.operator-application.list',
  GET: 'identity.operator-application.get',
  /** Operator o‘z hujjatini ochadi → `{ id }` (havola shu arizaga). */
  DOCUMENT_MINE: 'identity.operator-application.document-mine',
  /** Admin hujjatni ochadi — avval audit → `{ id }`. */
  DOCUMENT: 'identity.operator-application.document',
  /** Imzolangan havola ochilganda — saqlash kaliti. */
  FILE: 'identity.operator-application.file',
  APPROVE: 'identity.operator-application.approve',
  REJECT: 'identity.operator-application.reject',
  REVOKE: 'identity.operator-application.revoke',
  /** gateway → file-service */
  STORE_FILE: 'file.operator-application.store',
  REMOVE_FILE: 'file.operator-application.remove',
} as const;

/** Guvohnoma — yopiq joyda, ochiq URL yo‘q (BE-30 dagi kabi). */
export const OPERATOR_DOCUMENT_FOLDER = 'private/operator-applications';
export const OPERATOR_DOCUMENT_KEY = new RegExp(
  `^${OPERATOR_DOCUMENT_FOLDER}/[1-9]\\d{0,18}/[0-9a-f-]{36}\\.(?:pdf|jpg|png)$`,
);

/** Bir operator 24 soatda yubora oladigan arizalar soni [taklif]. */
export const OPERATOR_APPLICATIONS_PER_DAY = 10;

export enum OperatorApplicationStatus {
  /** «Tekshiruvda». */
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  /** Tasdiq qaytarib olingan. */
  REVOKED = 'REVOKED',
  /** Tekshirilmasdan yangi ariza bilan almashtirilgan (faqat tarixda). */
  SUPERSEDED = 'SUPERSEDED',
  /** Rol almashgan yoki hisob o‘chirilgan (faqat tarixda). */
  CLOSED = 'CLOSED',
}

/** Admin ro‘yxatidagi holatlar. */
export const OPERATOR_APPLICATION_LIST_STATUSES = [
  OperatorApplicationStatus.PENDING,
  OperatorApplicationStatus.APPROVED,
  OperatorApplicationStatus.REJECTED,
  OperatorApplicationStatus.REVOKED,
] as const;

/** Operator ko‘radigan holat: hali yubormagan bo‘lsa — `NOT_SUBMITTED`. */
export const OPERATOR_APPLICATION_STATES = [
  'NOT_SUBMITTED',
  ...OPERATOR_APPLICATION_LIST_STATUSES,
] as const;
export type OperatorApplicationState =
  (typeof OPERATOR_APPLICATION_STATES)[number];

/** `POST /auth/register/operator` — SMS tasdig‘idan keyin. */
export class RegisterOperatorDto extends PickType(RegisterAffiliateDto, [
  'registrationToken',
  'consentVersion',
] as const) {
  @ApiProperty({
    example: '1.0',
    description:
      'Qabul qilingan operator ofertasi versiyasi (`GET /legal/documents/operator-offer`)',
  })
  @IsString()
  @MaxLength(20)
  offerVersion: string;
}

/** `POST /operator/application` — matn maydonlari; guvohnoma `file` maydonida (multipart). */
export class SubmitOperatorApplicationDto {
  @ApiProperty({
    example: 'Jasur',
    description: 'Guvohnomadagidek',
    maxLength: 100,
  })
  @Transform(trimLeadText)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  firstName: string;

  @ApiProperty({ example: 'Tursunov', maxLength: 100 })
  @Transform(trimLeadText)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  lastName: string;

  @ApiProperty({ example: '305123456', description: 'YaTT STIR i, 9 raqam' })
  @Transform(trimLeadText)
  @Matches(/^\d{9}$/, { message: 'STIR 9 ta raqamdan iborat' })
  tin: string;
}

/** Operator ofertasi yoki rozilikning yangi versiyasini qabul qilish. */
export const OPERATOR_DOCUMENTS = [
  LegalDocumentType.OPERATOR_OFFER,
  LegalDocumentType.PERSONAL_DATA_CONSENT,
] as const;

export class AcceptOperatorAgreementDto extends PickType(AcceptAgreementDto, [
  'version',
] as const) {
  @ApiProperty({
    enum: OPERATOR_DOCUMENTS,
    example: LegalDocumentType.OPERATOR_OFFER,
  })
  @IsIn(OPERATOR_DOCUMENTS)
  type: (typeof OPERATOR_DOCUMENTS)[number];
}

export class OperatorPendingAgreementDto {
  @ApiProperty({ enum: OPERATOR_DOCUMENTS }) type: LegalDocumentType;
  @ApiProperty({ example: '1.1' }) version: string;
}

/** `GET /operator/application` — operator o‘z arizasi. */
export class MyOperatorApplicationDto {
  @ApiProperty({
    enum: OPERATOR_APPLICATION_STATES,
    example: 'PENDING',
    description:
      '`NOT_SUBMITTED` — YaTT ma’lumoti hali yuborilmagan; `PENDING` — «Tekshiruvda»; `APPROVED` — ish joyi ochiq; ' +
      '`REJECTED`, `REVOKED` — `reason` da sabab, qayta yuborish mumkin',
  })
  status: OperatorApplicationState;

  @ApiProperty({
    example: '12',
    nullable: true,
    type: String,
    description: 'Oxirgi ariza; yuborilmagan — null (quyidagilar ham)',
  })
  id: string | null;
  @ApiProperty({ example: 'Jasur', nullable: true, type: String })
  firstName: string | null;
  @ApiProperty({ example: 'Tursunov', nullable: true, type: String })
  lastName: string | null;
  @ApiProperty({ example: '305123456', nullable: true, type: String })
  tin: string | null;
  @ApiProperty({ example: 'guvohnoma.pdf', nullable: true, type: String })
  documentName: string | null;
  @ApiProperty({
    example: '1.0',
    nullable: true,
    type: String,
    description: 'Ariza yuborilganda qabul qilingan operator ofertasi',
  })
  offerVersion: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  submittedAt: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'Oxirgi qaror (tasdiq, rad, qaytarib olish) vaqti',
  })
  decidedAt: string | null;
  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description: 'Rad etish yoki tasdiqni qaytarib olish sababi',
  })
  reason: string | null;

  @ApiProperty({
    type: [OperatorPendingAgreementDto],
    description:
      'E’lon qilingan, hali qabul qilinmagan yangi versiyalar (`POST /operator/application/agreements`). Ariza yuborishdan ' +
      'oldin bo‘sh bo‘lishi shart; tasdiqlangan operatorni to‘xtatmaydi',
  })
  pendingAgreements: OperatorPendingAgreementDto[];
}

export class OperatorApplicationListQueryDto {
  @ApiPropertyOptional({
    enum: OPERATOR_APPLICATION_LIST_STATUSES,
    description: 'Berilmasa — hammasi (tekshiriladiganlari tepada)',
  })
  @IsOptional()
  @IsEnum(OPERATOR_APPLICATION_LIST_STATUSES)
  status?: (typeof OPERATOR_APPLICATION_LIST_STATUSES)[number];

  @ApiPropertyOptional({
    example: '305123456',
    maxLength: 100,
    description: 'Ism, telefon yoki STIR (qismi)',
  })
  @IsOptional()
  @Transform(trimLeadText)
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ example: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  page?: number;

  @ApiPropertyOptional({ example: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class OperatorApplicationActorDto {
  @ApiProperty({ example: '7' }) id: string;
  @ApiProperty({ example: 'Nodira Admin', nullable: true, type: String })
  name: string | null;
}

/** Admin ro‘yxati qatori — har operatorning oxirgi arizasi. */
export class OperatorApplicationDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty({ example: '41', description: 'Operator (foydalanuvchi) ID si' })
  operatorId: string;
  @ApiProperty({ example: 'Jasur' }) firstName: string;
  @ApiProperty({ example: 'Tursunov' }) lastName: string;
  @ApiProperty({ example: '+998901112233' }) phone: string;
  @ApiProperty({ example: '305123456' }) tin: string;
  @ApiProperty({ enum: OperatorApplicationStatus })
  status: OperatorApplicationStatus;
  @ApiProperty({ format: 'date-time' }) submittedAt: string;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'Oxirgi qaror vaqti; tekshiruvda — null',
  })
  decidedAt: string | null;
  @ApiProperty({
    type: OperatorApplicationActorDto,
    nullable: true,
    description: 'Oxirgi qarorni kim qabul qilgan',
  })
  decidedBy: OperatorApplicationActorDto | null;
  @ApiProperty({ nullable: true, type: String, example: null })
  reason: string | null;
}

/** Holatlar soni — har kalit doim bor (0 bilan). */
export class OperatorApplicationCountsDto implements Record<
  (typeof OPERATOR_APPLICATION_LIST_STATUSES)[number],
  number
> {
  @ApiProperty({ example: 3 }) PENDING: number;
  @ApiProperty({ example: 12 }) APPROVED: number;
  @ApiProperty({ example: 1 }) REJECTED: number;
  @ApiProperty({ example: 0 }) REVOKED: number;
}

export class OperatorApplicationPageDto {
  @ApiProperty({ type: [OperatorApplicationDto] })
  items: OperatorApplicationDto[];
  @ApiProperty({
    type: OperatorApplicationCountsDto,
    description: 'Filtr va qidiruvdan qat’i nazar',
  })
  counts: OperatorApplicationCountsDto;
  @ApiProperty({ example: 3 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}

export class OperatorSameTinDto {
  @ApiProperty({ example: '12' }) applicationId: string;
  @ApiProperty({ example: '57' }) operatorId: string;
  @ApiProperty({ example: 'Jasur Tursunov' }) name: string;
  @ApiProperty({ enum: OperatorApplicationStatus })
  status: OperatorApplicationStatus;
}

export class OperatorApplicationDetailDto extends OperatorApplicationDto {
  @ApiProperty({ example: '1.0' }) offerVersion: string;
  @ApiProperty({ example: 'guvohnoma.pdf' }) documentName: string;
  @ApiProperty({ enum: PRIVATE_DOCUMENT_TYPES }) documentType: string;
  @ApiProperty({ example: 524288 }) documentSize: number;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'Tasdiqlangan vaqt (qaytarib olingandan keyin ham qoladi)',
  })
  approvedAt: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description: 'Yopilgan vaqt: rad, qaytarib olish, almashtirish',
  })
  closedAt: string | null;
  @ApiProperty({
    example: false,
    description: 'Hisob bloklangan — tasdiqlansa ham kira olmaydi',
  })
  isBlocked: boolean;
  @ApiProperty({
    type: [OperatorSameTinDto],
    description:
      'Shu STIR bilan boshqa operatorlar (tekshiruvda yoki tasdiqlangan) — ogohlantirish; tasdiqlangani bor bo‘lsa tasdiq 409 `TIN_TAKEN`',
  })
  sameTin: OperatorSameTinDto[];
  @ApiProperty({
    type: [OperatorApplicationDto],
    description: 'Shu operatorning oldingi arizalari, yangisi tepada',
  })
  history: OperatorApplicationDto[];
}

/** Rad etish va tasdiqni qaytarib olish — sabab majburiy, operatorga ko‘rinadi. */
export class OperatorApplicationReasonDto {
  @ApiProperty({
    example: 'Guvohnoma o‘qilmaydi — qayta yuklang',
    minLength: 3,
    maxLength: 500,
  })
  @Transform(trimLeadText)
  @IsString({ message: 'reason — sabab majburiy' })
  @MinLength(3, { message: 'reason — sabab majburiy (kamida 3 belgi)' })
  @MaxLength(500)
  reason: string;
}

export class RevokeOperatorResultDto extends OperatorApplicationDetailDto {
  @ApiProperty({
    example: 2,
    nullable: true,
    type: Number,
    description:
      'Navbatga qaytgan bronlar soni. null — lid xizmati javob bermadi: bronlar muddati (10 daqiqa) bilan qaytadi yoki ' +
      'so‘rovni takrorlang',
  })
  releasedBookings: number | null;
}

/** Ichki: file-service → gateway → identity. */
export interface OperatorDocumentFile {
  objectKey: string;
  fileName: string;
  contentType: string;
  size: number;
}

/** Ichki: gateway → identity. `document` null — oldingi arizadagi fayl qoladi. */
export interface SubmitOperatorApplicationInput {
  operatorId: string;
  dto: SubmitOperatorApplicationDto;
  document: OperatorDocumentFile | null;
  ip?: string | null;
}

/** Ichki: gateway → identity, admin qarori. */
export interface DecideOperatorApplicationInput {
  id: string;
  actorId: string;
  reason?: string;
  ip?: string | null;
}
