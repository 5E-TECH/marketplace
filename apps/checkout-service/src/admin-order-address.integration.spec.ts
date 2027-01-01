import { Client } from 'pg';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  ORDER_ADDRESS_RPC,
  ORDER_EVENTS,
  OutboxEvent,
  OutboxService,
  ParcelRecipientUpdateResult,
} from '@app/common';
import { AdminOrderAddressService } from './admin-order-address.service';
import { CHECKOUT_DB } from './database';
import { LeadOrderStatusService } from './lead-order-status.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;
const NEW = {
  regionSoato: '1726',
  districtSoato: '1726264',
  addressLine: 'Turkiston ko‘chasi 27-uy',
};
const ACTOR = { id: '9', role: 'SUPERVISOR' };

/** BE-143 (FE-74, TC2, TC3): buyurtma manzilini topshirilgunga qadar tuzatish. */
describeWithPostgres('BE-143 buyurtma manzili (PostgreSQL)', () => {
  let db: DataSource;
  let lock: Client;
  let parcelResult: ParcelRecipientUpdateResult;
  let geoOk = true;
  let queueDown = false;
  const sent: Array<{ cmd: string; data: unknown }> = [];
  const emitted: Array<{ pattern: string; event: Record<string, any> }> = [];

  const integration = {
    send: (pattern: { cmd: string }, data: unknown) => {
      sent.push({ cmd: pattern.cmd, data });
      if (pattern.cmd === 'integration.geo.resolve-address')
        return of(
          geoOk
            ? { ok: true, elchiRegionId: '14', elchiDistrictId: '1401' }
            : { ok: false, field: 'districtSoato', error: 'tuman topilmadi' },
        );
      if (queueDown) return throwError(() => new Error('timeout'));
      return of(parcelResult);
    },
    emit: (pattern: string, event: Record<string, any>) => {
      emitted.push({ pattern, event });
      return of(undefined);
    },
  };
  const service = () =>
    new AdminOrderAddressService(
      db,
      new LeadOrderStatusService(
        db,
        new OutboxService(db.getRepository(OutboxEvent)),
        { send: () => of({}) } as never,
      ),
      integration as never,
    );
  const update = (orderId: string, over: Record<string, unknown> = {}) =>
    service().update({
      orderId,
      ...NEW,
      reason: 'Mijoz tumanni to‘g‘riladi',
      actor: ACTOR,
      ...over,
    } as never);

  let seq = 0;
  const addOrder = async (status: string, elchiState: string) => {
    const [order] = (await db.query(
      `INSERT INTO checkout.sales_order
         (buyer_name, status, payment_method, total_amount, delivery_fee, delivery_address, where_deliver,
          source, lead_id, stream_id, affiliate_id, wholesaler_id, customer_phone, region_soato, district_soato,
          delivery_mode, delivery_shown, delivery_cost, delivery_embedded, weight_grams, cod_amount, confirmed_by,
          address_confirmed_by)
       VALUES ('Aziza',$1,'COD',292000,30000,'4-mavze, 12-uy','CENTER','LANDING',$2,301,77,15,'+998901234567',
               '1726','1726266','PARTIAL',30000,40000,10000,300,292000,41,41)
       RETURNING id::text AS id`,
      [status, 8000 + ++seq],
    )) as Array<{ id: string }>;
    const [parcel] = (await db.query(
      `INSERT INTO checkout.parcel (sales_order_id, shop_id, subtotal, cod_amount, delivery_fee, elchi_shipment_id, elchi_state, elchi_error)
       VALUES ($1, 15, 262000, 292000, 30000, $2, $3, $4) RETURNING id::text AS id`,
      [
        order.id,
        elchiState === 'CREATED' ? '880001' : null,
        elchiState,
        elchiState === 'FAILED' ? 'DISTRICT_NOT_FOUND: tuman yo‘q' : null,
      ],
    )) as Array<{ id: string }>;
    await db.query(
      `INSERT INTO checkout.sales_order_item
         (parcel_id, product_id, product_name, variant_id, quantity, unit_price, line_total, sku, weight_grams,
          base_price, recommended_price, approved_price, markup, affiliate_fee, call_center_fee, hidden_delivery,
          platform_service, barcode)
       VALUES ($1,501,'Simsiz quloqchinlar',901,1,262000,262000,'SQ-501',300,140000,251000,251000,11000,65000,10000,11000,25000,'SQ-501')`,
      [parcel.id],
    );
    return order.id;
  };
  const stored = async (id: string) =>
    (
      (await db.query(
        `SELECT o.region_soato AS region, o.district_soato AS district, o.delivery_address AS line,
                p.elchi_state AS state, p.elchi_error AS error
           FROM checkout.sales_order o JOIN checkout.parcel p ON p.sales_order_id = o.id WHERE o.id = $1`,
        [id],
      )) as Array<Record<string, string | null>>
    )[0];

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
  }, 60_000);

  beforeEach(async () => {
    await db.query(
      `TRUNCATE checkout.problem_order_resolution, checkout.order_problem_signal, checkout.order_status_history,
        checkout.sales_order_item, checkout.parcel, checkout.sales_order RESTART IDENTITY CASCADE`,
    );
    sent.length = 0;
    emitted.length = 0;
    geoOk = true;
    queueDown = false;
    parcelResult = { ok: true, parcels: [{ seq: 1, action: 'ELCHI_UPDATED' }] };
  });

  afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
    if (lock) {
      await lock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
      await lock.end();
    }
  });

  it('TC3: qadoqlangan, Elchi’da yaratilgan — manzil saqlanadi, yorliqni qayta chop etish belgisi', async () => {
    const id = await addOrder('PACKED', 'CREATED');
    const result = await update(id);
    expect(result).toEqual({
      orderId: id,
      changed: true,
      previous: {
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: '4-mavze, 12-uy',
      },
      current: NEW,
      parcels: [{ seq: 1, action: 'ELCHI_UPDATED' }],
      reprintLabel: true,
      problemResolved: false,
    });
    expect(sent.at(-1)).toEqual({
      cmd: ORDER_ADDRESS_RPC.PARCEL_RECIPIENT,
      data: { orderId: id, recipient: NEW },
    });
    expect(await stored(id)).toMatchObject({
      district: '1726264',
      line: 'Turkiston ko‘chasi 27-uy',
      state: 'CREATED',
    });
    expect(emitted).toEqual([]);
  });

  it('TC2: rad etilgan posilka — yangi manzil bilan qayta yuboriladi; operator belgisi yopiladi', async () => {
    const id = await addOrder('CONFIRMED', 'FAILED');
    await db.query(
      `INSERT INTO checkout.order_problem_signal (order_id, reason, source, actor_id, actor_role, note, occurred_at)
       VALUES ($1, 'ADDRESS_INVALID', 'OPERATOR', 41, 'OPERATOR_LEAD', 'Tuman noto‘g‘ri', now() - interval '1 hour')`,
      [id],
    );
    parcelResult = { ok: true, parcels: [{ seq: 1, action: 'FAILED' }] };
    const result = await update(id);
    expect(result).toMatchObject({
      parcels: [{ seq: 1, action: 'RESENT' }],
      reprintLabel: false,
      problemResolved: true,
    });
    expect(await stored(id)).toMatchObject({ state: 'PENDING', error: null });
    expect(emitted).toHaveLength(1);
    expect(emitted[0].pattern).toBe(ORDER_EVENTS.STATUS_CHANGED);
    expect(emitted[0].event.recipient).toMatchObject({
      districtSoato: '1726264',
      addressLine: 'Turkiston ko‘chasi 27-uy',
    });
    const [resolution] = await db.query(
      `SELECT reason, note, resolved_by::text AS "by" FROM checkout.problem_order_resolution`,
    );
    expect(resolution).toEqual({
      reason: 'ADDRESS_INVALID',
      note: 'Manzil tuzatildi: Mijoz tumanni to‘g‘riladi',
      by: '9',
    });
    // belgi yo‘q — ikkinchi tuzatish yangi yozuv qo‘shmaydi
    await expect(
      update(id, { addressLine: 'Turkiston ko‘chasi 29-uy' }),
    ).resolves.toMatchObject({ problemResolved: false });
  });

  it('o‘zgarish yo‘q — integratsiya chaqirilmaydi', async () => {
    const id = await addOrder('PICKING', 'CREATED');
    const result = await update(id, {
      districtSoato: '1726266',
      addressLine: '4-mavze, 12-uy',
    });
    expect(result).toMatchObject({ changed: false, parcels: [] });
    expect(sent.map((s) => s.cmd)).toEqual(['integration.geo.resolve-address']);
  });

  it('rad etiladigan holatlar: topshirilgan, tur o‘zgarishi, noma’lum tuman, Elchi rad etdi, navbat jim — bizda o‘zgarmaydi', async () => {
    const handed = await addOrder('HANDED_TO_ELCHI', 'CREATED');
    await expect(update(handed)).rejects.toMatchObject({ status: 409 });

    const id = await addOrder('PACKED', 'CREATED');
    await expect(update(id, { whereDeliver: 'ADDRESS' })).rejects.toMatchObject(
      {
        status: 409,
      },
    );
    await expect(update(id, { whereDeliver: 'CENTER' })).resolves.toMatchObject(
      {
        changed: true,
      },
    );

    const other = await addOrder('PACKED', 'CREATED');
    geoOk = false;
    await expect(update(other)).rejects.toMatchObject({ status: 400 });
    geoOk = true;
    parcelResult = {
      ok: false,
      code: 'ELCHI_REFUSED',
      message: 'Filialga jo‘natilgan',
    };
    await expect(update(other)).rejects.toMatchObject({
      status: 409,
      response: { details: [{ field: 'parcel', code: 'ELCHI_REFUSED' }] },
    });
    parcelResult = {
      ok: false,
      code: 'ELCHI_UNAVAILABLE',
      message: 'Elchi jim',
    };
    await expect(update(other)).rejects.toMatchObject({ status: 503 });
    queueDown = true;
    await expect(update(other)).rejects.toMatchObject({ status: 503 });
    expect(await stored(other)).toMatchObject({
      district: '1726266',
      line: '4-mavze, 12-uy',
    });
    await expect(update(other, { reason: 'ok' })).rejects.toMatchObject({
      status: 400,
    });
    await expect(update('999999')).rejects.toMatchObject({ status: 404 });
  });
});
