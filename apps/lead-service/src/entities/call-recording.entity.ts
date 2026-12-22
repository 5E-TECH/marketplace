import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { CallRecordingCopyStatus } from '@app/common';

/**
 * Nizoli qo‘ng‘iroq yozuvining o‘z nusxasi (BE-52; TZ T4 `call_recording`, T6 «Yozuv»): provayderdan yuklab, AES-256-GCM
 * bilan shifrlangan holda yopiq MinIO da. `sha256` — provayder faylining (ochiq matn) xeshi; tinglashda tekshiriladi.
 */
@Entity('call_recording')
export class CallRecording {
  @PrimaryColumn({ name: 'call_id', type: 'bigint' })
  callId: string;

  @Column({
    type: 'varchar',
    length: 10,
    default: CallRecordingCopyStatus.PENDING,
  })
  status: CallRecordingCopyStatus;

  @Column({ name: 'object_key', type: 'varchar', length: 200, nullable: true })
  objectKey: string | null;

  /** Kodek — provayder bergan audio turi (`audio/mpeg`, …). */
  @Column({
    name: 'content_type',
    type: 'varchar',
    length: 40,
    nullable: true,
  })
  contentType: string | null;

  @Column({ name: 'size_bytes', type: 'bigint', nullable: true })
  sizeBytes: string | null;

  @Column({ type: 'char', length: 64, nullable: true })
  sha256: string | null;

  @Column({ name: 'key_version', type: 'smallint', nullable: true })
  keyVersion: number | null;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ name: 'last_error', type: 'varchar', length: 300, nullable: true })
  lastError: string | null;

  @Column({
    name: 'next_attempt_at',
    type: 'timestamptz',
    default: () => 'now()',
  })
  nextAttemptAt: Date;

  @Column({ name: 'stored_at', type: 'timestamptz', nullable: true })
  storedAt: Date | null;

  @Column({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
