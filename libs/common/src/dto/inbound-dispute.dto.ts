import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { Role } from '../enums';
import type { PrivateDocumentContentType } from './wholesaler-cabinet.dto';

/**
 * BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz. Optovik `RECEIVED`/`DISCREPANCY` postavkaning aktiga matn va 0…5
 * fayl bilan e’tiroz bildiradi (bitta aktga bitta, akt tuzilganidan 14 kun ichida [taklif]); admin yoki superadmin
 * bitta yakuniy javob beradi, omborchi ko‘radi. Akt o‘zgarmaydi (`actChanged` doim false — akt tuzatish oqimi yo‘q).
 *
 * Fayl shu yerda: `warehouse-inbound.dto` (postavka kartasi) undan import qiladi — bu fayl esa `warehouse-inbound.dto`
 * dan hech narsa olmaydi (commonjs da aylana `require` enum ni `undefined` qilib qo‘yardi). Admin DTO lari (postavka
 * holati bilan) — `admin-inbound-dispute.dto.ts` da.
 */
export const INBOUND_DISPUTE_RPC = {
  /** inventory: fayllar saqlanishidan oldin — postavka, holat, takror, muddat, matn (yozuvsiz). */
  CHECK: 'inventory.inbound.dispute-check',
  /** inventory: e’tiroz va fayllari — postavka qulfi ostida hamma tekshiruv qaytadan. */
  CREATE: 'inventory.inbound.dispute-create',
  /** inventory: javob fayllari saqlanishidan oldin — postavka, e’tiroz, javob yo‘qligi, matn. */
  ANSWER_CHECK: 'inventory.inbound.dispute-answer-check',
  /** inventory: javob (ADMIN, SUPERADMIN) — e’tiroz qulfi ostida. */
  ANSWER: 'inventory.inbound.dispute-answer',
  /** inventory: admin ro‘yxati — ochiqlari tepada. */
  LIST: 'inventory.admin.inbound-disputes',
  /** inventory: e’tiroz fayli (imzolangan havola uchun); postavka va optovik berilsa — mos kelishi shart. */
  FILE_GET: 'inventory.inbound.dispute-file',
  /** file: yopiq saqlash (`private/inbound-disputes/<postavka>/…`) va o‘chirish. */
  STORE_FILE: 'file.inbound-dispute.store',
  REMOVE_FILE: 'file.inbound-dispute.remove',
} as const;

export enum InboundDisputeStatus {
  /** Javob kutilmoqda. */
  OPEN = 'OPEN',
  /** Admin javob berdi — yakuniy (qayta ochilmaydi). */
  ANSWERED = 'ANSWERED',
}

/** Fayl kimniki: optovik e’tirozi yoki xodim javobi. */
export enum InboundDisputeFileSide {
  WHOLESALER = 'WHOLESALER',
  STAFF = 'STAFF',
}

/** E’tiroz matni — eng ko‘p belgi (FE-23 §6.5, frontend `maxLength`). */
export const INBOUND_DISPUTE_TEXT_MAX = 1000;
/** Javob matni — eng ko‘p belgi [taklif: BE-46 akt-sverka javobi bilan bir xil]. */
export const INBOUND_DISPUTE_ANSWER_MAX = 2000;
/** Har tomonda eng ko‘p fayl (FE-23 §6.5). */
export const INBOUND_DISPUTE_FILES_MAX = 5;
/** Saqlangan fayl nomi — eng ko‘p belgi (`documentName`: 150 + kengaytma). */
export const INBOUND_DISPUTE_FILE_NAME_MAX = 160;
/**
 * E’tiroz muddati: akt tuzilganidan (`receivedAt`) shuncha kun [taklif: TZ va FE-23 da yo‘q — ombor dalili (video,
 * tovarning o‘zi) qisqa muddat saqlanadi]. Kartada `disputeUntil`.
 */
export const INBOUND_DISPUTE_WINDOW_DAYS = 14;
/** Javob beradigan rollar [taklif: «Javobni admin beradi»; omborchi o‘z sanog‘ini o‘zi baholamaydi — faqat ko‘radi]. */
export const INBOUND_DISPUTE_ANSWER_ROLES: readonly Role[] = [
  Role.ADMIN,
  Role.SUPERADMIN,
];

/** Yopiq papka (bucket siyosatida ochiq emas). Kalit postavka bo‘yicha — saqlash paytida e’tiroz ID si hali yo‘q. */
export const INBOUND_DISPUTE_FILE_FOLDER = 'private/inbound-disputes';
/** `private/inbound-disputes/<postavka ID>/<uuid>.<pdf|jpg|png>`; 1-guruh — postavka ID si. */
export const INBOUND_DISPUTE_FILE_KEY =
  /^private\/inbound-disputes\/(\d{1,19})\/[0-9a-f-]{36}\.(?:pdf|jpg|png)$/;

/** Xabarlar (frontend `message` ni ko‘rsatadi — 160 belgidan qisqa). */
export const INBOUND_DISPUTE_MESSAGES = {
  SHIPMENT_NOT_FOUND: 'Postavka topilmadi',
  NOT_RECEIVED: 'E’tiroz faqat qabul aktiga bildiriladi',
  DUPLICATE: 'Bu aktga e’tiroz allaqachon yuborilgan',
  WINDOW_PASSED: `E’tiroz muddati o‘tgan — akt ${INBOUND_DISPUTE_WINDOW_DAYS} kun ichida e’tiroz qilinadi`,
  TEXT_REQUIRED: 'E’tiroz matnini yozing',
  TEXT_TOO_LONG: `E’tiroz matni ${INBOUND_DISPUTE_TEXT_MAX} belgigacha`,
  DISPUTE_NOT_FOUND: 'E’tiroz topilmadi',
  ALREADY_ANSWERED: 'E’tirozga allaqachon javob berilgan',
  ANSWER_REQUIRED: 'Javob matnini yozing',
  ANSWER_TOO_LONG: `Javob matni ${INBOUND_DISPUTE_ANSWER_MAX} belgigacha`,
  FILE_NOT_FOUND: 'Fayl topilmadi',
  FILES_INVALID: 'Fayl ma’lumoti noto‘g‘ri',
  /** 503 — gateway HTTP javobida umumiy «Ichki xato…» bo‘lib chiqadi (rpc.util), holati saqlanadi. */
  LATE: 'So‘rov kech yetib keldi — qayta yuboring',
} as const;

/** E’tiroz raqami: `E-000012` (inventory `inbound_dispute.id`). */
export const inboundDisputeNumber = (disputeId: string) =>
  `E-${String(disputeId).padStart(6, '0')}`;

/** Akt tuzilgan payt + 14 kun; akt yo‘q (qabulgacha, bekor) — null. */
export function inboundDisputeUntil(
  receivedAt: Date | string | null | undefined,
): Date | null {
  if (receivedAt === null || receivedAt === undefined) return null;
  const at = new Date(receivedAt).getTime();
  return Number.isNaN(at)
    ? null
    : new Date(at + INBOUND_DISPUTE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
}

/** file-service saqlagan fayl — inventory ga shu ko‘rinishda yoziladi. */
export interface StoredInboundDisputeFile {
  objectKey: string;
  /** Tozalangan nom, kengaytma — aniqlangan turdan. */
  fileName: string;
  contentType: PrivateDocumentContentType;
  size: number;
}

/** `INBOUND_DISPUTE_RPC.FILE_GET` javobi (imzolangan havola va yuklab berish uchun). */
export interface InboundDisputeFileRecord {
  id: string;
  disputeId: string;
  shipmentId: string;
  wholesalerId: string;
  side: InboundDisputeFileSide;
  objectKey: string;
  fileName: string;
  contentType: PrivateDocumentContentType;
  size: number;
}

/** inventory → notification (outbox): optovik e’tiroz bildirdi — admin, superadmin va omborchiga. Matn kirmaydi. */
export const INBOUND_DISPUTE_OPENED_EVENT = 'inventory.inbound.dispute-opened';

export interface InboundDisputeOpenedEvent {
  disputeId: string;
  /** `E-000012`. */
  number: string;
  shipmentId: string;
  /** `PS-000014`. */
  shipmentNumber: string;
  wholesalerId: string;
  /** Ilova qilingan fayllar soni. */
  files: number;
  /** ISO 8601. */
  createdAt: string;
}

/** inventory → notification (outbox): e’tirozga javob berildi — optovik kabineti egasiga. Javob va xodim ismi kirmaydi. */
export const INBOUND_DISPUTE_ANSWERED_EVENT =
  'inventory.inbound.dispute-answered';

export interface InboundDisputeAnsweredEvent {
  disputeId: string;
  number: string;
  shipmentId: string;
  shipmentNumber: string;
  wholesalerId: string;
  /** ISO 8601. */
  answeredAt: string;
}

export class InboundDisputeAttachmentDto {
  @ApiProperty({
    example: '31',
    description:
      'Fayl ID si — yuklab olish havolasi uchun (`…/dispute/files/{fileId}/link`)',
  })
  id: string;
  @ApiProperty({
    example: 'qopqoq.jpg',
    description:
      'Yuklangan nom (yo‘l va boshqaruv belgilarisiz); kengaytma — fayl tarkibidan aniqlangan turdan',
  })
  name: string;
  @ApiProperty({
    enum: ['application/pdf', 'image/jpeg', 'image/png'],
    example: 'image/jpeg',
  })
  contentType: string;
  @ApiProperty({ example: 245678, description: 'Bayt' })
  size: number;
}

export class InboundDisputePersonDto {
  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description:
      'Xodimlar panelida — foydalanuvchi ID si; optovik kabinetida doim null (xodim ID si ko‘rsatilmaydi)',
  })
  id: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Nodira K.',
    description:
      'Xodimlar panelida — to‘liq ism, optovik kabinetida — qisqa («Nodira K.»); identity javob bermasa — null',
  })
  name: string | null;
  @ApiProperty({ nullable: true, enum: Role, example: Role.ADMIN })
  role: Role | null;
}

export class ShipmentDisputeAnswerDto {
  @ApiProperty({ example: 'Video tekshirildi: 2 dona qadog‘i yirtilgan edi.' })
  text: string;
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2027-01-16T09:30:00.000Z',
  })
  at: Date;
  @ApiProperty({
    type: InboundDisputePersonDto,
    nullable: true,
    description: 'Javob bergan xodim (ADMIN yoki SUPERADMIN)',
  })
  author: InboundDisputePersonDto | null;
  @ApiProperty({
    type: [InboundDisputeAttachmentDto],
    description: 'Javob fayllari (0…5)',
  })
  attachments: InboundDisputeAttachmentDto[];
  @ApiProperty({
    example: false,
    description:
      'Akt tuzatildimi — hozircha doim false (akt tuzatish oqimi yo‘q) [taklif]',
  })
  actChanged: boolean;
}

export class ShipmentDisputeDto {
  @ApiProperty({
    example: '12',
    description: 'E’tiroz ID si (raqam satr ko‘rinishida)',
  })
  id: string;
  @ApiProperty({ example: 'E-000012', description: 'E’tiroz raqami' })
  number: string;
  @ApiProperty({
    enum: InboundDisputeStatus,
    example: InboundDisputeStatus.OPEN,
  })
  status: InboundDisputeStatus;
  @ApiProperty({
    example: 'Qopqoqlar sanalmagan: 2 quti ichida 12 tadan emas, 10 tadan.',
  })
  text: string;
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2027-01-15T06:20:00.000Z',
  })
  createdAt: Date;
  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description:
      'Xodimlar panelida — e’tirozni yuborgan optovik foydalanuvchisi; optovik kabinetida null',
  })
  createdBy: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description:
      'Xodimlar panelida — to‘liq ism (identity javob bermasa null); optovik kabinetida null',
  })
  createdByName: string | null;
  @ApiProperty({
    type: [InboundDisputeAttachmentDto],
    description: 'Optovik fayllari (0…5), yuklangan tartibda',
  })
  attachments: InboundDisputeAttachmentDto[];
  @ApiProperty({
    type: ShipmentDisputeAnswerDto,
    nullable: true,
    description: 'Javob hali yo‘q — null',
  })
  answer: ShipmentDisputeAnswerDto | null;
}

/** `POST /wholesaler/shipments/{id}/disputes` (multipart): matn uzunligi xizmatda — frontend mock tartibi saqlanadi. */
export class WholesalerShipmentDisputeCreateDto {
  @ApiPropertyOptional({
    type: String,
    maxLength: INBOUND_DISPUTE_TEXT_MAX,
    example: 'Qopqoqlar sanalmagan: 2 quti ichida 12 tadan emas, 10 tadan.',
    description: `Majburiy: bo‘shliqlar olib tashlanadi, 1…${INBOUND_DISPUTE_TEXT_MAX} belgi (400 \`details[text]\`)`,
  })
  @IsOptional()
  @IsString({ message: INBOUND_DISPUTE_MESSAGES.TEXT_REQUIRED })
  text?: string;
}
