import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * BE-84 (SOT-10): foydalanuvchining Telegram ulanishi — bir foydalanuvchiga bitta qator. `chat_id` bor — ulangan;
 * yo‘q — ulanmagan yoki uzilgan (`disconnected_at`). Bir chat bir vaqtda bitta foydalanuvchiga (noyob indeks).
 * Yozish — `TelegramConnectionService` (xom SQL).
 */
@Entity('telegram_connection')
@Index('uq_telegram_connection_chat', ['chatId'], { unique: true })
@Index('uq_telegram_connection_token', ['tokenHash'], { unique: true })
export class TelegramConnection {
  @PrimaryColumn({ name: 'user_id', type: 'bigint' })
  userId: string;

  @Column({ name: 'chat_id', type: 'bigint', nullable: true })
  chatId: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  username: string | null;

  @Column({ name: 'linked_at', type: 'timestamptz', nullable: true })
  linkedAt: Date | null;

  @Column({ name: 'disconnected_at', type: 'timestamptz', nullable: true })
  disconnectedAt: Date | null;

  @Column({
    name: 'disconnect_reason',
    type: 'varchar',
    length: 15,
    nullable: true,
  })
  disconnectReason: string | null;

  /** O‘chirilgan xabar turlari (`TelegramTopic`); sukutda bo‘sh — hammasi yoqiq. */
  @Column({
    name: 'muted_topics',
    type: 'text',
    array: true,
    default: () => "'{}'::text[]",
  })
  mutedTopics: string[];

  /** Oxirgi havola tokenining SHA-256 si — tokenning o‘zi saqlanmaydi. */
  @Column({ name: 'token_hash', type: 'varchar', length: 64, nullable: true })
  tokenHash: string | null;

  @Column({ name: 'token_expires_at', type: 'timestamptz', nullable: true })
  tokenExpiresAt: Date | null;

  @Column({ name: 'token_used_at', type: 'timestamptz', nullable: true })
  tokenUsedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
