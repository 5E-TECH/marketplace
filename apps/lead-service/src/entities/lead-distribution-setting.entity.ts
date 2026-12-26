import { Column, Entity, PrimaryColumn } from 'typeorm';

/** BE-82 (16-qoida): taqsimlash sozlamalari — SELECTED muddati va OWN bayrog‘i [taklif]. */
@Entity('lead_distribution_setting')
export class LeadDistributionSetting {
  @PrimaryColumn({ type: 'varchar', length: 48 })
  key: string;

  @Column({ type: 'int' })
  value: number;

  @Column({ name: 'updated_by', type: 'bigint', nullable: true })
  updatedBy: string | null;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
