import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/**
 * BE-48 (TZ 5-bo‘lim «Raqamlar admin panelda o‘zgartiriladi», 1–8-qoidalar; ADM-2): lid qoidalari va qo‘ng‘iroq vaqti
 * sozlamalari — `lead.lead_rule_setting` (kalit, qiymat, kuchga kirish vaqti, kim, izoh). Kalitlar FE-14 taklifidan
 * (Marketplace-FrontEnd `docs/api-taklif/fe-14-sozlamalar.md` 4-bo‘lim). 9 va 10-qoidalar — ega qarori
 * 2026-12-23 (BE-141), sozlanadigan raqami yo‘q. BE-50: 9-qoidaning «buyurtmasi yakunlangan» tarmog‘i (faqat shu
 * sotuvchining takror arizasiga) — o‘chirib-yoqish kaliti (`finished_order_new_lead`). BE-49: 13-qoida SMS i — `no_answer_sms` (sukutda o‘chiq).
 */
export enum LeadRuleSettingKey {
  /** 1-qoida: birinchi «javob bermadi/band/o‘chiq» dan keyin, daqiqa (kodda 15). */
  RETRY_1_MINUTES = 'retry_1_minutes',
  /** 1-qoida: ikkinchisidan keyin, soat (kodda 1). */
  RETRY_2_HOURS = 'retry_2_hours',
  /** 1-qoida: uchinchisidan keyin, soat (kodda 3). */
  RETRY_3_HOURS = 'retry_3_hours',
  /** 1-qoida: to‘rtinchisidan boshlab ertasi kuni shu vaqtda — Toshkent kuni boshidan daqiqa (kodda 600 = 10:00). */
  RETRY_NEXT_DAY_AT = 'retry_next_day_at',
  /** 2-qoida: «Aloqa bo‘lmadi» — urinishlar soni (kodda 6). */
  MAX_ATTEMPTS = 'max_attempts',
  /** 2-qoida: «Aloqa bo‘lmadi» — aloqa oynasi, kun (kodda 3). */
  CONTACT_WINDOW_DAYS = 'contact_window_days',
  /** 3-qoida: qo‘ng‘iroq oynasi boshi — kun boshidan daqiqa (kodda 540 = 09:00). */
  CALL_WINDOW_START = 'call_window_start',
  /** 3-qoida: qo‘ng‘iroq oynasi oxiri (shu daqiqa oynaga kirmaydi) — kun boshidan daqiqa (kodda 1260 = 21:00). */
  CALL_WINDOW_END = 'call_window_end',
  /** 4-qoida: rejalashtirilgan qo‘ng‘iroq vaqtidan shuncha daqiqa o‘tsa boshqa operatorga ham beriladi (kodda 15). */
  CALLBACK_GRACE_MINUTES = 'callback_grace_minutes',
  /** 5-qoida: bron muddati, daqiqa (kodda 10). */
  BOOKING_MINUTES = 'booking_minutes',
  /** 6-qoida: bir operatorda bir vaqtda yangi lid bronlari (kodda 5). */
  MAX_NEW_BOOKINGS = 'max_new_bookings',
  /** 8-qoida: rejalashtirilgan qo‘ng‘iroqdan shuncha daqiqa oldin eslatma (kodda 5). */
  REMINDER_MINUTES = 'reminder_minutes',
  /**
   * 9-qoida (BE-50 [taklif]): shu sotuvchining avvalgi lidi buyurtmasi yakunlangan (yetkazildi, rad etildi, bekor
   * qilindi) bo‘lsa 30 kun ichidagi yangi ariza yangi lid ochadi — 1; 0 — avvalgi lidga qo‘shiladi. Kodda 1. Boshqa
   * sotuvchining arizasiga ta’siri yo‘q: u doim o‘z lidi (BE-141).
   */
  FINISHED_ORDER_NEW_LEAD = 'finished_order_new_lead',
  /**
   * 13-qoida (BE-49, ega qarori 2026-12-22): ikkinchi muvaffaqiyatsiz urinishdan («javob bermadi», «band», «o‘chiq»)
   * keyin mijozga bir martalik SMS — 1; 0 — yuborilmaydi. Kodda 0 (ega yoqmaguncha SMS ketmaydi).
   */
  NO_ANSWER_SMS = 'no_answer_sms',
  /**
   * BE-88 (OPR-9, ega qarori 2026-12-22 — EQ-25 kutilmaydi): smena boshidan shuncha daqiqadan ortiq kechikkan kelish
   * kechikish hisoblanadi (kechikish = kelish − smena boshi). TZ 5-bo‘lim qoidasi emas — `rule: 0`. Kodda 10 [taklif].
   */
  LATE_THRESHOLD_MINUTES = 'late_threshold_minutes',
}

/**
 * Qiymat birligi (ekranda ko‘rsatish uchun). `MINUTE_OF_DAY` — Toshkent kuni boshidan daqiqa (540 = 09:00).
 * `FLAG` — o‘chirib-yoqish: 0 (o‘chiq) yoki 1 (yoqiq), BE-50.
 */
export enum LeadRuleSettingUnit {
  MINUTES = 'MINUTES',
  HOURS = 'HOURS',
  DAYS = 'DAYS',
  COUNT = 'COUNT',
  MINUTE_OF_DAY = 'MINUTE_OF_DAY',
  FLAG = 'FLAG',
}

export const LEAD_RULE_SETTINGS_RPC = {
  LIST: 'lead.rule-settings.list',
  SET: 'lead.rule-settings.set',
  CANCEL: 'lead.rule-settings.cancel',
} as const;

/** Audit: `entityType=LeadSetting`, `entityId=<kalit>` (FE-14 «Tarix»). */
export const LEAD_RULE_SETTING_AUDIT = {
  ENTITY: 'LeadSetting',
  UPDATE: 'lead.setting.update',
  CANCEL: 'lead.setting.cancel',
} as const;

/** Barcha kalitlar uchun umumiy chegara (DTO); har kalitning o‘z chegarasi lead-service da (400, kalit nomi bilan). */
export const LEAD_RULE_SETTING_VALUE_MAX = 1440;

export class LeadRuleSettingValueDto {
  @ApiProperty({ example: 15 })
  value: number;
  @ApiProperty({ example: '2026-12-21T19:00:00.000Z' })
  effectiveFrom: string;
  @ApiProperty({
    example: 'user:1',
    nullable: true,
    type: String,
    description:
      'Kim kiritdi (`user:<id>`); null — boshlang‘ich qiymat (migratsiya)',
  })
  changedBy: string | null;
  @ApiProperty({
    example: 'Superadmin Shodiyor',
    nullable: true,
    type: String,
  })
  changedByName: string | null;
  @ApiProperty({
    example: 'Operatorlar bo‘limi so‘rovi: bron 10 daqiqa yetmayapti',
    nullable: true,
    type: String,
  })
  comment: string | null;
  @ApiProperty({ example: '2026-12-21T10:15:00.000Z' })
  createdAt: string;
}

export class LeadRuleSettingStateDto {
  @ApiProperty({
    enum: LeadRuleSettingKey,
    example: LeadRuleSettingKey.BOOKING_MINUTES,
  })
  key: LeadRuleSettingKey;
  @ApiProperty({
    example: 5,
    description:
      'TZ 5-bo‘lim qoidasi raqami; 0 — navbat qoidasi emas (BE-88 smena kechikish chegarasi)',
  })
  rule: number;
  @ApiProperty({
    enum: LeadRuleSettingUnit,
    example: LeadRuleSettingUnit.MINUTES,
  })
  unit: LeadRuleSettingUnit;
  @ApiProperty({ example: 1 })
  min: number;
  @ApiProperty({ example: 60 })
  max: number;
  @ApiProperty({
    example: 10,
    description: 'Kod sukuti (TZ qiymati) — sozlama qatori bo‘lmasa shu',
  })
  defaultValue: number;
  @ApiProperty({ example: 10, description: 'Hozir amaldagi qiymat' })
  value: number;
  @ApiProperty({ type: LeadRuleSettingValueDto, nullable: true })
  current: LeadRuleSettingValueDto | null;
  @ApiProperty({
    type: [LeadRuleSettingValueDto],
    description: 'Kelajakda kuchga kiradiganlar (eng yaqini birinchi)',
  })
  scheduled: LeadRuleSettingValueDto[];
  @ApiProperty({
    type: [LeadRuleSettingValueDto],
    description: 'Oldingi qiymatlar, yangisi birinchi (ko‘pi bilan 20)',
  })
  history: LeadRuleSettingValueDto[];
}

/** `PUT /admin/settings/leads/{key}` — yangi qiymat; izoh — kim so‘radi va nega (audit). */
export class UpdateLeadRuleSettingDto {
  @ApiProperty({
    example: 15,
    minimum: 0,
    maximum: LEAD_RULE_SETTING_VALUE_MAX,
    description:
      'Butun son, kalit birligida. Har kalitning chegarasi `GET` javobida (`min`, `max`); chegaradan tashqari — 400, ' +
      'xabar kalit nomi bilan boshlanadi (masalan `booking_minutes 1–60 …`)',
  })
  @IsInt()
  @Min(0)
  @Max(LEAD_RULE_SETTING_VALUE_MAX)
  value: number;

  @ApiPropertyOptional({
    example: '2026-12-22',
    description:
      'Kuchga kirish vaqti; berilmasa — hozir. Faqat sana — Toshkent kuni boshi. O‘tmish vaqti — 400. Yangi qiymat shu ' +
      'vaqtdan keyingi bron, urinish va arizaga qo‘llanadi; mavjud bronlar o‘zgarmaydi',
  })
  @IsOptional()
  @IsDateString({ strict: true })
  effectiveFrom?: string;

  @ApiProperty({
    example: 'Operatorlar bo‘limi so‘rovi: bron 10 daqiqa yetmayapti',
    description: 'Izoh majburiy: kim so‘radi va sabab (BE-27, ADM-6)',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  comment: string;
}

export interface LeadRuleSettingSetInput {
  key: string;
  value: number;
  effectiveFrom?: string;
  actorId: string;
  comment: string;
}

export class LeadRuleSettingSetResultDto {
  @ApiProperty({
    enum: LeadRuleSettingKey,
    example: LeadRuleSettingKey.BOOKING_MINUTES,
  })
  key: LeadRuleSettingKey;
  @ApiProperty({
    example: 10,
    description: 'Yangi qiymat kuchga kiradigan paytdagi oldingi qiymat',
  })
  before: number;
  @ApiProperty({ example: 15 })
  after: number;
  @ApiProperty({ example: '2026-12-21T19:00:00.000Z' })
  effectiveFrom: string;
  @ApiProperty({
    type: [LeadRuleSettingValueDto],
    description:
      'Shu vaqtdan keyin rejalashtirilganlar — ular kuchga kirganda bu qiymatni almashtiradi',
  })
  laterScheduled: LeadRuleSettingValueDto[];
}

/** `POST /admin/settings/leads/{key}/cancel` — hali kuchga kirmagan rejalashtirilgan qiymatni bekor qilish. */
export class CancelLeadRuleSettingDto {
  @ApiProperty({ example: '2026-12-21T19:00:00.000Z' })
  @IsDateString({ strict: true })
  effectiveFrom: string;

  @ApiProperty({ example: 'Xato kiritilgan — 15 emas, 12 daqiqa' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  comment: string;
}

export interface LeadRuleSettingCancelInput {
  key: string;
  effectiveFrom: string;
  actorId: string;
  comment: string;
}

export class LeadRuleSettingCancelResultDto extends LeadRuleSettingValueDto {
  @ApiProperty({
    enum: LeadRuleSettingKey,
    example: LeadRuleSettingKey.BOOKING_MINUTES,
  })
  key: LeadRuleSettingKey;
  @ApiProperty({
    example: 10,
    description: 'Bekor qilingach o‘sha vaqtda amalda bo‘ladigan qiymat',
  })
  restoredValue: number;
}
