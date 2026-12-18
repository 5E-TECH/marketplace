import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-55 (FE-15 §8, FE-22): operatorlar jamoasi — nazoratchi (SUPERVISOR) + N operator (OPERATOR_LEAD). Lidlar jamoaga
 * bo‘linmaydi: jamoa faqat nazoratchi kimning ko‘rsatkichini ko‘rishini belgilaydi.
 * - `operator_team.supervisor_id` — bitta nazoratchiga bitta jamoa (UNIQUE); nazoratchi rolini yo‘qotsa NULL
 *   («Nazoratchisiz jamoa»), jamoa va operatorlari saqlanadi.
 * - `users.team_id` — operatorning jamoasi (NULL — jamoasiz). Entity yo‘q: faqat xom SQL (`user_agreement` kabi).
 * - `(team_id)` indeksi — jamoa operatorlari ro‘yxati va soni shu indeksdan.
 */
export class OperatorTeam1800000002000 implements MigrationInterface {
  name = 'OperatorTeam1800000002000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "identity"."operator_team" (
        "id" BIGSERIAL PRIMARY KEY,
        "supervisor_id" BIGINT REFERENCES "identity"."users"("id"),
        "created_by" BIGINT,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "uq_identity_operator_team_supervisor" UNIQUE ("supervisor_id")
      )`);
    await q.query(`ALTER TABLE "identity"."users"
      ADD COLUMN "team_id" BIGINT REFERENCES "identity"."operator_team"("id")`);
    await q.query(
      `CREATE INDEX "idx_identity_users_team" ON "identity"."users" ("team_id") WHERE "team_id" IS NOT NULL`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "identity"."idx_identity_users_team"`);
    await q.query(`ALTER TABLE "identity"."users" DROP COLUMN "team_id"`);
    await q.query(`DROP TABLE "identity"."operator_team"`);
  }
}
