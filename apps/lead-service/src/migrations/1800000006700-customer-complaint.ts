import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-67 (TZ 7-bo‘lim «Aldovli reklama»; №109, №178): mijoz shikoyatlari. Har shikoyat lidga (va u orqali sotuvchiga)
 * bog‘langan — `affiliate_id` majburiy; sotuvchi sahifasi (`stream_id`) API lidida bo‘sh bo‘lishi mumkin. Holatlar:
 * NEW → IN_REVIEW → CLOSED; yopilganda kim, qachon va izoh majburiy (CHECK — izohsiz yopilgan qator bo‘lmaydi).
 * Choralar (`measures`) firibgarlik tarixida: `fraud_incident_id` — MISLEADING_AD hodisasi, yozuvlari `fraud_action`
 * da. Eski `support_ticket` (identity) ishlatilmaydi.
 */
export class CustomerComplaint1800000006700 implements MigrationInterface {
  name = 'CustomerComplaint1800000006700';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "lead"."complaint" (
        "id" BIGSERIAL PRIMARY KEY,
        "source" VARCHAR(16) NOT NULL,
        "status" VARCHAR(12) NOT NULL DEFAULT 'NEW',
        "lead_id" BIGINT NOT NULL REFERENCES "lead"."lead" ("id"),
        "order_id" BIGINT,
        "affiliate_id" BIGINT NOT NULL,
        "stream_id" BIGINT REFERENCES "lead"."stream" ("id"),
        "product_id" BIGINT NOT NULL,
        "creative_id" BIGINT,
        "text" TEXT NOT NULL,
        "created_by" BIGINT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "reviewed_by" BIGINT,
        "reviewed_at" TIMESTAMPTZ,
        "closed_by" BIGINT,
        "closed_at" TIMESTAMPTZ,
        "close_comment" TEXT,
        "measures" VARCHAR(24)[] NOT NULL DEFAULT '{}',
        "fraud_incident_id" BIGINT REFERENCES "lead"."fraud_incident" ("id"),
        CONSTRAINT "chk_lead_complaint_source" CHECK ("source" IN ('OPERATOR_CALL','SUPERVISOR','SITE_FORM')),
        CONSTRAINT "chk_lead_complaint_status" CHECK ("status" IN ('NEW','IN_REVIEW','CLOSED')),
        CONSTRAINT "chk_lead_complaint_text" CHECK (btrim("text") <> ''),
        CONSTRAINT "chk_lead_complaint_closed" CHECK (
          ("status" = 'CLOSED' AND "closed_at" IS NOT NULL AND "closed_by" IS NOT NULL
             AND btrim(COALESCE("close_comment", '')) <> '')
          OR ("status" <> 'CLOSED' AND "closed_at" IS NULL AND "closed_by" IS NULL AND "close_comment" IS NULL
             AND cardinality("measures") = 0)
        )
      )
    `);
    // Admin ro‘yxati: holat + sana; sotuvchi bo‘yicha (filtr va firibgarlik signali — 30 kunlik son)
    await q.query(
      `CREATE INDEX "idx_lead_complaint_status_created" ON "lead"."complaint" ("status", "created_at")`,
    );
    await q.query(
      `CREATE INDEX "idx_lead_complaint_affiliate_created" ON "lead"."complaint" ("affiliate_id", "created_at")`,
    );
    await q.query(
      `CREATE INDEX "idx_lead_complaint_lead" ON "lead"."complaint" ("lead_id")`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "lead"."complaint"`);
  }
}
