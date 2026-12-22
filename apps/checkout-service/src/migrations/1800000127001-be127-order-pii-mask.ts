import { MigrationInterface, QueryRunner } from 'typeorm';

const PHONE = String.raw`"customer_phone" ~ '^\+998[0-9]{9}$'`;
const PHONE_TOKEN = String.raw`"customer_phone" ~ '^\*[A-Za-z0-9_-]{11}[0-9]{4}$'`;

/**
 * Erkin matndagi (izoh, sabab) O‘zbekiston raqami: `+998 90 123 45 67`, `90-123-45-67`, `901 234 567`, `901234567`; kodsiz
 * yozilgani — faqat mavjud operator va shahar kodlari bilan boshlansa, atrofida boshqa raqam bo‘lmasa. Sana va ko‘p summalar
 * tushmaydi; `9`, `7`, `6` … bilan boshlangan 9 xonali son (masalan, posilka raqami) telefondan farqlanmaydi.
 */
const SEP = String.raw`[\s().–—-]`;
const PHONE_IN_TEXT =
  String.raw`(?<![0-9])(?:\+?998${SEP}{0,3}[0-9]{2}|20|33|5[05]|6[1-9]|7[0-9]|8[78]|9[0-9])` +
  String.raw`(?:${SEP}{0,3}[0-9]{3}${SEP}{0,3}[0-9]{2}${SEP}{0,3}[0-9]{2}` +
  String.raw`|[0-9]${SEP}{1,3}[0-9]{3}${SEP}{1,3}[0-9]{3}` +
  String.raw`|[0-9]${SEP}{1,3}[0-9]{2}${SEP}{1,3}[0-9]{2}${SEP}{1,3}[0-9]{2})(?![0-9])`;

/** LeadOrder1796342400000 dagi cheklov; faqat telefon sharti almashadi. */
const leadOrderCheck = (phone: string) => `
  "source" IS NULL OR (
    "source" IN ('LANDING', 'SITE', 'API')
    AND "lead_id" IS NOT NULL
    AND "wholesaler_id" IS NOT NULL
    AND ${phone}
    AND "region_soato" IS NOT NULL
    AND "district_soato" IS NOT NULL
    AND "delivery_mode" IN ('SEPARATE', 'PARTIAL', 'FREE')
    AND "delivery_shown" >= 0
    AND "delivery_cost" >= 0
    AND "delivery_embedded" >= 0
    AND "weight_grams" > 0
    AND "cod_amount" >= 0
    AND "status" IN (
      'CONFIRMED', 'PICKING', 'PACKED', 'HANDED_TO_ELCHI', 'IN_TRANSIT', 'DELIVERED', 'REMITTED',
      'RETURN_REQUESTED', 'SETTLED', 'REFUSED', 'RETURNING', 'RETURNED_GRADED', 'CANCELLED'
    )
  )`;

/**
 * BE-127 (TZ T8 «Shaxsiy ma’lumot», EQ-35): muddati o‘tgan buyurtmalarni niqoblash. Migratsiya hech bir yozuvni
 * o‘zgartirmaydi; jarayon lead-service dagi sozlama bilan yoqiladi (sukut: o‘chiq).
 * - `sales_order.pii_masked_at` — niqoblangan payt; CHECK: niqoblangan buyurtmada to‘liq telefon, ism va manzil turolmaydi.
 * - `chk_checkout_sales_order_lead` — telefon `+998…`, niqoblangan buyurtmada esa niqob.
 * - `pii_scrub_text` — matndagi telefon raqami `***` (lead sxemasidagi bilan bir xil qoida).
 * - `pii_mask_run` — har ishga tushishda nechta yozuv o‘zgardi (niqoblash bilan bitta tranzaksiyada).
 */
export class Be127OrderPiiMask1800000127001 implements MigrationInterface {
  name = 'Be127OrderPiiMask1800000127001';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "checkout"."sales_order"
        ADD COLUMN "pii_masked_at" TIMESTAMPTZ,
        DROP CONSTRAINT "chk_checkout_sales_order_lead"
    `);
    await q.query(`
      ALTER TABLE "checkout"."sales_order"
        ADD CONSTRAINT "chk_checkout_sales_order_lead" CHECK (
          ${leadOrderCheck(`(${PHONE} OR ("pii_masked_at" IS NOT NULL AND ${PHONE_TOKEN}))`)}
        ),
        ADD CONSTRAINT "chk_checkout_sales_order_pii_masked" CHECK (
          "pii_masked_at" IS NULL
          OR ("delivery_address" IS NULL AND COALESCE("buyer_name", '***') = '***'
              AND ("customer_phone" IS NULL OR ${PHONE_TOKEN}))
        )
    `);
    await q.query(`
      CREATE FUNCTION "checkout"."pii_scrub_text"(value TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
        SELECT regexp_replace(value, '${PHONE_IN_TEXT}', '***', 'g')
      $$
    `);
    // `order.status.changed` nusxalari buyurtma bo‘yicha topiladi
    await q.query(`
      CREATE INDEX "idx_checkout_outbox_event_aggregate" ON "checkout"."outbox_event" ("aggregate_id")
    `);
    await q.query(`
      CREATE TABLE "checkout"."pii_mask_run" (
        "id" UUID PRIMARY KEY,
        "lead_days" INT,
        "order_days" INT,
        "orders" INT NOT NULL DEFAULT 0,
        "copies" INT NOT NULL DEFAULT 0,
        "started_at" TIMESTAMPTZ NOT NULL,
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    // Niqoblangan ma’lumot tiklanmaydi: eski cheklov (`+998…`) unga sig‘maydi
    const [{ count }] = (await q.query(
      `SELECT count(*)::int AS count FROM "checkout"."sales_order" WHERE "pii_masked_at" IS NOT NULL`,
    )) as Array<{ count: number }>;
    if (count > 0)
      throw new Error(
        `Be127OrderPiiMask1800000127001: ${count} ta niqoblangan buyurtma bor — migratsiya qaytarilmaydi`,
      );
    await q.query(`DROP TABLE "checkout"."pii_mask_run"`);
    await q.query(`DROP FUNCTION "checkout"."pii_scrub_text"(TEXT)`);
    await q.query(
      `DROP INDEX "checkout"."idx_checkout_outbox_event_aggregate"`,
    );
    await q.query(`
      ALTER TABLE "checkout"."sales_order"
        DROP CONSTRAINT "chk_checkout_sales_order_pii_masked",
        DROP CONSTRAINT "chk_checkout_sales_order_lead",
        DROP COLUMN "pii_masked_at"
    `);
    await q.query(`
      ALTER TABLE "checkout"."sales_order"
        ADD CONSTRAINT "chk_checkout_sales_order_lead" CHECK (${leadOrderCheck(PHONE)})
    `);
  }
}
