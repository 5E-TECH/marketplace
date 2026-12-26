import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { LeadOrderStatus } from './order-events.dto';

/**
 * BE-101 (TZ 6.7 ELC-7, 11-bo‘lim): Elchi quvvat prognozi — viloyatlar bo‘yicha kunlik posilka soni. Usul, vaqt va
 * qolgan qarorlar — docs/BE-101-ELCHI-PROGNOZ.md. Prognoz checkout-service da (buyurtmalar shu yerda) hisoblanadi;
 * Elchi’ga yuborish kanali — adapter (EQ-06 gacha sukutda o‘chiq).
 */

/**
 * Qoidalar [taklif, ega tasdiqlaydi].
 * - Ertangi kun: tasdiqlangan, hali Elchi’ga topshirilmagan (`pendingStatuses`) buyurtmalar + o‘rtacha.
 * - Har bir kun: oxirgi `weeks` hafta haftaning shu kunidagi yangi buyurtmalar o‘rtachasi (bekor qilinganlar kirmaydi),
 *   yuqoriga yaxlitlanadi (quvvat kam chiqmasin).
 */
export const ELCHI_FORECAST_RULES = {
  /** Ertangi va keyingi kunlar soni [taklif]: ertaga + 2 kun. */
  days: 3,
  /** Ruxsat etilgan eng ko‘p kun: o‘rtacha hisobi faqat to‘liq o‘tgan kunlardan (kun − 7 < bugun). */
  maxDays: 6,
  /** O‘rtacha uchun oxirgi haftalar soni [taklif]. */
  weeks: 4,
  /** «Tasdiqlangan, hali yig‘ilmagan» — Elchi’ga hali topshirilmagan holatlar [taklif]. */
  pendingStatuses: [
    LeadOrderStatus.CONFIRMED,
    LeadOrderStatus.PICKING,
    LeadOrderStatus.PACKED,
  ] as readonly LeadOrderStatus[],
  /** O‘rtachaga kirmaydi: bekor qilingan buyurtma posilka bo‘lmaydi. */
  historyExcluded: [LeadOrderStatus.CANCELLED] as readonly LeadOrderStatus[],
  /** Yuborish vaqti (Toshkent, HH:MM) [taklif]; sozlama `ELCHI_FORECAST_TIME`. */
  sendTime: '18:00',
  /** Kanal xatosida urinishlar soni (birinchisi bilan) [taklif]. */
  maxAttempts: 4,
  /** Urinishlar orasidagi kutish, daqiqa [taklif]. */
  retryMinutes: 15,
} as const;

/** Prognoz usuli — yuborilgan nusxada qayd etiladi (usul o‘zgarsa tarixda ko‘rinadi). */
export const ELCHI_FORECAST_METHOD = 'PENDING_PLUS_WEEKDAY_AVG_4W';

/** Yuborish holati. */
export enum ElchiForecastDispatchStatus {
  /** Hali yuborilmagan yoki qayta urinish kutilmoqda. */
  PENDING = 'PENDING',
  SENT = 'SENT',
  /** Urinishlar tugadi — adminga xabar berildi; shu kun qayta yuborilmaydi. */
  FAILED = 'FAILED',
  /** Kanal o‘chiq (EQ-06 gacha): prognoz saqlandi, Elchi’ga yuborilmadi. */
  SKIPPED = 'SKIPPED',
}

/** gateway → checkout. */
export const ELCHI_FORECAST_RPC = {
  /** Hozirgi prognoz (yuborilmaydi, saqlanmaydi). */
  PREVIEW: 'checkout.elchi-forecast.preview',
  /** Yuborish tarixi. */
  DISPATCHES: 'checkout.elchi-forecast.dispatches',
} as const;

/** checkout → notification (outbox): kanal xatosi, urinishlar tugadi — admin va superadminga. */
export const ELCHI_FORECAST_FAILED_EVENT = 'checkout.elchi-forecast.failed';

export interface ElchiForecastFailedEvent {
  /** `elchi-forecast-failed:<YYYY-MM-DD>` — kunga bitta. */
  eventId: string;
  /** Prognoz kuni (yuborish kuni, Toshkent), YYYY-MM-DD. */
  date: string;
  channel: string;
  attempts: number;
  error: string;
  /** ISO 8601. */
  occurredAt: string;
}

export class ElchiForecastRegionDto {
  @ApiProperty({ example: '1726', description: 'Viloyat SOATO kodi' })
  regionSoato: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'Toshkent shahri',
    description: 'Elchi geo keshidan; olinmasa — null',
  })
  regionName: string | null;

  @ApiProperty({
    example: 120,
    description:
      'Tasdiqlangan, hali Elchi’ga topshirilmagan buyurtmalar (faqat ertangi kunda, boshqa kunlarda 0)',
  })
  pending: number;

  @ApiProperty({
    example: 35.5,
    description:
      'Oxirgi 4 hafta haftaning shu kunidagi yangi buyurtmalar o‘rtachasi',
  })
  average: number;

  @ApiProperty({
    example: 156,
    description: 'Prognoz: pending + o‘rtacha (yuqoriga yaxlitlangan)',
  })
  forecast: number;
}

export class ElchiForecastDayDto {
  @ApiProperty({ example: '2026-12-23', description: 'Kun (Toshkent)' })
  date: string;

  @ApiProperty({ example: 196, description: 'Barcha viloyatlar yig‘indisi' })
  total: number;

  @ApiProperty({ type: [ElchiForecastRegionDto] })
  regions: ElchiForecastRegionDto[];
}

/** Elchi’ga yuboriladigan va admin ko‘radigan prognoz. */
export class ElchiForecastDto {
  @ApiProperty({
    example: 'elchi-forecast:2026-12-22',
    description:
      'Idempotent kalit (kunga bitta): qabul qiluvchi takrorni shu bilan tashlaydi',
  })
  key: string;

  @ApiProperty({
    example: '2026-12-22',
    description: 'Prognoz tuzilgan kun (Toshkent)',
  })
  asOfDate: string;

  @ApiProperty({ example: '2026-12-22T13:00:00.000Z' })
  generatedAt: string;

  @ApiProperty({ example: ELCHI_FORECAST_METHOD })
  method: string;

  @ApiProperty({ example: 4, description: 'O‘rtacha uchun haftalar soni' })
  weeks: number;

  @ApiProperty({ type: [ElchiForecastDayDto] })
  days: ElchiForecastDayDto[];
}

export class ElchiForecastDispatchDto {
  @ApiProperty({
    example: '2026-12-22',
    description: 'Yuborish kuni (Toshkent) — kunga bitta',
  })
  date: string;

  @ApiProperty({ enum: ElchiForecastDispatchStatus })
  status: ElchiForecastDispatchStatus;

  @ApiProperty({
    example: 'off',
    description: 'Kanal adapteri (off, stub; EQ-06 dan keyin — haqiqiy)',
  })
  channel: string;

  @ApiProperty({ example: 1 })
  attempts: number;

  @ApiProperty({ type: String, nullable: true })
  lastError: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastAttemptAt: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Keyingi urinish (PENDING da)',
  })
  nextAttemptAt: string | null;

  @ApiProperty({ type: String, nullable: true })
  sentAt: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Kanal javobidagi havola/ID',
  })
  reference: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Adminga xabar yozilgan vaqt (FAILED)',
  })
  alertedAt: string | null;

  @ApiProperty({ example: 196, description: 'Ertangi kun jami' })
  nextDayTotal: number;

  @ApiProperty({
    type: ElchiForecastDto,
    description: 'Yuborilgan (yoki yuboriladigan) nusxa',
  })
  forecast: ElchiForecastDto;

  @ApiProperty()
  createdAt: string;
}

export class ElchiForecastDispatchPageDto {
  @ApiProperty({ type: [ElchiForecastDispatchDto] })
  items: ElchiForecastDispatchDto[];

  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
  @ApiProperty() totalPages: number;
}

export class ElchiForecastDispatchQueryDto {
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
}
