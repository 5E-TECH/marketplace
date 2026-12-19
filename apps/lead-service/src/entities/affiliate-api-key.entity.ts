import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '@app/common';

/** Sotuvchi lid API si kaliti (T3). Faqat xeshi saqlanadi; API M2 da (BE-43, SOT-6). */
@Entity('affiliate_api_key')
@Index('uq_lead_affiliate_api_key_hash', ['keyHash'], { unique: true })
@Index('idx_lead_affiliate_api_key_affiliate', ['affiliateId'])
export class AffiliateApiKey extends BaseEntity {
  @Column({ name: 'affiliate_id', type: 'bigint' })
  affiliateId: string;

  @Column({ name: 'key_hash', type: 'varchar', length: 128 })
  keyHash: string;

  /** Kabinetda tanish uchun kalit boshi (masalan «elk_7Qm2»). */
  @Column({ name: 'key_prefix', type: 'varchar', length: 12, default: '' })
  keyPrefix: string;

  /** Daqiqasiga so‘rovlar (SOT-6: 60). */
  @Column({ name: 'rate_limit_per_minute', type: 'int', default: 60 })
  rateLimitPerMinute: number;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true })
  lastUsedAt: Date | null;

  /** Sotuvchi bergan nom, masalan «Asosiy landing» (FE-28 §6). */
  @Column({ type: 'varchar', length: 60, nullable: true })
  name: string | null;

  /** Kalitning oxirgi 4 belgisi — ro‘yxatda «••••hJ2s» (FE-28 §6); eski kalitlarda bo‘sh. */
  @Column({ name: 'key_last4', type: 'varchar', length: 4, nullable: true })
  keyLast4: string | null;

  /** 429 sanog‘i shu Toshkent kuni uchun (FE-28 §6). */
  @Column({ name: 'throttled_day', type: 'date', nullable: true })
  throttledDay: string | null;

  @Column({ name: 'throttled_count', type: 'int', default: 0 })
  throttledCount: number;

  @Column({ name: 'last_throttled_at', type: 'timestamptz', nullable: true })
  lastThrottledAt: Date | null;
}
