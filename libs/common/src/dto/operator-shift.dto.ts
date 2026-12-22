import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

/**
 * BE-88 (TZ OPR-9): operator smena jadvali va ish vaqti hisobi (`lead.operator_shift`, holat jurnali
 * `lead.operator_state_log`). Nazoratchi (SUPERVISOR — faqat o‘z jamoasi), ADMIN va SUPERADMIN smenani rejalashtiradi;
 * tizim kechikish va tanaffusni operator holati tarixidan hisoblaydi. Operator faqat o‘z hisobotini ko‘radi.
 */
export const OPERATOR_SHIFT_RPC = {
  LIST: 'lead.shift.list',
  CREATE: 'lead.shift.create',
  UPDATE: 'lead.shift.update',
  DELETE: 'lead.shift.delete',
  REPORT: 'lead.shift.report',
  REPORT_CSV: 'lead.shift.report-csv',
} as const;

/** Audit (gateway): `entityType=OperatorShift`, `entityId=<smena ID>`; CSV — `OperatorShiftReport`. */
export const OPERATOR_SHIFT_AUDIT = {
  ENTITY: 'OperatorShift',
  CREATE: 'operator.shift.create',
  UPDATE: 'operator.shift.update',
  DELETE: 'operator.shift.delete',
  REPORT_ENTITY: 'OperatorShiftReport',
  EXPORT: 'operator.shift.export',
} as const;

/** Hisobot davri eng ko‘pi bilan shuncha kun [taklif]. */
export const OPERATOR_SHIFT_MAX_PERIOD_DAYS = 62;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const ID = /^[1-9]\d{0,18}$/;

/** Smena holati so‘rov paytida. */
export enum OperatorShiftStatus {
  /** Hali boshlanmagan. */
  PLANNED = 'PLANNED',
  /** Boshlangan, tugamagan — ko‘rsatkichlar hozirgacha. */
  ACTIVE = 'ACTIVE',
  FINISHED = 'FINISHED',
}

export class OperatorShiftPeriodQueryDto {
  @ApiProperty({ example: '2026-12-01', description: 'Toshkent kuni (kiradi)' })
  @Matches(DATE, { message: 'from YYYY-MM-DD sana' })
  from: string;

  @ApiProperty({
    example: '2026-12-31',
    description: `Toshkent kuni (kiradi); davr ${OPERATOR_SHIFT_MAX_PERIOD_DAYS} kungacha`,
  })
  @Matches(DATE, { message: 'to YYYY-MM-DD sana' })
  to: string;
}

export class OperatorShiftQueryDto extends OperatorShiftPeriodQueryDto {
  @ApiPropertyOptional({
    example: '61',
    description:
      'Faqat shu operator (berilmasa — hammasi; nazoratchida — o‘z jamoasi)',
  })
  @IsOptional()
  @Matches(ID, { message: 'operatorId musbat butun son' })
  operatorId?: string;
}

export class CreateOperatorShiftDto {
  @ApiProperty({ example: '61', description: 'Operator (foydalanuvchi) ID' })
  @Matches(ID, { message: 'operatorId musbat butun son' })
  operatorId: string;

  @ApiProperty({ example: '2026-12-23', description: 'Smena kuni (Toshkent)' })
  @Matches(DATE, { message: 'date YYYY-MM-DD sana' })
  date: string;

  @ApiProperty({
    example: '09:00',
    description: 'Boshlanish, HH:mm (Toshkent)',
  })
  @Matches(TIME, { message: 'start HH:mm vaqt' })
  start: string;

  @ApiProperty({
    example: '18:00',
    description:
      'Tugash, HH:mm (Toshkent). Boshlanishdan kichik yoki teng bo‘lsa — ertasi kuni (tungi smena). Davomiyligi 1–16 soat',
  })
  @Matches(TIME, { message: 'end HH:mm vaqt' })
  end: string;

  @ApiPropertyOptional({ example: 'Bayram oldi qisqa kun' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(300)
  comment?: string;
}

/** Berilgan maydonlar o‘zgaradi; operator o‘zgarmaydi (kerak bo‘lsa — o‘chirib yangisi). */
export class UpdateOperatorShiftDto {
  @ApiPropertyOptional({ example: '2026-12-23' })
  @IsOptional()
  @Matches(DATE, { message: 'date YYYY-MM-DD sana' })
  date?: string;

  @ApiPropertyOptional({ example: '10:00' })
  @IsOptional()
  @Matches(TIME, { message: 'start HH:mm vaqt' })
  start?: string;

  @ApiPropertyOptional({ example: '19:00' })
  @IsOptional()
  @Matches(TIME, { message: 'end HH:mm vaqt' })
  end?: string;

  @ApiPropertyOptional({ example: 'Operator so‘rovi', nullable: true })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(300)
  comment?: string;
}

export class OperatorShiftDto {
  @ApiProperty({ example: '12' })
  id: string;
  @ApiProperty({ example: '61' })
  operatorId: string;
  @ApiProperty({ example: 'Aziza Karimova', nullable: true, type: String })
  operatorName: string | null;
  @ApiProperty({ example: '2026-12-23' })
  date: string;
  @ApiProperty({ example: '09:00' })
  start: string;
  @ApiProperty({ example: '18:00' })
  end: string;
  @ApiProperty({ example: '2026-12-23T04:00:00.000Z' })
  startsAt: string;
  @ApiProperty({ example: '2026-12-23T13:00:00.000Z' })
  endsAt: string;
  @ApiProperty({ example: null, nullable: true, type: String })
  comment: string | null;
  @ApiProperty({ example: 'user:5', nullable: true, type: String })
  createdBy: string | null;
  @ApiProperty({ example: 'user:5', nullable: true, type: String })
  updatedBy: string | null;
  @ApiProperty({ example: '2026-12-22T10:00:00.000Z' })
  updatedAt: string;
}

/** Bitta smena kuni hisobi. */
export class OperatorShiftDayDto extends OperatorShiftDto {
  @ApiProperty({ enum: OperatorShiftStatus })
  status: OperatorShiftStatus;
  @ApiProperty({
    example: '2026-12-23T04:12:00.000Z',
    nullable: true,
    type: String,
    description:
      'Kelish — smena kunidagi birinchi «Ishda» (ONLINE) holati; yo‘q — null',
  })
  arrivedAt: string | null;
  @ApiProperty({
    example: 10,
    description:
      'Shu smena boshlanishida amalda bo‘lgan kechikish chegarasi, daqiqa',
  })
  lateThresholdMinutes: number;
  @ApiProperty({
    example: 12,
    description:
      'Kechikish = kelish − smena boshi (daqiqa, butun), faqat chegaradan oshsa; aks holda 0 (TC1: 09:00/09:12 → 12)',
  })
  lateMinutes: number;
  @ApiProperty({ example: true })
  late: boolean;
  @ApiProperty({
    example: false,
    description: 'Smena tugadi, operator «Ishda» bo‘lmadi',
  })
  absent: boolean;
  @ApiProperty({ example: 2, description: 'Smena ichidagi tanaffuslar soni' })
  breakCount: number;
  @ApiProperty({
    example: 35,
    description: 'Smena ichidagi tanaffuslar jami, daqiqa (TC2: 15 + 20 → 35)',
  })
  breakMinutes: number;
  @ApiProperty({
    example: 420,
    description: 'Smena ichida «Ishda» bo‘lgan vaqt, daqiqa',
  })
  onlineMinutes: number;
}

export class OperatorShiftSummaryDto {
  @ApiProperty({ example: '61' })
  operatorId: string;
  @ApiProperty({ example: 'Aziza Karimova', nullable: true, type: String })
  operatorName: string | null;
  @ApiProperty({ example: 20, description: 'Davrdagi smenalar' })
  shifts: number;
  @ApiProperty({ example: 2, description: 'Kechikkan smenalar' })
  lateCount: number;
  @ApiProperty({ example: 27, description: 'Kechikishlar jami, daqiqa' })
  lateMinutes: number;
  @ApiProperty({ example: 1, description: 'Kelmagan (tugagan) smenalar' })
  absentCount: number;
  @ApiProperty({ example: 14 })
  breakCount: number;
  @ApiProperty({ example: 610, description: 'Tanaffus jami, daqiqa' })
  breakMinutes: number;
  @ApiProperty({ example: 8400 })
  onlineMinutes: number;
  @ApiProperty({
    type: [OperatorShiftDayDto],
    description: 'Smenalar, sana bo‘yicha',
  })
  items: OperatorShiftDayDto[];
}

export class OperatorShiftReportDto {
  @ApiProperty({ example: '2026-12-01' })
  from: string;
  @ApiProperty({ example: '2026-12-31' })
  to: string;
  @ApiProperty({
    example: 10,
    description:
      'Hozir amaldagi kechikish chegarasi (sozlama `late_threshold_minutes`)',
  })
  lateThresholdMinutes: number;
  @ApiProperty({ type: [OperatorShiftSummaryDto] })
  operators: OperatorShiftSummaryDto[];
}

/** Ichki RPC: `scope` — ruxsat etilgan operatorlar (nazoratchi jamoasi yoki operatorning o‘zi); null — hammasi. */
export interface OperatorShiftScope {
  scope: string[] | null;
}

export interface OperatorShiftListRpc extends OperatorShiftScope {
  query: OperatorShiftQueryDto;
}

export interface OperatorShiftCreateRpc extends OperatorShiftScope {
  actorId: string;
  shift: CreateOperatorShiftDto;
}

export interface OperatorShiftUpdateRpc extends OperatorShiftScope {
  actorId: string;
  id: string;
  shift: UpdateOperatorShiftDto;
}

export interface OperatorShiftDeleteRpc extends OperatorShiftScope {
  id: string;
}
