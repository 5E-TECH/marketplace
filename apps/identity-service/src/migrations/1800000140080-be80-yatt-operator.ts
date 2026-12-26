import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-80: shtatdan tashqari (YaTT) operator — SMS kod bilan o‘zi ro‘yxatdan o‘tadi, admin arizasini tasdiqlaydi.
 * - `users.employment` — STAFF (mavjud hamma operator) yoki FREELANCE; faqat operator FREELANCE bo‘la oladi.
 *   `freelance_ended_at` — STAFF ga o‘tgan payt (BE-81 eski buyurtmalar uchun).
 * - `operator_application` — har yuborish alohida qator. Ochiq (tekshiruvda yoki tasdiqlangan) ariza operatorda bitta,
 *   bitta STIR bilan bitta tasdiqlangan operator — parallel so‘rovlarda ham (qisman UNIQUE).
 * - `legal_document` ga `operator-offer` turi: seed 1.0 bo‘sh — matn e’lon qilinmaguncha ro‘yxat yopiq (BE-06 kabi).
 */
export class YattOperator1800000140080 implements MigrationInterface {
  name = 'YattOperator1800000140080';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "identity"."users"
      ADD COLUMN "employment" VARCHAR(10) NOT NULL DEFAULT 'STAFF',
      ADD COLUMN "freelance_ended_at" TIMESTAMPTZ,
      ADD CONSTRAINT "chk_identity_users_employment"
        CHECK ("employment" = 'STAFF' OR ("employment" = 'FREELANCE' AND "role" = 'OPERATOR_LEAD'))`);
    await q.query(`
      CREATE TABLE "identity"."operator_application" (
        "id" BIGSERIAL PRIMARY KEY,
        "user_id" BIGINT NOT NULL REFERENCES "identity"."users"("id"),
        "status" VARCHAR(16) NOT NULL,
        "first_name" VARCHAR(100) NOT NULL,
        "last_name" VARCHAR(100) NOT NULL,
        "tin" VARCHAR(9) NOT NULL,
        "document_key" VARCHAR(300) NOT NULL,
        "document_name" VARCHAR(255) NOT NULL,
        "document_type" VARCHAR(50) NOT NULL,
        "document_size" INTEGER NOT NULL,
        "offer_version" VARCHAR(20) NOT NULL,
        "approved_at" TIMESTAMPTZ,
        "approved_by" BIGINT,
        "closed_at" TIMESTAMPTZ,
        "closed_by" BIGINT,
        "reason" VARCHAR(500),
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "is_deleted" BOOLEAN NOT NULL DEFAULT false,
        CONSTRAINT "chk_identity_operator_application_status"
          CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'REVOKED', 'SUPERSEDED', 'CLOSED')),
        CONSTRAINT "chk_identity_operator_application_tin" CHECK ("tin" ~ '^[0-9]{9}$'),
        CONSTRAINT "chk_identity_operator_application_closed"
          CHECK (("status" IN ('PENDING', 'APPROVED')) = ("closed_at" IS NULL)),
        CONSTRAINT "chk_identity_operator_application_approved"
          CHECK (CASE WHEN "status" IN ('APPROVED', 'REVOKED') THEN "approved_at" IS NOT NULL
                      WHEN "status" IN ('PENDING', 'REJECTED', 'SUPERSEDED') THEN "approved_at" IS NULL
                      ELSE true END),
        CONSTRAINT "chk_identity_operator_application_reason"
          CHECK ("status" NOT IN ('REJECTED', 'REVOKED') OR "reason" IS NOT NULL)
      )`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_identity_operator_application_open"
      ON "identity"."operator_application" ("user_id") WHERE "status" IN ('PENDING', 'APPROVED')`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_identity_operator_application_tin"
      ON "identity"."operator_application" ("tin") WHERE "status" = 'APPROVED'`);
    await q.query(`
      CREATE INDEX "idx_identity_operator_application_user"
      ON "identity"."operator_application" ("user_id", "id" DESC)`);

    await q.query(`ALTER TABLE "identity"."legal_document"
      DROP CONSTRAINT "chk_identity_legal_document_type",
      ADD CONSTRAINT "chk_identity_legal_document_type"
        CHECK ("type" IN ('affiliate-offer', 'personal-data-consent', 'wholesaler-contract', 'operator-offer'))`);
    await q.query(`
      INSERT INTO "identity"."legal_document" ("type", "version")
      VALUES ('operator-offer', '1.0')
      ON CONFLICT ("type", "version") DO NOTHING`);
  }

  async down(q: QueryRunner): Promise<void> {
    // `employment` siz tasdiqlanmagan operator oddiy operatorga aylanib, lid ola boshlardi — avval ularni hal qilish kerak
    const [{ count }] = (await q.query(
      `SELECT count(*)::int AS count FROM "identity"."users" WHERE "employment" = 'FREELANCE' AND NOT "is_deleted"`,
    )) as Array<{ count: number }>;
    if (count)
      throw new Error(
        `identity.users da ${count} ta YaTT operator bor — ustun olib tashlansa tasdiqlanmagani ham lid ola boshlaydi. ` +
          'Avval ularning rolini almashtiring yoki hisobini o‘chiring.',
      );
    await q.query(
      `DELETE FROM "identity"."user_agreement" WHERE "type" = 'operator-offer'`,
    );
    await q.query(
      `DELETE FROM "identity"."legal_document" WHERE "type" = 'operator-offer'`,
    );
    await q.query(`ALTER TABLE "identity"."legal_document"
      DROP CONSTRAINT "chk_identity_legal_document_type",
      ADD CONSTRAINT "chk_identity_legal_document_type"
        CHECK ("type" IN ('affiliate-offer', 'personal-data-consent', 'wholesaler-contract'))`);
    await q.query(`DROP TABLE "identity"."operator_application"`);
    await q.query(`ALTER TABLE "identity"."users"
      DROP CONSTRAINT "chk_identity_users_employment",
      DROP COLUMN "freelance_ended_at",
      DROP COLUMN "employment"`);
  }
}
