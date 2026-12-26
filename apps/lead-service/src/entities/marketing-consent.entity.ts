import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { MarketingConsentSource, MarketingConsentStatus } from '@app/common';

/**
 * BE-108 (SAYT-4): telefon bo‘yicha reklama roziligining JORIY holati — bitta raqamga bitta qator. Roziliksiz
 * (qator yo‘q) yoki `REVOKED` raqamga reklama yuborilmaydi. Har o‘zgarish `marketing_consent_event` ga ham yoziladi.
 */
@Entity('marketing_consent')
export class MarketingConsent {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  @Index('uq_lead_marketing_consent_phone', { unique: true })
  @Column({ name: 'phone_e164', type: 'varchar', length: 16 })
  phoneE164: string;

  @Column({ type: 'varchar', length: 16 })
  status: MarketingConsentStatus;

  /** Oxirgi berilgan roziligining manbai (sahifa, sayt, kabinet). */
  @Column({ type: 'varchar', length: 32 })
  source: MarketingConsentSource;

  /** Mijoz rozi bo‘lgan matn versiyasi (`MARKETING_CONSENT_TEXTS`). */
  @Column({ name: 'text_version', type: 'varchar', length: 64 })
  textVersion: string;

  @Column({ name: 'granted_at', type: 'timestamptz' })
  grantedAt: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  @Column({
    name: 'revoke_source',
    type: 'varchar',
    length: 32,
    nullable: true,
  })
  revokeSource: MarketingConsentSource | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

/** BE-108 (TC4): rozilik tarixi — faqat qo‘shiladi (berish va bekor qilish, versiya, vaqt, lid). */
@Entity('marketing_consent_event')
@Index('idx_lead_marketing_consent_event_phone', ['phoneE164', 'createdAt'])
export class MarketingConsentEvent {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  @Column({ name: 'phone_e164', type: 'varchar', length: 16 })
  phoneE164: string;

  @Column({ type: 'varchar', length: 16 })
  status: MarketingConsentStatus;

  @Column({ type: 'varchar', length: 32 })
  source: MarketingConsentSource;

  @Column({
    name: 'text_version',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  textVersion: string | null;

  @Column({ name: 'lead_id', type: 'bigint', nullable: true })
  leadId: string | null;

  @Column({ name: 'actor_id', type: 'bigint', nullable: true })
  actorId: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  /** Amal vaqti — servis yozadi (rozilik vaqti lid vaqti bilan bir xil). */
  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'now()' })
  createdAt: Date;
}
