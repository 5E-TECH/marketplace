import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-89 (TZ TEL-12): qo‘ng‘iroq sifatini baholash varaqasi va haftalik kvota.
 * - `call_review_template` — varaqa shabloni versiyalari (mezon, og‘irlik, eng yuqori ball). Faqat qo‘shiladi: admin
 *   o‘zgartirsa yangi versiya, hozirgisi — eng katta `version`. Eski baholar o‘z versiyasiga bog‘langan qoladi.
 * - `call_review` — baho: qo‘ng‘iroq (bitta qo‘ng‘iroq — bitta baho), operator, nazoratchi, shablon versiyasi, mezon
 *   ballari, umumiy ball (0–100), izoh, Toshkent haftasi dushanbasi (kvota shu bo‘yicha).
 * - `call_review_quota_run` — haftalik kvota tekshiruvi belgisi (hafta bir marta; ogohlantirish shu bilan bir marta).
 * Mavjud ma’lumotga tegmaydi; boshqa jadvallarga faqat `call` (FK) orqali bog‘liq.
 */
export class CallReview1800000010890 implements MigrationInterface {
  name = 'CallReview1800000010890';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "lead"."call_review_template" (
        "id" BIGSERIAL PRIMARY KEY,
        "version" INT NOT NULL,
        "criteria" JSONB NOT NULL,
        "total_weight" INT NOT NULL,
        "created_by" BIGINT,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "uq_lead_call_review_template_version" UNIQUE ("version"),
        CONSTRAINT "chk_lead_call_review_template_version" CHECK ("version" >= 1),
        CONSTRAINT "chk_lead_call_review_template_criteria" CHECK (
          jsonb_typeof("criteria") = 'array' AND jsonb_array_length("criteria") BETWEEN 1 AND 20
        ),
        CONSTRAINT "chk_lead_call_review_template_weight" CHECK ("total_weight" >= 1)
      )
    `);
    await q.query(`
      CREATE TABLE "lead"."call_review" (
        "id" BIGSERIAL PRIMARY KEY,
        "call_id" BIGINT NOT NULL REFERENCES "lead"."call" ("id"),
        "lead_id" BIGINT NOT NULL,
        "operator_id" BIGINT NOT NULL,
        "reviewer_id" BIGINT NOT NULL,
        "template_id" BIGINT NOT NULL REFERENCES "lead"."call_review_template" ("id"),
        "scores" JSONB NOT NULL,
        "total" NUMERIC(5, 2) NOT NULL,
        "comment" VARCHAR(1000),
        "week_start" DATE NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "uq_lead_call_review_call" UNIQUE ("call_id"),
        CONSTRAINT "chk_lead_call_review_total" CHECK ("total" >= 0 AND "total" <= 100),
        CONSTRAINT "chk_lead_call_review_week" CHECK (extract(isodow FROM "week_start") = 1),
        CONSTRAINT "chk_lead_call_review_reviewer" CHECK ("reviewer_id" <> "operator_id")
      )
    `);
    await q.query(
      `CREATE INDEX "idx_lead_call_review_operator_week" ON "lead"."call_review" ("operator_id", "week_start")`,
    );
    await q.query(
      `CREATE INDEX "idx_lead_call_review_operator_created" ON "lead"."call_review" ("operator_id", "created_at")`,
    );
    await q.query(
      `CREATE INDEX "idx_lead_call_review_week" ON "lead"."call_review" ("week_start", "id")`,
    );
    await q.query(`
      CREATE TABLE "lead"."call_review_quota_run" (
        "week_start" DATE PRIMARY KEY,
        "required" INT NOT NULL,
        "operators" INT NOT NULL,
        "shortfall" JSONB NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_lead_call_review_quota_run_week" CHECK (extract(isodow FROM "week_start") = 1)
      )
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "lead"."call_review_quota_run"`);
    await q.query(`DROP TABLE "lead"."call_review"`);
    await q.query(`DROP TABLE "lead"."call_review_template"`);
  }
}
