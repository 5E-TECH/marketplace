import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  IsOptional,
} from 'class-validator';

/**
 * BE-65 (TZ 7-bo‘lim, 6.10 ADM-4; EQ-17 [taklif]): firibgarlik qoidalari raqamlari — `lead.fraud_setting` (kalit,
 * qiymat, kuchga kirish vaqti, kim, izoh). Shakl — BE-48 lid qoidalari va BE-27 moliya sozlamalari naqshi. Birinchi 9
 * kalit — FE-21 taklifidan (Marketplace-FrontEnd `docs/api-taklif/fe-21-sozlamalar.md` §2); qolganlari BE-65 da
 * qo‘shildi (detektorlar va 30 kunlik ushlangan haq) — ekranda hali yo‘q, FE katalogiga qo‘shiladi.
 */
export enum FraudSettingKey {
  /** Sifat: sahifada yaroqli lid kamida, % (TZ 7: 60). */
  QUALITY_MIN_VALID_PERCENT = 'quality_min_valid_percent',
  /** Sifat: tasdiq (yaroqlidan) kamida, % (TZ 7: 25). */
  QUALITY_MIN_CONFIRM_PERCENT = 'quality_min_confirm_percent',
  /** Sifat: hisob shuncha lidda boshlanadi (TZ 7: 50). */
  QUALITY_MIN_LEADS = 'quality_min_leads',
  /** Sifat davri, kun [taklif: 7]. */
  QUALITY_WINDOW_DAYS = 'quality_window_days',
  /**
   * BE-83 (SOT-8): sotuvchi kunlik reytingida sotilish % kamida (yetkazilgan / (yetkazilgan + rad)). 0 — chegara yo‘q
   * (sukut, ega qarori 2026-12-22: sotilish % ko‘rinadi, chegarasi superadmin kiritsagina ishlaydi).
   */
  QUALITY_MIN_SALE_PERCENT = 'quality_min_sale_percent',
  /** Avtomatik tekshiruv oralig‘i, soat [taklif: 1]. Cron har soat uradi, tekshiruv shu oraliqda bir marta. */
  CHECK_INTERVAL_HOURS = 'check_interval_hours',
  /** Sotuvchining o‘z raqami: oxirgi shuncha soat lidlari tekshiriladi [taklif: 24]. */
  SELF_ORDER_LOOKBACK_HOURS = 'self_order_lookback_hours',
  /** Bir manzil: bir sotuvchidan bir manzilga kamida shuncha xil raqamdan ariza → hodisa [taklif: 3]. */
  SAME_ADDRESS_MIN_LEADS = 'same_address_min_leads',
  /** Bir manzil: davr, kun [taklif: 7]. */
  SAME_ADDRESS_WINDOW_DAYS = 'same_address_window_days',
  /** Bir qurilma (IP + brauzer): bir sotuvchiga kamida shuncha xil raqamdan ariza → hodisa [taklif: 3]. */
  SAME_DEVICE_MIN_LEADS = 'same_device_min_leads',
  /** Bir qurilma: davr, soat [taklif: 24]. */
  SAME_DEVICE_WINDOW_HOURS = 'same_device_window_hours',
  /** Haqni ushlab turish, ko‘pi bilan, kun (dizayn: 30). Oshsa — adminga eslatma yoki avtomatik qo‘yib yuborish. */
  FEE_HOLD_MAX_DAYS = 'fee_hold_max_days',
  /** Muddati o‘tgan ushlangan haq: 0 — adminga eslatma (sukut, [taklif]), 1 — avtomatik qo‘yib yuborish. */
  FEE_HOLD_AUTO_RELEASE = 'fee_hold_auto_release',
  /** Bir IP dan shuncha arizadan ortig‘i — tekshiruvga (BE-12: 5). */
  SPAM_IP_MAX_LEADS = 'spam_ip_max_leads',
  /** Bir IP oralig‘i, daqiqa (BE-12: 10). */
  SPAM_IP_WINDOW_MINUTES = 'spam_ip_window_minutes',
  /** BE-53 (LID-5): bir qurilmadan (`deviceId`) shuncha arizadan ortig‘i — tekshiruvga [taklif: IP bilan bir xil, 5]. */
  SPAM_DEVICE_MAX_LEADS = 'spam_device_max_leads',
  /** BE-53: bir qurilma oralig‘i, daqiqa [taklif: 10]. */
  SPAM_DEVICE_WINDOW_MINUTES = 'spam_device_window_minutes',
  /** Qora ro‘yxat: bir raqam shuncha marta rad etgan (TZ 7: 2). */
  BLACKLIST_REJECTIONS = 'blacklist_rejections',
  /** Soxta tasdiq: operator tasdiqlagan buyurtmalar davri, kun [taklif: 30]. */
  FAKE_CONFIRM_WINDOW_DAYS = 'fake_confirm_window_days',
  /** Soxta tasdiq: natijasi ma’lum (yetkazildi yoki rad) buyurtma kamida [taklif: 20]. */
  FAKE_CONFIRM_MIN_ORDERS = 'fake_confirm_min_orders',
  /** Soxta tasdiq: operator rad foizi platforma o‘rtachasining kamida shuncha foizi [taklif: 150 = 1,5 baravar]. */
  FAKE_CONFIRM_RATIO_PERCENT = 'fake_confirm_ratio_percent',
  /** Soxta tasdiq: o‘rtachadan kamida shuncha foiz punkt yuqori [taklif: 10]. */
  FAKE_CONFIRM_MIN_GAP_POINTS = 'fake_confirm_min_gap_points',
}

/** Qiymat birligi (ekranda ko‘rsatish uchun). `FLAG` — 0 yoki 1. */
export enum FraudSettingUnit {
  PERCENT = 'PERCENT',
  COUNT = 'COUNT',
  DAYS = 'DAYS',
  HOURS = 'HOURS',
  MINUTES = 'MINUTES',
  FLAG = 'FLAG',
}

/** Ekrandagi guruh (FE-21 «Firibgarlik qoidalari» bloklari). */
export enum FraudSettingGroup {
  QUALITY = 'QUALITY',
  SELF_ORDER = 'SELF_ORDER',
  FEE_HOLD = 'FEE_HOLD',
  SPAM_IP = 'SPAM_IP',
  BLACKLIST = 'BLACKLIST',
  FAKE_CONFIRM = 'FAKE_CONFIRM',
}

export const FRAUD_SETTINGS_RPC = {
  LIST: 'lead.fraud-settings.list',
  SET: 'lead.fraud-settings.set',
  CANCEL: 'lead.fraud-settings.cancel',
} as const;

/** Audit: `entityType=FraudSetting`, `entityId=<kalit>`. */
export const FRAUD_SETTING_AUDIT = {
  ENTITY: 'FraudSetting',
  UPDATE: 'fraud.setting.update',
  CANCEL: 'fraud.setting.cancel',
} as const;

/** Barcha kalitlar uchun umumiy chegara (DTO); har kalitning o‘z chegarasi lead-service da (400, kalit nomi bilan). */
export const FRAUD_SETTING_VALUE_MAX = 10_000;

export class FraudSettingValueDto {
  @ApiProperty({ example: 60 })
  value: number;
  @ApiProperty({ example: '2026-12-28T00:00:00.000Z' })
  effectiveFrom: string;
  @ApiProperty({
    example: 'user:1',
    nullable: true,
    type: String,
    description:
      'Kim kiritdi (`user:<id>`); null — boshlang‘ich qiymat (migratsiya)',
  })
  changedBy: string | null;
  @ApiProperty({ example: 'Akmal Sobirov', nullable: true, type: String })
  changedByName: string | null;
  @ApiProperty({
    example: 'Bahorgi aksiya: sifat chegarasini vaqtincha pasaytirish',
    nullable: true,
    type: String,
  })
  comment: string | null;
  @ApiProperty({ example: '2026-12-27T10:15:00.000Z' })
  createdAt: string;
}

export class FraudSettingStateDto {
  @ApiProperty({
    enum: FraudSettingKey,
    example: FraudSettingKey.QUALITY_MIN_VALID_PERCENT,
  })
  key: FraudSettingKey;
  @ApiProperty({ enum: FraudSettingGroup, example: FraudSettingGroup.QUALITY })
  group: FraudSettingGroup;
  @ApiProperty({ enum: FraudSettingUnit, example: FraudSettingUnit.PERCENT })
  unit: FraudSettingUnit;
  @ApiProperty({ example: 0 })
  min: number;
  @ApiProperty({ example: 100 })
  max: number;
  @ApiProperty({
    example: 60,
    description:
      'Kod sukuti (TZ qiymati yoki [taklif]) — sozlama qatori bo‘lmasa shu',
  })
  defaultValue: number;
  @ApiProperty({ example: 60, description: 'Hozir amaldagi qiymat' })
  value: number;
  @ApiProperty({ type: FraudSettingValueDto, nullable: true })
  current: FraudSettingValueDto | null;
  @ApiProperty({
    type: [FraudSettingValueDto],
    description: 'Kelajakda kuchga kiradiganlar (eng yaqini birinchi)',
  })
  scheduled: FraudSettingValueDto[];
  @ApiProperty({
    type: [FraudSettingValueDto],
    description: 'Oldingi qiymatlar, yangisi birinchi (ko‘pi bilan 20)',
  })
  history: FraudSettingValueDto[];
}

/** `PUT /admin/settings/fraud/{key}` — yangi qiymat; izoh — kim so‘radi va nega (audit). */
export class UpdateFraudSettingDto {
  @ApiProperty({
    example: 55,
    minimum: 0,
    maximum: FRAUD_SETTING_VALUE_MAX,
    description:
      'Butun son, kalit birligida. Har kalitning chegarasi `GET` javobida (`min`, `max`); chegaradan tashqari — 400, ' +
      'xabar kalit nomi bilan boshlanadi (masalan `quality_min_valid_percent 0–100 % …`)',
  })
  @IsInt()
  @Min(0)
  @Max(FRAUD_SETTING_VALUE_MAX)
  value: number;

  @ApiPropertyOptional({
    example: '2027-01-15T00:00:00+05:00',
    description:
      'Kuchga kirish vaqti; berilmasa — hozir (keyingi tekshiruvdan). Faqat sana — Toshkent kuni boshi. O‘tmish ' +
      'vaqti — 400. Ochiq hodisalar va qo‘llangan choralar o‘zgarmaydi',
  })
  @IsOptional()
  @IsDateString({ strict: true })
  effectiveFrom?: string;

  @ApiProperty({
    example: 'Bahorgi aksiya: sifat chegarasini vaqtincha pasaytirish',
    description:
      'Izoh majburiy: kim so‘radi va sabab (BE-27, ADM-6). FE-21 dizaynida ixtiyoriy — [savol] hujjatda',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  comment: string;
}

export interface FraudSettingSetInput {
  key: string;
  value: number;
  effectiveFrom?: string;
  actorId: string;
  comment: string;
}

export class FraudSettingSetResultDto {
  @ApiProperty({
    enum: FraudSettingKey,
    example: FraudSettingKey.QUALITY_MIN_VALID_PERCENT,
  })
  key: FraudSettingKey;
  @ApiProperty({
    example: 60,
    description: 'Yangi qiymat kuchga kiradigan paytdagi oldingi qiymat',
  })
  before: number;
  @ApiProperty({ example: 55 })
  after: number;
  @ApiProperty({ example: '2027-01-14T19:00:00.000Z' })
  effectiveFrom: string;
  @ApiProperty({
    type: [FraudSettingValueDto],
    description:
      'Shu vaqtdan keyin rejalashtirilganlar — ular kuchga kirganda bu qiymatni almashtiradi',
  })
  laterScheduled: FraudSettingValueDto[];
}

/** `POST /admin/settings/fraud/{key}/cancel` — hali kuchga kirmagan rejalashtirilgan qiymatni bekor qilish. */
export class CancelFraudSettingDto {
  @ApiProperty({ example: '2027-01-14T19:00:00.000Z' })
  @IsDateString({ strict: true })
  effectiveFrom: string;

  @ApiProperty({ example: 'Aksiya bekor bo‘ldi — chegara o‘zgarmaydi' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  comment: string;
}

export interface FraudSettingCancelInput {
  key: string;
  effectiveFrom: string;
  actorId: string;
  comment: string;
}

export class FraudSettingCancelResultDto extends FraudSettingValueDto {
  @ApiProperty({
    enum: FraudSettingKey,
    example: FraudSettingKey.QUALITY_MIN_VALID_PERCENT,
  })
  key: FraudSettingKey;
  @ApiProperty({
    example: 60,
    description: 'Bekor qilingach o‘sha vaqtda amalda bo‘ladigan qiymat',
  })
  restoredValue: number;
}
