import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { tashkentDate } from '@app/common';
import { INVENTORY_DB } from './database';
import { ReturnReviewService } from './return-review.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inventory integration spec’lari bilan bir qulf — bitta `inventory` sxemasi. */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const ACTOR = '61';
const key = (order: string, n: number) =>
  `private/return-defects/${order}/0000000${n}-aaaa-bbbb-cccc-dddddddddddd.jpg`;

/**
 * BE-25 (FE-18 §3.2–§3.4) haqiqiy PostgreSQL da: kun bo‘yicha saralanganlar (Toshkent kuni chegarasi), brak aktlari va
 * OT-akt holati (imzo kutilmoqda, bugun topshirilgan, qisman, oldin to‘liq topshirilgani chiqmaydi) va brak rasmlari
 * (2 tagacha, brak yo‘q — 409, saralash yo‘q — 404).
 */
describeWithPostgres(
  'BE-25 FE-18: saralanganlar va brak aktlari (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let ds: DataSource;
    let service: ReturnReviewService;

    const inspect = async (
      orderRef: string,
      variantId: string,
      sellable: number,
      defective: number,
      at: string,
    ): Promise<string> => {
      const [row] = (await ds.query(
        `INSERT INTO inventory.return_inspection
         (order_ref, variant_id, sellable_qty, defective_qty, inspected_by, inspected_at)
       VALUES ($1, $2, $3, $4, $5, $6::timestamptz) RETURNING id::text AS id`,
        [orderRef, variantId, sellable, defective, ACTOR, at],
      )) as Array<{ id: string }>;
      return row.id;
    };

    const act = async (
      status: 'AWAITING_SIGNATURE' | 'HANDED' | 'CANCELLED',
      lines: Array<[string, number]>,
      handedAt: string | null = null,
    ): Promise<string> => {
      const [row] = (await ds.query(
        `INSERT INTO inventory.wholesaler_return_act
         (wholesaler_id, status, created_by, handed_by, handed_at, representative, cancelled_at)
       VALUES (35, $1, $2, $3, $4::timestamptz, $5, $6::timestamptz) RETURNING id::text AS id`,
        [
          status,
          ACTOR,
          status === 'HANDED' ? ACTOR : null,
          status === 'HANDED' ? handedAt : null,
          status === 'HANDED' ? 'Vakil' : null,
          status === 'CANCELLED' ? new Date().toISOString() : null,
        ],
      )) as Array<{ id: string }>;
      for (const [sourceId, quantity] of lines)
        await ds.query(
          `INSERT INTO inventory.wholesaler_return_act_line
           (act_id, source, source_id, variant_id, product_name, sku, scan_code, basis, quantity)
         VALUES ($1, 'RETURN', $2, 842, 'Mahsulot 42', 'SKU-42', 'SKU-42', 'BA-000001', $3)`,
          [row.id, sourceId, quantity],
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
      service = new ReturnReviewService(ds);
    }, 300_000);

    beforeEach(async () => {
      await ds.query(
        `TRUNCATE inventory.wholesaler_return_act_line, inventory.wholesaler_return_act,
                inventory.return_inspection, inventory.return_inspection_photo RESTART IDENTITY CASCADE`,
      );
    });

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS inventory CASCADE');
        await ds.destroy();
      }
      await lock?.end();
    });

    it('saralanganlar: Toshkent kuni bo‘yicha, yangisi tepada; noto‘g‘ri sana — 400', async () => {
      // 2026-12-19 19:30 UTC = 2026-12-20 00:30 Toshkent — 20-dekabrga kiradi
      await inspect('1284', '842', 1, 1, '2026-12-19T19:30:00Z');
      await inspect('1285', '842', 2, 0, '2026-12-20T10:00:00Z');
      await inspect('1286', '842', 1, 0, '2026-12-19T18:59:00Z'); // 19-dekabr 23:59
      const { rows, truncated } = await service.graded({ date: '2026-12-20' });
      expect(truncated).toBe(false);
      expect(rows.map((row) => row.orderId)).toEqual(['1285', '1284']);
      expect(rows[1]).toMatchObject({
        variantId: '842',
        sellable: 1,
        defective: 1,
        inspectedBy: ACTOR,
        inspectedAt: '2026-12-19T19:30:00.000Z',
      });
      for (const date of ['2026-13-01', '2026-02-30', 'x'])
        await expect(service.graded({ date })).rejects.toBeInstanceOf(
          BadRequestException,
        );
    });

    it('brak aktlari: aktga kirmagan, imzo kutayotgan, bugun topshirilgan, qisman; oldin topshirilgani chiqmaydi', async () => {
      const today = tashkentDate(new Date());
      const next = await inspect('2001', '842', 0, 2, '2026-12-10T08:00:00Z');
      const waiting = await inspect(
        '2002',
        '842',
        1,
        1,
        '2026-12-11T08:00:00Z',
      );
      const handedToday = await inspect(
        '2003',
        '842',
        0,
        1,
        '2026-12-12T08:00:00Z',
      );
      const handedOld = await inspect(
        '2004',
        '842',
        0,
        1,
        '2026-12-13T08:00:00Z',
      );
      const partial = await inspect(
        '2005',
        '842',
        0,
        3,
        '2026-12-14T08:00:00Z',
      );
      await inspect('2006', '842', 2, 0, '2026-12-15T08:00:00Z'); // brak yo‘q
      const cancelledOnly = await inspect(
        '2007',
        '842',
        0,
        1,
        '2026-12-16T08:00:00Z',
      );
      const waitingAct = await act('AWAITING_SIGNATURE', [[waiting, 1]]);
      const todayAct = await act(
        'HANDED',
        [[handedToday, 1]],
        new Date().toISOString(),
      );
      await act('HANDED', [[handedOld, 1]], '2026-12-01T08:00:00Z');
      const partialAct = await act(
        'HANDED',
        [[partial, 1]],
        '2026-12-01T08:00:00Z',
      );
      const partialWaiting = await act('AWAITING_SIGNATURE', [[partial, 1]]);
      await act('CANCELLED', [[cancelledOnly, 1]]);

      const { rows } = await service.defectActs();
      const view = rows.map((row) => [
        row.orderId,
        row.defective,
        row.actId,
        row.actStatus,
      ]);
      expect(view).toEqual([
        ['2001', 2, null, null],
        ['2002', 1, waitingAct, 'AWAITING_SIGNATURE'],
        ['2003', 1, todayAct, 'HANDED'],
        ['2005', 1, partialWaiting, 'AWAITING_SIGNATURE'],
        ['2005', 1, null, null],
        ['2007', 1, null, null],
      ]);
      expect(rows[0].inspectionId).toBe(next);
      expect(partialAct).toBeDefined();
      expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('brak rasmlari: 2 tagacha, brak yo‘q — 409, saralash yo‘q — 404, begona kalit — 400', async () => {
      await inspect('3001', '842', 1, 1, '2026-12-20T08:00:00Z');
      await inspect('3002', '842', 1, 0, '2026-12-20T08:00:00Z');
      await expect(
        service.photoCheck({ orderRef: '3001', count: 2 }),
      ).resolves.toEqual({ orderRef: '3001', existing: 0 });
      await expect(
        service.photoCheck({ orderRef: '3002', count: 1 }),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        service.photoCheck({ orderRef: '3999', count: 1 }),
      ).rejects.toBeInstanceOf(NotFoundException);

      const first = await service.photoAdd({
        orderRef: '3001',
        files: [
          { objectKey: key('3001', 1), contentType: 'image/jpeg', size: 1200 },
        ],
        actorId: ACTOR,
      });
      expect(first).toMatchObject({
        orderId: '3001',
        defectAct: 'BA-003001',
        count: 1,
      });
      await expect(
        service.photoAdd({
          orderRef: '3001',
          files: [
            { objectKey: key('3001', 2), contentType: 'image/png', size: 10 },
            { objectKey: key('3001', 3), contentType: 'image/png', size: 10 },
          ],
          actorId: ACTOR,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      // boshqa buyurtma papkasidagi kalit — 400
      await expect(
        service.photoAdd({
          orderRef: '3001',
          files: [
            { objectKey: key('3002', 4), contentType: 'image/png', size: 10 },
          ],
          actorId: ACTOR,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      const second = await service.photoAdd({
        orderRef: '3001',
        files: [
          { objectKey: key('3001', 5), contentType: 'image/webp', size: 10 },
        ],
        actorId: ACTOR,
      });
      expect(second.count).toBe(2);
      await expect(
        service.photoCheck({ orderRef: '3001', count: 1 }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  },
);
