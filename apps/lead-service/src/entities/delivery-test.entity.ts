import { Column, Entity, Index } from 'typeorm';
import { BaseEntity, DeliveryDisplayMode } from '@app/common';

/**
 * BE-102 (NRX-11): yetkazish rejimi sinovi — bitta mahsulot, ikki rejim (A, B), boshlanish va tugash vaqti.
 * Davr tugasa yoki admin to‘xtatsa sahifalar o‘z-o‘zidan sukut rejimiga qaytadi (rejim har so‘rovda vaqt bo‘yicha
 * aniqlanadi). Bir mahsulotda bir vaqtda bitta sinov.
 */
@Entity('delivery_test')
@Index('idx_lead_delivery_test_product', ['productId', 'startsAt'])
export class DeliveryTest extends BaseEntity {
  @Column({ name: 'product_id', type: 'bigint' })
  productId: string;

  @Column({ name: 'mode_a', type: 'varchar', length: 10 })
  modeA: DeliveryDisplayMode;

  @Column({ name: 'mode_b', type: 'varchar', length: 10 })
  modeB: DeliveryDisplayMode;

  @Column({ name: 'starts_at', type: 'timestamptz' })
  startsAt: Date;

  @Column({ name: 'ends_at', type: 'timestamptz' })
  endsAt: Date;

  /** Muddatidan oldin to‘xtatilgan vaqt; bo‘sh — `ends_at` gacha davom etadi. */
  @Column({ name: 'stopped_at', type: 'timestamptz', nullable: true })
  stoppedAt: Date | null;

  @Column({ name: 'created_by', type: 'bigint', nullable: true })
  createdBy: string | null;

  @Column({ name: 'stopped_by', type: 'bigint', nullable: true })
  stoppedBy: string | null;
}

/** Sinov guruhi: A yoki B. */
export enum DeliveryTestArm {
  A = 'A',
  B = 'B',
}

/**
 * Sahifaning sinovdagi guruhi — bir marta yoziladi, keyin o‘zgarmaydi («sahifa bo‘yicha, o‘zgarmaydi»).
 * Sinov boshida mavjud sahifalar navbat bilan, keyin ochilgani — kam sahifali guruhga.
 */
@Entity('delivery_test_page')
@Index('uq_lead_delivery_test_page', ['testId', 'streamId'], { unique: true })
export class DeliveryTestPage extends BaseEntity {
  @Column({ name: 'test_id', type: 'bigint' })
  testId: string;

  @Column({ name: 'stream_id', type: 'bigint' })
  streamId: string;

  @Column({ type: 'varchar', length: 1 })
  arm: DeliveryTestArm;
}
