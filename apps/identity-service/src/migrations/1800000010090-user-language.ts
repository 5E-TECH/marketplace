import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-90 (OPR-10): foydalanuvchi profilidagi til (uz | ru), sukut — uz. Operator lid kartasida shu tildagi offer
 * skriptini oladi; o‘zi (`PATCH /auth/profile`) yoki admin (`PATCH /admin/users/:id/language`) almashtiradi.
 */
export class UserLanguage1800000010090 implements MigrationInterface {
  name = 'UserLanguage1800000010090';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "identity"."users"
      ADD COLUMN "language" VARCHAR(2) NOT NULL DEFAULT 'uz',
      ADD CONSTRAINT "chk_identity_users_language" CHECK ("language" IN ('uz', 'ru'))`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "identity"."users"
      DROP CONSTRAINT IF EXISTS "chk_identity_users_language",
      DROP COLUMN IF EXISTS "language"`);
  }
}
