import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { AdminIntegrationQueryService } from './admin-integration-query.service';
import { CHECKOUT_DB } from './database';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
/** lead-order.integration.spec.ts bilan bir xil: checkout sxemasini DROP/CREATE qiladigan spec’lar ketma-ket (BE-18). */
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;

type ShipmentRow = { id: string; orderStatus: string };

/**
 * C6.7 — Elchi posilkalari ro'yxati HAQIQIY Postgres'da. Mock testda
 * ko'rinmagan nuqson shu yerda topilgan: filtrsiz so'rov `WHERE ORDER BY`
 * bo'lib yiqilardi.
 */
describeWithPostgres('AdminIntegrationQueryService PostgreSQL (C6.7)', () => {
  let dataSource: DataSource;
  let service: AdminIntegrationQueryService;
  let lock: Client | undefined;

  beforeAll(async () => {
    const databaseUrl = new URL(testDatabaseUrl!);
    if (!databaseUrl.pathname.toLowerCase().includes('test')) {
      throw new Error(
        'TEST_DATABASE_URL faqat nomida "test" bor alohida bazaga ishora qilishi kerak',
      );
    }
    lock = new Client({ connectionString: testDatabaseUrl });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [
      CHECKOUT_SCHEMA_TEST_LOCK,
    ]);
    await lock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
    await lock.query('CREATE SCHEMA checkout');

    dataSource = new DataSource({
      type: 'postgres',
      url: testDatabaseUrl,
      schema: 'checkout',
      // BE-70: hamma migratsiya — eski ko‘rinish yo‘q, posilka `parcel` jadvalida
      migrations: CHECKOUT_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();
    service = new AdminIntegrationQueryService(dataSource);

    await dataSource.query(`
      INSERT INTO checkout.sales_order (id,customer_id,status,payment_method,total_amount) VALUES
        (1,1,'CONFIRMED','cod',100),(2,1,'DRAFT','cod',100),(3,1,'CONFIRMED','cod',100),
        (4,1,'PAID','online',100),(5,1,'CONFIRMED','cod',100)`);
    await dataSource.query(`
      INSERT INTO checkout.parcel
        (id,sales_order_id,shop_id,subtotal,status,elchi_shipment_id) VALUES
        (11,1,5,100,'SHIPMENT_CREATED',1251131),
        (12,2,5,100,'PENDING',NULL),
        (13,3,7,100,'CONFIRMED',NULL),
        (14,4,5,100,'PENDING',NULL),
        (15,5,5,100,'CANCELLED',NULL)`);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
    await lock?.end();
  });

  it('filtrsiz (all) so‘rov ishlaydi va hammasini qaytaradi', async () => {
    const page = await service.shipments({ page: 1, limit: 20 });
    expect(page.total).toBe(5);
    expect(page.items).toHaveLength(5);
    // BE-142: navbat holatini bog‘lash uchun posilka tartib raqami (bo‘linmagan — 1)
    expect(
      (page.items as Array<{ parcelSeq: number }>).every(
        (i) => i.parcelSeq === 1,
      ),
    ).toBe(true);
  });

  it('BE-01: pul ustunlari BIGINT, javobda son', async () => {
    const [column] = await dataSource.query(
      `SELECT data_type FROM information_schema.columns
        WHERE table_schema='checkout' AND table_name='parcel'
          AND column_name='subtotal'`,
    );
    expect(column.data_type).toBe('bigint');
    const page = await service.shipments({ page: 1, limit: 20 });
    const row = (page.items as Array<Record<string, unknown>>).find(
      (item) => item.id === '11',
    );
    expect(row).toMatchObject({ subtotal: 100, deliveryFee: 0, codAmount: 0 });
  });

  it('created — faqat Elchi posilkasi borlari', async () => {
    const page = await service.shipments({
      page: 1,
      limit: 20,
      shipmentState: 'created',
    });
    expect((page.items as ShipmentRow[]).map((row) => row.id)).toEqual(['11']);
  });

  it('missing — tasdiqlangan/to‘langan, yakunlanmagan, posilkasiz; DRAFT va CANCELLED yo‘q', async () => {
    const page = await service.shipments({
      page: 1,
      limit: 20,
      shipmentState: 'missing',
    });
    expect(page.total).toBe(2);
    expect((page.items as ShipmentRow[]).map((row) => row.id).sort()).toEqual([
      '13',
      '14',
    ]);

    const shop = await service.shipments({
      page: 1,
      limit: 20,
      shipmentState: 'missing',
      shopId: '7',
    });
    expect(shop.items).toEqual([
      expect.objectContaining({ id: '13', orderStatus: 'CONFIRMED' }),
    ]);
  });

  it('BE-142 (FE-37 §2.2): takroriy webhook jurnalda DUPLICATE, asl yozuv vaqti bilan; counts', async () => {
    await dataSource.query(
      `INSERT INTO checkout.elchi_webhook_event
         (event_id, shipment_id, parcel_id, status, occurred_at, payload, result, order_id, processed_at)
       VALUES ('elchi:sold:1', 1251131, 11, 'sold', '2026-12-28T10:00:00Z', '{}', 'APPLIED', 1, '2026-12-28T10:00:01Z')`,
    );
    await dataSource.query(
      `INSERT INTO checkout.elchi_webhook_duplicate (event_id, order_id, shipment_id, status, occurred_at, payload, received_at)
       VALUES ('elchi:sold:1', 1, 1251131, 'sold', '2026-12-28T10:00:00Z', '{}', '2026-12-28T10:05:00Z')`,
    );
    const all = await service.webhooks({ page: 1, limit: 20 });
    expect(all.counts).toMatchObject({ ALL: 2, APPLIED: 1, DUPLICATE: 1 });
    expect(all.items.map((i: Record<string, unknown>) => i.result)).toEqual([
      'DUPLICATE',
      'APPLIED',
    ]);
    const dups = await service.webhooks({
      result: 'DUPLICATE',
      page: 1,
      limit: 20,
    });
    expect(dups.total).toBe(1);
    expect(dups.items[0]).toMatchObject({
      eventId: 'elchi:sold:1',
      orderId: '1',
      sellerOrderId: '11',
      result: 'DUPLICATE',
      duplicateOf: new Date('2026-12-28T10:00:01Z'),
    });
    expect(String((dups.items[0] as { id: string }).id)).toMatch(/^dup:\d+$/);
    const applied = await service.webhooks({
      result: 'APPLIED',
      orderId: '1',
      page: 1,
      limit: 20,
    });
    expect(applied.items).toEqual([
      expect.objectContaining({ id: 'elchi:sold:1', duplicateOf: null }),
    ]);
  });
});
