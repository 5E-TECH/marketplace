import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/** ACTIVE — qoldiqni kutmoqda; qolganlari yakuniy: SMS yaratildi, mijoz bekor qildi, muddati tugadi. */
export enum BackInStockStatus {
  ACTIVE = 'ACTIVE',
  NOTIFIED = 'NOTIFIED',
  CANCELLED = 'CANCELLED',
  EXPIRED = 'EXPIRED',
}

/**
 * BE-136: «Qaytganda xabar bering» obunasi — faqat SMS kod bilan tasdiqlangan raqam. Raqam faqat kutish davrida
 * turadi: yakuniy holatda `phone` NULL (bazada CHECK).
 */
@Entity('back_in_stock_subscription')
@Index('uq_back_in_stock_active', ['productId', 'phone'], {
  unique: true,
  where: `"status" = 'ACTIVE'`,
})
@Index('idx_back_in_stock_active_token', ['tokenHash'], {
  where: `"status" = 'ACTIVE'`,
})
export class BackInStockSubscription {
  @PrimaryGeneratedColumn({ type: 'bigint' }) id: string;

  @Column({ name: 'product_id', type: 'bigint' }) productId: string;

  @Column({ type: 'varchar', length: 20, nullable: true }) phone: string | null;

  /** SHA-256(bekor qilish tokeni). */
  @Column({ name: 'token_hash', type: 'varchar', length: 64 })
  tokenHash: string;

  @Column({ type: 'varchar', length: 15, default: BackInStockStatus.ACTIVE })
  status: BackInStockStatus;

  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt: Date;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
