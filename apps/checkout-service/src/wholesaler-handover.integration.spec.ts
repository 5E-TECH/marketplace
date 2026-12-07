import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { Role, WHOLESALER_MOVEMENTS_LIMIT } from '@app/common';
import { inspectPdf } from '@app/common/pdf/pdf-inspect';
import { CHECKOUT_DB } from './database';
import { ShippingLabelService } from './shipping-label.service';
import { WholesalerHandoverController } from './wholesaler-handover.controller';
import { WholesalerHandoverService } from './wholesaler-handover.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;
const W = '15';
const OTHER = '16';

interface Line {
  productId: string;
  quantity: number;
  /** Qator optovigi; null — eski qator (posilka optovigi olinadi). */
  wholesalerId?: string | null;
  name?: string;
}

/**
 * BE-25 (FE-23 §9) haqiqiy PostgreSQL da: optovik kabinetidagi Elchi’ga topshirish aktlari — oxirgi akt (son va
 * posilka faqat shu optovik qatorlari), buyurtma → akt, aktdan ko‘chirma PDF (boshqa optovik tovari va QR yo‘q).
 */
describeWithPostgres(
  'BE-25: optovik topshirish aktlari — checkout (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let db: DataSource;
    let service: WholesalerHandoverService;
    const names = {
      lookup: jest.fn(async (ids: string[]) => {
        await Promise.resolve();
        return new Map(
          ids
            .filter((id) => id === '55')
            .map((id) => [
              id,
              { id, name: 'Jasur Toshmatov', role: Role.WAREHOUSE },
            ]),
        );
      }),
    };
    let seq = 0;

    /** Lid buyurtmasi, bitta posilka (optovigi `parcelShop`), tovar qatorlari. */
    const addOrder = async (
      lines: Line[],
      parcelShop = W,
    ): Promise<{ orderId: string; parcelId: string; shipmentId: string }> => {
      seq += 1;
      const shipmentId = String(1251000 + seq);
      const [order] = (await db.query(
        `INSERT INTO checkout.sales_order
           (customer_id, buyer_name, status, payment_method, total_amount, delivery_fee, delivery_address,
            where_deliver, source, lead_id, stream_id, affiliate_id, wholesaler_id, customer_phone, region_soato,
            district_soato, delivery_mode, delivery_shown, delivery_cost, delivery_embedded, weight_grams, cod_amount)
         VALUES (NULL, 'Aziza', 'HANDED_TO_ELCHI', 'COD', 292000, 30000, '4-mavze, 12-uy', 'CENTER', 'LANDING', $1,
                 '301', '77', $2, '+998901234567', '1726', '1726266', 'PARTIAL', 30000, 40000, 10000, 300, 292000)
         RETURNING id::text AS id`,
        [String(7000 + seq), parcelShop],
      )) as Array<{ id: string }>;
      const [parcel] = (await db.query(
        `INSERT INTO checkout.parcel
           (sales_order_id, shop_id, subtotal, cod_amount, delivery_fee, elchi_shipment_id, elchi_state)
         VALUES ($1, $2, 262000, 292000, 30000, $3, 'CREATED') RETURNING id::text AS id`,
        [order.id, parcelShop, shipmentId],
      )) as Array<{ id: string }>;
      for (const line of lines)
        await db.query(
          `INSERT INTO checkout.sales_order_item
             (sales_order_seller_id, product_id, product_name, variant_id, quantity, unit_price, line_total,
              wholesaler_id, is_upsell, sku)
           VALUES ($1, $2, $3, $4, $5, 262000, 262000, $6, $7, $8)`,
          [
            parcel.id,
            line.productId,
            line.name ?? `Mahsulot ${line.productId}`,
            String(Number(line.productId) + 800),
            line.quantity,
            line.wholesalerId === undefined ? parcelShop : line.wholesalerId,
            (line.wholesalerId ?? parcelShop) !== parcelShop,
            `SKU-${line.productId}`,
          ],
        );
      return { orderId: order.id, parcelId: parcel.id, shipmentId };
    };

    /** Topshirish akti (skanerdagi kabi: posilka aktga bog‘lanadi, qatorida Elchi raqami va QR). */
    const addAct = async (
      orders: Array<{ orderId: string; parcelId: string }>,
      createdAt: string,
    ): Promise<string> => {
      const [act] = (await db.query(
        `INSERT INTO checkout.handover_act (parcel_count, created_by, created_at)
         VALUES ($1, 55, $2::timestamptz) RETURNING id::text AS id`,
        [orders.length, createdAt],
      )) as Array<{ id: string }>;
      for (const order of orders) {
        await db.query(
          `UPDATE checkout.parcel SET handover_act_id = $2, handed_over_at = $3::timestamptz WHERE id = $1`,
          [order.parcelId, act.id, createdAt],
        );
        await db.query(
          `INSERT INTO checkout.handover_act_item (act_id, parcel_id, order_id, shipment_id, qr_code_token)
           SELECT $1, p.id, p.sales_order_id, p.elchi_shipment_id, 'qr-secret-' || p.id
             FROM checkout.parcel p WHERE p.id = $2`,
          [act.id, order.parcelId],
        );
      }
      return act.id;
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
      service = new WholesalerHandoverService(
        db,
        new ShippingLabelService(),
        names as never,
      );
    }, 30_000);

    afterAll(async () => {
      if (db?.isInitialized) await db.destroy();
      if (lock) {
        await lock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
        await lock.end();
      }
    });

    /** Ssenariy: 3 akt, aralash (upsell) va eski qatorlar, boshqa optovik posilkalari. */
    const s: Record<
      string,
      { orderId: string; parcelId: string; shipmentId: string }
    > = {};
    const acts: Record<string, string> = {};

    beforeAll(async () => {
      s.own1 = await addOrder([{ productId: '42', quantity: 2 }]);
      s.other1 = await addOrder([{ productId: '99', quantity: 1 }], OTHER);
      // boshqa optovik posilkasida shu optovikning upsell qatori
      s.upsellIn = await addOrder(
        [
          { productId: '99', quantity: 1 },
          { productId: '43', quantity: 5, wholesalerId: W },
        ],
        OTHER,
      );
      acts.first = await addAct(
        [s.own1, s.other1, s.upsellIn],
        '2027-01-11T10:00:00Z',
      );
      // shu optovik posilkasida boshqa optovik upsell qatori
      s.mixed = await addOrder([
        { productId: '42', quantity: 1 },
        {
          productId: '99',
          quantity: 4,
          wholesalerId: OTHER,
          name: 'Boshqa optovik tovari',
        },
      ]);
      s.own2 = await addOrder([
        { productId: '43', quantity: 3 },
        { productId: '42', quantity: 1 },
      ]);
      // eski qator: wholesaler_id yo‘q — posilka optovigi
      s.legacy = await addOrder([
        { productId: '42', quantity: 2, wholesalerId: null },
      ]);
      s.other2 = await addOrder([{ productId: '99', quantity: 2 }], OTHER);
      acts.second = await addAct(
        [s.mixed, s.own2, s.legacy, s.other2],
        '2027-01-12T10:00:00Z',
      );
      // eng yangi akt — faqat boshqa optovik
      s.other3 = await addOrder([{ productId: '99', quantity: 1 }], OTHER);
      acts.third = await addAct([s.other3], '2027-01-13T10:00:00Z');
      // hali topshirilmagan
      s.pending = await addOrder([{ productId: '42', quantity: 1 }]);
    });

    it('oxirgi akt — o‘z tovari bor eng yangisi; son va posilka faqat shu optovik qatorlari (aralash, eski qator)', async () => {
      const result = await service.handovers({
        wholesalerId: W,
        productIds: ['42', '43'],
        orderIds: [],
      });
      // ikkinchi akt: mixed (42×1; 99×4 boshqa optovikniki), own2 (43×3, 42×1), legacy (42×2); other2 kirmaydi
      expect(result).toEqual({
        last: {
          actId: acts.second,
          at: '2027-01-12T10:00:00.000Z',
          quantity: 7,
          parcels: 3,
        },
        orders: [],
      });
      // boshqa optovik: eng yangi (uchinchi) akt, faqat o‘z donasi
      await expect(
        service.handovers({
          wholesalerId: OTHER,
          productIds: ['99'],
          orderIds: [],
        }),
      ).resolves.toMatchObject({
        last: { actId: acts.third, quantity: 1, parcels: 1 },
      });
      // mahsulot berilmasa yoki boshqa optovik mahsuloti — akt yo‘q (o‘zgani oshkor qilinmaydi)
      for (const productIds of [[], ['99']])
        await expect(
          service.handovers({ wholesalerId: W, productIds, orderIds: [] }),
        ).resolves.toEqual({ last: null, orders: [] });
    });

    it('buyurtma → akt: faqat posilkasida shu optovik qatori bor buyurtmalar; topshirilmagan, boshqa optovikniki, noto‘g‘ri ID — yo‘q', async () => {
      const result = await service.handovers({
        wholesalerId: W,
        productIds: ['42'],
        orderIds: [
          s.own1.orderId,
          s.other1.orderId,
          s.upsellIn.orderId,
          s.mixed.orderId,
          s.legacy.orderId,
          s.pending.orderId,
          s.own1.orderId,
          'abc',
          '0',
        ],
      });
      expect(result.orders).toEqual(
        [
          { orderId: s.own1.orderId, actId: acts.first },
          { orderId: s.upsellIn.orderId, actId: acts.first },
          { orderId: s.mixed.orderId, actId: acts.second },
          { orderId: s.legacy.orderId, actId: acts.second },
        ].sort((a, b) => Number(a.orderId) - Number(b.orderId)),
      );
    });

    it('noto‘g‘ri optovik yoki 1000 dan ko‘p buyurtma — 400 details; controller servisga uzatadi', async () => {
      const error = (await service
        .handovers({ wholesalerId: 'x', productIds: [], orderIds: [] })
        .catch((e: unknown) => e)) as BadRequestException;
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse()).toMatchObject({
        details: [{ field: 'wholesalerId' }],
      });
      const many = Array.from(
        { length: WHOLESALER_MOVEMENTS_LIMIT + 1 },
        (_, i) => String(i + 1),
      );
      await expect(
        service.handovers({ wholesalerId: W, productIds: [], orderIds: many }),
      ).rejects.toMatchObject({
        response: { details: [{ field: 'orderIds' }] },
      });
      const controller = new WholesalerHandoverController(service);
      await expect(
        controller.handovers({
          wholesalerId: W,
          productIds: ['42'],
          orderIds: [],
        }),
      ).resolves.toMatchObject({ last: { actId: acts.second } });
    });

    it('ko‘chirma PDF: faqat shu optovik qatorlari (aralash posilkada ham), QR va boshqa optovik tovari yo‘q; omborchi — qisqa ism', async () => {
      const pdf = await service.actPdf({
        wholesalerId: W,
        actId: acts.second,
      });
      const number = `T-${acts.second.padStart(4, '0')}`;
      expect(pdf).toMatchObject({
        fileName: `topshirish-akti_${number}.pdf`,
        contentType: 'application/pdf',
      });
      const { text } = inspectPdf(Buffer.from(pdf.base64, 'base64'));
      expect(text).toContain(
        `Elchi Pochtaga topshirish akti ${number} — ko‘chirma`,
      );
      expect(text).toContain('Sana: 2027-01-12 15:00');
      expect(text).toContain('Posilkalar: 3 · Tovar: 7 dona');
      expect(text).toContain(
        `1.   L-${s.mixed.orderId}   ${s.mixed.shipmentId}   Mahsulot 42 | SKU-42 | 1`,
      );
      expect(text).toContain('Mahsulot 43 | SKU-43 | 3');
      expect(text).toContain(`L-${s.legacy.orderId}`);
      expect(text).toContain('Topshirdi (ombor): Jasur T., omborchi');
      expect(text).not.toMatch(
        /qr-secret|Boshqa optovik tovari|Mahsulot 99|Toshmatov/,
      );
      expect(text).not.toContain(`L-${s.other2.orderId}`);
      expect(names.lookup).toHaveBeenCalledWith(['55']);

      // boshqa optovik posilkasidagi o‘z upsell qatori — bor, o‘sha posilkaning boshqa qatori — yo‘q
      const first = inspectPdf(
        Buffer.from(
          (await service.actPdf({ wholesalerId: W, actId: acts.first })).base64,
          'base64',
        ),
      ).text;
      expect(first).toContain(`L-${s.upsellIn.orderId}`);
      expect(first).toContain('Mahsulot 43 | SKU-43 | 5');
      expect(first).toContain('Posilkalar: 2 · Tovar: 7 dona');
      expect(first).not.toContain('Mahsulot 99');
      expect(first).not.toContain(`L-${s.other1.orderId}`);
    });

    it('ko‘chirma: aktda optovik qatori yo‘q, akt yo‘q yoki ID noto‘g‘ri — 404; identity javob bermasa — «—»', async () => {
      for (const actId of [acts.third, '999999', 'abc', '0'])
        await expect(
          service.actPdf({ wholesalerId: W, actId }),
        ).rejects.toThrow(new NotFoundException('Akt topilmadi'));
      await expect(
        service.actPdf({ wholesalerId: 'x', actId: acts.second }),
      ).rejects.toBeInstanceOf(BadRequestException);
      const silent = new WholesalerHandoverService(
        db,
        new ShippingLabelService(),
        { lookup: jest.fn(async () => new Map()) } as never,
      );
      const { text } = inspectPdf(
        Buffer.from(
          (await silent.actPdf({ wholesalerId: OTHER, actId: acts.third }))
            .base64,
          'base64',
        ),
      );
      expect(text).toContain('Topshirdi (ombor): —');
      expect(text).toContain('Mahsulot 99 | SKU-99 | 1');
    });
  },
);
