import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 / FE-28 («Postback va API»):
 * - postback_delivery: `lead_id` bo‘sh bo‘lishi mumkin — faqat «test» hodisasi (sinov postback lidsiz, §1); `last_error`
 *   — xato matni (§4);
 * - postback_delivery va capi_delivery: `attempt_log` — urinishlar (vaqt, javob kodi, xato), `request` — oxirgi
 *   yuborilgan so‘rov (sirsiz, tokensiz), `response_body` — oxirgi javobning boshi, 1 KB gacha (§2); sahifa bo‘yicha
 *   jurnal indeksi;
 * - stream: sir va token saqlangan vaqt (§7);
 * - affiliate_api_key: nom, oxirgi 4 belgi, bugungi 429 sanog‘i (§6).
 */
export class PostbackTestDetail1800000010310 implements MigrationInterface {
  name = 'PostbackTestDetail1800000010310';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "lead"."postback_delivery"
        ALTER COLUMN "lead_id" DROP NOT NULL,
        ADD COLUMN IF NOT EXISTS "last_error" VARCHAR(500)
    `);
    await q.query(`
      ALTER TABLE "lead"."postback_delivery"
        ADD CONSTRAINT "chk_lead_postback_delivery_lead"
        CHECK ("lead_id" IS NOT NULL OR "event" = 'test')
    `);
    for (const table of ['postback_delivery', 'capi_delivery']) {
      await q.query(`
        ALTER TABLE "lead"."${table}"
          ADD COLUMN IF NOT EXISTS "attempt_log" JSONB NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS "request" JSONB,
          ADD COLUMN IF NOT EXISTS "response_body" TEXT
      `);
      await q.query(`
        CREATE INDEX IF NOT EXISTS "idx_lead_${table}_stream"
        ON "lead"."${table}" ("stream_id", "id")
      `);
    }
    await q.query(`
      ALTER TABLE "lead"."stream"
        ADD COLUMN IF NOT EXISTS "postback_secret_set_at" TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS "capi_token_set_at" TIMESTAMPTZ
    `);
    await q.query(`
      ALTER TABLE "lead"."affiliate_api_key"
        ADD COLUMN IF NOT EXISTS "name" VARCHAR(60),
        ADD COLUMN IF NOT EXISTS "key_last4" VARCHAR(4),
        ADD COLUMN IF NOT EXISTS "throttled_day" DATE,
        ADD COLUMN IF NOT EXISTS "throttled_count" INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "last_throttled_at" TIMESTAMPTZ
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "lead"."affiliate_api_key"
        DROP COLUMN IF EXISTS "last_throttled_at",
        DROP COLUMN IF EXISTS "throttled_count",
        DROP COLUMN IF EXISTS "throttled_day",
        DROP COLUMN IF EXISTS "key_last4",
        DROP COLUMN IF EXISTS "name"
    `);
    await q.query(`
      ALTER TABLE "lead"."stream"
        DROP COLUMN IF EXISTS "capi_token_set_at",
        DROP COLUMN IF EXISTS "postback_secret_set_at"
    `);
    for (const table of ['capi_delivery', 'postback_delivery']) {
      await q.query(`DROP INDEX IF EXISTS "lead"."idx_lead_${table}_stream"`);
      await q.query(`
        ALTER TABLE "lead"."${table}"
          DROP COLUMN IF EXISTS "response_body",
          DROP COLUMN IF EXISTS "request",
          DROP COLUMN IF EXISTS "attempt_log"
      `);
    }
    // Sinov qatorlari lidsiz — NOT NULL qaytishidan oldin o‘chiriladi
    await q.query(
      `DELETE FROM "lead"."postback_delivery" WHERE "lead_id" IS NULL`,
    );
    await q.query(`
      ALTER TABLE "lead"."postback_delivery"
        DROP CONSTRAINT IF EXISTS "chk_lead_postback_delivery_lead",
        DROP COLUMN IF EXISTS "last_error",
        ALTER COLUMN "lead_id" SET NOT NULL
    `);
  }
}
