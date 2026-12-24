import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-109 (SAYT-4): takroriy xarid kampaniyasi.
 * - `repeat_campaign` — segment, matn, holat; segment sonlari boshlangan paytda yoziladi.
 * - `repeat_campaign_recipient` — har mijoz bitta kampaniyada bir marta (unikal). Telefon SAQLANMAYDI: rozilik yozuviga
 *   (`marketing_consent`) havola. `queued_at` — oylik chegaradagi joy band qilingan vaqt.
 * - `repeat_campaign_order` — shaxsiy havoladan kelgan sayt lidi (manba «takroriy»).
 * Mavjud jadvallarga tegilmaydi. `down` — kampaniyalar tarixi o‘chadi.
 */
export class Be109RepeatCampaign1800000109000 implements MigrationInterface {
  name = 'Be109RepeatCampaign1800000109000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "lead"."repeat_campaign" (
        "id" BIGSERIAL PRIMARY KEY,
        "name" VARCHAR(120) NOT NULL,
        "channel" VARCHAR(8) NOT NULL DEFAULT 'SMS',
        "status" VARCHAR(10) NOT NULL DEFAULT 'DRAFT',
        "category_id" BIGINT,
        "purchased_from" DATE,
        "purchased_to" DATE,
        "text" VARCHAR(300) NOT NULL,
        "link_ttl_days" INT NOT NULL,
        "customers_count" INT NOT NULL DEFAULT 0,
        "no_consent_count" INT NOT NULL DEFAULT 0,
        "created_by" BIGINT,
        "started_by" BIGINT,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "started_at" TIMESTAMPTZ,
        "finished_at" TIMESTAMPTZ,
        CONSTRAINT "chk_lead_repeat_campaign_channel" CHECK ("channel" = 'SMS'),
        CONSTRAINT "chk_lead_repeat_campaign_status" CHECK ("status" IN ('DRAFT', 'SENDING', 'DONE', 'CANCELLED')),
        CONSTRAINT "chk_lead_repeat_campaign_link_ttl" CHECK ("link_ttl_days" BETWEEN 1 AND 60)
      )
    `);
    await q.query(`
      CREATE TABLE "lead"."repeat_campaign_recipient" (
        "id" BIGSERIAL PRIMARY KEY,
        "campaign_id" BIGINT NOT NULL REFERENCES "lead"."repeat_campaign" ("id"),
        "consent_id" BIGINT NOT NULL REFERENCES "lead"."marketing_consent" ("id"),
        "status" VARCHAR(8) NOT NULL DEFAULT 'PENDING',
        "skip_reason" VARCHAR(16),
        "queued_at" TIMESTAMPTZ,
        "sent_at" TIMESTAMPTZ,
        "link_expires_at" TIMESTAMPTZ,
        "opened_at" TIMESTAMPTZ,
        CONSTRAINT "chk_lead_repeat_campaign_recipient_status"
          CHECK ("status" IN ('PENDING', 'QUEUED', 'SENT', 'SKIPPED', 'FAILED')),
        CONSTRAINT "chk_lead_repeat_campaign_recipient_skip"
          CHECK (("status" = 'SKIPPED') = ("skip_reason" IS NOT NULL)
            AND ("skip_reason" IS NULL OR "skip_reason" IN ('NO_CONSENT', 'MONTHLY_LIMIT', 'NOT_SENT', 'CANCELLED'))),
        CONSTRAINT "chk_lead_repeat_campaign_recipient_queued"
          CHECK ("status" NOT IN ('QUEUED', 'SENT', 'FAILED') OR ("queued_at" IS NOT NULL AND "link_expires_at" IS NOT NULL))
      )
    `);
    await q.query(
      `CREATE UNIQUE INDEX "uq_lead_repeat_campaign_recipient" ON "lead"."repeat_campaign_recipient" ("campaign_id", "consent_id")`,
    );
    await q.query(
      `CREATE INDEX "idx_lead_repeat_campaign_recipient_consent" ON "lead"."repeat_campaign_recipient" ("consent_id", "status")`,
    );
    await q.query(
      `CREATE INDEX "idx_lead_repeat_campaign_recipient_open" ON "lead"."repeat_campaign_recipient" ("status", "id")
         WHERE "status" IN ('PENDING', 'QUEUED')`,
    );
    await q.query(`
      CREATE TABLE "lead"."repeat_campaign_order" (
        "lead_id" BIGINT PRIMARY KEY REFERENCES "lead"."lead" ("id"),
        "recipient_id" BIGINT NOT NULL REFERENCES "lead"."repeat_campaign_recipient" ("id"),
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await q.query(
      `CREATE INDEX "idx_lead_repeat_campaign_order_recipient" ON "lead"."repeat_campaign_order" ("recipient_id")`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "lead"."repeat_campaign_order"`);
    await q.query(`DROP TABLE "lead"."repeat_campaign_recipient"`);
    await q.query(`DROP TABLE "lead"."repeat_campaign"`);
  }
}
