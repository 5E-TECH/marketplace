import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { DeliveryStatus } from './notification-delivery.entity';

/**
 * BE-84: kabinet xabarining Telegram navbati va jurnali — bir xabarga bitta qator (PK), shuning uchun bir xabar
 * Telegramga bir marta navbatga tushadi. Chat shu yerda saqlanmaydi: yuborish paytida `telegram_connection` dan
 * olinadi, uzilgan chatga ketmaydi. Yozish — `TelegramDispatchService` (xom SQL).
 */
@Entity('telegram_delivery')
@Index('idx_telegram_delivery_pending', ['userId', 'notificationId'], {
  where: `"status" = 'PENDING'`,
})
export class TelegramDelivery {
  @PrimaryColumn({ name: 'notification_id', type: 'bigint' })
  notificationId: string;

  @Column({ name: 'user_id', type: 'bigint' })
  userId: string;

  /** PENDING, SENT, FAILED yoki SKIPPED. */
  @Column({ type: 'varchar', length: 15, default: DeliveryStatus.PENDING })
  status: DeliveryStatus;

  @Column({ type: 'integer', default: 0 })
  attempts: number;

  @Column({ name: 'next_attempt_at', type: 'timestamptz', nullable: true })
  nextAttemptAt: Date | null;

  /** Oxirgi urinish 429 oldi: `next_attempt_at` gacha kutyapti (ikki chatda birdan — hamma kutadi). */
  @Column({ name: 'rate_limited', type: 'boolean', default: false })
  rateLimited: boolean;

  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError: string | null;

  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
