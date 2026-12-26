import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-84 (SOT-10, TZ 6.12): Telegram bot.
 * - `telegram_connection` — foydalanuvchi ↔ chat (bir foydalanuvchi — bir chat, bir chat — bir foydalanuvchi), bir
 *   martalik havola tokenining xeshi va muddati, o‘chirilgan xabar turlari.
 * - `telegram_delivery` — kabinet xabarining Telegram navbati (bir xabar — bitta qator).
 */
export class Be84TelegramBot1800000084000 implements MigrationInterface {
  name = 'Be84TelegramBot1800000084000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "notification"."telegram_connection" (
        "user_id" BIGINT NOT NULL,
        "chat_id" BIGINT NULL,
        "username" VARCHAR(64) NULL,
        "linked_at" TIMESTAMPTZ NULL,
        "disconnected_at" TIMESTAMPTZ NULL,
        "disconnect_reason" VARCHAR(15) NULL,
        "muted_topics" TEXT[] NOT NULL DEFAULT '{}'::text[],
        "token_hash" VARCHAR(64) NULL,
        "token_expires_at" TIMESTAMPTZ NULL,
        "token_used_at" TIMESTAMPTZ NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_telegram_connection" PRIMARY KEY ("user_id")
      )`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_telegram_connection_chat"
        ON "notification"."telegram_connection" ("chat_id")`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_telegram_connection_token"
        ON "notification"."telegram_connection" ("token_hash")`);
    await q.query(`
      CREATE TABLE "notification"."telegram_delivery" (
        "notification_id" BIGINT NOT NULL,
        "user_id" BIGINT NOT NULL,
        "status" VARCHAR(15) NOT NULL DEFAULT 'PENDING',
        "attempts" INTEGER NOT NULL DEFAULT 0,
        "next_attempt_at" TIMESTAMPTZ NULL,
        "rate_limited" BOOLEAN NOT NULL DEFAULT false,
        "last_error" TEXT NULL,
        "sent_at" TIMESTAMPTZ NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_telegram_delivery" PRIMARY KEY ("notification_id"),
        CONSTRAINT "fk_telegram_delivery_notification" FOREIGN KEY ("notification_id")
          REFERENCES "notification"."notification" ("id") ON DELETE CASCADE
      )`);
    await q.query(`
      CREATE INDEX "idx_telegram_delivery_pending"
        ON "notification"."telegram_delivery" ("user_id", "notification_id")
        WHERE "status" = 'PENDING'`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "notification"."telegram_delivery"`);
    await q.query(`DROP TABLE "notification"."telegram_connection"`);
  }
}
