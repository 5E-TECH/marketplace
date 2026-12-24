import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * SENT — provayder qabul qildi; DELIVERED — mijoz telefoniga yetdi; UNDELIVERED — yetmadi (telefon o‘chiq, operator
 * yoki provayder rad etdi).
 */
export enum SmsMessageStatus {
  SENT = 'SENT',
  DELIVERED = 'DELIVERED',
  UNDELIVERED = 'UNDELIVERED',
}

/**
 * BE-71: SMS yetkazish jurnali — provayder qabul qilgan har SMS ga bitta qator, kirish kodi ham (matn va to‘liq raqam
 * yozilmaydi). Holat provayder callback’idan keladi. Yozish — `SmsJournalService` (xom SQL).
 */
@Entity('sms_message')
@Index('uq_sms_message_provider_id', ['provider', 'providerMessageId'], {
  unique: true,
})
@Index('idx_sms_message_delivery', ['deliveryId'])
export class SmsMessage {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  @Column({ type: 'varchar', length: 20 })
  provider: string;

  @Column({ name: 'provider_message_id', type: 'varchar', length: 100 })
  providerMessageId: string;

  /** Xabar turi: `notification.type`, `otp:<maqsad>` yoki `site_confirm`; null — callback qatordan oldin keldi. */
  @Column({ type: 'varchar', length: 50, nullable: true })
  kind: string | null;

  /** `notification_delivery.id`; kod va sayt tasdig‘i SMS larida null. */
  @Column({ name: 'delivery_id', type: 'bigint', nullable: true })
  deliveryId: string | null;

  /** `****4567` */
  @Column({
    name: 'phone_masked',
    type: 'varchar',
    length: 10,
    nullable: true,
  })
  phoneMasked: string | null;

  @Column({ type: 'varchar', length: 15, default: SmsMessageStatus.SENT })
  status: SmsMessageStatus;

  /** Provayderning oxirgi holati (`DELIVRD`, `UNDELIV`, …). */
  @Column({
    name: 'provider_status',
    type: 'varchar',
    length: 30,
    nullable: true,
  })
  providerStatus: string | null;

  @Column({ name: 'status_at', type: 'timestamptz', nullable: true })
  statusAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
