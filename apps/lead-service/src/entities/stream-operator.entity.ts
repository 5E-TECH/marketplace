import { CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

/** BE-82 (16-qoida): SELECTED sahifaning tanlangan operatori. */
@Entity('stream_operator')
@Index('idx_lead_stream_operator_operator', ['operatorId'])
export class StreamOperator {
  @PrimaryColumn({ name: 'stream_id', type: 'bigint' })
  streamId: string;

  @PrimaryColumn({ name: 'operator_id', type: 'bigint' })
  operatorId: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
