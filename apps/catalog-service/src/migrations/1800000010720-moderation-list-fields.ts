import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 (FE-45 §1–§2): frontend taklifidagi ikki maydon.
 * - `banned_item.scope` — «Nimalar kiradi» (ixtiyoriy, 500 belgigacha).
 * - `moderation_check_item.places` — qoida qayerda tekshiriladi: `PRODUCT`, `CREATIVE`, `LANDING` (kamida bittasi).
 *   Mavjud bandlar — `{PRODUCT}`: mahsulot tasdig‘idagi hozirgi xatti-harakat o‘zgarmaydi.
 */
export class ModerationListFields1800000010720 implements MigrationInterface {
  name = 'ModerationListFields1800000010720';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "catalog"."banned_item"
        ADD COLUMN "scope" VARCHAR(500)
    `);
    await q.query(`
      ALTER TABLE "catalog"."moderation_check_item"
        ADD COLUMN "places" VARCHAR(10)[] NOT NULL DEFAULT '{PRODUCT}',
        ADD CONSTRAINT "chk_catalog_check_item_places" CHECK (
          cardinality("places") > 0 AND "places" <@ ARRAY['PRODUCT','CREATIVE','LANDING']::varchar(10)[]
        )
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "catalog"."moderation_check_item"
        DROP CONSTRAINT IF EXISTS "chk_catalog_check_item_places",
        DROP COLUMN IF EXISTS "places"
    `);
    await q.query(
      'ALTER TABLE "catalog"."banned_item" DROP COLUMN IF EXISTS "scope"',
    );
  }
}
