import { Client } from 'pg';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import { ClientProxy } from '@nestjs/microservices';
import { addLeadOrder, FixtureOrder, PATH } from '../test/lead-order.fixture';
import { CHECKOUT_DB } from './database';
import { WholesalerOrdersController } from './wholesaler-orders.controller';
import { WholesalerOrdersService } from './wholesaler-orders.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;
const W = '15';
const OTHER = '16';
const DAY = '2027-01-10T10:00:00.000Z'; // Toshkent 2027-01-10 15:00

/** Integration geo keshi: viloyat va tuman (tuman javobga chiqmasligi tekshiriladi). */
const geo = {
  send: jest.fn(() =>
    of([
      {
        satoCode: '1726',
        name: 'Toshkent shahri',
        districts: [{ satoCode: '1726266', name: 'Chilonzor tumani' }],
      },
      { satoCode: '1718', name: 'Samarqand viloyati', districts: [] },
    ]),
  ),
};

/**
 * BE-61 (TZ 6.9 OPT-3) haqiqiy PostgreSQL da: optovik kabineti «Buyurtmalar» va «Qaytganlar» — checkout qismi.
 */
describeWithPostgres(
  'BE-61: optovik buyurtmalari va qaytganlari — checkout (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let db: DataSource;
    let service: WholesalerOrdersService;
    let seq = 0;

    const add = (
      status: keyof typeof PATH,
      over: Partial<FixtureOrder> = {},
    ) => {
      const real = status.startsWith('REFUSED_')
        ? status.slice('REFUSED_'.length) === 'GRADED'
          ? 'RETURNED_GRADED'
          : 'RETURNING'
        : status.startsWith('CUSTOMER_')
          ? status === 'CUSTOMER_GRADED'
            ? 'RETURNED_GRADED'
            : 'RETURNING'
          : status;
      return addLeadOrder(
        db,
        {
          shop: W,
          status: real,
          createdAt: DAY,
          history: PATH[status](over.createdAt ?? DAY),
          ...over,
        },
        ++seq,
      );
    };
    const orders = (over: Record<string, unknown> = {}) =>
      service.orders({ wholesalerId: W, ...over });
    const returns = (over: Record<string, unknown> = {}) =>
      service.returns({ wholesalerId: W, ...over });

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
      service = new WholesalerOrdersService(db, geo as unknown as ClientProxy);
    }, 30_000);

    beforeEach(async () => {
      await db.query(
        `TRUNCATE checkout.order_status_history, checkout.sales_order_item, checkout.parcel, checkout.sales_order
         RESTART IDENTITY CASCADE`,
      );
      seq = 0;
      geo.send.mockClear();
    });

    afterAll(async () => {
      if (db?.isInitialized) await db.destroy();
      if (lock) {
        await lock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
        await lock.end();
      }
    });

    it('TC1: optovik tovari bor 3 buyurtma → ro‘yxatda 3, holatlari to‘g‘ri (yangisi tepada)', async () => {
      const a = await add('PACKED', { createdAt: '2027-01-08T10:00:00.000Z' });
      const b = await add('IN_TRANSIT', {
        createdAt: '2027-01-09T10:00:00.000Z',
      });
      const c = await add('DELIVERED', {
        createdAt: '2027-01-10T10:00:00.000Z',
        lines: [{ quantity: 2, basePrice: 140000 }],
        regionSoato: '1718',
      });
      const page = await orders();
      expect(page.total).toBe(3);
      expect(
        page.items.map((r) => [r.orderNumber, r.status, r.orderStatus]),
      ).toEqual([
        [`L-${c}`, 'DELIVERED', 'DELIVERED'],
        [`L-${b}`, 'TRANSIT', 'IN_TRANSIT'],
        [`L-${a}`, 'WAREHOUSE', 'PACKED'],
      ]);
      expect(page.items[0]).toEqual({
        orderId: c,
        orderNumber: `L-${c}`,
        createdAt: '2027-01-10T10:00:00.000Z',
        productId: '42',
        productName: 'Mahsulot 42',
        quantity: 2,
        regionName: 'Samarqand viloyati',
        status: 'DELIVERED',
        orderStatus: 'DELIVERED',
        amount: 280000,
      });
      expect(page.counts).toEqual({
        ALL: 3,
        WAREHOUSE: 1,
        TRANSIT: 1,
        DELIVERED: 1,
        REFUSED: 0,
        RETURNED: 0,
        CANCELLED: 0,
      });
      expect(page.units.DELIVERED).toBe(2);
      expect(geo.send).toHaveBeenCalledTimes(1);
    });

    it('TC2: javobda mijoz ismi, telefoni, manzili va tumani yo‘q — faqat viloyat', async () => {
      await add('DELIVERED');
      await add('REFUSED');
      const text = JSON.stringify([await orders(), await returns()]);
      for (const secret of [
        'Aziza',
        '+998901234567',
        '901234567',
        'Navoiy',
        '12-uy',
        '1726266',
        'Chilonzor',
        'buyer',
        'phone',
        'address',
        'district',
      ])
        expect(text).not.toContain(secret);
      expect(text).toContain('Toshkent shahri');
    });

    it('TC3: boshqa optovik buyurtmasi ko‘rinmaydi; upsell aralash buyurtmada faqat o‘z qatori va puli', async () => {
      await add('DELIVERED', { shop: OTHER });
      // boshqa optovik buyurtmasiga W ning upsell qatori (W ga — faqat shu qator)
      const mixed = await add('DELIVERED', {
        shop: OTHER,
        lines: [
          { productId: '77', quantity: 1, basePrice: 300000 },
          {
            productId: '42',
            quantity: 2,
            basePrice: 140000,
            wholesalerId: W,
          },
        ],
      });
      // W buyurtmasida boshqa optovikning upsell qatori — W ga kirmaydi
      const own = await add('DELIVERED', {
        lines: [
          { productId: '42', quantity: 1 },
          { productId: '77', quantity: 3, wholesalerId: OTHER },
        ],
      });
      const page = await orders();
      expect(
        page.items.map((r) => [r.orderId, r.productId, r.quantity, r.amount]),
      ).toEqual([
        [own, '42', 1, 140000],
        [mixed, '42', 2, 280000],
      ]);
      expect(page.units.DELIVERED).toBe(3);
      const other = await service.orders({ wholesalerId: OTHER });
      expect(other.items.map((r) => [r.orderId, r.productId])).toEqual([
        [own, '77'],
        [mixed, '77'],
        ['1', '42'],
      ]);
      // mahsulot filtri — boshqa optovik mahsuloti bo‘sh
      expect((await orders({ productId: '77' })).items).toEqual([]);
    });

    it('yorliqlar: qaytish yo‘li holat jurnali bo‘yicha — mijoz olmagani REFUSED, mijoz qaytargani RETURNED; counts/units har kalit', async () => {
      await add('CONFIRMED');
      await add('PICKING');
      await add('HANDED_TO_ELCHI');
      await add('REMITTED');
      await add('SETTLED');
      await add('RETURN_REQUESTED');
      await add('REFUSED');
      await add('REFUSED_RETURNING');
      await add('REFUSED_GRADED');
      await add('CUSTOMER_RETURNING');
      await add('CUSTOMER_GRADED', { lines: [{ quantity: 2 }] });
      await add('CANCELLED');
      const page = await orders();
      expect(page.counts).toEqual({
        ALL: 12,
        WAREHOUSE: 2,
        TRANSIT: 1,
        DELIVERED: 3,
        REFUSED: 3,
        RETURNED: 2,
        CANCELLED: 1,
      });
      expect(page.units).toEqual({
        ALL: 13,
        WAREHOUSE: 2,
        TRANSIT: 1,
        DELIVERED: 3,
        REFUSED: 3,
        RETURNED: 3,
        CANCELLED: 1,
      });
      const refused = await orders({ status: 'REFUSED' });
      expect(refused.total).toBe(3);
      expect(refused.items.map((r) => r.orderStatus).sort()).toEqual([
        'REFUSED',
        'RETURNED_GRADED',
        'RETURNING',
      ]);
      // yorliq tanlansa ham counts — yorliqsiz
      expect(refused.counts.ALL).toBe(12);
      const returned = await orders({ status: 'RETURNED' });
      expect(returned.items.map((r) => r.orderStatus).sort()).toEqual([
        'RETURNED_GRADED',
        'RETURNING',
      ]);
    });

    it('davr (buyurtma sanasi, Toshkent kunlari) va sahifalash; manbasiz eski buyurtma kirmaydi', async () => {
      // Toshkent 2027-01-07 23:30 — davrdan oldin; 2027-01-08 00:30 — ichida
      await add('CONFIRMED', { createdAt: '2027-01-07T18:30:00.000Z' });
      const first = await add('CONFIRMED', {
        createdAt: '2027-01-07T19:30:00.000Z',
      });
      const last = await add('CONFIRMED', {
        createdAt: '2027-01-14T18:59:00.000Z',
      });
      await add('CONFIRMED', { createdAt: '2027-01-14T19:00:00.000Z' });
      await add('CONFIRMED', { legacy: true });
      const period = await orders({ from: '2027-01-08', to: '2027-01-14' });
      expect(period.items.map((r) => r.orderId)).toEqual([last, first]);
      expect((await orders({ from: '2027-01-15' })).total).toBe(1);
      expect((await orders({ to: '2027-01-07' })).total).toBe(1);
      const p1 = await orders({ limit: 3, page: 1 });
      const p2 = await orders({ limit: 3, page: 2 });
      expect(p1.items).toHaveLength(3);
      expect(p2.items).toHaveLength(1);
      expect(p1.total).toBe(4);
      expect(
        new Set([...p1.items, ...p2.items].map((r) => r.orderId)).size,
      ).toBe(4);
    });

    it('narx nusxasi yo‘q eski qator — summa null; geo javob bermasa — viloyat null, ro‘yxat ochiladi', async () => {
      await add('DELIVERED', { lines: [{ basePrice: null }] });
      geo.send.mockImplementationOnce(() =>
        throwError(() => new Error('geo yo‘q')),
      );
      const [row] = (await orders()).items;
      expect(row.amount).toBeNull();
      expect(row.regionName).toBeNull();
    });

    it('ichki RPC kirishi: noto‘g‘ri optovik, yorliq, davr, sahifa — 400 details', async () => {
      await expect(service.orders({ wholesalerId: 'x' })).rejects.toMatchObject(
        { response: { details: [{ field: 'wholesalerId' }] } },
      );
      for (const [over, field] of [
        [{ status: 'SOLD' }, 'status'],
        [{ from: '2027-02-30' }, 'from'],
        [{ from: '2027-01-10', to: '2027-01-09' }, 'from'],
        [{ limit: 101 }, 'limit'],
        [{ page: 0 }, 'page'],
        [{ productId: '-1' }, 'productId'],
      ] as const)
        await expect(orders(over)).rejects.toMatchObject({
          response: { details: [{ field }] },
        });
      await expect(returns({ kind: 'X' })).rejects.toMatchObject({
        response: { details: [{ field: 'kind' }] },
      });
    });

    it('qaytganlar: mijoz olmagani va mijoz qaytargani — bosqich, qaytish yo‘liga kirgan vaqt, summa, variantlar', async () => {
      await add('DELIVERED');
      await add('RETURN_REQUESTED');
      const atCourier = await add('REFUSED', {
        history: PATH.REFUSED('2027-01-11T09:00:00.000Z'),
      });
      const sorting = await add('REFUSED_RETURNING', {
        history: PATH.REFUSED_RETURNING('2027-01-12T09:00:00.000Z'),
      });
      const graded = await add('CUSTOMER_GRADED', {
        lines: [
          { productId: '42', variantId: '901', quantity: 1 },
          { productId: '42', variantId: '902', quantity: 1 },
          { productId: '77', quantity: 1, wholesalerId: OTHER },
        ],
        history: [
          ...PATH.RETURN_REQUESTED('2027-01-09T09:00:00.000Z'),
          { to: 'RETURNING', at: '2027-01-13T09:00:00.000Z' },
          { to: 'RETURNED_GRADED', at: '2027-01-14T09:00:00.000Z' },
        ],
      });
      await add('REFUSED', { shop: OTHER });
      const page = await returns();
      expect(page.counts).toEqual({ ALL: 3, REFUSED: 2, CUSTOMER_RETURN: 1 });
      expect(page.items).toEqual([
        {
          orderId: graded,
          orderNumber: `L-${graded}`,
          kind: 'CUSTOMER_RETURN',
          stage: 'SORTED',
          returnedAt: '2027-01-13T09:00:00.000Z',
          productId: '42',
          productName: 'Mahsulot 42',
          quantity: 2,
          regionName: 'Toshkent shahri',
          amount: 280000,
          variantIds: ['901', '902'],
        },
        expect.objectContaining({
          orderId: sorting,
          kind: 'REFUSED',
          stage: 'SORTING',
          returnedAt: '2027-01-12T09:00:00.000Z',
          amount: null,
        }),
        expect.objectContaining({
          orderId: atCourier,
          kind: 'REFUSED',
          stage: 'AT_COURIER',
          returnedAt: '2027-01-11T09:00:00.000Z',
          amount: null,
        }),
      ]);
      const customer = await returns({ kind: 'CUSTOMER_RETURN' });
      expect(customer.items.map((r) => r.orderId)).toEqual([graded]);
      expect(customer.total).toBe(1);
      // davr — qaytish yo‘liga kirgan kun (Toshkent)
      const day = await returns({ from: '2027-01-12', to: '2027-01-12' });
      expect(day.items.map((r) => r.orderId)).toEqual([sorting]);
      expect(day.counts.ALL).toBe(1);
    });

    it('controller ichki RPC larni servisga uzatadi', async () => {
      await add('CONFIRMED');
      const controller = new WholesalerOrdersController(service);
      await expect(controller.list({ wholesalerId: W })).resolves.toMatchObject(
        { total: 1 },
      );
      await expect(
        controller.returns({ wholesalerId: W }),
      ).resolves.toMatchObject({ total: 0 });
    });
  },
);
