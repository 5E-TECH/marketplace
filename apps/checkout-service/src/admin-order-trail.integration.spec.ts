import { Client } from 'pg';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import { ErrorCode, UserNamesClient } from '@app/common';
import { AdminOrderTrailService } from './admin-order-trail.service';
import { CHECKOUT_DB } from './database';

const url = process.env.TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** admin-orders.integration.spec bilan bir xil: checkout sxemasini DROP/CREATE qiladigan spec’lar ketma-ket. */
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;

/** BE-142 (FE-42 §5): pul izi uchun buyurtma faktlari haqiqiy Postgres da. */
describePostgres('BE-142 pul izi: buyurtma faktlari (PostgreSQL)', () => {
  let db: DataSource;
  let lock: Client | undefined;
  let lead: { send: jest.Mock };
  let names: { lookup: jest.Mock };
  let service: AdminOrderTrailService;
  let seq = 0;

  const addOrder = async (status: string, whereDeliver = 'CENTER') => {
    const [order] = (await db.query(
      `INSERT INTO checkout.sales_order
         (buyer_name, status, payment_method, total_amount, delivery_fee, delivery_address, where_deliver,
          source, lead_id, stream_id, affiliate_id, wholesaler_id, customer_phone, region_soato, district_soato,
          delivery_mode, delivery_shown, delivery_cost, delivery_embedded, weight_grams, cod_amount, confirmed_by,
          address_confirmed_by, created_at)
       VALUES ('Aziza',$1,'COD',554000,30000,'4-mavze',$2,'LANDING',$3,'301','77','15','+998901234567','1726',
               '1726266','PARTIAL',30000,40000,10000,1800,554000,'41','41','2027-01-14T09:14:00Z')
       RETURNING id::text AS id`,
      [status, whereDeliver, String(8000 + ++seq)],
    )) as Array<{ id: string }>;
    const [parcel] = (await db.query(
      `INSERT INTO checkout.parcel (sales_order_id, shop_id, subtotal, cod_amount, delivery_fee)
       VALUES ($1, 15, 524000, 554000, 30000) RETURNING id::text AS id`,
      [order.id],
    )) as Array<{ id: string }>;
    for (const [i, name] of ['Elektr choynak', 'Termos'].entries())
      await db.query(
        `INSERT INTO checkout.sales_order_item
           (parcel_id, product_id, product_name, variant_id, quantity, unit_price, line_total, sku, weight_grams,
            base_price, recommended_price, approved_price, markup, affiliate_fee, call_center_fee, hidden_delivery,
            platform_service, barcode)
         VALUES ($1,$2,$3,901,2,262000,524000,'SQ-501',900,140000,251000,251000,11000,65000,10000,11000,25000,'SQ-501')`,
        [parcel.id, String(501 + i), name],
      );
    return order.id;
  };
  const history = (orderId: string, to: string, at: string, accepted = true) =>
    db.query(
      `INSERT INTO checkout.order_status_history (order_id, to_status, accepted, actor_type, created_at)
       VALUES ($1,$2,$3,'SYSTEM',$4)`,
      [orderId, to, accepted, at],
    );

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    lock = new Client({ connectionString: url });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [
      CHECKOUT_SCHEMA_TEST_LOCK,
    ]);
    await lock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
    await lock.query('CREATE SCHEMA checkout');
    db = await new DataSource({
      type: 'postgres',
      url,
      schema: 'checkout',
      entities: CHECKOUT_DB.entities as never,
      migrations: CHECKOUT_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
  }, 30_000);

  beforeEach(() => {
    lead = { send: jest.fn(() => of({ '301': 'm5t8kd' })) };
    names = {
      lookup: jest.fn(
        async () => new Map([['77', { id: '77', name: 'Sherzod A.' }]]),
      ),
    };
    service = new AdminOrderTrailService(
      db,
      lead as never,
      names as unknown as UserNamesClient,
    );
  });

  afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
    await lock?.end();
  });

  it('yetkazilgan buyurtma: summalar, rejim, vaqtlar, sotuvchi va oqim (TC1)', async () => {
    const id = await addOrder('DELIVERED');
    await history(id, 'CONFIRMED', '2027-01-14T09:20:00Z');
    await history(id, 'DELIVERED', '2027-01-16T12:00:00Z');
    await history(id, 'DELIVERED', '2027-01-16T12:30:00Z');
    await history(id, 'REFUSED', '2027-01-16T12:10:00Z', false);
    await db.query(
      `INSERT INTO checkout.elchi_webhook_event (event_id, shipment_id, parcel_id, status, occurred_at, payload, result, order_id)
       SELECT 'elchi:sold:' || $1, 7001, p.id, 'sold', '2027-01-16T12:00:00Z', '{}', 'APPLIED', $1::bigint
         FROM checkout.parcel p WHERE p.sales_order_id = $1::bigint`,
      [id],
    );
    for (const at of ['2027-01-16T12:20:00Z', '2027-01-16T12:05:00Z'])
      await db.query(
        `INSERT INTO checkout.elchi_webhook_duplicate (event_id, order_id, status, payload, received_at)
         VALUES ('elchi:sold:' || $1, $1::bigint, 'sold', '{}', $2)`,
        [id, at],
      );
    const f = await service.facts(id);
    // BE-142 TC2: takrorlar — eskisi birinchi
    expect(f.duplicates).toEqual([
      { at: '2027-01-16T12:05:00.000Z', eventId: `elchi:sold:${id}` },
      { at: '2027-01-16T12:20:00.000Z', eventId: `elchi:sold:${id}` },
    ]);
    expect(f.order).toEqual({
      id,
      number: `L-${id}`,
      status: 'DELIVERED',
      productName: 'Elektr choynak va yana 1 ta',
      goodsAmount: 1048000,
      markup: 44000,
      deliveryFee: 30000,
      sellerName: 'Sherzod A.',
      streamCode: 'm5t8kd',
      deliveryMode: 'PARTIAL',
      deliveryPoint: 'CENTER',
      weightGrams: 1800,
      createdAt: '2027-01-14T09:14:00.000Z',
      deliveredAt: '2027-01-16T12:00:00.000Z',
      refusedAt: null,
      returnedAt: null,
      statusAt: '2027-01-16T12:30:00.000Z',
    });
    expect(f).toMatchObject({
      affiliateId: '77',
      wholesalerId: '15',
      streamId: '301',
      visibleDelivery: 30000,
      hiddenDelivery: 10000,
    });
  });

  it('rad etilgan, eshikkacha; ismlar va oqim kelmasa — null, sahifa ochiladi', async () => {
    const id = await addOrder('REFUSED', 'ADDRESS');
    await history(id, 'REFUSED', '2027-01-17T08:00:00Z');
    lead.send.mockReturnValue(throwError(() => new Error('down')));
    names.lookup.mockResolvedValue(new Map());
    const f = await service.facts(id);
    expect(f.order).toMatchObject({
      status: 'REFUSED',
      deliveryPoint: 'DOOR',
      refusedAt: '2027-01-17T08:00:00.000Z',
      deliveredAt: null,
      sellerName: null,
      streamCode: null,
    });
  });

  it('yig‘ishdagi buyurtma: holat vaqti yaratilgan vaqtdan', async () => {
    const id = await addOrder('PICKING');
    const f = await service.facts(id);
    expect(f.order.statusAt).toBe('2027-01-14T09:14:00.000Z');
  });

  it('topilmagan va noto‘g‘ri ID — 404 ORDER_NOT_FOUND', async () => {
    for (const id of ['999999', 'abc'])
      await expect(service.facts(id)).rejects.toMatchObject({
        status: 404,
        errorCode: ErrorCode.ORDER_NOT_FOUND,
      });
  });
});
