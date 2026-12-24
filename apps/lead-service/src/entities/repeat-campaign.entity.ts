import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { RepeatCampaignChannel, RepeatCampaignStatus } from '@app/common';

/** BE-109 (SAYT-4): takroriy xarid kampaniyasi — segment oxirgi xarid kategoriyasi va davri bo‘yicha. */
@Entity('repeat_campaign')
export class RepeatCampaign {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'varchar', length: 8, default: 'SMS' })
  channel: RepeatCampaignChannel;

  @Column({ type: 'varchar', length: 10, default: RepeatCampaignStatus.DRAFT })
  status: RepeatCampaignStatus;

  @Column({ name: 'category_id', type: 'bigint', nullable: true })
  categoryId: string | null;

  /** Oxirgi xarid yetkazilgan Toshkent kuni oralig‘i (ikkalasi ham kiradi). */
  @Column({ name: 'purchased_from', type: 'date', nullable: true })
  purchasedFrom: string | null;

  @Column({ name: 'purchased_to', type: 'date', nullable: true })
  purchasedTo: string | null;

  @Column({ type: 'varchar', length: 300 })
  text: string;

  @Column({ name: 'link_ttl_days', type: 'int' })
  linkTtlDays: number;

  /** Boshlangan paytdagi segment: jami mijoz va ulardan roziligi yo‘qlari (ular qabul qiluvchilarga yozilmaydi). */
  @Column({ name: 'customers_count', type: 'int', default: 0 })
  customersCount: number;

  @Column({ name: 'no_consent_count', type: 'int', default: 0 })
  noConsentCount: number;

  @Column({ name: 'created_by', type: 'bigint', nullable: true })
  createdBy: string | null;

  @Column({ name: 'started_by', type: 'bigint', nullable: true })
  startedBy: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt: Date | null;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt: Date | null;
}

/**
 * PENDING — navbatda; QUEUED — oylik chegaradagi joy band qilindi, SMS notification-service ga berildi (yoki
 * berilmoqda); SENT / FAILED / SKIPPED — yakuniy.
 */
export enum RepeatRecipientStatus {
  PENDING = 'PENDING',
  QUEUED = 'QUEUED',
  SENT = 'SENT',
  SKIPPED = 'SKIPPED',
  FAILED = 'FAILED',
}

export enum RepeatSkipReason {
  /** Rozilik bekor qilingan (SAYT-4). */
  NO_CONSENT = 'NO_CONSENT',
  /** 31 kunda 2 ta reklama SMS chegarasi. */
  MONTHLY_LIMIT = 'MONTHLY_LIMIT',
  /** Mijozga ketmagani aniq: SMS o‘chirilgan yoki provayder rad etdi — chegarada sanalmaydi. */
  NOT_SENT = 'NOT_SENT',
  CANCELLED = 'CANCELLED',
}

/** Bitta mijozga bitta SMS. Telefon yo‘q — `consent_id` orqali (`marketing_consent.phone_e164`). */
@Entity('repeat_campaign_recipient')
@Index('uq_lead_repeat_campaign_recipient', ['campaignId', 'consentId'], {
  unique: true,
})
@Index('idx_lead_repeat_campaign_recipient_consent', ['consentId', 'status'])
@Index('idx_lead_repeat_campaign_recipient_open', ['status', 'id'], {
  where: `"status" IN ('PENDING', 'QUEUED')`,
})
export class RepeatCampaignRecipient {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  @Column({ name: 'campaign_id', type: 'bigint' })
  campaignId: string;

  @Column({ name: 'consent_id', type: 'bigint' })
  consentId: string;

  @Column({
    type: 'varchar',
    length: 8,
    default: RepeatRecipientStatus.PENDING,
  })
  status: RepeatRecipientStatus;

  @Column({ name: 'skip_reason', type: 'varchar', length: 16, nullable: true })
  skipReason: RepeatSkipReason | null;

  @Column({ name: 'queued_at', type: 'timestamptz', nullable: true })
  queuedAt: Date | null;

  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt: Date | null;

  @Column({ name: 'link_expires_at', type: 'timestamptz', nullable: true })
  linkExpiresAt: Date | null;

  /** Havola birinchi ochilgan vaqt. */
  @Column({ name: 'opened_at', type: 'timestamptz', nullable: true })
  openedAt: Date | null;
}

/** Shaxsiy havoladan kelgan sayt lidi — manba «takroriy» (`lead.source` SITE bo‘lib qoladi, BE-34 va BE-110). */
@Entity('repeat_campaign_order')
export class RepeatCampaignOrder {
  @PrimaryColumn({ name: 'lead_id', type: 'bigint' })
  leadId: string;

  @Index('idx_lead_repeat_campaign_order_recipient')
  @Column({ name: 'recipient_id', type: 'bigint' })
  recipientId: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
