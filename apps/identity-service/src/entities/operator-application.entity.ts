import { Column, Entity } from 'typeorm';
import { BaseEntity, OperatorApplicationStatus } from '@app/common';

/**
 * BE-80: YaTT operator arizasi. Har yuborish — alohida, keyin o‘zgarmaydigan qator (admin ko‘rgan ma’lumot va hujjatning
 * o‘zini tasdiqlaydi); amaldagisi — oxirgisi. `[approvedAt, closedAt)` — operator FREELANCE bo‘lib ishlagan davr:
 * BE-81 buyurtma tasdiqlangan paytdagi ish turini shundan biladi.
 */
@Entity('operator_application')
export class OperatorApplication extends BaseEntity {
  @Column({ name: 'user_id', type: 'bigint' })
  userId: string;

  @Column({ type: 'varchar', length: 16 })
  status: OperatorApplicationStatus;

  @Column({ name: 'first_name', type: 'varchar', length: 100 })
  firstName: string;

  @Column({ name: 'last_name', type: 'varchar', length: 100 })
  lastName: string;

  @Column({ type: 'varchar', length: 9 })
  tin: string;

  /** Yopiq fayl kaliti — javoblarga chiqmaydi. */
  @Column({ name: 'document_key', type: 'varchar', length: 300 })
  documentKey: string;

  @Column({ name: 'document_name', type: 'varchar', length: 255 })
  documentName: string;

  @Column({ name: 'document_type', type: 'varchar', length: 50 })
  documentType: string;

  @Column({ name: 'document_size', type: 'integer' })
  documentSize: number;

  /** Yuborilgan paytda qabul qilingan operator ofertasi versiyasi. */
  @Column({ name: 'offer_version', type: 'varchar', length: 20 })
  offerVersion: string;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt: Date | null;

  @Column({ name: 'approved_by', type: 'bigint', nullable: true })
  approvedBy: string | null;

  /** Rad, qaytarib olish, almashtirish yoki rol almashishi; ochiq (tekshiruvda, tasdiqlangan) — NULL. */
  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt: Date | null;

  @Column({ name: 'closed_by', type: 'bigint', nullable: true })
  closedBy: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  reason: string | null;
}
