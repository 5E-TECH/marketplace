import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  returningRows,
  TelegramDisconnectReason,
  TelegramTopic,
} from '@app/common';

/** Havola amal qilish muddati [taklif]. */
export const LINK_TTL_MINUTES = 10;

export type LinkResult =
  'LINKED' | 'ALREADY_LINKED' | 'INVALID_LINK' | 'CHAT_TAKEN';

export interface ConnectionRow {
  chatId: string | null;
  username: string | null;
  linkedAt: Date | null;
  disconnectedAt: Date | null;
  disconnectReason: TelegramDisconnectReason | null;
  mutedTopics: string[];
}

const hashOf = (token: string) =>
  createHash('sha256').update(token, 'utf8').digest('hex');

/**
 * BE-84: foydalanuvchi ↔ Telegram chat. Havola tokeni — 32 bayt tasodifiy, bir martalik, 10 daqiqa; bazada faqat xeshi.
 * Yangi havola eskisini bekor qiladi. Vaqtlar — baza soati bo‘yicha.
 */
@Injectable()
export class TelegramConnectionService {
  constructor(private readonly dataSource: DataSource) {}

  async find(userId: string): Promise<ConnectionRow | null> {
    const [row] = (await this.dataSource.query(
      `SELECT chat_id::text AS "chatId", username, linked_at AS "linkedAt",
              disconnected_at AS "disconnectedAt", disconnect_reason AS "disconnectReason",
              muted_topics AS "mutedTopics"
         FROM notification.telegram_connection WHERE user_id = $1`,
      [userId],
    )) as ConnectionRow[];
    return row ?? null;
  }

  /** Yangi havola tokeni; amaldagi ulanish yangi chat ulanguncha o‘zgarmaydi. */
  async issueToken(
    userId: string,
  ): Promise<{ token: string; expiresAt: Date }> {
    const token = randomBytes(32).toString('base64url');
    const [row] = (await this.dataSource.query(
      `INSERT INTO notification.telegram_connection AS c (user_id, token_hash, token_expires_at)
       VALUES ($1, $2, now() + make_interval(mins => $3))
       ON CONFLICT (user_id) DO UPDATE
          SET token_hash = EXCLUDED.token_hash, token_expires_at = EXCLUDED.token_expires_at,
              token_used_at = NULL, updated_at = now()
       RETURNING token_expires_at AS "expiresAt"`,
      [userId, hashOf(token), LINK_TTL_MINUTES],
    )) as Array<{ expiresAt: Date }>;
    return { token, expiresAt: row.expiresAt };
  }

  /**
   * `/start <token>`: token bir marta ishlaydi. Shu chat o‘z tokenini qayta yuborsa (Telegram webhookni takrorlashi
   * mumkin) — ALREADY_LINKED, boshqa chat — INVALID_LINK. Chat boshqa foydalanuvchiniki bo‘lsa token sarflanmaydi.
   */
  async link(
    token: string,
    chatId: string,
    username: string | null,
  ): Promise<LinkResult> {
    try {
      return await this.dataSource.transaction(async (manager) => {
        const [row] = (await manager.query(
          `SELECT user_id::text AS "userId", chat_id::text AS "chatId",
                  token_used_at IS NOT NULL AS used, token_expires_at > now() AS fresh
             FROM notification.telegram_connection WHERE token_hash = $1 FOR UPDATE`,
          [hashOf(token)],
        )) as Array<{
          userId: string;
          chatId: string | null;
          used: boolean;
          fresh: boolean;
        }>;
        if (!row) return 'INVALID_LINK';
        if (row.used)
          return row.chatId === chatId ? 'ALREADY_LINKED' : 'INVALID_LINK';
        if (!row.fresh) return 'INVALID_LINK';
        const taken = (await manager.query(
          `SELECT 1 FROM notification.telegram_connection WHERE chat_id = $1 AND user_id <> $2`,
          [chatId, row.userId],
        )) as unknown[];
        if (taken.length) return 'CHAT_TAKEN';
        await manager.query(
          `UPDATE notification.telegram_connection
              SET linked_at = CASE WHEN chat_id = $2 THEN linked_at ELSE now() END,
                  chat_id = $2, username = $3, disconnected_at = NULL, disconnect_reason = NULL,
                  token_used_at = now(), updated_at = now()
            WHERE user_id = $1`,
          [row.userId, chatId, username],
        );
        return 'LINKED';
      });
    } catch (error) {
      // bir chat bir vaqtda ikki foydalanuvchi havolasini ochdi — noyob indeks ikkinchisini rad etdi
      if ((error as { code?: string }).code === '23505') return 'CHAT_TAKEN';
      throw error;
    }
  }

  /** Kabinetdan uzish; kutib turgan havola ham bekor bo‘ladi. Ulanmagan bo‘lsa holat o‘zgarmaydi. */
  async disconnectUser(userId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE notification.telegram_connection
          SET disconnected_at = CASE WHEN chat_id IS NULL THEN disconnected_at ELSE now() END,
              disconnect_reason = CASE WHEN chat_id IS NULL THEN disconnect_reason ELSE $2 END,
              chat_id = NULL, username = NULL,
              token_hash = NULL, token_expires_at = NULL, token_used_at = NULL, updated_at = now()
        WHERE user_id = $1`,
      [userId, TelegramDisconnectReason.CABINET],
    );
  }

  /** Chat bo‘yicha uzish (`/stop`, bot bloklandi); true — ulangan edi. */
  async disconnectChat(
    chatId: string,
    reason: TelegramDisconnectReason,
  ): Promise<boolean> {
    const rows = returningRows(
      await this.dataSource.query(
        `UPDATE notification.telegram_connection
            SET chat_id = NULL, username = NULL, disconnected_at = now(), disconnect_reason = $2,
                updated_at = now()
          WHERE chat_id = $1
          RETURNING user_id`,
        [chatId, reason],
      ),
    );
    return rows.length > 0;
  }

  async setTopic(
    userId: string,
    topic: TelegramTopic,
    enabled: boolean,
  ): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO notification.telegram_connection AS c (user_id, muted_topics)
       VALUES ($1, CASE WHEN $3 THEN '{}'::text[] ELSE ARRAY[$2::text] END)
       ON CONFLICT (user_id) DO UPDATE
          SET muted_topics = array_remove(c.muted_topics, $2::text)
                             || CASE WHEN $3 THEN '{}'::text[] ELSE ARRAY[$2::text] END,
              updated_at = now()`,
      [userId, topic, enabled],
    );
  }
}
