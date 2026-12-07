import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 13-tur (FE-23 §10): optovik kirish raqamini kabinetdan almashtiradi — SMS kod YANGI raqamga, tasdiqda
 * `users.phone` almashadi, `auth_version` +1 va hamma sessiyalar yopiladi.
 *
 * `identity.phone_change_request`:
 * - `AWAITING_CODE` → `CONFIRMED` (kod to‘g‘ri) yoki `CANCELLED` (yangi so‘rov almashtirdi). Foydalanuvchida bitta
 *   kutayotgan so‘rov (qisman UNIQUE) — poygada ham.
 * - `old_phone` — tasdiqdagi eski kirish raqami (eski raqamga ogohlantirish, 72 soatlik bank cheklovi uchun manba).
 * - `old_code_verified_at` — hozir ishlatilmaydi: eski raqamga ham kod (ikkinchi omil, 99-savol) keyin qo‘shilsa
 *   jadval o‘zgarmasin.
 * - CHECK lar NULL ga chidamli: har ifoda `IS [NOT] NULL` yoki NOT NULL ustun bilan — NULL «o‘tib ketmaydi».
 * - `(user_id, created_at DESC)` — soatlik chegara va oxirgi tasdiq (bank cheklovi) shu indeksdan.
 */
export class PhoneChangeRequest1800000001000 implements MigrationInterface {
  name = 'PhoneChangeRequest1800000001000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "identity"."phone_change_request" (
        "id" BIGSERIAL PRIMARY KEY,
        "user_id" BIGINT NOT NULL REFERENCES "identity"."users"("id"),
        "new_phone" VARCHAR(20) NOT NULL,
        "old_phone" VARCHAR(20),
        "status" VARCHAR(16) NOT NULL,
        "expires_at" TIMESTAMPTZ NOT NULL,
        "old_code_verified_at" TIMESTAMPTZ,
        "confirmed_at" TIMESTAMPTZ,
        "cancelled_at" TIMESTAMPTZ,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_identity_phone_change_status"
          CHECK ("status" IN ('AWAITING_CODE', 'CONFIRMED', 'CANCELLED')),
        CONSTRAINT "chk_identity_phone_change_new_phone"
          CHECK ("new_phone" ~ '^[+]998[0-9]{9}$'),
        CONSTRAINT "chk_identity_phone_change_confirmed"
          CHECK (("status" = 'CONFIRMED') = ("confirmed_at" IS NOT NULL)),
        CONSTRAINT "chk_identity_phone_change_old_phone"
          CHECK ("status" <> 'CONFIRMED' OR ("old_phone" IS NOT NULL AND "old_phone" <> "new_phone")),
        CONSTRAINT "chk_identity_phone_change_cancelled"
          CHECK (("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL))
      )`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_identity_phone_change_open"
      ON "identity"."phone_change_request" ("user_id")
      WHERE "status" = 'AWAITING_CODE'`);
    await q.query(`
      CREATE INDEX "idx_identity_phone_change_user"
      ON "identity"."phone_change_request" ("user_id", "created_at" DESC)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "identity"."phone_change_request"`);
  }
}
