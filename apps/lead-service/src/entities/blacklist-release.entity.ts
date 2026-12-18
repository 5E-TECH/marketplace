import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * BE-64: qora ro‘yxatdan qo‘lda chiqarish (faqat qo‘shiladi). `lead_ids` — chiqarilgan paytda hisobda bo‘lgan rad
 * etilgan asosiy lidlar: ular endi sanalmaydi, keyingi rad etishlar esa yana sanaladi (BE-12, BE-35 qoidasi — 2 marta).
 */
@Entity('blacklist_release')
@Index('idx_lead_blacklist_release_phone', ['phoneE164', 'createdAt'])
export class BlacklistRelease {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  @Column({ name: 'phone_e164', type: 'varchar', length: 16 })
  phoneE164: string;

  /** Admin tanlagan lid (ro‘yxatdagi yoki lid kartasidagi). */
  @Column({ name: 'lead_id', type: 'bigint' })
  leadId: string;

  @Column({ name: 'lead_ids', type: 'bigint', array: true })
  leadIds: string[];

  @Column({ type: 'int' })
  rejections: number;

  @Column({ type: 'text' })
  reason: string;

  @Column({ name: 'actor_id', type: 'bigint' })
  actorId: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
