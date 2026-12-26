import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

/**
 * BE-82 (16-qoida OWN, EQ-23): sotuvchining o‘z operatori — bitta operator bitta sotuvchiga. Bunday operator faqat
 * o‘z sotuvchisi sahifalaridan lid oladi. BE-80 (YaTT operator) gacha superadmin biriktiradi.
 */
@Entity('seller_operator')
@Index('idx_lead_seller_operator_affiliate', ['affiliateId'])
export class SellerOperator {
  @PrimaryColumn({ name: 'operator_id', type: 'bigint' })
  operatorId: string;

  @Column({ name: 'affiliate_id', type: 'bigint' })
  affiliateId: string;

  @Column({ name: 'created_by', type: 'bigint', nullable: true })
  createdBy: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
