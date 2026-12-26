import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-85 (SOT-11): sotuvchilar akademiyasi — kurs, dars (video, BE-08 fayl mexanizmi), test savoli (to‘g‘ri javob faqat
 * serverda), dars ko‘rildi belgisi, test urinishi va belgi. Chegara va kunlik urinishlar — `platform_settings` da
 * (C6.2 mexanizmi): test ≥ 80%, kuniga 5 urinish [taklif].
 *
 * Kurs, dars va savol o‘chirilsa yumshoq (`deleted_at`): ko‘rilganlar, urinishlar va berilgan belgilar saqlanadi.
 */
export class Academy1800000010850 implements MigrationInterface {
  name = 'Academy1800000010850';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "identity"."platform_settings"
      ADD COLUMN IF NOT EXISTS "academy_pass_percent" NUMERIC(5,2) NOT NULL DEFAULT 80,
      ADD COLUMN IF NOT EXISTS "academy_daily_attempts" SMALLINT NOT NULL DEFAULT 5`);
    await q.query(`ALTER TABLE "identity"."platform_settings"
      ADD CONSTRAINT "chk_identity_platform_settings_academy_pass"
        CHECK ("academy_pass_percent" BETWEEN 1 AND 100),
      ADD CONSTRAINT "chk_identity_platform_settings_academy_attempts"
        CHECK ("academy_daily_attempts" BETWEEN 0 AND 100)`);

    await q.query(`CREATE TABLE "identity"."academy_course" (
      "id" BIGSERIAL PRIMARY KEY,
      "title" VARCHAR(200) NOT NULL,
      "description" TEXT NOT NULL DEFAULT '',
      "status" VARCHAR(16) NOT NULL DEFAULT 'DRAFT'
        CONSTRAINT "chk_academy_course_status" CHECK ("status" IN ('DRAFT', 'PUBLISHED')),
      "position" INTEGER NOT NULL DEFAULT 0,
      "published_at" TIMESTAMPTZ,
      "created_by" BIGINT,
      "updated_by" BIGINT,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "deleted_at" TIMESTAMPTZ
    )`);

    await q.query(`CREATE TABLE "identity"."academy_lesson" (
      "id" BIGSERIAL PRIMARY KEY,
      "course_id" BIGINT NOT NULL REFERENCES "identity"."academy_course"("id"),
      "title" VARCHAR(200) NOT NULL,
      "description" TEXT NOT NULL DEFAULT '',
      "video_key" VARCHAR(300) NOT NULL,
      "video_url" VARCHAR(1000) NOT NULL,
      "mime_type" VARCHAR(100) NOT NULL,
      "size" BIGINT NOT NULL,
      "duration_sec" INTEGER,
      "position" INTEGER NOT NULL DEFAULT 0,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "deleted_at" TIMESTAMPTZ
    )`);
    // takroriy tasdiq (javob yetib kelmagan) o‘sha darsni qaytaradi — bitta video bitta darsga
    await q.query(`CREATE UNIQUE INDEX "uq_academy_lesson_video_key"
      ON "identity"."academy_lesson" ("video_key")`);
    await q.query(`CREATE INDEX "idx_academy_lesson_course"
      ON "identity"."academy_lesson" ("course_id", "position") WHERE "deleted_at" IS NULL`);

    await q.query(`CREATE TABLE "identity"."academy_question" (
      "id" BIGSERIAL PRIMARY KEY,
      "course_id" BIGINT NOT NULL REFERENCES "identity"."academy_course"("id"),
      "text" VARCHAR(1000) NOT NULL,
      "options" JSONB NOT NULL,
      "correct_index" SMALLINT NOT NULL,
      "position" INTEGER NOT NULL DEFAULT 0,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "deleted_at" TIMESTAMPTZ,
      CONSTRAINT "chk_academy_question_options" CHECK (
        jsonb_typeof("options") = 'array' AND jsonb_array_length("options") BETWEEN 2 AND 6
      ),
      CONSTRAINT "chk_academy_question_correct" CHECK (
        "correct_index" >= 0 AND "correct_index" < jsonb_array_length("options")
      )
    )`);
    await q.query(`CREATE INDEX "idx_academy_question_course"
      ON "identity"."academy_question" ("course_id", "position") WHERE "deleted_at" IS NULL`);

    await q.query(`CREATE TABLE "identity"."academy_lesson_view" (
      "user_id" BIGINT NOT NULL,
      "lesson_id" BIGINT NOT NULL REFERENCES "identity"."academy_lesson"("id"),
      "viewed_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY ("user_id", "lesson_id")
    )`);

    await q.query(`CREATE TABLE "identity"."academy_attempt" (
      "id" BIGSERIAL PRIMARY KEY,
      "user_id" BIGINT NOT NULL,
      "course_id" BIGINT NOT NULL REFERENCES "identity"."academy_course"("id"),
      "answers" JSONB NOT NULL,
      "correct" SMALLINT NOT NULL,
      "total" SMALLINT NOT NULL,
      "score_percent" NUMERIC(5,2) NOT NULL,
      "pass_percent" NUMERIC(5,2) NOT NULL,
      "passed" BOOLEAN NOT NULL,
      "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE INDEX "idx_academy_attempt_user_course"
      ON "identity"."academy_attempt" ("user_id", "course_id", "created_at")`);

    await q.query(`CREATE TABLE "identity"."academy_badge" (
      "user_id" BIGINT NOT NULL,
      "course_id" BIGINT NOT NULL REFERENCES "identity"."academy_course"("id"),
      "attempt_id" BIGINT NOT NULL REFERENCES "identity"."academy_attempt"("id"),
      "score_percent" NUMERIC(5,2) NOT NULL,
      "awarded_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY ("user_id", "course_id")
    )`);
  }

  async down(q: QueryRunner): Promise<void> {
    for (const table of [
      'academy_badge',
      'academy_attempt',
      'academy_lesson_view',
      'academy_question',
      'academy_lesson',
      'academy_course',
    ])
      await q.query(`DROP TABLE IF EXISTS "identity"."${table}"`);
    await q.query(`ALTER TABLE "identity"."platform_settings"
      DROP CONSTRAINT IF EXISTS "chk_identity_platform_settings_academy_pass",
      DROP CONSTRAINT IF EXISTS "chk_identity_platform_settings_academy_attempts",
      DROP COLUMN IF EXISTS "academy_pass_percent",
      DROP COLUMN IF EXISTS "academy_daily_attempts"`);
  }
}
