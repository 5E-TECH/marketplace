import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  productSalesView,
  wholesalerAnalyticsTotal,
  wholesalerAnalyticsView,
} from '@app/common';
import { CHECKOUT_DB } from './database';
import { WholesalerSalesController } from './wholesaler-sales.controller';
import { WholesalerSalesService } from './wholesaler-sales.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** Boshqa checkout sxema speclari bilan bir xil qulf — ketma-ket. */
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;
const W = '15';
const OTHER = '16';
const P = '42';
const P2 = '43';
const TASHKENT = '1726';
const ANDIJON = '1703';
/** 2027-01-04 — dushanba; ikki Toshkent haftasi. */
const PERIOD = { from: '2027-01-04', to: '2027-01-17' };
/** 1-hafta ichida (Toshkent 2027-01-06 15:00) va 2-hafta ichida (2027-01-13 15:00). */
const WEEK1 = '2027-01-06T10:00:00.000Z';
const WEEK2 = '2027-01-13T10:00:00.000Z';

interface Line {
  productId?: string;
  /** Qator optovigi; null — eski qator (posilka optovigi). */
  wholesalerId?: string | null;
}

interface Step {
  to: string;
  accepted?: boolean;
}

/**
 * BE-99 (OPT-5) haqiqiy PostgreSQL da: optovik tahlili — mahsulot kartasi «Sotuv» (BE-25) kogortasi viloyat × Toshkent
 * haftasi kesimida. Asosiy talab: kataklar yig‘indisi `productOrders` (`:id/sales`) bilan aynan bir xil.
 */
describeWithPostgres(
  'BE-99: optovik sotuv tahlili — checkout kataklari (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let db: DataSource;
    let service: WholesalerSalesService;
    let seq = 0;

    const addOrder = async (
      status: string,
      options: {
        region?: string;
        createdAt?: string;
        lines?: Line[];
        parcelShop?: string;
        legacy?: boolean;
        history?: Step[];
      } = {},
    ): Promise<string> => {
      const parcelShop = options.parcelShop ?? W;
      const legacy = options.legacy === true;
      const createdAt = options.createdAt ?? WEEK1;
      const leadId = String(9900 + ++seq);
      const [order] = (await db.query(
        `INSERT INTO checkout.sales_order
           (customer_id, buyer_name, status, payment_method, total_amount, delivery_fee, delivery_address,
            where_deliver, source, lead_id, stream_id, affiliate_id, wholesaler_id, customer_phone, region_soato,
            district_soato, delivery_mode, delivery_shown, delivery_cost, delivery_embedded, weight_grams, cod_amount,
            created_at, updated_at)
         VALUES ($1, 'Aziza', $2, 'COD', 292000, 30000, '4-mavze, 12-uy', 'CENTER', $3, $4, $5, $6, $7, $8, $9,
                 $10, $11, $12, $13, $14, $15, $16, $17, $17)
         RETURNING id::text AS id`,
        [
          legacy ? '1' : null,
          status,
          legacy ? null : 'LANDING',
          legacy ? null : leadId,
          legacy ? null : '301',
          legacy ? null : '77',
          legacy ? null : parcelShop,
          legacy ? null : '+998901234567',
          legacy ? null : (options.region ?? TASHKENT),
          legacy ? null : `${options.region ?? TASHKENT}266`,
          legacy ? null : 'PARTIAL',
          legacy ? null : 30000,
          legacy ? null : 40000,
          legacy ? null : 10000,
          legacy ? null : 300,
          legacy ? null : 292000,
          createdAt,
        ],
      )) as Array<{ id: string }>;
      const [parcel] = (await db.query(
        `INSERT INTO checkout.parcel (sales_order_id, shop_id, subtotal, cod_amount, delivery_fee)
         VALUES ($1, $2, 262000, 292000, 30000) RETURNING id::text AS id`,
        [order.id, parcelShop],
      )) as Array<{ id: string }>;
      for (const line of options.lines ?? [{}]) {
        const productId = line.productId ?? P;
        await db.query(
          `INSERT INTO checkout.sales_order_item
             (sales_order_seller_id, product_id, product_name, variant_id, quantity, unit_price, line_total,
              wholesaler_id, is_upsell)
           VALUES ($1, $2, 'Mahsulot', $3, 1, 262000, 262000, $4, $5)`,
          [
            parcel.id,
            productId,
            String(Number(productId) + 800),
            line.wholesalerId === undefined ? parcelShop : line.wholesalerId,
            (line.wholesalerId ?? parcelShop) !== parcelShop,
          ],
        );
      }
      let from: string | null = null;
      for (const step of [
        { to: 'CONFIRMED' } as Step,
        ...(options.history ?? []),
      ]) {
        const accepted = step.accepted ?? true;
        await db.query(
          `INSERT INTO checkout.order_status_history (order_id, from_status, to_status, accepted, actor_type, created_at)
           VALUES ($1, $2, $3, $4, 'ELCHI', $5)`,
          [order.id, from, step.to, accepted, createdAt],
        );
        if (accepted) from = step.to;
      }
      return order.id;
    };
    const steps = (...to: string[]): Step[] => to.map((s) => ({ to: s }));
    const SHIPPED = steps('PICKING', 'PACKED', 'HANDED_TO_ELCHI', 'IN_TRANSIT');
    const DELIVERY = [...SHIPPED, { to: 'DELIVERED' }];
    const REFUSAL = [...SHIPPED, { to: 'REFUSED' }];

    const analytics = (
      over: Partial<{
        wholesalerId: string;
        productIds: string[];
        from: string;
        to: string;
      }> = {},
    ) =>
      service.analyticsOrders({
        wholesalerId: W,
        productIds: [P],
        ...PERIOD,
        ...over,
      });
    const sales = (
      over: Partial<
        Record<'wholesalerId' | 'productId' | 'from' | 'to', string>
      > = {},
    ) =>
      service.productOrders({
        wholesalerId: W,
        productId: P,
        ...PERIOD,
        ...over,
      });

    /**
     * TC1 fixture: Toshkentda 8 yetkazildi (har xil «yetkazilgan» holat, yetkazilgandan keyin qaytarilgani ham), 2 rad
     * (biri qaytish yo‘lida); Andijonda yo‘lda, omborda, bekor va bitta yetkazilgan. Ikki haftaga bo‘lingan.
     */
    const seedTc1 = async () => {
      for (const [status, at] of [
        ['DELIVERED', WEEK1],
        ['DELIVERED', WEEK1],
        ['REMITTED', WEEK1],
        ['SETTLED', WEEK1],
        ['RETURN_REQUESTED', WEEK2],
        ['DELIVERED', WEEK2],
        ['SETTLED', WEEK2],
      ] as const)
        await addOrder(status, { createdAt: at, history: DELIVERY });
      // yetkazilgandan keyin mijoz qaytargan — yetkazilgan
      await addOrder('RETURNING', {
        createdAt: WEEK2,
        history: [...DELIVERY, ...steps('RETURN_REQUESTED', 'RETURNING')],
      });
      await addOrder('REFUSED', { createdAt: WEEK1, history: REFUSAL });
      // rad etilgan posilka qaytish yo‘lida — rad
      await addOrder('RETURNED_GRADED', {
        createdAt: WEEK2,
        history: [...REFUSAL, ...steps('RETURNING', 'RETURNED_GRADED')],
      });
      await addOrder('IN_TRANSIT', {
        region: ANDIJON,
        createdAt: WEEK1,
        history: SHIPPED,
      });
      await addOrder('PACKED', { region: ANDIJON, createdAt: WEEK2 });
      await addOrder('CANCELLED', {
        region: ANDIJON,
        createdAt: WEEK2,
        history: steps('CANCELLED'),
      });
      await addOrder('DELIVERED', {
        region: ANDIJON,
        createdAt: WEEK2,
        history: DELIVERY,
      });
    };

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
      service = new WholesalerSalesService(db);
    }, 30_000);

    beforeEach(async () => {
      await db.query(
        `TRUNCATE checkout.order_status_history, checkout.sales_order_item, checkout.parcel, checkout.sales_order
         RESTART IDENTITY CASCADE`,
      );
      seq = 0;
    });

    afterAll(async () => {
      if (db?.isInitialized) await db.destroy();
      if (lock) {
        await lock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
        await lock.end();
      }
    });

    it('TC1: Toshkentda 8 yetkazildi, 2 rad → 80%; kataklar viloyat × hafta, faqat son (mijoz maydoni yo‘q)', async () => {
      await seedTc1();
      const { cells } = await analytics();
      expect(cells).toEqual([
        {
          regionSoato: ANDIJON,
          week: '2027-01-04',
          orders: 1,
          delivered: 0,
          refused: 0,
          warehouse: 0,
          transit: 1,
          cancelled: 0,
        },
        {
          regionSoato: TASHKENT,
          week: '2027-01-04',
          orders: 5,
          delivered: 4,
          refused: 1,
          warehouse: 0,
          transit: 0,
          cancelled: 0,
        },
        {
          regionSoato: ANDIJON,
          week: '2027-01-11',
          orders: 3,
          delivered: 1,
          refused: 0,
          warehouse: 1,
          transit: 0,
          cancelled: 1,
        },
        {
          regionSoato: TASHKENT,
          week: '2027-01-11',
          orders: 5,
          delivered: 4,
          refused: 1,
          warehouse: 0,
          transit: 0,
          cancelled: 0,
        },
      ]);
      const view = wholesalerAnalyticsView({
        period: PERIOD,
        productId: P,
        cells,
        operatorRejects: [],
        regionName: () => null,
        generatedAt: new Date(),
        refreshAt: new Date(),
      });
      expect(view.regions[0]).toMatchObject({
        regionSoato: TASHKENT,
        delivered: 8,
        refused: 2,
        saleRate: 80,
      });
    });

    it('sonlar `:id/sales` bilan bir xil: kataklar yig‘indisi = productOrders (hamma holat, qaytish yo‘li, davr chegarasi)', async () => {
      await seedTc1();
      // davrdan tashqari (Toshkent 2027-01-03 23:59:59 va 2027-01-18 00:00) — ikkalasida ham kirmaydi
      await addOrder('DELIVERED', {
        createdAt: '2027-01-03T18:59:59.999Z',
        history: DELIVERY,
      });
      await addOrder('REFUSED', {
        createdAt: '2027-01-17T19:00:00.000Z',
        history: REFUSAL,
      });
      const { cells } = await analytics();
      const productOrders = await sales();
      expect(wholesalerAnalyticsTotal(cells)).toEqual(productOrders);
      expect(productOrders).toEqual({
        orders: 14,
        delivered: 9,
        refused: 2,
        inProgress: { warehouse: 1, transit: 1 },
        cancelled: 1,
      });
      // gateway ko‘rinishlari: sotilish foizi ham bir xil
      const credit = {
        credited: { amount: 0, units: 0, unitPrice: null, reversedOrders: [] },
        lifetime: { units: 0, amount: 0 },
      };
      const view = wholesalerAnalyticsView({
        period: PERIOD,
        productId: P,
        cells,
        operatorRejects: [],
        regionName: () => null,
        generatedAt: new Date(),
        refreshAt: new Date(),
      });
      expect(view.total.saleRate).toBe(
        productSalesView(PERIOD, productOrders, credit, null).saleRate,
      );
      expect(view.total.saleRate).toBe(82);
      // boshqa davrlarda ham (bir kun, bir hafta)
      for (const period of [
        { from: '2027-01-06', to: '2027-01-06' },
        { from: '2027-01-11', to: '2027-01-17' },
        { from: '2027-01-01', to: '2027-01-31' },
      ])
        expect(
          wholesalerAnalyticsTotal((await analytics(period)).cells),
        ).toEqual(await sales(period));
    });

    it('hafta — Toshkent dushanbasi (UTC+5): yakshanba 23:59:59 — oldingi hafta, dushanba 00:00 — keyingisi', async () => {
      await addOrder('CONFIRMED', { createdAt: '2027-01-10T18:59:59.999Z' });
      await addOrder('PICKING', { createdAt: '2027-01-10T19:00:00.000Z' });
      const { cells } = await analytics();
      expect(cells.map((c) => [c.week, c.orders, c.warehouse])).toEqual([
        ['2027-01-04', 1, 1],
        ['2027-01-11', 1, 1],
      ]);
    });

    it('bir necha mahsulot: buyurtma bir marta; har mahsulotda productOrders bilan bir xil; boshqa optovik va eski buyurtma kirmaydi', async () => {
      // ikkala mahsulot bitta buyurtmada
      await addOrder('DELIVERED', {
        lines: [{}, { productId: P2 }],
        history: DELIVERY,
      });
      await addOrder('REFUSED', {
        lines: [{ productId: P2 }],
        history: REFUSAL,
      });
      // boshqa optovik posilkasi, shu optovikning upsell qatori — kiradi
      await addOrder('IN_TRANSIT', {
        lines: [{ productId: '99' }, { productId: P2, wholesalerId: W }],
        parcelShop: OTHER,
        region: ANDIJON,
        history: SHIPPED,
      });
      // o‘z posilkasi, mahsulot qatori — boshqa optovikniki — kirmaydi
      await addOrder('DELIVERED', {
        lines: [{ productId: '44' }, { wholesalerId: OTHER }],
        history: DELIVERY,
      });
      await addOrder('DELIVERED', { legacy: true });
      await addOrder('DELIVERED', { parcelShop: OTHER, history: DELIVERY });

      const both = wholesalerAnalyticsTotal(
        (await analytics({ productIds: [P, P2] })).cells,
      );
      expect(both).toEqual({
        orders: 3,
        delivered: 1,
        refused: 1,
        inProgress: { warehouse: 0, transit: 1 },
        cancelled: 0,
      });
      for (const productId of [P, P2])
        expect(
          wholesalerAnalyticsTotal(
            (await analytics({ productIds: [productId] })).cells,
          ),
        ).toEqual(await sales({ productId }));
      // boshqa optovik o‘z kogortasini ko‘radi
      expect(
        wholesalerAnalyticsTotal(
          (await analytics({ wholesalerId: OTHER, productIds: [P] })).cells,
        ),
      ).toEqual(await sales({ wholesalerId: OTHER }));
    });

    it('noto‘g‘ri kirish — 400 details (RPC controller orqali), baza so‘ralmaydi', async () => {
      const controller = new WholesalerSalesController(service);
      const query = jest.spyOn(db, 'query');
      const ok = { wholesalerId: W, productIds: [P], ...PERIOD };
      for (const [over, field] of [
        [{ wholesalerId: 'x' }, 'wholesalerId'],
        [{ productIds: [] }, 'productIds'],
        [{ productIds: ['1', 'x'] }, 'productIds'],
        [{ from: '2027-02-30' }, 'from'],
        [{ from: '2027-01-18' }, 'from'],
        [{ from: '2026-01-01' }, 'to'],
      ] as Array<[Record<string, unknown>, string]>)
        await expect(
          controller.analyticsOrders({ ...ok, ...over } as never),
        ).rejects.toMatchObject({
          status: 400,
          response: { details: [{ field }] },
        });
      expect(query).not.toHaveBeenCalled();
      query.mockRestore();
    });

    it('mahsulotlar ro‘yxati bilan ham qatorlar indeks bilan topiladi', async () => {
      const plan = await db.transaction(async (manager) => {
        await manager.query('SET LOCAL enable_seqscan = off');
        return (await manager.query(
          `EXPLAIN SELECT i.id FROM checkout.sales_order_item i WHERE i.product_id = ANY($1::bigint[])`,
          [[P, P2]],
        )) as Array<{ 'QUERY PLAN': string }>;
      });
      expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain(
        'idx_checkout_sales_order_item_product',
      );
    });
  },
);
