import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { INVENTORY_DB } from './database';
import { WholesalerOrderReturnsController } from './wholesaler-order-returns.controller';
import { WholesalerOrderReturnsService } from './wholesaler-order-returns.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inventory integration spec’lari bilan bir qulf — bitta `inventory` sxemasi. */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const W = '35';
const OTHER = '36';
const ACTOR = '61';

/**
 * BE-61 (OPT-3) haqiqiy PostgreSQL da: kabinet «Qaytganlar» — saralash natijasi (buyurtma va variant juftlari bo‘yicha,
 * optovikka topshirilgani va OT-akt bilan) va optovikning OT-aktlari (bekor qilingani va boshqa optovikniki chiqmaydi).
 */
describeWithPostgres(
  'BE-61: optovik qaytganlari — saralash natijasi va OT-aktlar (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let ds: DataSource;
    let service: WholesalerOrderReturnsService;

    const inspect = async (
      orderRef: string,
      variantId: string,
      sellable: number,
      defective: number,
      at = '2027-01-12T07:30:00.000Z',
    ): Promise<string> => {
      const [row] = (await ds.query(
        `INSERT INTO inventory.return_inspection
           (order_ref, variant_id, sellable_qty, defective_qty, comment, inspected_by, inspected_at)
         VALUES ($1, $2, $3, $4, 'quti yirtilgan', $5, $6) RETURNING id::text AS id`,
        [orderRef, variantId, sellable, defective, ACTOR, at],
      )) as Array<{ id: string }>;
      return row.id;
    };
    /** OT-akt va qatorlari: `lines` — [manba, manba ID si, dona]. */
    const act = async (
      wholesalerId: string,
      status: 'AWAITING_SIGNATURE' | 'HANDED' | 'CANCELLED',
      lines: Array<['INBOUND' | 'RETURN' | 'LOT_RETURN', string, number]>,
      options: { createdAt?: string; signed?: boolean } = {},
    ): Promise<string> => {
      const handed = status === 'HANDED';
      const [row] = (await ds.query(
        `INSERT INTO inventory.wholesaler_return_act
           (wholesaler_id, status, created_by, created_at, handed_by, handed_at, representative, cancelled_at,
            signed_object_key, signed_file_name, signed_content_type, signed_size, signed_by, signed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING id::text AS id`,
        [
          wholesalerId,
          status,
          ACTOR,
          options.createdAt ?? '2027-01-15T09:00:00.000Z',
          handed ? ACTOR : null,
          handed ? '2027-01-16T11:00:00.000Z' : null,
          handed ? 'Vakil Vakilov' : null,
          status === 'CANCELLED' ? '2027-01-16T11:00:00.000Z' : null,
          options.signed
            ? `private/wholesaler-return-acts/x/${Date.now()}.pdf`
            : null,
          options.signed ? 'akt.pdf' : null,
          options.signed ? 'application/pdf' : null,
          options.signed ? 1000 : null,
          options.signed ? ACTOR : null,
          options.signed ? '2027-01-16T12:00:00.000Z' : null,
        ],
      )) as Array<{ id: string }>;
      for (const [source, sourceId, quantity] of lines)
        await ds.query(
          `INSERT INTO inventory.wholesaler_return_act_line
             (act_id, source, source_id, variant_id, product_name, sku, scan_code, basis, quantity)
           VALUES ($1, $2, $3, 842, 'Mahsulot 42', 'SKU-42', 'SKU-42', 'BA-000001', $4)`,
          [row.id, source, sourceId, quantity],
        );
      return row.id;
    };

    beforeAll(async () => {
      if (!new URL(url!).pathname.toLowerCase().includes('test'))
        throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
      lock = new Client({ connectionString: url });
      await lock.connect();
      await lock.query('SELECT pg_advisory_lock($1)', [
        INVENTORY_SCHEMA_TEST_LOCK,
      ]);
      await lock.query('DROP SCHEMA IF EXISTS inventory CASCADE');
      await lock.query('CREATE SCHEMA inventory');
      ds = await new DataSource({
        type: 'postgres',
        url,
        schema: 'inventory',
        entities: INVENTORY_DB.entities as never,
        migrations: INVENTORY_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
      service = new WholesalerOrderReturnsService(ds);
    }, 300_000);

    beforeEach(async () => {
      await ds.query(
        `TRUNCATE inventory.wholesaler_return_act_line, inventory.wholesaler_return_act,
                  inventory.return_inspection RESTART IDENTITY CASCADE`,
      );
    });

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS inventory CASCADE');
        await ds.destroy();
      }
      await lock?.end();
    });

    it('saralash natijasi: faqat so‘ralgan juftlar; topshirilgan dona faqat HANDED aktdan, akt — imzo kutayotgan yoki topshirilgan oxirgisi', async () => {
      const a = await inspect('1284', '842', 1, 2);
      await inspect('1284', '843', 3, 0); // boshqa optovik varianti — so‘ralmagan
      const b = await inspect('1290', '842', 0, 1);
      await inspect('1291', '842', 2, 0);
      const handedAct = await act(W, 'HANDED', [['RETURN', a, 1]]);
      const waiting = await act(W, 'AWAITING_SIGNATURE', [['RETURN', a, 1]]);
      await act(W, 'CANCELLED', [['RETURN', b, 1]]);
      const rows = await service.inspections({
        lines: [
          { orderRef: '1284', variantId: '842' },
          { orderRef: '1290', variantId: '842' },
          { orderRef: '1290', variantId: '842' }, // takror — bitta
          { orderRef: '1299', variantId: '842' }, // saralanmagan
          { orderRef: 'x', variantId: '842' }, // noto‘g‘ri — tashlanadi
        ],
      });
      expect(rows).toEqual([
        {
          orderRef: '1284',
          variantId: '842',
          sellable: 1,
          defective: 2,
          inspectedAt: '2027-01-12T07:30:00.000Z',
          handed: 1,
          act: `OT-${waiting.padStart(6, '0')}`,
        },
        {
          orderRef: '1290',
          variantId: '842',
          sellable: 0,
          defective: 1,
          inspectedAt: '2027-01-12T07:30:00.000Z',
          handed: 0,
          act: null,
        },
      ]);
      expect(handedAct).not.toBe(waiting);
      // izoh chiqmaydi
      expect(JSON.stringify(rows)).not.toContain('yirtilgan');
      await expect(service.inspections({ lines: [] })).resolves.toEqual([]);
      await expect(
        service.inspections({
          lines: Array.from({ length: 1001 }, (_, i) => ({
            orderRef: String(i + 1),
            variantId: '842',
          })),
        }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('OT-aktlar: o‘z aktlari, imzo kutayotgan va topshirilgan, yangisi tepada; brak va qaytarib olish alohida', async () => {
      const older = await act(
        W,
        'HANDED',
        [
          ['INBOUND', '12', 2],
          ['RETURN', '5', 1],
          ['LOT_RETURN', '7', 2],
        ],
        { createdAt: '2027-01-15T09:00:00.000Z', signed: true },
      );
      const newer = await act(W, 'AWAITING_SIGNATURE', [['RETURN', '6', 1]], {
        createdAt: '2027-01-17T09:00:00.000Z',
      });
      await act(W, 'CANCELLED', [['RETURN', '8', 1]], {
        createdAt: '2027-01-18T09:00:00.000Z',
      });
      await act(OTHER, 'HANDED', [['RETURN', '9', 4]]);
      const controller = new WholesalerOrderReturnsController(service);
      const acts = await controller.returnActs({ wholesalerId: W });
      expect(acts).toEqual([
        {
          id: `OT-${newer.padStart(6, '0')}`,
          number: `OT-${newer.padStart(6, '0')}`,
          status: 'AWAITING_SIGNATURE',
          createdAt: '2027-01-17T09:00:00.000Z',
          handedAt: null,
          quantity: 1,
          defective: 1,
          lotReturn: 0,
          lines: 1,
          signed: false,
        },
        {
          id: `OT-${older.padStart(6, '0')}`,
          number: `OT-${older.padStart(6, '0')}`,
          status: 'HANDED',
          createdAt: '2027-01-15T09:00:00.000Z',
          handedAt: '2027-01-16T11:00:00.000Z',
          quantity: 5,
          defective: 3,
          lotReturn: 2,
          lines: 3,
          signed: true,
        },
      ]);
      await expect(controller.inspections({ lines: [] })).resolves.toEqual([]);
      await expect(
        service.returnActs({ wholesalerId: 'x' }),
      ).rejects.toMatchObject({ status: 400 });
    });
  },
);
