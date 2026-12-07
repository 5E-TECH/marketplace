import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { LeadOrderStatus, WHOLESALER_RETURN_STAGES } from '@app/common';
import { CHECKOUT_DB } from './database';
import { WarehouseReturnsController } from './warehouse-returns.controller';
import { WarehouseReturnsService } from './warehouse-returns.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;
const W = '15';
const OTHER = '16';

interface Line {
  variantId: string;
  quantity: number;
  /** Qator optovigi; null — eski qator (posilka optovigi olinadi). */
  wholesalerId?: string | null;
}

/**
 * BE-25 (FE-23 §9) haqiqiy PostgreSQL da: optovik kabinetidagi «qaytmoqda» — lid buyurtmasi holati bo‘yicha
 * (RETURNING — saralanmoqda, REFUSED — Elchi’da), faqat shu optovik qatorlari, variant bo‘yicha.
 */
describeWithPostgres(
  'BE-25: optovik «qaytmoqda» — checkout (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let db: DataSource;
    let service: WarehouseReturnsService;
    let seq = 0;

    /** Lid buyurtmasi, bitta posilka (optovigi `parcelShop`) va tovar qatorlari. `legacy` — manbasiz eski buyurtma. */
    const addOrder = async (
      status: string,
      lines: Line[],
      options: { parcelShop?: string; legacy?: boolean } = {},
    ): Promise<string> => {
      const parcelShop = options.parcelShop ?? W;
      const legacy = options.legacy === true;
      const leadId = String(7000 + ++seq);
      const [order] = (await db.query(
        `INSERT INTO checkout.sales_order
           (customer_id, buyer_name, status, payment_method, total_amount, delivery_fee, delivery_address,
            where_deliver, source, lead_id, stream_id, affiliate_id, wholesaler_id, customer_phone, region_soato,
            district_soato, delivery_mode, delivery_shown, delivery_cost, delivery_embedded, weight_grams, cod_amount)
         VALUES ($1, 'Aziza', $2, 'COD', 292000, 30000, '4-mavze, 12-uy', 'CENTER', $3, $4, $5, $6, $7, $8, $9,
                 $10, $11, $12, $13, $14, $15, $16)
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
        ],
      )) as Array<{ id: string }>;
      const [parcel] = (await db.query(
        `INSERT INTO checkout.parcel (sales_order_id, shop_id, subtotal, cod_amount, delivery_fee)
         VALUES ($1, $2, 262000, 292000, 30000) RETURNING id::text AS id`,
        [order.id, parcelShop],
      )) as Array<{ id: string }>;
      for (const line of lines)
        await db.query(
          `INSERT INTO checkout.sales_order_item
             (sales_order_seller_id, product_id, product_name, variant_id, quantity, unit_price, line_total,
              wholesaler_id, is_upsell)
           VALUES ($1, $2, 'Mahsulot', $3, $4, 262000, 262000, $5, $6)`,
          [
            parcel.id,
            String(Number(line.variantId) - 800),
            line.variantId,
            line.quantity,
            line.wholesalerId === undefined ? parcelShop : line.wholesalerId,
            (line.wholesalerId ?? parcelShop) !== parcelShop,
          ],
        );
      return order.id;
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
      service = new WarehouseReturnsService(db);
    }, 30_000);

    beforeEach(async () => {
      await db.query(
        `TRUNCATE checkout.sales_order_item, checkout.parcel, checkout.sales_order RESTART IDENTITY CASCADE`,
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

    it('bosqich holat bo‘yicha: RETURNING — saralanmoqda, REFUSED — Elchi’da; boshqa holatlar sanalmaydi', () => {
      expect(WHOLESALER_RETURN_STAGES).toEqual({
        SORTING: [LeadOrderStatus.RETURNING],
        AT_COURIER: [LeadOrderStatus.REFUSED],
      });
    });

    it('variant bo‘yicha: saralanmoqda va Elchi’da dona qatordan; saralangan, yetkazilgan, qaytarish so‘ralgan, eski buyurtma — yo‘q', async () => {
      await addOrder('RETURNING', [{ variantId: '842', quantity: 2 }]);
      await addOrder('RETURNING', [{ variantId: '842', quantity: 1 }]);
      await addOrder('REFUSED', [
        { variantId: '842', quantity: 3 },
        { variantId: '843', quantity: 1 },
      ]);
      for (const status of [
        'RETURNED_GRADED',
        'DELIVERED',
        'RETURN_REQUESTED',
        'IN_TRANSIT',
        'CANCELLED',
      ])
        await addOrder(status, [{ variantId: '842', quantity: 5 }]);
      // manbasiz eski buyurtma (lid emas) — hisobga kirmaydi
      await addOrder('REFUSED', [{ variantId: '842', quantity: 7 }], {
        legacy: true,
      });

      await expect(
        service.wholesalerReturning({
          wholesalerId: W,
          variantIds: ['842', '843', '844'],
        }),
      ).resolves.toEqual([
        { variantId: '842', sorting: 3, atCourier: 3 },
        { variantId: '843', sorting: 0, atCourier: 1 },
      ]);
    });

    it('faqat shu optovik qatorlari: upsell bilan aralash buyurtmada boshqa optovik qatori yo‘q; eski qatorda posilka optovigi', async () => {
      // o‘z posilkasida boshqa optovikning upsell tovari
      await addOrder('RETURNING', [
        { variantId: '842', quantity: 1 },
        { variantId: '899', quantity: 4, wholesalerId: OTHER },
      ]);
      // boshqa optovik posilkasida shu optovikning upsell tovari
      await addOrder(
        'REFUSED',
        [
          { variantId: '899', quantity: 1 },
          { variantId: '843', quantity: 2, wholesalerId: W },
        ],
        { parcelShop: OTHER },
      );
      // eski qator (wholesaler_id yo‘q) — posilka optovigi
      await addOrder('REFUSED', [
        { variantId: '842', quantity: 1, wholesalerId: null },
      ]);
      await addOrder(
        'RETURNING',
        [{ variantId: '842', quantity: 6, wholesalerId: null }],
        { parcelShop: OTHER },
      );

      await expect(
        service.wholesalerReturning({
          wholesalerId: W,
          variantIds: ['842', '843', '899'],
        }),
      ).resolves.toEqual([
        { variantId: '842', sorting: 1, atCourier: 1 },
        { variantId: '843', sorting: 0, atCourier: 2 },
      ]);
      await expect(
        service.wholesalerReturning({
          wholesalerId: OTHER,
          variantIds: ['842', '899'],
        }),
      ).resolves.toEqual([
        { variantId: '842', sorting: 6, atCourier: 0 },
        { variantId: '899', sorting: 4, atCourier: 1 },
      ]);
    });

    it('variant ro‘yxatida yo‘q variant sanalmaydi; ro‘yxat bo‘sh yoki noto‘g‘ri — bo‘sh, baza so‘ralmaydi', async () => {
      await addOrder('RETURNING', [{ variantId: '842', quantity: 2 }]);
      await expect(
        service.wholesalerReturning({ wholesalerId: W, variantIds: ['843'] }),
      ).resolves.toEqual([]);
      const query = jest.spyOn(db, 'query');
      for (const variantIds of [[], ['x', '0'], undefined])
        await expect(
          service.wholesalerReturning({
            wholesalerId: W,
            variantIds: variantIds as never,
          }),
        ).resolves.toEqual([]);
      expect(query).not.toHaveBeenCalled();
      query.mockRestore();
    });

    it('optovik ID si noto‘g‘ri — 400 details[wholesalerId] (RPC controller orqali ham)', async () => {
      const controller = new WarehouseReturnsController(service);
      for (const wholesalerId of ['', 'x', '0', undefined])
        await expect(
          controller.wholesalerReturning({
            wholesalerId: wholesalerId as never,
            variantIds: ['842'],
          }),
        ).rejects.toMatchObject({
          status: 400,
          response: {
            message: 'Optovik ID si noto‘g‘ri',
            details: [
              { field: 'wholesalerId', error: 'Optovik ID si noto‘g‘ri' },
            ],
          },
        });
    });

    it('qaytish yo‘lidagi buyurtmalar qisman indeks bilan topiladi (butun jadval ko‘rilmaydi)', async () => {
      const [index] = (await db.query(
        `SELECT indexdef FROM pg_indexes
          WHERE schemaname = 'checkout' AND indexname = 'idx_checkout_sales_order_returning'`,
      )) as Array<{ indexdef: string }>;
      expect(index.indexdef).toContain('WHERE');
      expect(index.indexdef).toContain('REFUSED');
      expect(index.indexdef).toContain('RETURNING');
      // kichik test jadvalida rejalashtiruvchi baribir to‘liq o‘qishni tanlaydi — shu tranzaksiyada o‘chiriladi
      const plan = await db.transaction(async (manager) => {
        await manager.query('SET LOCAL enable_seqscan = off');
        return (await manager.query(
          `EXPLAIN SELECT o.id FROM checkout.sales_order o
            WHERE o.source IS NOT NULL AND o.status = ANY($1::text[])`,
          [['RETURNING', 'REFUSED']],
        )) as Array<{ 'QUERY PLAN': string }>;
      });
      expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain(
        'idx_checkout_sales_order_returning',
      );
    });
  },
);
