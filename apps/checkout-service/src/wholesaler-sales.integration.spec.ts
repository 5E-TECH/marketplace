import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { CHECKOUT_DB } from './database';
import { WarehouseReturnsService } from './warehouse-returns.service';
import { WholesalerSalesController } from './wholesaler-sales.controller';
import { WholesalerSalesService } from './wholesaler-sales.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;
const W = '15';
const OTHER = '16';
const P = '42';
const PERIOD = { from: '2027-01-08', to: '2027-01-14' };
/** Davr ichidagi vaqt (Toshkent 2027-01-10 15:00). */
const IN = '2027-01-10T10:00:00.000Z';

interface Line {
  productId?: string;
  /** Variant; berilmasa — mahsulot + 800. */
  variantId?: string;
  quantity?: number;
  /** Qator optovigi; null — eski qator (posilka optovigi olinadi). */
  wholesalerId?: string | null;
}

interface Step {
  to: string;
  accepted?: boolean;
  /** Jurnal vaqti; berilmasa — buyurtma yaratilgan vaqt. Qabul qilingan oxirgisi — buyurtma `updated_at`. */
  at?: string;
}

/**
 * BE-25 (FE-23 §7) haqiqiy PostgreSQL da: mahsulot kartasi «Sotuv» — davrda tasdiqlangan lid buyurtmalari (shu
 * optovik qatori bor), hozirgi holat bo‘yicha guruhlar; qaytish yo‘li holat jurnali bilan ajratiladi.
 */
describeWithPostgres(
  'BE-25: optovik mahsulot sotuvi — checkout kogortasi (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let db: DataSource;
    let service: WholesalerSalesService;
    let seq = 0;

    /**
     * Lid buyurtmasi (yaratilgan vaqt — `createdAt`), bitta posilka (optovigi `parcelShop`), qatorlar va holat jurnali
     * (`history`). `legacy` — manbasiz eski buyurtma.
     */
    const addOrder = async (
      status: string,
      lines: Line[] = [{}],
      options: {
        parcelShop?: string;
        legacy?: boolean;
        createdAt?: string;
        history?: Step[];
      } = {},
    ): Promise<string> => {
      const parcelShop = options.parcelShop ?? W;
      const legacy = options.legacy === true;
      const leadId = String(7000 + ++seq);
      const [order] = (await db.query(
        `INSERT INTO checkout.sales_order
           (customer_id, buyer_name, status, payment_method, total_amount, delivery_fee, delivery_address,
            where_deliver, source, lead_id, stream_id, affiliate_id, wholesaler_id, customer_phone, region_soato,
            district_soato, delivery_mode, delivery_shown, delivery_cost, delivery_embedded, weight_grams, cod_amount,
            created_at)
         VALUES ($1, 'Aziza', $2, 'COD', 292000, 30000, '4-mavze, 12-uy', 'CENTER', $3, $4, $5, $6, $7, $8, $9,
                 $10, $11, $12, $13, $14, $15, $16, $17)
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
          legacy ? null : '1726',
          legacy ? null : '1726266',
          legacy ? null : 'PARTIAL',
          legacy ? null : 30000,
          legacy ? null : 40000,
          legacy ? null : 10000,
          legacy ? null : 300,
          legacy ? null : 292000,
          options.createdAt ?? IN,
        ],
      )) as Array<{ id: string }>;
      const [parcel] = (await db.query(
        `INSERT INTO checkout.parcel (sales_order_id, shop_id, subtotal, cod_amount, delivery_fee)
         VALUES ($1, $2, 262000, 292000, 30000) RETURNING id::text AS id`,
        [order.id, parcelShop],
      )) as Array<{ id: string }>;
      for (const line of lines) {
        const productId = line.productId ?? P;
        await db.query(
          `INSERT INTO checkout.sales_order_item
             (sales_order_seller_id, product_id, product_name, variant_id, quantity, unit_price, line_total,
              wholesaler_id, is_upsell)
           VALUES ($1, $2, 'Mahsulot', $3, $4, 262000, 262000, $5, $6)`,
          [
            parcel.id,
            productId,
            line.variantId ?? String(Number(productId) + 800),
            line.quantity ?? 1,
            line.wholesalerId === undefined ? parcelShop : line.wholesalerId,
            (line.wholesalerId ?? parcelShop) !== parcelShop,
          ],
        );
      }
      let from: string | null = null;
      let updatedAt = options.createdAt ?? IN;
      for (const step of [
        { to: 'CONFIRMED' } as Step,
        ...(options.history ?? []),
      ]) {
        const accepted = step.accepted ?? true;
        const at = step.at ?? options.createdAt ?? IN;
        await db.query(
          `INSERT INTO checkout.order_status_history (order_id, from_status, to_status, accepted, actor_type, created_at)
           VALUES ($1, $2, $3, $4, 'SYSTEM', $5)`,
          [order.id, from, step.to, accepted, at],
        );
        if (accepted) {
          from = step.to;
          updatedAt = at;
        }
      }
      // o‘tish buyurtmani shu tranzaksiyada yangilaydi (`applyTransition`)
      await db.query(
        `UPDATE checkout.sales_order SET updated_at = $2 WHERE id = $1`,
        [order.id, updatedAt],
      );
      return order.id;
    };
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
    const steps = (...to: string[]): Step[] => to.map((s) => ({ to: s }));
    const REFUSAL = steps(
      'PICKING',
      'PACKED',
      'HANDED_TO_ELCHI',
      'IN_TRANSIT',
      'REFUSED',
    );
    const DELIVERY = steps(
      'PICKING',
      'PACKED',
      'HANDED_TO_ELCHI',
      'IN_TRANSIT',
      'DELIVERED',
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

    it('hozirgi holat bo‘yicha guruhlar: omborda, yo‘lda, yetkazilgan, rad, bekor — yig‘indisi orders', async () => {
      for (const status of ['CONFIRMED', 'PICKING', 'PACKED'])
        await addOrder(status);
      for (const status of ['HANDED_TO_ELCHI', 'IN_TRANSIT'])
        await addOrder(status);
      for (const status of [
        'DELIVERED',
        'REMITTED',
        'SETTLED',
        'RETURN_REQUESTED',
      ])
        await addOrder(status, [{}], { history: DELIVERY });
      await addOrder('REFUSED', [{}], { history: REFUSAL });
      await addOrder('CANCELLED', [{}], { history: steps('CANCELLED') });

      await expect(sales()).resolves.toEqual({
        orders: 11,
        delivered: 4,
        refused: 1,
        inProgress: { warehouse: 3, transit: 2 },
        cancelled: 1,
      });
    });

    it('qaytish yo‘li: rad etilgan posilka (jurnalda REFUSED) — rad; yetkazilgandan keyin mijoz qaytargani — yetkazilgan', async () => {
      // rad → qaytmoqda → saralangan
      await addOrder('RETURNING', [{}], {
        history: [...REFUSAL, { to: 'RETURNING' }],
      });
      await addOrder('RETURNED_GRADED', [{}], {
        history: [...REFUSAL, ...steps('RETURNING', 'RETURNED_GRADED')],
      });
      // yetkazildi → qaytarish so‘raldi → tasdiqlandi (BE-44) → saralangan
      await addOrder('RETURNING', [{}], {
        history: [...DELIVERY, ...steps('RETURN_REQUESTED', 'RETURNING')],
      });
      await addOrder('RETURNED_GRADED', [{}], {
        history: [
          ...DELIVERY,
          ...steps(
            'REMITTED',
            'RETURN_REQUESTED',
            'RETURNING',
            'RETURNED_GRADED',
          ),
        ],
      });
      // yetkazilgandan keyin Elchi «cancelled» — o‘tish rad etilgan (accepted=false), mijoz qaytargan — yetkazilgan
      await addOrder('RETURNING', [{}], {
        history: [
          ...DELIVERY,
          { to: 'REFUSED', accepted: false },
          ...steps('RETURN_REQUESTED', 'RETURNING'),
        ],
      });

      await expect(sales()).resolves.toEqual({
        orders: 5,
        delivered: 3,
        refused: 2,
        inProgress: { warehouse: 0, transit: 0 },
        cancelled: 0,
      });
    });

    it('bir buyurtma bir marta (mahsulot ikki qatorda); boshqa mahsulot, eski (manbasiz) buyurtma va boshqa optovik sanalmaydi', async () => {
      await addOrder('DELIVERED', [{ quantity: 2 }, { quantity: 1 }]);
      await addOrder('DELIVERED', [{ productId: '43' }]);
      await addOrder('DELIVERED', [{}], { legacy: true });
      await addOrder('DELIVERED', [{}], { parcelShop: OTHER });

      await expect(sales()).resolves.toMatchObject({
        orders: 1,
        delivered: 1,
      });
      await expect(sales({ productId: '43' })).resolves.toMatchObject({
        orders: 1,
      });
      await expect(sales({ productId: '44' })).resolves.toEqual({
        orders: 0,
        delivered: 0,
        refused: 0,
        inProgress: { warehouse: 0, transit: 0 },
        cancelled: 0,
      });
    });

    it('aralash buyurtma: qator optovigi hal qiladi — boshqa optovik posilkasidagi o‘z upsell qatori kiradi, o‘z posilkasidagi boshqa optovik qatori kirmaydi; eski qatorda posilka optovigi', async () => {
      // o‘z posilkasi, mahsulot qatori — boshqa optovikniki (upsell)
      await addOrder('DELIVERED', [
        { productId: '43' },
        { wholesalerId: OTHER },
      ]);
      // boshqa optovik posilkasi, shu optovikning upsell qatori
      await addOrder('IN_TRANSIT', [{ productId: '99' }, { wholesalerId: W }], {
        parcelShop: OTHER,
      });
      // eski qator (wholesaler_id yo‘q) — posilka optovigi
      await addOrder('PACKED', [{ wholesalerId: null }]);
      await addOrder('CANCELLED', [{ wholesalerId: null }], {
        parcelShop: OTHER,
      });

      await expect(sales()).resolves.toEqual({
        orders: 2,
        delivered: 0,
        refused: 0,
        inProgress: { warehouse: 1, transit: 1 },
        cancelled: 0,
      });
      await expect(sales({ wholesalerId: OTHER })).resolves.toEqual({
        orders: 2,
        delivered: 1,
        refused: 0,
        inProgress: { warehouse: 0, transit: 0 },
        cancelled: 1,
      });
    });

    it('davr — Toshkent kunlari, ikkalasi ham kiradi (UTC+5 chegarasi)', async () => {
      // 2027-01-07 23:59:59 Toshkent — kirmaydi; 2027-01-08 00:00 — kiradi
      await addOrder('CONFIRMED', [{}], {
        createdAt: '2027-01-07T18:59:59.999Z',
      });
      await addOrder('PICKING', [{}], {
        createdAt: '2027-01-07T19:00:00.000Z',
      });
      // 2027-01-14 23:59:59.999 Toshkent — kiradi; 2027-01-15 00:00 — kirmaydi
      await addOrder('PACKED', [{}], { createdAt: '2027-01-14T18:59:59.999Z' });
      await addOrder('CANCELLED', [{}], {
        createdAt: '2027-01-14T19:00:00.000Z',
      });

      await expect(sales()).resolves.toEqual({
        orders: 2,
        delivered: 0,
        refused: 0,
        inProgress: { warehouse: 2, transit: 0 },
        cancelled: 0,
      });
      await expect(
        sales({ from: '2027-01-15', to: '2027-01-15' }),
      ).resolves.toMatchObject({ orders: 1, cancelled: 1 });
      await expect(
        sales({ from: '2027-01-07', to: '2027-01-07' }),
      ).resolves.toMatchObject({ orders: 1, inProgress: { warehouse: 1 } });
    });

    it('noto‘g‘ri kirish — 400 details (RPC controller orqali ham), baza so‘ralmaydi', async () => {
      const controller = new WholesalerSalesController(service);
      const query = jest.spyOn(db, 'query');
      const ok = { wholesalerId: W, productId: P, ...PERIOD };
      const cases: Array<[Record<string, unknown>, string, string]> = [
        [{ wholesalerId: 'x' }, 'wholesalerId', 'Optovik ID si noto‘g‘ri'],
        [
          { wholesalerId: undefined },
          'wholesalerId',
          'Optovik ID si noto‘g‘ri',
        ],
        [{ productId: '0' }, 'productId', 'Mahsulot ID si noto‘g‘ri'],
        [{ from: '2027-02-30' }, 'from', 'from YYYY-MM-DD sana bo‘lishi kerak'],
        [{ to: '14.01.2027' }, 'to', 'to YYYY-MM-DD sana bo‘lishi kerak'],
        [{ from: '2027-01-15' }, 'from', 'from to dan keyin bo‘lmasin'],
        [{ from: '2026-01-13' }, 'to', 'Davr 366 kundan oshmasin'],
      ];
      for (const [over, field, error] of cases)
        await expect(
          controller.productOrders({ ...ok, ...over } as never),
        ).rejects.toMatchObject({
          status: 400,
          response: { details: [{ field, error }] },
        });
      expect(query).not.toHaveBeenCalled();
      query.mockRestore();
    });

    it('mahsulot qatorlari indeks bilan topiladi (butun sales_order_item ko‘rilmaydi)', async () => {
      const [index] = (await db.query(
        `SELECT indexdef FROM pg_indexes
          WHERE schemaname = 'checkout' AND indexname = 'idx_checkout_sales_order_item_product'`,
      )) as Array<{ indexdef: string }>;
      expect(index.indexdef).toContain('(product_id)');
      // kichik test jadvalida rejalashtiruvchi baribir to‘liq o‘qishni tanlaydi — shu tranzaksiyada o‘chiriladi
      const plan = await db.transaction(async (manager) => {
        await manager.query('SET LOCAL enable_seqscan = off');
        return (await manager.query(
          `EXPLAIN SELECT i.id FROM checkout.sales_order_item i WHERE i.product_id = $1::bigint`,
          [P],
        )) as Array<{ 'QUERY PLAN': string }>;
      });
      expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain(
        'idx_checkout_sales_order_item_product',
      );
    });

    describe('«Qaytganlar» — qaytish yo‘lidagi buyurtmalar (FE-23 §7)', () => {
      /** Oyna boshi — Toshkent 2027-01-01 00:00 = 2026-12-31T19:00Z. */
      const SINCE = '2027-01-01';
      const returns = (
        over: Partial<
          Record<'wholesalerId' | 'productId' | 'since', string>
        > = {},
      ) =>
        service.productReturns({
          wholesalerId: W,
          productId: P,
          since: SINCE,
          ...over,
        });
      const SHIPPED = steps(
        'PICKING',
        'PACKED',
        'HANDED_TO_ELCHI',
        'IN_TRANSIT',
      );
      /** Mijoz olmadi — `at` da REFUSED. */
      const refusedAt = (at: string): Step[] => [
        ...SHIPPED,
        { to: 'REFUSED', at },
      ];
      /** Rad → omborga qaytmoqda (`at` da RETURNING). */
      const returningAt = (at: string): Step[] => [
        ...SHIPPED,
        { to: 'REFUSED', at: '2026-12-20T10:00:00.000Z' },
        { to: 'RETURNING', at },
      ];
      /** Rad → qaytmoqda → `at` da saralangan. */
      const gradedAt = (at: string): Step[] => [
        ...returningAt('2026-12-25T10:00:00.000Z'),
        { to: 'RETURNED_GRADED', at },
      ];
      const L = (id: string) => `L-${id}`;

      it('ochiq holatlar: holat bo‘yicha bitta qator — buyurtmalar yangisi tepada, dona yig‘indisi, at — eng oldin kirgani (qabul qilingan o‘tish); oynasiz; qoldiq sahifasi bilan bir son', async () => {
        const a = await addOrder('RETURNING', [{ quantity: 2 }], {
          history: returningAt('2027-01-12T10:00:00.000Z'),
        });
        // BE-44: yetkazilgandan keyin mijoz qaytargan; keyingi rad etilgan o‘tish vaqtni o‘zgartirmaydi
        const b = await addOrder('RETURNING', [{}], {
          history: [
            ...DELIVERY,
            { to: 'RETURN_REQUESTED', at: '2027-01-10T08:00:00.000Z' },
            { to: 'RETURNING', at: '2027-01-11T08:00:00.000Z' },
            {
              to: 'RETURNING',
              accepted: false,
              at: '2027-01-13T00:00:00.000Z',
            },
          ],
        });
        const c = await addOrder('REFUSED', [{}], {
          history: refusedAt('2027-01-10T05:00:00.000Z'),
        });
        // oynadan oldin Elchi’da qolgan — ochiq holat doim ko‘rinadi
        const d = await addOrder('REFUSED', [{ quantity: 3 }], {
          history: refusedAt('2026-11-01T05:00:00.000Z'),
        });
        await addOrder('DELIVERED', [{}], { history: DELIVERY });
        await addOrder('RETURN_REQUESTED', [{}], {
          history: [...DELIVERY, { to: 'RETURN_REQUESTED' }],
        });
        await addOrder('CANCELLED', [{}], { history: steps('CANCELLED') });
        await addOrder('PACKED');

        await expect(returns()).resolves.toEqual({
          open: [
            {
              state: 'SORTING',
              orders: [L(a), L(b)],
              at: '2027-01-11T08:00:00.000Z',
              quantity: 3,
            },
            {
              state: 'AT_COURIER',
              orders: [L(c), L(d)],
              at: '2026-11-01T05:00:00.000Z',
              quantity: 4,
            },
          ],
          graded: [],
        });
        // qoldiq sahifasi «Jarayonda — qaytmoqda» (WHOLESALER_RETURN_STAGES) bilan aynan bir son
        await expect(
          new WarehouseReturnsService(db).wholesalerReturning({
            wholesalerId: W,
            variantIds: [String(Number(P) + 800)],
          }),
        ).resolves.toEqual([
          { variantId: String(Number(P) + 800), sorting: 3, atCourier: 4 },
        ]);
      });

      it('saralangan — oynada (Toshkent kuni chegarasi, holat jurnali vaqti), yangisi tepada, shu mahsulot qatorlari variantlari bilan', async () => {
        // 2026-12-31 23:59:59.999 Toshkent — oynadan tashqari; 2027-01-01 00:00 — ichida
        await addOrder('RETURNED_GRADED', [{}], {
          history: gradedAt('2026-12-31T18:59:59.999Z'),
        });
        const edge = await addOrder('RETURNED_GRADED', [{}], {
          history: gradedAt('2026-12-31T19:00:00.000Z'),
        });
        const two = await addOrder(
          'RETURNED_GRADED',
          [{}, { variantId: '1842', quantity: 2 }, { productId: '43' }],
          { history: gradedAt('2027-01-05T10:00:00.000Z') },
        );
        // oldin saralangan, keyin boshqa sabab bilan yangilangan — jurnal vaqti hal qiladi
        const old = await addOrder('RETURNED_GRADED', [{}], {
          history: gradedAt('2026-12-01T10:00:00.000Z'),
        });
        await db.query(
          `UPDATE checkout.sales_order SET updated_at = '2027-01-06T10:00:00Z' WHERE id = $1`,
          [old],
        );

        await expect(returns()).resolves.toEqual({
          open: [],
          graded: [
            { orderId: two, orderNumber: L(two), variantIds: ['1842', '842'] },
            { orderId: edge, orderNumber: L(edge), variantIds: ['842'] },
          ],
        });
        // oyna bir kun keyin — chegaradagisi ham chiqadi
        await expect(returns({ since: '2027-01-02' })).resolves.toMatchObject({
          graded: [{ orderId: two }],
        });
        await expect(returns({ since: '2026-12-31' })).resolves.toMatchObject({
          graded: [{ orderId: two }, { orderId: edge }, {}],
        });
      });

      it('aralash buyurtma: qator optovigi hal qiladi — boshqa optovik tovari, donasi va varianti kirmaydi; eski qatorda posilka optovigi; manbasiz buyurtma yo‘q', async () => {
        // o‘z posilkasi: o‘z qatori va boshqa optovikning upsell tovari
        const m1 = await addOrder(
          'RETURNING',
          [
            { quantity: 2 },
            { productId: '43', quantity: 5, wholesalerId: OTHER },
          ],
          { history: returningAt('2027-01-10T10:00:00.000Z') },
        );
        // boshqa optovik posilkasi, ichida shu optovikning upsell qatori
        const m2 = await addOrder(
          'REFUSED',
          [{ productId: '99' }, { wholesalerId: W }],
          {
            parcelShop: OTHER,
            history: refusedAt('2027-01-09T10:00:00.000Z'),
          },
        );
        // o‘z posilkasida shu mahsulot ID li qator — boshqa optovikniki
        const m3 = await addOrder('RETURNING', [{ wholesalerId: OTHER }], {
          history: returningAt('2027-01-08T10:00:00.000Z'),
        });
        await addOrder('REFUSED', [{}], { legacy: true });
        // eski qator (wholesaler_id yo‘q) — posilka optovigi
        const m5 = await addOrder('RETURNING', [{ wholesalerId: null }], {
          history: returningAt('2027-01-11T10:00:00.000Z'),
        });
        const m6 = await addOrder(
          'RETURNED_GRADED',
          [{}, { productId: '43', wholesalerId: OTHER }],
          { history: gradedAt('2027-01-07T10:00:00.000Z') },
        );

        await expect(returns()).resolves.toEqual({
          open: [
            {
              state: 'SORTING',
              orders: [L(m5), L(m1)],
              at: '2027-01-10T10:00:00.000Z',
              quantity: 3,
            },
            {
              state: 'AT_COURIER',
              orders: [L(m2)],
              at: '2027-01-09T10:00:00.000Z',
              quantity: 1,
            },
          ],
          graded: [{ orderId: m6, orderNumber: L(m6), variantIds: ['842'] }],
        });
        await expect(
          returns({ wholesalerId: OTHER, productId: '43' }),
        ).resolves.toEqual({
          open: [
            {
              state: 'SORTING',
              orders: [L(m1)],
              at: '2027-01-10T10:00:00.000Z',
              quantity: 5,
            },
          ],
          graded: [{ orderId: m6, orderNumber: L(m6), variantIds: ['843'] }],
        });
        await expect(returns({ wholesalerId: OTHER })).resolves.toEqual({
          open: [
            {
              state: 'SORTING',
              orders: [L(m3)],
              at: '2027-01-08T10:00:00.000Z',
              quantity: 1,
            },
          ],
          graded: [],
        });
        await expect(returns({ productId: '44' })).resolves.toEqual({
          open: [],
          graded: [],
        });
      });

      it('chegara: ochiq holatda buyurtmalar 50 tagacha (dona — hammasidan), saralanganlar — oynadagi hammasi, yangisi tepada', async () => {
        const base = Date.UTC(2027, 0, 10, 10);
        const at = (i: number) => new Date(base + i * 60_000).toISOString();
        for (let i = 0; i < 51; i += 1)
          await addOrder('REFUSED', [{}], {
            history: [{ to: 'REFUSED', at: at(i) }],
          });
        const graded: string[] = [];
        for (let i = 0; i < 201; i += 1)
          graded.push(
            await addOrder('RETURNED_GRADED', [{}], {
              history: [{ to: 'RETURNED_GRADED', at: at(i) }],
            }),
          );

        const result = await returns();
        expect(result.open).toHaveLength(1);
        expect(result.open[0]).toMatchObject({
          state: 'AT_COURIER',
          quantity: 51,
          at: at(0),
        });
        expect(result.open[0].orders).toHaveLength(50);
        // chegara inventory da (yaroqli qismi borlar ichidan) — checkout hammasini beradi
        expect(result.graded).toHaveLength(201);
        expect(result.graded[0].orderId).toBe(graded[200]);
        expect(result.graded[200].orderId).toBe(graded[0]);
      }, 60_000);

      it('qatorlar va holat jurnali indeks bilan topiladi', async () => {
        await addOrder('RETURNING', [{}], {
          history: returningAt('2027-01-10T10:00:00.000Z'),
        });
        const spy = jest.spyOn(db, 'query');
        await returns();
        const [sql, params] = spy.mock.calls[0] as [string, unknown[]];
        spy.mockRestore();
        // kichik test jadvalida rejalashtiruvchi baribir to‘liq o‘qishni tanlaydi — shu tranzaksiyada o‘chiriladi
        const plan = await db.transaction(async (manager) => {
          await manager.query('SET LOCAL enable_seqscan = off');
          return (await manager.query(`EXPLAIN ${sql}`, params)) as Array<{
            'QUERY PLAN': string;
          }>;
        });
        const text = plan.map((row) => row['QUERY PLAN']).join('\n');
        expect(text).toContain('idx_checkout_sales_order_item_product');
        expect(text).toContain('idx_checkout_order_status_history_order');
      });

      it('noto‘g‘ri kirish — 400 details (RPC controller orqali ham), baza so‘ralmaydi', async () => {
        const controller = new WholesalerSalesController(service);
        const query = jest.spyOn(db, 'query');
        const ok = { wholesalerId: W, productId: P, since: SINCE };
        const cases: Array<[Record<string, unknown>, string, string]> = [
          [{ wholesalerId: 'x' }, 'wholesalerId', 'Optovik ID si noto‘g‘ri'],
          [{ productId: '-1' }, 'productId', 'Mahsulot ID si noto‘g‘ri'],
          [
            { since: '2027-13-01' },
            'since',
            'since YYYY-MM-DD sana bo‘lishi kerak',
          ],
          [
            { since: undefined },
            'since',
            'since YYYY-MM-DD sana bo‘lishi kerak',
          ],
        ];
        for (const [over, field, error] of cases)
          await expect(
            controller.productReturns({ ...ok, ...over } as never),
          ).rejects.toMatchObject({
            status: 400,
            response: { details: [{ field, error }] },
          });
        expect(query).not.toHaveBeenCalled();
        query.mockRestore();
      });
    });
  },
);
