import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateBy,
} from 'class-validator';
import { toPlainText } from '../text/plain-text';
import { IsLeadBigintId } from './lead.dto';

/**
 * BE-25 (FE-23 §9): partiyani qaytarib olish so‘rovi — optovik muddati sabab sotuvdan chiqqan (yoki muddati yaqin)
 * partiyani omborga «qaytarib bering» deydi (`POST /wholesaler/stock/lots/{id}/return-request`). So‘rovning o‘zi qoldiqni
 * o‘zgartirmaydi. BE-57 (OMB-6): admin olib ketish kunini belgilaydi yoki sabab bilan rad etadi; ombor so‘rovni optovikka
 * topshirish aktiga (OT-…) kiritadi, vakilga topshirilganda qoldiq kamayadi (`RETURN_TO_SUPPLIER`) va so‘rov `DONE`.
 * Admin va omborchi so‘rovlarni `GET /admin/inventory/lot-return-requests` da ko‘radi.
 */
export const LOT_RETURN_REQUEST_RPC = {
  /** inventory: optovik so‘rovi — partiya, qoldiq (`GET /wholesaler/stock/lots` hisobi) va ochiq so‘rov tekshiruvi. */
  CREATE: 'inventory.wholesaler.lot-return-request',
  /** inventory: admin ro‘yxati — holat va optovik bo‘yicha, sahifalab. */
  LIST: 'inventory.admin.lot-return-requests',
  /** inventory (BE-57): admin olib ketish kunini belgilaydi yoki o‘zgartiradi (`REQUESTED`/`SCHEDULED` → `SCHEDULED`). */
  SCHEDULE: 'inventory.admin.lot-return-request-schedule',
  /** inventory (BE-57): admin sabab bilan rad etadi (`REQUESTED`/`SCHEDULED` → `REJECTED`). */
  REJECT: 'inventory.admin.lot-return-request-reject',
} as const;

/**
 * So‘rov holati: `REQUESTED` → `SCHEDULED` (admin kun belgiladi yoki ombor aktga kiritdi — BE-57) → `DONE` (akt vakilga
 * topshirildi). `REQUESTED`/`SCHEDULED` → `REJECTED` (admin, sabab bilan). `CANCELLED` (optovik qaytarib oladi) — hali
 * yozilmaydi (keyingi ish).
 */
export enum LotReturnRequestStatus {
  /** Optovik yubordi, ombor hali ko‘rib chiqmagan. */
  REQUESTED = 'REQUESTED',
  /** Olib ketish kuni belgilangan (`pickupDate`). */
  SCHEDULED = 'SCHEDULED',
  /** Tovar optovikka topshirildi (OT-akt). */
  DONE = 'DONE',
  /** Optovik qaytarib oldi (hali yozilmaydi). */
  CANCELLED = 'CANCELLED',
  /** Admin rad etdi (`rejectReason`). */
  REJECTED = 'REJECTED',
}

/** Ochiq so‘rov: partiyada bittadan ortiq bo‘lmaydi (jadvaldagi qisman UNIQUE indeks shu ro‘yxat bilan). */
export const LOT_RETURN_REQUEST_OPEN_STATUSES: readonly LotReturnRequestStatus[] =
  [LotReturnRequestStatus.REQUESTED, LotReturnRequestStatus.SCHEDULED];

/** Optovik izohi — eng ko‘p belgi (FE-23 §9, frontend `maxLength`). */
export const LOT_RETURN_REQUEST_COMMENT_MAX = 500;

/** Olib ketish kuni: bugundan (Toshkent) shuncha kungacha [taklif]. */
export const LOT_RETURN_PICKUP_MAX_DAYS = 60;
/** Rad etish sababi: tozalangandan keyin 3…500 belgi (TC4 «sababsiz — 400»). */
export const LOT_RETURN_REJECT_REASON_MIN = 3;
export const LOT_RETURN_REJECT_REASON_MAX = 500;

/** inventory → notification (outbox): optovik partiyani qaytarib olishni so‘radi — admin va superadminga. */
export const LOT_RETURN_REQUESTED_EVENT = 'inventory.lot.return-requested';

export interface LotReturnRequestedEvent {
  /** So‘rov ID si (jadval). */
  requestId: string;
  /** `RR-000001`. */
  number: string;
  /** Partiya — postavka qatori ID si. */
  lotId: string;
  /** Postavka raqami `PS-…`. */
  lotNumber: string;
  wholesalerId: string;
  productId: string;
  productName: string;
  sku: string;
  quantity: number;
  /** ISO 8601. */
  createdAt: string;
}

/** inventory → notification (outbox, BE-57): admin olib ketish kunini belgiladi — optovik kabinetiga. */
export const LOT_RETURN_SCHEDULED_EVENT = 'inventory.lot.return-scheduled';
/** inventory → notification (outbox, BE-57): admin so‘rovni rad etdi — optovik kabinetiga (sabab bilan). */
export const LOT_RETURN_REJECTED_EVENT = 'inventory.lot.return-rejected';

/** Kun belgilash va rad etish hodisalarining umumiy qismi (xodim ismi kirmaydi). */
interface LotReturnDecisionEventBase {
  requestId: string;
  /** `RR-000001`. */
  number: string;
  /** Partiya — postavka qatori ID si. */
  lotId: string;
  /** `PS-…`. */
  lotNumber: string;
  wholesalerId: string;
  productName: string;
  sku: string;
  quantity: number;
}

export interface LotReturnScheduledEvent extends LotReturnDecisionEventBase {
  /** `YYYY-MM-DD` (Toshkent kuni). */
  pickupDate: string;
  /** Kun avval ham belgilangan edi (o‘zgartirildi). */
  rescheduled: boolean;
  /** ISO 8601. */
  scheduledAt: string;
}

export interface LotReturnRejectedEvent extends LotReturnDecisionEventBase {
  reason: string;
  /** ISO 8601. */
  rejectedAt: string;
}

/** `YYYY-MM-DD` va haqiqiy kalendar kuni (`2026-02-30` — yo‘q). */
export function isCalendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

const trimToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;

export class WholesalerLotReturnRequestDto {
  @ApiProperty({
    example: 60,
    minimum: 1,
    description:
      'Butun son: 1 … partiyaning `onHand` i (`GET /wholesaler/stock/lots` dagi); ko‘p bo‘lsa — 400 `details[quantity]`',
  })
  @IsInt({ message: 'quantity — butun son' })
  @Min(1, { message: 'quantity — kamida 1' })
  @Max(1_000_000, { message: 'quantity — juda katta' })
  quantity: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: 'Keyingi hafta olib ketamiz',
    maxLength: LOT_RETURN_REQUEST_COMMENT_MAX,
    description: 'Ixtiyoriy; bo‘shliqlar olib tashlanadi, bo‘sh — null',
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'comment — matn' })
  @MaxLength(LOT_RETURN_REQUEST_COMMENT_MAX, {
    message: `comment — ${LOT_RETURN_REQUEST_COMMENT_MAX} belgigacha`,
  })
  comment?: string | null;
}

export class WholesalerLotReturnRequestResultDto {
  @ApiProperty({ example: 'RR-000001', description: 'So‘rov raqami' })
  id: string;

  @ApiProperty({
    example: '348',
    description:
      'Partiya — postavka qatori ID si (`GET /wholesaler/stock/lots` dagi `id`)',
  })
  lotId: string;

  @ApiProperty({ example: 60 }) quantity: number;

  @ApiProperty({
    enum: LotReturnRequestStatus,
    example: LotReturnRequestStatus.REQUESTED,
    description: 'Yangi so‘rov — doim `REQUESTED`',
  })
  status: LotReturnRequestStatus;

  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2026-12-07T09:15:00.000Z',
  })
  createdAt: Date;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Keyingi hafta olib ketamiz',
  })
  comment: string | null;
}

/** `GET /wholesaler/stock/lots` qatoridagi ochiq so‘rov (`REQUESTED` yoki `SCHEDULED`). */
export class WholesalerStockLotReturnRequestDto {
  @ApiProperty({ example: 'RR-000001' }) id: string;
  @ApiProperty({ example: 60 }) quantity: number;
  @ApiProperty({
    enum: LotReturnRequestStatus,
    example: LotReturnRequestStatus.REQUESTED,
    description: 'Faqat ochiq holatlar: `REQUESTED`, `SCHEDULED`',
  })
  status: LotReturnRequestStatus;
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2026-12-07T09:15:00.000Z',
  })
  createdAt: Date;
  /**
   * BE-57: olib ketish kuni (admin belgilagan yoki ombor aktga kiritgan kun). Inventory doim qo‘yadi; TS da ixtiyoriy —
   * gateway Swagger misoli eski shaklda qolishi mumkin.
   */
  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description:
      'Olib ketish kuni (`YYYY-MM-DD`, Toshkent) — `SCHEDULED` da; `REQUESTED` da null',
  })
  pickupDate?: string | null;
}

export class AdminLotReturnRequestQueryDto {
  @ApiPropertyOptional({
    enum: LotReturnRequestStatus,
    description: 'Faqat shu holatdagi so‘rovlar (berilmasa — hammasi)',
  })
  @IsOptional()
  @IsEnum(LotReturnRequestStatus, {
    message: `status — ${Object.values(LotReturnRequestStatus).join(', ')} dan biri`,
  })
  status?: LotReturnRequestStatus;

  @ApiPropertyOptional({ example: '15', description: 'Optovik ID si' })
  @IsOptional()
  @IsLeadBigintId('wholesalerId')
  wholesalerId?: string;

  @ApiPropertyOptional({ example: 1, default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ example: 20, default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class AdminLotReturnRequestDto {
  @ApiProperty({ example: '1', description: 'So‘rov ID si' })
  id: string;
  @ApiProperty({
    example: 'RR-000001',
    description: 'Optovik kabinetidagi raqam',
  })
  number: string;
  @ApiProperty({
    enum: LotReturnRequestStatus,
    example: LotReturnRequestStatus.REQUESTED,
  })
  status: LotReturnRequestStatus;

  @ApiProperty({ example: '15' }) wholesalerId: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Gadget Trade MChJ',
    description: 'Katalogdan; javob bermasa — null',
  })
  wholesalerName: string | null;

  @ApiProperty({
    example: '348',
    description: 'Partiya — postavka qatori ID si',
  })
  lotId: string;
  @ApiProperty({ example: 'PS-000120', description: 'Postavka raqami' })
  lotNumber: string;
  @ApiProperty({ example: '120' }) shipmentId: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '31',
    description:
      'Ombor partiyasi (`GET /admin/inventory/lots` dagi `id`); muddatsiz qatorda null',
  })
  stockLotId: string | null;

  @ApiProperty({ example: '511' }) productId: string;
  @ApiProperty({ example: 'Vitamin kompleksi', description: 'E’londagi nom' })
  productName: string;
  @ApiProperty({ example: '901' }) variantId: string;
  @ApiProperty({ example: 'VIT-60' }) sku: string;
  @ApiProperty({ nullable: true, type: String, example: 'P-2026-11' })
  batch: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2027-02-02',
    description: 'Yaroqlilik muddati — muddati kuzatiladigan partiyada',
  })
  expiryDate: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'D-01-2' })
  cell: string | null;

  @ApiProperty({ example: 60, description: 'So‘ralgan dona' })
  quantity: number;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Keyingi hafta olib ketamiz',
  })
  comment: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2026-12-07T09:15:00.000Z',
  })
  createdAt: Date;
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2026-12-07T09:15:00.000Z',
  })
  updatedAt: Date;

  @ApiProperty({
    example: '501',
    description: 'So‘rovni yuborgan foydalanuvchi (optovik kabineti egasi)',
  })
  requestedBy: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Akmal Karimov',
    description: 'Identity dan; javob bermasa yoki ism yo‘q — null',
  })
  requestedByName: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-12-20',
    description:
      'Olib ketish kuni (Toshkent, `YYYY-MM-DD`); belgilanmagan — null',
  })
  pickupDate: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description: 'Rad etish sababi (`REJECTED` da)',
  })
  rejectReason: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    example: '2026-12-08T10:00:00.000Z',
    description:
      'Qaror payti: rad etilgan yoki oxirgi marta kun belgilangan payt; qaror yo‘q — null',
  })
  decidedAt: Date | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'OT-000001',
    description:
      'So‘rov kiritilgan optovikka topshirish akti (imzo kutayotgan yoki topshirilgan); yo‘q — null',
  })
  actId: string | null;
}

export class AdminLotReturnRequestScheduleDto {
  @ApiProperty({
    example: '2026-12-20',
    description: `Olib ketish kuni (Toshkent): bugundan ${LOT_RETURN_PICKUP_MAX_DAYS} kungacha; boshqasi — 400 \`details[pickupDate]\``,
  })
  @IsString({ message: 'pickupDate — YYYY-MM-DD' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'pickupDate — YYYY-MM-DD' })
  @ValidateBy({
    name: 'isCalendarDay',
    validator: {
      validate: (value) => isCalendarDay(value),
      defaultMessage: () => 'pickupDate — bunday kun yo‘q',
    },
  })
  pickupDate: string;
}

export class AdminLotReturnRequestRejectDto {
  @ApiProperty({
    example: 'Partiya boshqa optovikka tegishli emas — hujjat yo‘q',
    minLength: LOT_RETURN_REJECT_REASON_MIN,
    maxLength: LOT_RETURN_REJECT_REASON_MAX,
    description:
      'Majburiy; boshqaruv belgilari va ortiqcha bo‘shliqlar olib tashlanadi, keyin 3…500 belgi',
  })
  @Transform(toPlainText)
  @IsString({ message: 'reason — matn' })
  @MinLength(LOT_RETURN_REJECT_REASON_MIN, {
    message: `reason — rad etish sababini yozing (kamida ${LOT_RETURN_REJECT_REASON_MIN} belgi)`,
  })
  @MaxLength(LOT_RETURN_REJECT_REASON_MAX, {
    message: `reason — ${LOT_RETURN_REJECT_REASON_MAX} belgigacha`,
  })
  reason: string;
}

export class AdminLotReturnRequestPageDto {
  @ApiProperty({ type: [AdminLotReturnRequestDto] })
  items: AdminLotReturnRequestDto[];
  @ApiProperty({ example: 1 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
}
