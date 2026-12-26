import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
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
  ValidateIf,
} from 'class-validator';
import { NoNulChar } from './admin-stream.dto';
import { IsLeadBigintId } from './lead.dto';

/**
 * Telefon raqamlar to‘plami va telefoniya hisoboti (BE-93; TZ TEL-15, T4 `telephony.phone_number`, T6 «Raqamlar»).
 * Raqamni provayderda almashtirish EQ-02 (provayder) va EQ-26 (chegara) dan keyin: hozir provayderga bog‘liq bo‘lmagan
 * interfeys va stub (`docs/BE-93-RAQAMLAR-TOPLAMI.md`).
 */

export enum PhoneNumberStatus {
  /** To‘plamda: spam belgisi bo‘lmasa qo‘ng‘iroqlarda navbat bilan ishlatiladi. */
  ACTIVE = 'ACTIVE',
  /** Admin o‘chirib qo‘ygan — ishlatilmaydi. */
  INACTIVE = 'INACTIVE',
  /** Provayder boshqa raqamga almashtirgan (`replacedBy`) — o‘zgartirilmaydi. */
  REPLACED = 'REPLACED',
}

export enum PhoneNumberSpamSource {
  /** Kunlik tekshiruv: javob foizi chegaradan past. */
  AUTO = 'AUTO',
  ADMIN = 'ADMIN',
}

export enum PhoneNumberErrorCode {
  /** Raqam to‘plamda bor — 409. */
  PHONE_NUMBER_EXISTS = 'PHONE_NUMBER_EXISTS',
  /** Almashtirilgan raqam o‘zgartirilmaydi va o‘chirilmaydi — 409. */
  PHONE_NUMBER_REPLACED = 'PHONE_NUMBER_REPLACED',
  /** Provayderda almashtirilmoqda, natijasi hali aniq emas — 409, keyinroq qayta uriniladi. */
  PHONE_NUMBER_REPLACING = 'PHONE_NUMBER_REPLACING',
}

/** Ichki RPC nomlari (gateway → lead). */
export const PHONE_NUMBER_RPC = {
  LIST: 'lead.phone-number.list',
  ADD: 'lead.phone-number.add',
  UPDATE: 'lead.phone-number.update',
  DELETE: 'lead.phone-number.delete',
  SETTING_GET: 'lead.phone-number.setting-get',
  SETTING_SET: 'lead.phone-number.setting-set',
  REPORT: 'lead.call.report',
} as const;

/** Audit (ADM-6): `entityType=PhoneNumber`, `entityId=<id>` (sozlamada — `settings`). */
export const PHONE_NUMBER_AUDIT = {
  ENTITY: 'PhoneNumber',
  ADD: 'telephony.number.add',
  UPDATE: 'telephony.number.update',
  DELETE: 'telephony.number.delete',
  SETTINGS: 'telephony.number.settings.update',
  /** Tizim (kunlik tekshiruv, `actorId: null`). */
  SPAM: 'telephony.number.spam',
  REPLACED: 'telephony.number.replaced',
  REPLACE_FAILED: 'telephony.number.replace-failed',
} as const;

/** Sozlama sukutlari va chegaralari — hammasi [taklif] (EQ-26: TZ da qiymat yo‘q). */
export const PHONE_NUMBER_SETTING_DEFAULTS = {
  minAnswerPercent: 30,
  windowDays: 7,
  minCalls: 50,
} as const;
export const PHONE_NUMBER_SETTING_LIMITS = {
  /** 0 — avtomatik belgi o‘chiq; 100 hamma raqamni spam qilib qo‘yardi. */
  minAnswerPercent: { min: 0, max: 90 },
  windowDays: { min: 1, max: 90 },
  minCalls: { min: 1, max: 10_000 },
} as const;

/** Hisobot davri ko‘pi bilan (kun) va sukuti [taklif]. */
export const CALL_REPORT_MAX_DAYS = 366;
export const CALL_REPORT_DEFAULT_DAYS = 7;

const PHONE = /^\+998\d{9}$/;

/** `+998 71 200-00-00`, `998712000000` yoki URL dagi `+` o‘rnidagi bo‘shliq → `+998712000000`. */
const toPhone = ({ value }: { value: unknown }): unknown => {
  if (typeof value !== 'string') return value;
  const digits = value.trim().replace(/[\s()+-]/g, '');
  return /^\d+$/.test(digits) ? `+${digits}` : value;
};
/** Yarim emoji (UI matnni kesganda qoladi) audit `jsonb` iga yozilmaydi — olib tashlanadi. */
const trimmed = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.replace(/\p{Cs}/gu, '').trim() : value;
const emptyToUndefined = ({ value }: { value: unknown }) =>
  value === '' ? undefined : value;

// ------------------------------------------------------------------ hisobot

/** Qo‘ng‘iroqlar ko‘rsatkichlari — BE-15 `lead.call` dan; `calls` hamma sabablar yig‘indisiga teng. */
export class CallStatsDto {
  @ApiProperty({
    example: 100,
    description:
      'Hamma qo‘ng‘iroqlar (`GET /calls` dagi `total` bilan bir xil)',
  })
  calls: number;
  @ApiProperty({
    example: 100,
    description:
      'Mijozgacha yetgan: javob berdi, javob bermadi, band, o‘chiq — javob foizi maxraji [taklif]',
  })
  reached: number;
  @ApiProperty({ example: 60, description: 'Mijoz javob bergan' })
  answered: number;
  @ApiProperty({ example: 30 }) noAnswer: number;
  @ApiProperty({ example: 6 }) busy: number;
  @ApiProperty({ example: 4, description: 'Telefoni o‘chiq' })
  unreachable: number;
  @ApiProperty({
    example: 0,
    description:
      'Mijozgacha yetmagan: operator olmadi, operator to‘xtatdi yoki provayder boshlamadi',
  })
  notReached: number;
  @ApiProperty({
    example: 0,
    description: 'Hali tugamagan (javobsiz) yoki tugash hodisasi kelmagan',
  })
  open: number;
  @ApiProperty({
    example: 60,
    nullable: true,
    type: Number,
    description:
      'Javob foizi: answered / reached × 100, 0,1 gacha pastga yaxlitlanadi; reached = 0 — null',
  })
  answerRate: number | null;
  @ApiProperty({
    example: 118,
    nullable: true,
    type: Number,
    description: 'Suhbatning o‘rtacha davomiyligi, soniya; suhbat yo‘q — null',
  })
  averageDurationSeconds: number | null;
}

export enum CallReportGroup {
  /** Chiquvchi raqam bo‘yicha. */
  NUMBER = 'NUMBER',
  /** Toshkent kuni bo‘yicha. */
  DAY = 'DAY',
  OPERATOR = 'OPERATOR',
  /** Ofis yoki operator mobili (ko‘prik). */
  CHANNEL = 'CHANNEL',
}

export class CallReportQueryDto {
  @ApiPropertyOptional({
    example: '2027-01-08',
    description: `Toshkent kuni; berilmasa — \`to\` dan ${CALL_REPORT_DEFAULT_DAYS - 1} kun oldin`,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({
    example: '2027-01-14',
    description: `Toshkent kuni (shu kun ham); berilmasa — bugun. Davr ko‘pi bilan ${CALL_REPORT_MAX_DAYS} kun`,
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to YYYY-MM-DD' })
  to?: string;

  @ApiPropertyOptional({
    enum: CallReportGroup,
    default: CallReportGroup.NUMBER,
    description: 'Kesim',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(CallReportGroup)
  groupBy?: CallReportGroup;

  @ApiPropertyOptional({ example: '41' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsLeadBigintId('operatorId')
  operatorId?: string;

  @ApiPropertyOptional({
    example: '+998712000000',
    description: 'Chiquvchi raqam; `+` siz ham bo‘ladi',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @Transform(toPhone)
  @Matches(PHONE, { message: 'number +998XXXXXXXXX' })
  number?: string;
}

export class CallReportRowDto extends CallStatsDto {
  @ApiProperty({
    example: '+998712000000',
    nullable: true,
    type: String,
    description:
      'NUMBER — raqam (null — raqamni provayder tanlagan); DAY — YYYY-MM-DD; OPERATOR — ID; CHANNEL — kanal',
  })
  key: string | null;
  @ApiProperty({
    example: '+998712000000',
    description: 'Ko‘rsatish uchun nom (operator ismi, raqam, kun)',
  })
  label: string;
}

export class CallReportDto {
  @ApiProperty({ example: '2027-01-08' }) from: string;
  @ApiProperty({ example: '2027-01-14' }) to: string;
  @ApiProperty({ enum: CallReportGroup, example: CallReportGroup.NUMBER })
  groupBy: CallReportGroup;
  @ApiProperty({ type: CallStatsDto, description: 'Davr bo‘yicha jami' })
  totals: CallStatsDto;
  @ApiProperty({
    type: [CallReportRowDto],
    description:
      'DAY — kun tartibida (qo‘ng‘iroqsiz kun yo‘q); boshqalari — ko‘p qo‘ng‘iroqdan kamiga',
  })
  rows: CallReportRowDto[];
}

// ------------------------------------------------------------------ to‘plam

export class PhoneNumberSpamDto {
  @ApiProperty({ example: '2027-01-14T23:40:00.000Z' }) at: string;
  @ApiProperty({
    enum: PhoneNumberSpamSource,
    example: PhoneNumberSpamSource.AUTO,
  })
  source: PhoneNumberSpamSource;
  @ApiProperty({
    example: 'Javob foizi 18% (chegara 30%), oxirgi 7 kunda 120 qo‘ng‘iroq',
    nullable: true,
    type: String,
  })
  reason: string | null;
}

/** Oxirgi kunlik tekshiruvdagi javob foizi (T4 «javob foizi»). */
export class PhoneNumberCheckDto {
  @ApiProperty({ example: '2027-01-14T23:40:00.000Z' }) at: string;
  @ApiProperty({ example: 120, description: 'Mijozgacha yetgan qo‘ng‘iroqlar' })
  reached: number;
  @ApiProperty({ example: 18.3, nullable: true, type: Number })
  answerRate: number | null;
}

export class PhoneNumberDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty({ example: '+998712000000' }) number: string;
  @ApiProperty({
    example: 'provider-name',
    nullable: true,
    type: String,
    description: 'Provayder nomi (EQ-02 da tanlanadi); noma’lum — null',
  })
  provider: string | null;
  @ApiProperty({ enum: PhoneNumberStatus, example: PhoneNumberStatus.ACTIVE })
  status: PhoneNumberStatus;
  @ApiProperty({
    example: true,
    description: 'Yangi qo‘ng‘iroqlarda ishlatiladi: ACTIVE va spam emas',
  })
  usable: boolean;
  @ApiProperty({ type: PhoneNumberSpamDto, nullable: true })
  spam: PhoneNumberSpamDto | null;
  @ApiProperty({
    type: CallStatsDto,
    description:
      'Hozirgi ko‘rsatkichlar: sozlamadagi davr (`windowDays`), lekin raqam qo‘shilgan yoki spam olingan paytdan',
  })
  stats: CallStatsDto;
  @ApiProperty({ type: PhoneNumberCheckDto, nullable: true })
  lastCheck: PhoneNumberCheckDto | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description: 'Oxirgi chiquvchi qo‘ng‘iroqqa tanlangan vaqt',
  })
  lastUsedAt: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description: 'Almashtirilgan yangi raqam (REPLACED)',
  })
  replacedBy: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description:
      'Provayder oxirgi marta almashtira olmagan sabab; keyingi kunlik tekshiruvda qayta uriniladi',
  })
  replaceError: string | null;
  @ApiProperty({ example: '2027-01-10T06:00:00.000Z' }) createdAt: string;
}

export class PhoneNumberListDto {
  @ApiProperty({ type: [PhoneNumberDto] }) items: PhoneNumberDto[];
  @ApiProperty({
    example: 3,
    description:
      'Ishlatiladigan raqamlar soni; 0 — `TELEPHONY_CALLER_ID` yoki provayder tanlagan raqam',
  })
  usable: number;
  @ApiProperty({
    example: false,
    description:
      'Provayderda avtomatik almashtirish ulanganmi (EQ-02 gacha false: faqat spam belgisi va xabar)',
  })
  replacementEnabled: boolean;
}

export class PhoneNumberListQueryDto {
  @ApiPropertyOptional({
    example: 'false',
    default: 'false',
    enum: ['true', 'false'],
    description: 'Almashtirilgan (REPLACED) raqamlar ham',
  })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsIn(['true', 'false'])
  replaced?: 'true' | 'false';
}

export class AddPhoneNumberDto {
  @ApiProperty({
    example: '+998712000000',
    description: 'Mahalliy raqam (TEL-1): +998XXXXXXXXX',
  })
  @Transform(toPhone)
  @Matches(PHONE, { message: 'number +998XXXXXXXXX ko‘rinishida' })
  number: string;

  @ApiPropertyOptional({ example: 'provider-name', maxLength: 50 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  @NoNulChar('provider')
  provider?: string;
}

/** Berilgan maydonlar o‘zgaradi; kamida bittasi (`status` yoki `spam`). */
export class UpdatePhoneNumberDto {
  @ApiPropertyOptional({
    enum: [PhoneNumberStatus.ACTIVE, PhoneNumberStatus.INACTIVE],
  })
  @ValidateIf((dto: UpdatePhoneNumberDto) => dto.status !== undefined)
  @IsIn([PhoneNumberStatus.ACTIVE, PhoneNumberStatus.INACTIVE])
  status?: PhoneNumberStatus.ACTIVE | PhoneNumberStatus.INACTIVE;

  @ApiPropertyOptional({
    example: false,
    description:
      'true — spam deb belgilash; false — belgini olish (javob foizi shu paytdan qaytadan hisoblanadi)',
  })
  @ValidateIf((dto: UpdatePhoneNumberDto) => dto.spam !== undefined)
  @IsBoolean()
  spam?: boolean;

  @ApiPropertyOptional({
    example: 'Mijozlar spam ilovasida ko‘rgan',
    maxLength: 300,
    description: 'Sabab — spam belgisida ko‘rinadi va auditga yoziladi',
  })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  @NoNulChar('reason')
  reason?: string;
}

/**
 * Tekshiruv chegarasi va davri (superadmin) — qiymatlar [taklif], EQ-26 dan keyin aniqlanadi. `@Type(Number)` yo‘q
 * ataylab: bo‘sh maydon (`""`) 0 ga aylanib, avtomatik belgini jim o‘chirib qo‘yardi.
 */
export class UpdatePhoneNumberSettingDto {
  @ApiProperty({
    example: PHONE_NUMBER_SETTING_DEFAULTS.minAnswerPercent,
    minimum: PHONE_NUMBER_SETTING_LIMITS.minAnswerPercent.min,
    maximum: PHONE_NUMBER_SETTING_LIMITS.minAnswerPercent.max,
    description:
      'Javob foizi shundan past bo‘lsa — spam; 0 — avtomatik belgi o‘chiq',
  })
  @IsInt()
  @Min(PHONE_NUMBER_SETTING_LIMITS.minAnswerPercent.min)
  @Max(PHONE_NUMBER_SETTING_LIMITS.minAnswerPercent.max)
  minAnswerPercent: number;

  @ApiProperty({
    example: PHONE_NUMBER_SETTING_DEFAULTS.windowDays,
    minimum: PHONE_NUMBER_SETTING_LIMITS.windowDays.min,
    maximum: PHONE_NUMBER_SETTING_LIMITS.windowDays.max,
    description: 'Javob foizi hisoblanadigan davr, kun',
  })
  @IsInt()
  @Min(PHONE_NUMBER_SETTING_LIMITS.windowDays.min)
  @Max(PHONE_NUMBER_SETTING_LIMITS.windowDays.max)
  windowDays: number;

  @ApiProperty({
    example: PHONE_NUMBER_SETTING_DEFAULTS.minCalls,
    minimum: PHONE_NUMBER_SETTING_LIMITS.minCalls.min,
    maximum: PHONE_NUMBER_SETTING_LIMITS.minCalls.max,
    description:
      'Davrda mijozgacha yetgan qo‘ng‘iroq shundan kam bo‘lsa — raqam baholanmaydi',
  })
  @IsInt()
  @Min(PHONE_NUMBER_SETTING_LIMITS.minCalls.min)
  @Max(PHONE_NUMBER_SETTING_LIMITS.minCalls.max)
  minCalls: number;
}

export class PhoneNumberSettingDto {
  @ApiProperty({ example: PHONE_NUMBER_SETTING_DEFAULTS.minAnswerPercent })
  minAnswerPercent: number;
  @ApiProperty({ example: PHONE_NUMBER_SETTING_DEFAULTS.windowDays })
  windowDays: number;
  @ApiProperty({ example: PHONE_NUMBER_SETTING_DEFAULTS.minCalls })
  minCalls: number;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '1',
    description: 'null — boshlang‘ich [taklif] qiymat',
  })
  updatedBy: string | null;
  @ApiProperty({ example: '2026-12-22T09:00:00.000Z' }) updatedAt: string;
}

// ------------------------------------------------------------------ hodisa

/** lead-service → notification-service: raqam holati — admin va superadminga panel xabari. */
export const PHONE_NUMBER_ALERT_EVENT = 'telephony.number.alert';

export enum PhoneNumberAlertKind {
  /** Spam deb belgilandi, almashtirish ulanmagan (EQ-02 gacha) — yangi raqamni admin qo‘shadi. */
  SPAM = 'SPAM',
  /** Provayder yangi raqam berdi, to‘plamga qo‘shildi. */
  REPLACED = 'REPLACED',
  /**
   * Almashtirilmadi, ertaga qayta uriniladi. `newNumber` yo‘q — provayder xatosi, raqam o‘zgarmadi; bor — provayder
   * yangi raqam berdi, lekin bizda saqlanmadi.
   */
  REPLACE_FAILED = 'REPLACE_FAILED',
}

export interface PhoneNumberAlertEvent {
  eventId: string;
  kind: PhoneNumberAlertKind;
  phoneNumberId: string;
  /** Platforma raqami (mijozniki emas). */
  number: string;
  newNumber: string | null;
  /** Spam sababi: «Javob foizi 18% (chegara 30%), oxirgi 7 kunda 120 qo‘ng‘iroq» yoki admin yozgani. */
  reason: string | null;
  /** Provayder xatosi (REPLACE_FAILED). */
  error: string | null;
  /** Shundan keyin ishlatiladigan raqamlar soni. */
  usable: number;
  at: string;
}
