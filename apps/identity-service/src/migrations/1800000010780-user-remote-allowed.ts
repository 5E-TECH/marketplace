import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-78 (DZ-11): xodim telefon yoki planshetdan (masofadan) ishlashi mumkinmi — `remote_allowed`, sukut — o‘chiq
 * (qabul 4). Admin yoqadi yoki o‘chiradi (`PUT /admin/operators/{id}/remote-access`); o‘chirilsa `auth_version` oshadi
 * va ochiq sessiyalar tugaydi. Mavjud xodimlar ham o‘chiq bilan boshlaydi.
 */
export class UserRemoteAllowed1800000010780 implements MigrationInterface {
  name = 'UserRemoteAllowed1800000010780';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "identity"."users"
      ADD COLUMN IF NOT EXISTS "remote_allowed" BOOLEAN NOT NULL DEFAULT false`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "identity"."users" DROP COLUMN IF EXISTS "remote_allowed"`,
    );
  }
}
