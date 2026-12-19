import { Column, Entity } from 'typeorm';
import {
  BaseEntity,
  BasePriceRequestStatus,
  moneyTransformer,
} from '@app/common';

/**
 * BE-100 (OPT-6): optovikning bazaviy narxni o‘zgartirish so‘rovi. Bazaviy narx `catalog.product` ga faqat admin
 * tasdig‘ida, yangi narx qarori bilan bitta tranzaksiyada yoziladi. Indekslar va CHECK lar — migratsiyada
 * (`1800000010000-base-price-request.ts`).
 */
@Entity('base_price_request')
export class BasePriceRequest extends BaseEntity {
  @Column({ name: 'product_id', type: 'bigint' })
  productId: string;

  @Column({ name: 'shop_id', type: 'bigint' })
  shopId: string;

  @Column({ type: 'varchar', length: 10 })
  status: BasePriceRequestStatus;

  /** So‘rov paytidagi bazaviy narx — tasdiqda mahsulotniki boshqa bo‘lsa 409. */
  @Column({
    name: 'current_base_price',
    type: 'bigint',
    transformer: moneyTransformer,
  })
  currentBasePrice: number;

  @Column({
    name: 'new_base_price',
    type: 'bigint',
    transformer: moneyTransformer,
  })
  newBasePrice: number;

  @Column({ type: 'text' })
  reason: string;

  @Column({ name: 'requested_by', type: 'bigint' })
  requestedBy: string;

  @Column({ name: 'decided_by', type: 'bigint', nullable: true })
  decidedBy: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt: Date | null;

  /** Rad sababi (majburiy) yoki tasdiq izohi. */
  @Column({ name: 'decision_note', type: 'text', nullable: true })
  decisionNote: string | null;

  /** Tasdiqda yozilgan narx qarori. */
  @Column({ name: 'price_decision_id', type: 'bigint', nullable: true })
  priceDecisionId: string | null;
}
