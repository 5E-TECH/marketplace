import { moneyTransformer, numericTransformer } from '@app/common';
import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/** Platformada doim bitta (id=1) yozuv bo'ladi. */
@Entity('platform_settings')
export class PlatformSettings {
  @PrimaryColumn({ type: 'smallint', default: 1 })
  id: number;

  @Column({
    name: 'commission_percent',
    type: 'numeric',
    precision: 5,
    scale: 2,
    default: 0,
    transformer: numericTransformer,
  })
  commissionPercent: number;

  @Column({
    name: 'minimum_order_amount',
    type: 'bigint',
    default: 0,
    transformer: moneyTransformer,
  })
  minimumOrderAmount: number;

  @Column({ name: 'support_phone', type: 'varchar', length: 13, default: '' })
  supportPhone: string;

  /** BE-85: akademiya testidan o‘tish chegarasi, % [taklif: 80]. */
  @Column({
    name: 'academy_pass_percent',
    type: 'numeric',
    precision: 5,
    scale: 2,
    default: 80,
    transformer: numericTransformer,
  })
  academyPassPercent: number;

  /** BE-85: bir kurs testiga sutkada urinishlar, 0 — cheksiz [taklif: 5]. */
  @Column({ name: 'academy_daily_attempts', type: 'smallint', default: 5 })
  academyDailyAttempts: number;

  @Column({ name: 'updated_by', type: 'bigint', nullable: true })
  updatedBy: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
