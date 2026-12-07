import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 (FE-23 §1): optovik `cabinet.openedAt` / `lastActiveAt` — foydalanuvchining birinchi va oxirgi sessiyasi
 * (`min`/`max(created_at)`). Sessiyalar o‘chirilmaydi (har refresh yangi qator), shuning uchun faqat `user_id`
 * indeksi bilan foydalanuvchining hamma qatori o‘qiladi; `(user_id, created_at)` da ikkalasi — indeks chetidan bitta qadam.
 */
export class AuthSessionUserCreated1800000000110 implements MigrationInterface {
  name = 'AuthSessionUserCreated1800000000110';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE INDEX IF NOT EXISTS "idx_identity_auth_session_user_created"
      ON "identity"."auth_session" ("user_id", "created_at")
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DROP INDEX IF EXISTS "identity"."idx_identity_auth_session_user_created"`,
    );
  }
}
