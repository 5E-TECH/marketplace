import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-108 (SAYT-4, TZ 6.11; 8-bo‘lim): mijozning reklama roziligi telefon bo‘yicha.
 * - `marketing_consent` — joriy holat (bitta raqam — bitta qator): `GRANTED`/`REVOKED`, matn versiyasi, vaqtlar.
 * - `marketing_consent_event` — tarix (faqat qo‘shiladi): kim/qayerdan, qaysi versiya, qachon (TC4).
 * Mavjud jadvallarga tegilmaydi. `down` — ikkala jadval o‘chadi (roziliklar yo‘qoladi: qaytarishdan oldin zaxira).
 */
export class Be108MarketingConsent1800000010808 implements MigrationInterface {
  name = 'Be108MarketingConsent1800000010808';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "lead"."marketing_consent" (
        "id" BIGSERIAL PRIMARY KEY,
        "phone_e164" VARCHAR(16) NOT NULL,
        "status" VARCHAR(16) NOT NULL,
        "source" VARCHAR(32) NOT NULL,
        "text_version" VARCHAR(64) NOT NULL,
        "granted_at" TIMESTAMPTZ NOT NULL,
        "revoked_at" TIMESTAMPTZ,
        "revoke_source" VARCHAR(32),
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_lead_marketing_consent_status" CHECK ("status" IN ('GRANTED', 'REVOKED')),
        CONSTRAINT "chk_lead_marketing_consent_source" CHECK ("source" IN ('LANDING', 'SITE', 'CABINET')),
        CONSTRAINT "chk_lead_marketing_consent_revoke_source"
          CHECK ("revoke_source" IS NULL OR "revoke_source" IN ('LANDING', 'SITE', 'CABINET', 'UNSUBSCRIBE_LINK', 'SMS_STOP', 'ADMIN')),
        CONSTRAINT "chk_lead_marketing_consent_revoked"
          CHECK (("status" = 'REVOKED') = ("revoked_at" IS NOT NULL AND "revoke_source" IS NOT NULL))
      )
    `);
    await q.query(
      `CREATE UNIQUE INDEX "uq_lead_marketing_consent_phone" ON "lead"."marketing_consent" ("phone_e164")`,
    );
    await q.query(`
      CREATE TABLE "lead"."marketing_consent_event" (
        "id" BIGSERIAL PRIMARY KEY,
        "phone_e164" VARCHAR(16) NOT NULL,
        "status" VARCHAR(16) NOT NULL,
        "source" VARCHAR(32) NOT NULL,
        "text_version" VARCHAR(64),
        "lead_id" BIGINT,
        "actor_id" BIGINT,
        "note" VARCHAR(500),
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_lead_marketing_consent_event_status" CHECK ("status" IN ('GRANTED', 'REVOKED')),
        CONSTRAINT "chk_lead_marketing_consent_event_source" CHECK ("source" IN ('LANDING', 'SITE', 'CABINET', 'UNSUBSCRIBE_LINK', 'SMS_STOP', 'ADMIN'))
      )
    `);
    await q.query(
      `CREATE INDEX "idx_lead_marketing_consent_event_phone" ON "lead"."marketing_consent_event" ("phone_e164", "created_at")`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "lead"."marketing_consent_event"`);
    await q.query(`DROP TABLE IF EXISTS "lead"."marketing_consent"`);
  }
}
