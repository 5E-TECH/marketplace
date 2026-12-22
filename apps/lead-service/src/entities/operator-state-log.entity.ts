import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { OperatorWorkState } from '@app/common';

/**
 * BE-88 (OPR-9): operator holati jurnali — har o‘zgarish bitta qator (`operator_state` faqat joriy holatni saqlaydi).
 * Kelish (birinchi ONLINE) va tanaffuslar (BREAK oraliqlari) shu jurnaldan hisoblanadi. Faqat qo‘shiladi.
 */
@Entity('operator_state_log')
@Index('idx_lead_operator_state_log_operator', ['operatorId', 'changedAt'])
export class OperatorStateLog {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  @Column({ name: 'operator_id', type: 'bigint' })
  operatorId: string;

  @Column({ type: 'varchar', length: 10 })
  state: OperatorWorkState;

  @Column({ name: 'changed_at', type: 'timestamptz' })
  changedAt: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
