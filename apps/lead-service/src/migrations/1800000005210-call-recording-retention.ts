import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-52 (TEL-6; T4 `call_recording`; T6 «Yozuv»): qo‘ng‘iroq yozuvini saqlash muddati va nizoli yozuv nusxasi.
 * - `call.retain_until` — oddiy saqlash muddati (yozuv kelgan paytdagi sozlama bilan, keyin o‘zgarmaydi);
 * - `call.dispute_*` — nizo belgisi: `dispute_until` (+1 yil) muddatni uzaytiradi; amaldagi muddat —
 *   `GREATEST(retain_until, dispute_until)`; `dispute_cleared_at` — admin belgini olgan payt (avtomatik qayta belgilanmaydi);
 * - `call.recording_expired_at` — muddat tugab havola o‘chirilgan payt (yozuv endi tinglanmaydi);
 * - `call_recording` — nizoli yozuvning o‘z shifrlangan nusxasi (MinIO kaliti, tur, hajm, sha256, holat);
 * - `call_recording_setting` — `recording_retention_days` (sukut 90, superadmin o‘zgartiradi);
 * - `call_recording_log` — yozuv bo‘yicha tizim jurnali (o‘chirish, nizo, sozlama) — faqat qo‘shiladi.
 * Mavjud yozuvlarga muddat yozuv kelgan vaqtdan +90 kun.
 */
export class CallRecordingRetention1800000005210 implements MigrationInterface {
  name = 'CallRecordingRetention1800000005210';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "lead"."call"
        ADD COLUMN "retain_until" TIMESTAMPTZ,
        ADD COLUMN "dispute_reason" VARCHAR(20),
        ADD COLUMN "dispute_note" VARCHAR(300),
        ADD COLUMN "dispute_by" BIGINT,
        ADD COLUMN "dispute_at" TIMESTAMPTZ,
        ADD COLUMN "dispute_until" TIMESTAMPTZ,
        ADD COLUMN "dispute_cleared_at" TIMESTAMPTZ,
        ADD COLUMN "recording_expired_at" TIMESTAMPTZ,
        ADD CONSTRAINT "chk_lead_call_dispute" CHECK (
          ("dispute_reason" IS NULL) = ("dispute_at" IS NULL)
          AND ("dispute_reason" IS NULL) = ("dispute_until" IS NULL)
        )
    `);
    await q.query(`
      UPDATE "lead"."call" SET "retain_until" = "recording_ready_at" + interval '90 days'
       WHERE "recording_ready_at" IS NOT NULL
    `);
    await q.query(`
      CREATE INDEX "idx_lead_call_recording_keep" ON "lead"."call"
        (GREATEST("retain_until", "dispute_until"))
        WHERE "recording_ready_at" IS NOT NULL AND "recording_expired_at" IS NULL
    `);
    await q.query(`
      CREATE TABLE "lead"."call_recording" (
        -- FK yo‘q: qo‘ng‘iroq o‘chirilmaydi; eski migratsiyalarni qaytarish testlari call jadvalini tashlay olsin
        "call_id" BIGINT PRIMARY KEY,
        "status" VARCHAR(10) NOT NULL DEFAULT 'PENDING',
        "object_key" VARCHAR(200),
        "content_type" VARCHAR(40),
        "size_bytes" BIGINT,
        "sha256" CHAR(64),
        "key_version" SMALLINT,
        "attempts" INT NOT NULL DEFAULT 0,
        "last_error" VARCHAR(300),
        "next_attempt_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "stored_at" TIMESTAMPTZ,
        "deleted_at" TIMESTAMPTZ,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_lead_call_recording_status"
          CHECK ("status" IN ('PENDING', 'STORED', 'FAILED', 'DELETED')),
        CONSTRAINT "chk_lead_call_recording_stored" CHECK (
          "status" <> 'STORED' OR ("object_key" IS NOT NULL AND "sha256" IS NOT NULL
            AND "size_bytes" IS NOT NULL AND "key_version" IS NOT NULL AND "stored_at" IS NOT NULL)
        )
      )
    `);
    await q.query(`
      CREATE INDEX "idx_lead_call_recording_pending" ON "lead"."call_recording" ("next_attempt_at")
        WHERE "status" = 'PENDING'
    `);
    await q.query(`
      CREATE TABLE "lead"."call_recording_setting" (
        "id" SMALLINT PRIMARY KEY DEFAULT 1 CHECK ("id" = 1),
        "retention_days" INT NOT NULL DEFAULT 90 CHECK ("retention_days" BETWEEN 1 AND 3650),
        "updated_by" BIGINT,
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await q.query(
      `INSERT INTO "lead"."call_recording_setting" ("id", "retention_days") VALUES (1, 90)`,
    );
    await q.query(`
      CREATE TABLE "lead"."call_recording_log" (
        "id" BIGSERIAL PRIMARY KEY,
        "call_id" BIGINT,
        "action" VARCHAR(40) NOT NULL,
        "actor_id" BIGINT,
        "meta" JSONB NOT NULL DEFAULT '{}'::jsonb,
        "at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await q.query(
      `CREATE INDEX "idx_lead_call_recording_log_call" ON "lead"."call_recording_log" ("call_id", "id")`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "lead"."call_recording_log"`);
    await q.query(`DROP TABLE "lead"."call_recording_setting"`);
    await q.query(`DROP TABLE "lead"."call_recording"`);
    await q.query(`DROP INDEX "lead"."idx_lead_call_recording_keep"`);
    await q.query(`
      ALTER TABLE "lead"."call"
        DROP CONSTRAINT "chk_lead_call_dispute",
        DROP COLUMN "recording_expired_at",
        DROP COLUMN "dispute_cleared_at",
        DROP COLUMN "dispute_until",
        DROP COLUMN "dispute_at",
        DROP COLUMN "dispute_by",
        DROP COLUMN "dispute_note",
        DROP COLUMN "dispute_reason",
        DROP COLUMN "retain_until"
    `);
  }
}
