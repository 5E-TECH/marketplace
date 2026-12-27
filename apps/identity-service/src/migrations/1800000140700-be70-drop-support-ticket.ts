import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-70 (QA 2026-12-26): eski xaridor murojaatlari (`/support/tickets`) o‘chirildi — gateway yo‘li va identity RPC lari
 * yo‘q, ularning jadvallari ham olib tashlanadi. Hozirgi shikoyatlar BE-67 (`lead.customer_complaint`) va BE-137 da.
 * [taklif] Ehtiyot: jadvallarda biror qator bo‘lsa (kimdir yozgan bo‘lsa) jadvallar o‘chirilmaydi — ma’lumot yo‘qolmasin;
 * shunda Dilshod zaxiradan keyin qo‘lda o‘chiradi. Bo‘sh bo‘lsa — DROP.
 */
export class Be70DropSupportTicket1800000140700 implements MigrationInterface {
  name = 'Be70DropSupportTicket1800000140700';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      DO $$
      BEGIN
        IF to_regclass('identity.support_ticket') IS NULL THEN
          DROP TABLE IF EXISTS identity.support_message;
          RETURN;
        END IF;
        IF EXISTS (SELECT 1 FROM identity.support_ticket)
           OR (to_regclass('identity.support_message') IS NOT NULL
               AND EXISTS (SELECT 1 FROM identity.support_message)) THEN
          RAISE NOTICE 'BE-70: identity.support_ticket/support_message bo‘sh emas — o‘chirilmadi';
          RETURN;
        END IF;
        DROP TABLE IF EXISTS identity.support_message;
        DROP TABLE identity.support_ticket;
      END $$`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS identity.support_ticket (
      id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL, subject VARCHAR(200) NOT NULL,
      order_id BIGINT, status VARCHAR(20) NOT NULL DEFAULT 'OPEN',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_support_ticket_user ON identity.support_ticket(user_id, created_at DESC)`,
    );
    await q.query(`CREATE TABLE IF NOT EXISTS identity.support_message (
      id BIGSERIAL PRIMARY KEY, ticket_id BIGINT NOT NULL REFERENCES identity.support_ticket(id) ON DELETE CASCADE,
      sender_user_id BIGINT NOT NULL, message TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  }
}
