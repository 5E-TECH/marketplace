import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-95 (TZ 6.5 BUY-5): og‘ir buyurtma ikki posilkaga bo‘linadi, ikkalasi bitta buyurtmaga bog‘langan.
 * - `parcel.parcel_seq` / `parcel_count` — tartib raqami (yorliqda «1/2», «2/2»); bo‘linmagan buyurtma — 1/1.
 *   Bo‘lingan buyurtmada bir tartib raqami bitta (qisman noyob indeks: eski ko‘p-do‘konli qatorlar 1/1 qoladi).
 * - `parcel.elchi_progress` — shu posilka bo‘yicha Elchi olib kelgan oldinga holat (IN_TRANSIT / DELIVERED /
 *   REMITTED): bo‘lingan buyurtma holati eng orqada qolgan posilka bo‘yicha (ikkalasi yetkazilganda «Yetkazildi»).
 * - `parcel.elchi_paid` — shu posilka bo‘yicha Elchi pul xabari (`paid`/`partly_paid` summalari): moliyaga buyurtma
 *   bo‘yicha BITTA yig‘ma `finance.cod.settled` ketadi — hamma posilka puli kelganda.
 * - `sales_order_item.split_of` — ikki posilkaga bo‘lingan tovar qatorining ikkinchi bo‘lagi asl qatorga bog‘lanadi:
 *   `order.status.changed` dagi tovarlar (moliya taqsimoti) bo‘linmagan buyurtmadagidek bitta qator bo‘lib qoladi.
 * - `fulfillment_task`: buyurtma bo‘yicha noyoblik olib tashlanadi — har posilkaga o‘z yig‘ish vazifasi (posilka
 *   bo‘yicha noyoblik qoladi).
 */
export class Be95ParcelSplit1800000095100 implements MigrationInterface {
  name = 'Be95ParcelSplit1800000095100';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "checkout"."parcel"
        ADD COLUMN "parcel_seq" SMALLINT NOT NULL DEFAULT 1,
        ADD COLUMN "parcel_count" SMALLINT NOT NULL DEFAULT 1,
        ADD COLUMN "elchi_progress" VARCHAR(20),
        ADD COLUMN "elchi_paid" JSONB,
        ADD CONSTRAINT "chk_checkout_parcel_seq"
          CHECK ("parcel_count" >= 1 AND "parcel_seq" BETWEEN 1 AND "parcel_count"),
        ADD CONSTRAINT "chk_checkout_parcel_elchi_progress" CHECK (
          "elchi_progress" IS NULL OR "elchi_progress" IN ('IN_TRANSIT', 'DELIVERED', 'REMITTED')
        )
    `);
    await q.query(`
      CREATE UNIQUE INDEX "uq_checkout_parcel_order_seq"
      ON "checkout"."parcel" ("sales_order_id", "parcel_seq")
      WHERE "parcel_count" > 1
    `);
    await q.query(`
      ALTER TABLE "checkout"."sales_order_item"
        ADD COLUMN "split_of" BIGINT REFERENCES "checkout"."sales_order_item"("id")
    `);
    await q.query(`
      ALTER TABLE "checkout"."fulfillment_task"
        DROP CONSTRAINT "uq_checkout_fulfillment_task_order"
    `);
    await q.query(`
      CREATE INDEX "idx_checkout_fulfillment_task_order"
      ON "checkout"."fulfillment_task" ("order_id")
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    // Bo‘lingan buyurtma bor bo‘lsa qaytarilmaydi: ikkinchi posilka va vazifa eski sxemaga sig‘maydi
    const [{ count }] = (await q.query(
      `SELECT COUNT(*)::int AS count FROM "checkout"."parcel" WHERE "parcel_count" > 1`,
    )) as Array<{ count: number }>;
    if (count > 0)
      throw new Error(
        `Be95ParcelSplit1800000095100: ${count} ta bo‘lingan posilka bor — migratsiya qaytarilmaydi`,
      );
    await q.query(
      `DROP INDEX "checkout"."idx_checkout_fulfillment_task_order"`,
    );
    await q.query(`
      ALTER TABLE "checkout"."fulfillment_task"
        ADD CONSTRAINT "uq_checkout_fulfillment_task_order" UNIQUE ("order_id")
    `);
    await q.query(
      `ALTER TABLE "checkout"."sales_order_item" DROP COLUMN "split_of"`,
    );
    await q.query(`DROP INDEX "checkout"."uq_checkout_parcel_order_seq"`);
    await q.query(`
      ALTER TABLE "checkout"."parcel"
        DROP CONSTRAINT "chk_checkout_parcel_elchi_progress",
        DROP CONSTRAINT "chk_checkout_parcel_seq",
        DROP COLUMN "elchi_paid",
        DROP COLUMN "elchi_progress",
        DROP COLUMN "parcel_count",
        DROP COLUMN "parcel_seq"
    `);
  }
}
