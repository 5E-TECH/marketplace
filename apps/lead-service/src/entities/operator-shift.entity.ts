import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '@app/common';

/** BE-88 (OPR-9): operator smenasi — bir operatorga bir kunda bitta [taklif]. Vaqtlar Toshkent bo‘yicha hisoblangan lahza. */
@Entity('operator_shift')
@Index('uq_lead_operator_shift_day', ['operatorId', 'shiftDate'], {
  unique: true,
})
export class OperatorShift extends BaseEntity {
  @Column({ name: 'operator_id', type: 'bigint' })
  operatorId: string;

  /** Toshkent kuni, `YYYY-MM-DD`. */
  @Column({ name: 'shift_date', type: 'date' })
  shiftDate: string;

  @Column({ name: 'starts_at', type: 'timestamptz' })
  startsAt: Date;

  /** Boshlanishdan keyin; tungi smenada ertasi kuni. */
  @Column({ name: 'ends_at', type: 'timestamptz' })
  endsAt: Date;

  @Column({ type: 'varchar', length: 300, nullable: true })
  comment: string | null;

  @Column({ name: 'created_by', type: 'bigint', nullable: true })
  createdBy: string | null;

  @Column({ name: 'updated_by', type: 'bigint', nullable: true })
  updatedBy: string | null;
}
