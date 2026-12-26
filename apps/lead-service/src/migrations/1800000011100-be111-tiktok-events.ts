import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-111 (TikTok Events API; TZ T3, T7):
 * - stream: `tiktok_token_enc` — shifrlangan access token (`capi_token_enc` kabi), `tiktok_token_set_at` — saqlangan vaqt;
 *   piksel ID (`tiktok_pixel_id`) BE-10 dan beri bor;
 * - click: `ttclid` (reklama havolasidagi parametr) va `ttp` (`_ttp` cookie);
 * - `tiktok_delivery` — navbat va jurnal, ustunlari `capi_delivery` ning hozirgi holati bilan bir xil.
 */
export class Be111TiktokEvents1800000011100 implements MigrationInterface {
  name = 'Be111TiktokEvents1800000011100';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "lead"."stream"
        ADD COLUMN "tiktok_token_enc" TEXT,
        ADD COLUMN "tiktok_token_set_at" TIMESTAMPTZ
    `);
    await q.query(`
      ALTER TABLE "lead"."click"
        ADD COLUMN "ttclid" VARCHAR(1024),
        ADD COLUMN "ttp" VARCHAR(255)
    `);
    await q.query(`
      CREATE TABLE "lead"."tiktok_delivery" (
        "id" BIGSERIAL NOT NULL,
        "lead_id" BIGINT NOT NULL,
        "stream_id" BIGINT NOT NULL,
        "event" VARCHAR(32) NOT NULL,
        "event_time" TIMESTAMPTZ,
        "value" BIGINT,
        "attempts" INTEGER NOT NULL DEFAULT 0,
        "next_attempt_at" TIMESTAMPTZ,
        "response_code" INTEGER,
        "last_error" VARCHAR(500),
        "delivered_at" TIMESTAMPTZ,
        "attempt_log" JSONB NOT NULL DEFAULT '[]'::jsonb,
        "request" JSONB,
        "response_body" TEXT,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "is_deleted" BOOLEAN NOT NULL DEFAULT FALSE,
        CONSTRAINT "pk_lead_tiktok_delivery" PRIMARY KEY ("id"),
        CONSTRAINT "fk_lead_tiktok_delivery_lead"
          FOREIGN KEY ("lead_id") REFERENCES "lead"."lead" ("id"),
        CONSTRAINT "fk_lead_tiktok_delivery_stream"
          FOREIGN KEY ("stream_id") REFERENCES "lead"."stream" ("id"),
        CONSTRAINT "uq_lead_tiktok_delivery_lead_event" UNIQUE ("lead_id", "event")
      )
    `);
    await q.query(`
      CREATE INDEX "idx_lead_tiktok_delivery_pending"
      ON "lead"."tiktok_delivery" ("next_attempt_at")
      WHERE "delivered_at" IS NULL
    `);
    await q.query(`
      CREATE INDEX "idx_lead_tiktok_delivery_stream"
      ON "lead"."tiktok_delivery" ("stream_id", "id")
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "lead"."tiktok_delivery"`);
    await q.query(`
      ALTER TABLE "lead"."click"
        DROP COLUMN IF EXISTS "ttp",
        DROP COLUMN IF EXISTS "ttclid"
    `);
    await q.query(`
      ALTER TABLE "lead"."stream"
        DROP COLUMN IF EXISTS "tiktok_token_set_at",
        DROP COLUMN IF EXISTS "tiktok_token_enc"
    `);
  }
}
