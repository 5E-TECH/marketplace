import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

@Entity('auth_session')
@Index('idx_identity_auth_session_user_id', ['userId'])
@Index('idx_identity_auth_session_expires_at', ['expiresAt'])
export class AuthSession {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'user_id', type: 'bigint' })
  userId: string;

  @Column({ name: 'token_hash', type: 'varchar', length: 64 })
  tokenHash: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  // BE-25 (FE-15 §7): qurilma — refresh rotatsiyasida yangi qatorga ko‘chadi (migratsiya 1800000010250)
  /** Bir qurilmaning qatorlari: birinchi qator ID si. Eski qatorlarda null — o‘zi oila. */
  @Column({ name: 'family_id', type: 'uuid', nullable: true })
  familyId: string | null;

  /** Kirgan payt (parol yoki kod bilan); null — `createdAt`. */
  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt: Date | null;

  @Column({ name: 'user_agent', type: 'varchar', length: 512, nullable: true })
  userAgent: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  ip: string | null;

  /** Admin shu sessiyani (oilani) tugatgan payt — tokendagi `sid` bilan access token ham 401. */
  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt: Date | null;
}
