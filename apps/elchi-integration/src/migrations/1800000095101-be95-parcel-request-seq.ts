import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-95 (TZ 6.5 BUY-5): bo‘lingan buyurtmaning har posilkasi — navbatda o‘z qatori. Takror nazorati (BE-20 TC1)
 * buyurtma + posilka tartib raqami bo‘yicha: takroriy «Tasdiqlandi» uchinchi posilka yaratmaydi. Bo‘linmagan
 * buyurtma — `parcel_seq = 1` (oldingi xatti-harakat).
 */
export class Be95ParcelRequestSeq1800000095101 implements MigrationInterface {
  name = 'Be95ParcelRequestSeq1800000095101';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "integration"."parcel_request"
        ADD COLUMN "parcel_seq" SMALLINT NOT NULL DEFAULT 1,
        ADD CONSTRAINT "chk_integration_parcel_request_seq" CHECK ("parcel_seq" >= 1)
    `);
    await q.query(`
      ALTER TABLE "integration"."parcel_request"
        DROP CONSTRAINT "uq_integration_parcel_request_order",
        ADD CONSTRAINT "uq_integration_parcel_request_order_seq" UNIQUE ("order_id", "parcel_seq")
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    const [{ count }] = (await q.query(
      `SELECT COUNT(*)::int AS count FROM "integration"."parcel_request" WHERE "parcel_seq" > 1`,
    )) as Array<{ count: number }>;
    if (count > 0)
      throw new Error(
        `Be95ParcelRequestSeq1800000095101: ${count} ta ikkinchi posilka qatori bor — migratsiya qaytarilmaydi`,
      );
    await q.query(`
      ALTER TABLE "integration"."parcel_request"
        DROP CONSTRAINT "uq_integration_parcel_request_order_seq",
        ADD CONSTRAINT "uq_integration_parcel_request_order" UNIQUE ("order_id")
    `);
    await q.query(`
      ALTER TABLE "integration"."parcel_request"
        DROP CONSTRAINT "chk_integration_parcel_request_seq",
        DROP COLUMN "parcel_seq"
    `);
  }
}
