import { MigrationInterface, QueryRunner } from 'typeorm';

/** BE-136 (SAYT-1, SF-11): sayt to‘plamlari. Faqat yangi jadvallar — eskilari o‘zgarmaydi. */
export class Be136Collections1800000136000 implements MigrationInterface {
  name = 'Be136Collections1800000136000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "catalog"."collection" (
        "id" BIGSERIAL NOT NULL,
        "title" VARCHAR(120) NOT NULL,
        "sort_order" INTEGER NOT NULL DEFAULT 0,
        "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_catalog_collection" PRIMARY KEY ("id")
      )`);
    await q.query(`
      CREATE INDEX "idx_catalog_collection_sort"
        ON "catalog"."collection" ("sort_order", "id")`);
    await q.query(`
      CREATE TABLE "catalog"."collection_item" (
        "collection_id" BIGINT NOT NULL,
        "product_id" BIGINT NOT NULL,
        "position" INTEGER NOT NULL,
        CONSTRAINT "pk_catalog_collection_item" PRIMARY KEY ("collection_id", "product_id"),
        CONSTRAINT "fk_catalog_collection_item_collection" FOREIGN KEY ("collection_id")
          REFERENCES "catalog"."collection" ("id") ON DELETE CASCADE,
        CONSTRAINT "fk_catalog_collection_item_product" FOREIGN KEY ("product_id")
          REFERENCES "catalog"."product" ("id") ON DELETE CASCADE
      )`);
    await q.query(`
      CREATE INDEX "idx_catalog_collection_item_product"
        ON "catalog"."collection_item" ("product_id")`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "catalog"."collection_item"`);
    await q.query(`DROP TABLE "catalog"."collection"`);
  }
}
