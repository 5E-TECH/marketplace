import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-140: SMS kod vaqtincha o‘chiq rejim — sotuvchi va optovik admin ochgan hisobga parol bilan kiradi.
 * - `must_change_password` — vaqtinchalik parol hali almashtirilmagan;
 * - `sms_off_password_at` — parol shu rejimda berilgan: SMS qayta yoqilsa ishlamaydi;
 * - `account_opened_at` — hisobni superadmin ochgan (bir marta; oferta tasdig‘i shart).
 * Mavjud qatorlar o‘zgarmaydi: sukut false / NULL, jadval qayta yozilmaydi.
 */
export class PasswordLogin1800000140000 implements MigrationInterface {
  name = 'PasswordLogin1800000140000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "identity"."users"
      ADD COLUMN IF NOT EXISTS "must_change_password" BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "sms_off_password_at" TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS "account_opened_at" TIMESTAMPTZ`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "identity"."users"
      DROP COLUMN IF EXISTS "account_opened_at",
      DROP COLUMN IF EXISTS "sms_off_password_at",
      DROP COLUMN IF EXISTS "must_change_password"`);
  }
}
