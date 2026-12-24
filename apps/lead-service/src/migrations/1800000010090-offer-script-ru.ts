import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-90 (OPR-10): offer suhbat skripti rus tilida. Mavjud `call_script` — o‘zbekcha (nomi o‘zgarmaydi: FE va API
 * `callScript` ni ishlatadi); profil tili ru operator lid kartasida `call_script_ru` ni oladi, bo‘sh bo‘lsa — o‘zbekcha.
 */
export class OfferScriptRu1800000010090 implements MigrationInterface {
  name = 'OfferScriptRu1800000010090';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "lead"."offer_content" ADD COLUMN IF NOT EXISTS "call_script_ru" TEXT`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "lead"."offer_content" DROP COLUMN IF EXISTS "call_script_ru"`,
    );
  }
}
