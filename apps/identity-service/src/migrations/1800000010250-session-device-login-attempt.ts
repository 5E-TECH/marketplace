import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 (FE-15 §7): xodim kartasidagi «Faol sessiyalar» va «Kirishlar tarixi».
 *
 * `auth_session` — har refresh yangi qator (rotatsiya), shuning uchun bir qurilmaning qatorlari `family_id` bilan
 * bog‘lanadi (birinchi qator ID si; eski qatorlarda NULL — o‘zi oila). `started_at` — kirgan payt, `user_agent` va
 * `ip` — qurilma, `ended_at` — admin shu sessiyani tugatgan payt: tokendagi `sid` shu oilaga tegishli bo‘lsa access
 * token keyingi so‘rovda 401 oladi (`identity.user.authorize-token`). Qisman indeks faqat tugatilgan oilalarni
 * saqlaydi — har so‘rovdagi tekshiruv kichik indeksdan o‘qiladi.
 *
 * `login_attempt` — kirish urinishlari jurnali (natija, usul, qurilma, IP). Faqat mavjud foydalanuvchi uchun yoziladi
 * (noma’lum raqam — yo‘q). 90 kundan eskisi har kuni o‘chiriladi [taklif]; jadval audit emas (`activity_log` dan farqli
 * — o‘zgarmas emas).
 */
export class SessionDeviceLoginAttempt1800000010250 implements MigrationInterface {
  name = 'SessionDeviceLoginAttempt1800000010250';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "identity"."auth_session"
      ADD COLUMN "family_id" UUID,
      ADD COLUMN "started_at" TIMESTAMPTZ,
      ADD COLUMN "user_agent" VARCHAR(512),
      ADD COLUMN "ip" VARCHAR(64),
      ADD COLUMN "ended_at" TIMESTAMPTZ`);
    await q.query(`
      CREATE INDEX IF NOT EXISTS "idx_identity_auth_session_family_ended"
      ON "identity"."auth_session" ("family_id") WHERE "ended_at" IS NOT NULL
    `);
    await q.query(`
      CREATE TABLE IF NOT EXISTS "identity"."login_attempt" (
        "id" BIGSERIAL PRIMARY KEY,
        "user_id" BIGINT NOT NULL REFERENCES "identity"."users"("id") ON DELETE CASCADE,
        "at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "outcome" VARCHAR(16) NOT NULL,
        "method" VARCHAR(16) NOT NULL,
        "ip" VARCHAR(64),
        "user_agent" VARCHAR(512),
        CONSTRAINT "chk_identity_login_attempt_outcome"
          CHECK ("outcome" IN ('SUCCESS', 'WRONG_PASSWORD', 'WRONG_CODE', 'BLOCKED')),
        CONSTRAINT "chk_identity_login_attempt_method"
          CHECK ("method" IN ('PASSWORD', 'PASSWORD_CODE', 'RECOVERY_CODE', 'SMS'))
      )
    `);
    await q.query(`
      CREATE INDEX IF NOT EXISTS "idx_identity_login_attempt_user_at"
      ON "identity"."login_attempt" ("user_id", "at" DESC, "id" DESC)
    `);
    await q.query(`
      CREATE INDEX IF NOT EXISTS "idx_identity_login_attempt_at"
      ON "identity"."login_attempt" ("at")
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "identity"."login_attempt"`);
    await q.query(
      `DROP INDEX IF EXISTS "identity"."idx_identity_auth_session_family_ended"`,
    );
    await q.query(`ALTER TABLE "identity"."auth_session"
      DROP COLUMN IF EXISTS "ended_at",
      DROP COLUMN IF EXISTS "ip",
      DROP COLUMN IF EXISTS "user_agent",
      DROP COLUMN IF EXISTS "started_at",
      DROP COLUMN IF EXISTS "family_id"`);
  }
}
