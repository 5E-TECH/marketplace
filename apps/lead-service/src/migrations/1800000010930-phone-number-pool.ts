import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-93 (TZ TEL-15; T4 `telephony.phone_number`): chiquvchi raqamlar to‘plami — BE-15 kabi `lead` sxemasida.
 * - `phone_number` — raqam, provayder, holat, spam belgisi, oxirgi tekshiruvdagi javob foizi, almashtirish holati.
 *   O‘chirish — yumshoq (`deleted_at`): hisobot qo‘ng‘iroqdagi raqam matni (`call.platform_number`) bilan ishlaydi.
 * - `phone_number_setting` — bitta qator: chegara, davr, eng kam qo‘ng‘iroq. Qiymatlar [taklif] (EQ-26).
 * - `phone_number_check_run` — kunlik tekshiruv kuni (Toshkent) bir marta.
 * - `phone_number_log` — tizim amallari jurnali (amal bilan bitta tranzaksiyada); umumiy audit — identity.
 */
export class PhoneNumberPool1800000010930 implements MigrationInterface {
  name = 'PhoneNumberPool1800000010930';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "lead"."phone_number" (
        "id" BIGSERIAL NOT NULL,
        "number" VARCHAR(20) NOT NULL,
        "provider" VARCHAR(50),
        "status" VARCHAR(10) NOT NULL DEFAULT 'ACTIVE',
        "spam_at" TIMESTAMPTZ,
        "spam_source" VARCHAR(10),
        "spam_reason" VARCHAR(300),
        "stats_from" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "last_used_at" TIMESTAMPTZ,
        "checked_at" TIMESTAMPTZ,
        "checked_reached" INT,
        "checked_answered" INT,
        "replaced_by_id" BIGINT,
        "replace_requested_at" TIMESTAMPTZ,
        "replace_attempted_on" DATE,
        "replace_error" VARCHAR(300),
        "created_by" BIGINT,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "deleted_at" TIMESTAMPTZ,
        CONSTRAINT "pk_lead_phone_number" PRIMARY KEY ("id"),
        CONSTRAINT "fk_lead_phone_number_replaced_by"
          FOREIGN KEY ("replaced_by_id") REFERENCES "lead"."phone_number" ("id"),
        CONSTRAINT "chk_lead_phone_number_number" CHECK ("number" ~ '^\\+998[0-9]{9}$'),
        CONSTRAINT "chk_lead_phone_number_status" CHECK ("status" IN ('ACTIVE', 'INACTIVE', 'REPLACED')),
        CONSTRAINT "chk_lead_phone_number_spam" CHECK (
          ("spam_at" IS NULL AND "spam_source" IS NULL AND "spam_reason" IS NULL)
          OR ("spam_at" IS NOT NULL AND "spam_source" IN ('AUTO', 'ADMIN'))),
        CONSTRAINT "chk_lead_phone_number_replaced"
          CHECK (("status" = 'REPLACED') = ("replaced_by_id" IS NOT NULL)),
        CONSTRAINT "chk_lead_phone_number_checked" CHECK (
          ("checked_at" IS NULL) = ("checked_reached" IS NULL)
          AND ("checked_at" IS NULL) = ("checked_answered" IS NULL)
          AND "checked_answered" BETWEEN 0 AND "checked_reached")
      )
    `);
    // to‘plamda bir raqam bir marta; o‘chirilgan yoki almashtirilgani qayta qo‘shilishi mumkin
    await q.query(`
      CREATE UNIQUE INDEX "uq_lead_phone_number_live" ON "lead"."phone_number" ("number")
      WHERE "deleted_at" IS NULL AND "status" <> 'REPLACED'
    `);
    await q.query(`
      CREATE TABLE "lead"."phone_number_setting" (
        "id" SMALLINT NOT NULL DEFAULT 1,
        "min_answer_percent" INT NOT NULL DEFAULT 30,
        "window_days" INT NOT NULL DEFAULT 7,
        "min_calls" INT NOT NULL DEFAULT 50,
        "updated_by" BIGINT,
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_lead_phone_number_setting" PRIMARY KEY ("id"),
        CONSTRAINT "chk_lead_phone_number_setting_single" CHECK ("id" = 1),
        CONSTRAINT "chk_lead_phone_number_setting_values" CHECK (
          "min_answer_percent" BETWEEN 0 AND 90
          AND "window_days" BETWEEN 1 AND 90
          AND "min_calls" BETWEEN 1 AND 10000)
      )
    `);
    await q.query(
      `INSERT INTO "lead"."phone_number_setting" ("id") VALUES (1)`,
    );
    await q.query(`
      CREATE TABLE "lead"."phone_number_check_run" (
        "run_on" DATE NOT NULL,
        "result" JSONB NOT NULL,
        "finished_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_lead_phone_number_check_run" PRIMARY KEY ("run_on")
      )
    `);
    await q.query(`
      CREATE TABLE "lead"."phone_number_log" (
        "id" BIGSERIAL NOT NULL,
        "phone_number_id" BIGINT NOT NULL,
        "action" VARCHAR(40) NOT NULL,
        "meta" JSONB NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_lead_phone_number_log" PRIMARY KEY ("id"),
        CONSTRAINT "fk_lead_phone_number_log_number"
          FOREIGN KEY ("phone_number_id") REFERENCES "lead"."phone_number" ("id")
      )
    `);
    await q.query(`
      CREATE INDEX "idx_lead_phone_number_log_number"
      ON "lead"."phone_number_log" ("phone_number_id", "id")
    `);
    // raqam bo‘yicha javob foizi (ro‘yxat va kunlik tekshiruv)
    await q.query(`
      CREATE INDEX "idx_lead_call_platform_number"
      ON "lead"."call" ("platform_number", "requested_at")
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DROP INDEX IF EXISTS "lead"."idx_lead_call_platform_number"`,
    );
    await q.query(`DROP TABLE "lead"."phone_number_log"`);
    await q.query(`DROP TABLE "lead"."phone_number_check_run"`);
    await q.query(`DROP TABLE "lead"."phone_number_setting"`);
    await q.query(`DROP TABLE "lead"."phone_number"`);
  }
}
