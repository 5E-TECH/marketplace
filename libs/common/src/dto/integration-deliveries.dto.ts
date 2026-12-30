import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * BE-142 (FE-37 §4.2): admin uchun yuborishlar jurnali — postback, Meta CAPI, TikTok Events (lead-service) va mijoz SMS lari
 * (notification-service) bitta ro‘yxatda. Faqat o‘qish: qayta yuborish, eksport va tafsilot bu qismga kirmaydi.
 */
export const INTEGRATION_DELIVERIES_RPC = {
  /** lead-service: postback, CAPI, TikTok. */
  LEAD: 'lead.admin.deliveries',
  /** notification-service: SMS. */
  SMS: 'notification.admin.sms-deliveries',
} as const;

export const DELIVERY_CHANNELS = ['POSTBACK', 'CAPI', 'TIKTOK', 'SMS'] as const;
export type DeliveryChannel = (typeof DELIVERY_CHANNELS)[number];

export const DELIVERY_STATES = [
  'PENDING',
  'FAILED',
  'SKIPPED',
  'SENT',
] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];

/** Gateway har manbadan shuncha qatorgacha so‘raydi (sahifa × hajm); undan chuqur sahifa — 400. */
export const DELIVERIES_MAX_DEPTH = 2_000;

export class IntegrationDeliveriesQueryDto {
  @ApiPropertyOptional({ enum: DELIVERY_CHANNELS })
  @IsOptional()
  @IsIn(DELIVERY_CHANNELS)
  channel?: DeliveryChannel;

  @ApiPropertyOptional({
    enum: DELIVERY_STATES,
    description:
      'PENDING — navbatda; FAILED — urinishlar tugadi; SKIPPED — umuman yuborilmagan; SENT — yuborildi',
  })
  @IsOptional()
  @IsIn(DELIVERY_STATES)
  status?: DeliveryState;

  @ApiPropertyOptional({
    example: 'confirmed',
    description: 'Hodisa yoki SMS turi (aniq)',
  })
  @IsOptional()
  @Matches(/^[A-Za-z0-9_.:-]{1,50}$/)
  event?: string;

  @ApiPropertyOptional({
    example: '1071',
    description: 'Buyurtma yoki lid raqami (L-1071 ham)',
  })
  @IsOptional()
  @MaxLength(25)
  @Matches(/^(?:[Ll]-)?[1-9]\d{0,17}$/)
  search?: string;

  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Toshkent kuni, kiradi',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Toshkent kuni, kiradi',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/** Manbaga yuboriladigan so‘rov (gateway tuzadi). */
export interface DeliverySourceQuery {
  channel?: DeliveryChannel;
  status?: DeliveryState;
  event?: string;
  /** Buyurtma yoki lid ID si (raqam). */
  ref?: string;
  from?: string;
  to?: string;
  /** Eng ko‘pi shuncha qator, tartibda (muammolilar tepada, keyin yangisi). */
  take: number;
}

export interface DeliverySourceRow {
  id: string;
  channel: DeliveryChannel;
  event: string;
  orderId: string | null;
  leadId: string | null;
  streamCode: string | null;
  affiliateId: string | null;
  recipient: string | null;
  attempts: number;
  maxAttempts: number;
  responseCode: number | null;
  error: string | null;
  status: DeliveryState;
  nextAttemptAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeliverySourceResult {
  items: DeliverySourceRow[];
  /** Holat filtrisiz, qolgan filtrlar bilan. */
  counts: Record<DeliveryState, number>;
}

/** Tartib: muammolilar (navbatda, xato) tepada, keyin yangisi — ikki manba shu kalit bilan birlashtiriladi. */
export function deliveryRank(status: DeliveryState): number {
  return status === 'PENDING' || status === 'FAILED' ? 0 : 1;
}

export function compareDeliveries(
  a: DeliverySourceRow,
  b: DeliverySourceRow,
): number {
  return (
    deliveryRank(a.status) - deliveryRank(b.status) ||
    Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
    (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  );
}

export class IntegrationDeliveryDto {
  @ApiProperty({
    example: 'POSTBACK:812',
    description: 'Qator kaliti: kanal va manbadagi ID',
  })
  id!: string;
  @ApiProperty({ enum: DELIVERY_CHANNELS }) channel!: DeliveryChannel;
  @ApiProperty({ example: 'confirmed' }) event!: string;
  @ApiProperty({ nullable: true, type: String, example: '1071' }) orderId!:
    string | null;
  @ApiProperty({ nullable: true, type: String, example: '55012' }) leadId!:
    string | null;
  @ApiProperty({ nullable: true, type: String, example: 'm5t8kd' })
  streamCode!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'Sherzod A.' })
  sellerName!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'tracker.example.com',
    description:
      'Postback — faqat domen; CAPI — Meta; TikTok — TikTok; SMS — yashirin raqam. Token, imzo, to‘liq raqam yo‘q',
  })
  recipient!: string | null;
  @ApiProperty({ example: 3 }) attempts!: number;
  @ApiProperty({ example: 5 }) maxAttempts!: number;
  @ApiProperty({
    nullable: true,
    type: Number,
    example: 500,
    description: 'SMS da — null',
  })
  responseCode!: number | null;
  @ApiProperty({ nullable: true, type: String, example: 'HTTP 500' }) error!:
    string | null;
  @ApiProperty({ enum: DELIVERY_STATES }) status!: DeliveryState;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  nextAttemptAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: string;
}

export class IntegrationDeliveryCountsDto {
  @ApiProperty() ALL!: number;
  @ApiProperty() PENDING!: number;
  @ApiProperty() FAILED!: number;
  @ApiProperty() SKIPPED!: number;
  @ApiProperty() SENT!: number;
}

export class IntegrationDeliveriesPageDto {
  @ApiProperty({ type: [IntegrationDeliveryDto] })
  items!: IntegrationDeliveryDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() totalPages!: number;
  @ApiProperty({ type: IntegrationDeliveryCountsDto })
  counts!: IntegrationDeliveryCountsDto;
  @ApiProperty({
    type: [String],
    description:
      'Javob bermagan manbalar (LEAD — postback/CAPI/TikTok, SMS); bo‘sh bo‘lsa — hammasi bor',
  })
  unavailable!: string[];
}
