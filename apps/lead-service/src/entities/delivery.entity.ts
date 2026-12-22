import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '@app/common';

/** Bitta urinish (FE-28 §2): tartib raqami (qayta yuborishdan keyin ham davom etadi), vaqt, javob kodi, xato. */
export interface DeliveryAttemptLog {
  number: number;
  at: string;
  responseCode: number | null;
  error: string | null;
}

/** Oxirgi yuborilgan so‘rov (FE-28 §2): sir va token YO‘Q — imzo, sarlavhalar, tana (CAPI: tokensiz). */
export interface DeliveryRequestLog {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body: string | null;
}

/** Postback va Meta CAPI yuborish navbati uchun umumiy ustunlar (T3). Yuborish M2 da (BE-14, BE-31). */
abstract class DeliveryRow extends BaseEntity {
  @Column({ name: 'stream_id', type: 'bigint' })
  streamId: string;

  @Column({ type: 'varchar', length: 32 })
  event: string;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ name: 'next_attempt_at', type: 'timestamptz', nullable: true })
  nextAttemptAt: Date | null;

  @Column({ name: 'response_code', type: 'int', nullable: true })
  responseCode: number | null;

  @Column({ name: 'delivered_at', type: 'timestamptz', nullable: true })
  deliveredAt: Date | null;

  /** Urinishlar tarixi (FE-28 §2), eng ko‘pi oxirgi 20 tasi. */
  @Column({ name: 'attempt_log', type: 'jsonb', default: () => "'[]'::jsonb" })
  attemptLog: DeliveryAttemptLog[];

  @Column({ type: 'jsonb', nullable: true })
  request: DeliveryRequestLog | null;

  /** Oxirgi javobning boshi, 1 KB gacha (FE-28 §2). */
  @Column({ name: 'response_body', type: 'text', nullable: true })
  responseBody: string | null;
}

@Entity('postback_delivery')
@Index('uq_lead_postback_delivery_lead_event', ['leadId', 'event'], {
  unique: true,
})
export class PostbackDelivery extends DeliveryRow {
  /** Bo‘sh — faqat «test» hodisasi (sinov postback lidsiz, FE-28 §1). */
  @Column({ name: 'lead_id', type: 'bigint', nullable: true })
  leadId: string | null;

  /** Xato matni: «Javob kelmadi (10 soniya)», «Domen topilmadi», «HTTP 500» (FE-28 §4). */
  @Column({ name: 'last_error', type: 'varchar', length: 500, nullable: true })
  lastError: string | null;
}

/** Reklama tarmog‘iga server hodisasi navbati (Meta CAPI — BE-31, TikTok Events API — BE-111): lid + hodisa unikal. */
export abstract class ServerEventDeliveryRow extends DeliveryRow {
  @Column({ name: 'lead_id', type: 'bigint' })
  leadId: string;

  /** Hodisa vaqti (BE-31): Lead — lid kelgan, Purchase — yetkazilgan. */
  @Column({ name: 'event_time', type: 'timestamptz', nullable: true })
  eventTime: Date | null;

  /** Purchase summasi, so‘m (UZS). */
  @Column({ type: 'bigint', nullable: true })
  value: string | null;

  /** Tarmoq xatosi yoki sabab — sotuvchi jurnalida (BE-31 TC3, BE-111 TC3). */
  @Column({ name: 'last_error', type: 'varchar', length: 500, nullable: true })
  lastError: string | null;
}

@Entity('capi_delivery')
@Index('uq_lead_capi_delivery_lead_event', ['leadId', 'event'], {
  unique: true,
})
export class CapiDelivery extends ServerEventDeliveryRow {}
