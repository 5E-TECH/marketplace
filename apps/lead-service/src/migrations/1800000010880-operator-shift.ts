import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-88 (TZ OPR-9): smena jadvali va operator holati jurnali.
 * - `operator_shift` — operator, Toshkent kuni, boshlanish/tugash lahzasi; bir operatorga bir kunda bitta [taklif].
 * - `operator_state_log` — har holat o‘zgarishi (ONLINE/BREAK/OFFLINE, qachon). Kelish va tanaffuslar shu jurnaldan.
 *   Mavjud operatorlarning joriy holati boshlang‘ich qator sifatida yoziladi (`state_since`, bo‘lmasa `updated_at`).
 * Kechikish chegarasi — `lead_rule_setting` (`late_threshold_minutes`), qator yo‘q — kod sukuti 10 daqiqa.
 */
export class OperatorShift1800000010880 implements MigrationInterface {
  name = 'OperatorShift1800000010880';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "lead"."operator_shift" (
        "id" BIGSERIAL PRIMARY KEY,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "is_deleted" BOOLEAN NOT NULL DEFAULT false,
        "operator_id" BIGINT NOT NULL,
        "shift_date" DATE NOT NULL,
        "starts_at" TIMESTAMPTZ NOT NULL,
        "ends_at" TIMESTAMPTZ NOT NULL,
        "comment" VARCHAR(300),
        "created_by" BIGINT,
        "updated_by" BIGINT,
        CONSTRAINT "chk_lead_operator_shift_period" CHECK (
          "ends_at" > "starts_at" AND "ends_at" <= "starts_at" + interval '16 hours'
        )
      )
    `);
    await q.query(
      `CREATE UNIQUE INDEX "uq_lead_operator_shift_day" ON "lead"."operator_shift" ("operator_id", "shift_date")`,
    );
    await q.query(
      `CREATE INDEX "idx_lead_operator_shift_date" ON "lead"."operator_shift" ("shift_date")`,
    );
    await q.query(`
      CREATE TABLE "lead"."operator_state_log" (
        "id" BIGSERIAL PRIMARY KEY,
        "operator_id" BIGINT NOT NULL,
        "state" VARCHAR(10) NOT NULL CHECK ("state" IN ('ONLINE', 'BREAK', 'OFFLINE')),
        "changed_at" TIMESTAMPTZ NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await q.query(
      `CREATE INDEX "idx_lead_operator_state_log_operator" ON "lead"."operator_state_log" ("operator_id", "changed_at")`,
    );
    await q.query(`
      INSERT INTO "lead"."operator_state_log" ("operator_id", "state", "changed_at")
      SELECT "operator_id", "state", COALESCE("state_since", "updated_at")
        FROM "lead"."operator_state"
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "lead"."operator_state_log"`);
    await q.query(`DROP TABLE "lead"."operator_shift"`);
  }
}
