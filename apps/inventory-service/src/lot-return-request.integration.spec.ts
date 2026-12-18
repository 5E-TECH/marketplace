import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  LOT_RETURN_REQUESTED_EVENT,
  LotReturnRequestStatus,
  WholesalerLotStatus,
} from '@app/common';
import { INVENTORY_DB } from './database';
import { InboundService } from './inbound.service';
import { InventoryService } from './inventory.service';
import { LotReturnRequestService } from './lot-return-request.service';
import { WholesalerStockService } from './wholesaler-stock.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inbound, attention va qoldiq integration spec’lari bilan bir qulf — bitta `inventory` sxemasi. */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const W = '25';
/** Admin ro‘yxati testi optovigi (boshqa testlar so‘rovlari aralashmasin). */
const W2 = '27';
const OTHER = '26';
const ACTOR = '501';

const inDays = (days: number) => {
  const today = new Date().toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/** Mahsulot → optovik: 99 — boshqa optovik, 7x — W2, qolgani — W. */
const ownerOf = (productId: string) =>
  productId === '99' ? OTHER : productId.startsWith('7') ? W2 : W;

/**
 * BE-25 (FE-23 §9) haqiqiy PostgreSQL da: partiyani qaytarib olish so‘rovi — tekshiruv tartibi (404 → 409 → 409 →
 * 400), qoldiq `GET /wholesaler/stock/lots` hisobi bilan bir xil, bir vaqtdagi so‘rovlar, outbox, admin ro‘yxati.
 */
describeWithPostgres(
  'BE-25: partiyani qaytarib olish so‘rovi (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let ds: DataSource;
    let inventory: InventoryService;
    let inbound: InboundService;
    let stock: WholesalerStockService;
    let requests: LotReturnRequestService;
    const catalog = {
      send: jest.fn(
        (pattern: { cmd: string }, data: Record<string, unknown>) => {
          if (pattern.cmd === 'catalog.inventory.products')
            return of(
              (data.productIds as string[]).map((productId) => ({
                productId,
                productName: `Mahsulot ${productId}`,
                variantId: String(Number(productId) + 800),
                sku: `SKU-${productId}`,
                barcode: null,
                wholesalerId: ownerOf(productId),
                isBad: false,
              })),
            );
          throw new Error(`kutilmagan katalog so‘rovi: ${pattern.cmd}`);
        },
      ),
    };

    /** E’lon qilib qabul qiladi: `lines` — mahsulot → [e’lon, kelgan, brak, muddat?]. */
    const receive = async (
      lines: Record<string, [number, number, number, string?]>,
      wholesalerId = W,
    ) => {
      const declared = await inbound.declare({
        wholesalerId,
        expectedAt: inDays(1),
        items: Object.entries(lines).map(([productId, [quantity]]) => ({
          productId,
          quantity,
        })),
        actorId: '61',
      });
      return inbound.receive({
        id: declared.id,
        items: declared.items.map((item) => {
          const [, got, bad, expiry] = lines[item.productId];
          return {
            itemId: item.id,
            receivedQty: got,
            defectiveQty: bad,
            cell: 'A-01',
            ...(expiry ? { batch: 'P-1', expiryDate: expiry } : {}),
          };
        }),
        actorId: '61',
      });
    };
    const ship = async (
      orderRef: string,
      items: Array<{ variantId: string; quantity: number }>,
    ) => {
      await inventory.reserveAvailable({
        orderRef,
        items,
        idempotencyKey: `r-${orderRef}`,
      });
      await inventory.commit({ orderRef, idempotencyKey: `c-${orderRef}` });
    };
    const lotsOf = async (productId: string, wholesalerId = W) =>
      (await stock.lots({ wholesalerId, productId })).items;
    const request = (
      lotId: string,
      quantity: unknown,
      comment?: unknown,
      wholesalerId = W,
    ) =>
      requests.create({
        wholesalerId,
        lotId,
        quantity,
        comment,
        actorId: ACTOR,
      });
    const rowsOf = (lotId: string) =>
      ds.query(
        `SELECT status, quantity, comment, stock_lot_id::text AS "stockLotId", variant_id::text AS "variantId",
                wholesaler_id::text AS "wholesalerId", requested_by::text AS "requestedBy"
           FROM inventory.lot_return_request WHERE shipment_item_id = $1 ORDER BY id`,
        [lotId],
      ) as Promise<Array<Record<string, unknown>>>;
    const events = () =>
      ds.query(
        `SELECT aggregate_type AS "aggregateType", aggregate_id AS "aggregateId", payload
           FROM inventory.outbox_event WHERE event_type = $1 ORDER BY id`,
        [LOT_RETURN_REQUESTED_EVENT],
      ) as Promise<
        Array<{
          aggregateType: string;
          aggregateId: string;
          payload: Record<string, unknown>;
        }>
      >;
    const onHandOf = async (variantId: string) =>
      (
        (await ds.query(
          `SELECT quantity_on_hand AS "onHand" FROM inventory.stock WHERE variant_id = $1`,
          [variantId],
        )) as Array<{ onHand: number }>
      )[0]?.onHand;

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
      inventory = new InventoryService(ds);
      inbound = new InboundService(
        ds,
        catalog as never,
        { emit: jest.fn(() => of(undefined)) } as never,
      );
      stock = new WholesalerStockService(ds);
      requests = new LotReturnRequestService(ds, stock);
    }, 300_000);

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS inventory CASCADE');
        await ds.destroy();
      }
      await lock?.end();
    });

    it('muddati sabab chiqqan partiya: 201 RR-000001, izoh qirqiladi; qoldiq o‘zgarmaydi; partiyalar ro‘yxatida ochiq so‘rov; outbox', async () => {
      // 45 — muddatiga 50 kun (sotuvdan chiqqan), 48 — 200 kun (sotuvda)
      const tracked = await receive({
        '45': [6, 6, 0, inDays(50)],
        '48': [5, 5, 0, inDays(200)],
      });
      const [withdrawn] = await lotsOf('45');
      expect(withdrawn).toMatchObject({
        status: WholesalerLotStatus.WITHDRAWN,
        onHand: 6,
        returnRequest: null,
      });

      const result = await request(
        withdrawn.id,
        4,
        '  Keyingi hafta olib ketamiz  ',
      );
      expect(result).toEqual({
        id: 'RR-000001',
        lotId: withdrawn.id,
        quantity: 4,
        status: LotReturnRequestStatus.REQUESTED,
        createdAt: expect.any(Date),
        comment: 'Keyingi hafta olib ketamiz',
      });
      expect(await rowsOf(withdrawn.id)).toEqual([
        {
          status: LotReturnRequestStatus.REQUESTED,
          quantity: 4,
          comment: 'Keyingi hafta olib ketamiz',
          stockLotId: withdrawn.stockLotId,
          variantId: '845',
          wholesalerId: W,
          requestedBy: ACTOR,
        },
      ]);
      // qoldiq o‘zgarmaydi — ombor keyin ishlaydi [taklif]
      expect(await onHandOf('845')).toBe(6);
      const [after] = await lotsOf('45');
      expect(after).toMatchObject({
        onHand: 6,
        status: WholesalerLotStatus.WITHDRAWN,
        returnRequest: {
          id: 'RR-000001',
          quantity: 4,
          status: LotReturnRequestStatus.REQUESTED,
          createdAt: result.createdAt,
        },
      });
      // boshqa partiya va umumiy ro‘yxat
      const all = (await stock.lots({ wholesalerId: W })).items;
      expect(
        all.find((lot) => lot.productId === '48')?.returnRequest,
      ).toBeNull();
      expect(
        all.find((lot) => lot.id === withdrawn.id)?.returnRequest?.id,
      ).toBe('RR-000001');

      // admin va superadminga xabar — so‘rov bilan bitta tranzaksiyada
      expect(await events()).toEqual([
        {
          aggregateType: 'lot_return_request',
          aggregateId: '1',
          payload: {
            requestId: '1',
            number: 'RR-000001',
            lotId: withdrawn.id,
            lotNumber: tracked.number,
            wholesalerId: W,
            productId: '45',
            productName: 'Mahsulot 45',
            sku: 'SKU-45',
            quantity: 4,
            createdAt: result.createdAt.toISOString(),
          },
        },
      ]);

      // sotuvdagi partiya ham so‘raladi [taklif]; izohsiz — null
      const [onSale] = await lotsOf('48');
      await expect(request(onSale.id, 5, '   ')).resolves.toMatchObject({
        id: 'RR-000002',
        quantity: 5,
        comment: null,
      });
    });

    it('tartib: partiya (404) → qoldiq (409) → ochiq so‘rov (409) → quantity (400) → izoh (400); xatoda yozuv ham, xabar ham yo‘q', async () => {
      await receive({
        '51': [5, 5, 0],
        '52': [3, 3, 0],
        '53': [2, 2, 2, inDays(300)],
      });
      await receive({ '99': [4, 4, 0] }, OTHER);
      const pending = await inbound.declare({
        wholesalerId: W,
        expectedAt: inDays(2),
        items: [{ productId: '51', quantity: 7 }],
        actorId: '61',
      });
      await ship('9101', [{ variantId: '852', quantity: 3 }]);
      const [lot51] = await lotsOf('51');
      const [lot52] = await lotsOf('52');
      const [lot53] = await lotsOf('53');
      const [foreign] = await lotsOf('99', OTHER);
      expect([lot51.onHand, lot52.onHand, lot53.onHand]).toEqual([5, 0, 0]);
      const eventsBefore = (await events()).length;

      // 404: yo‘q, noto‘g‘ri ko‘rinish, qabul qilinmagan, boshqa optovikniki — quantity noto‘g‘ri bo‘lsa ham
      for (const lotId of [
        '999999',
        'abc',
        '0',
        'RR-000001',
        '99999999999999999999',
        pending.items[0].id,
        foreign.id,
      ])
        await expect(request(lotId, 0, 'x'.repeat(600))).rejects.toMatchObject({
          status: 404,
          message: 'Partiya topilmadi',
        });
      // boshqa optovik o‘z partiyasini so‘ray oladi — 404 faqat egalik sabab
      await expect(request(foreign.id, 1, null, OTHER)).resolves.toMatchObject({
        lotId: foreign.id,
      });

      // 409: qoldiqsiz (sotilgan va butunlay brak) — quantity tekshirilmaydi
      for (const lot of [lot52, lot53])
        await expect(
          request(lot.id, 999, 'x'.repeat(600)),
        ).rejects.toMatchObject({
          status: 409,
          message: 'Partiyada qoldiq yo‘q',
        });

      // 400: quantity — butun 1..onHand
      for (const quantity of [0, 6, -1, 1.5, '3', null, undefined, Number.NaN])
        await expect(request(lot51.id, quantity)).rejects.toMatchObject({
          status: 400,
          response: {
            message: 'quantity — 1 dan 5 gacha butun son',
            details: [
              {
                field: 'quantity',
                error: 'quantity — 1 dan 5 gacha butun son',
              },
            ],
          },
        });
      // 400: izoh > 500 (qirqilgandan keyin), matn emas
      for (const comment of ['x'.repeat(501), 42, { text: 'a' }])
        await expect(request(lot51.id, 5, comment)).rejects.toMatchObject({
          status: 400,
          response: { details: [{ field: 'comment' }] },
        });
      expect(await rowsOf(lot51.id)).toEqual([]);
      // 500 belgi (atrofdagi bo‘shliq bilan) — o‘tadi
      await expect(
        request(lot51.id, 5, `  ${'y'.repeat(500)}  `),
      ).resolves.toMatchObject({ quantity: 5, comment: 'y'.repeat(500) });

      // 409: ochiq so‘rov — quantity noto‘g‘ri bo‘lsa ham avval shu
      await expect(request(lot51.id, 999)).rejects.toMatchObject({
        status: 409,
        message: 'Bu partiya bo‘yicha so‘rov allaqachon yuborilgan',
      });
      expect(await rowsOf(lot51.id)).toHaveLength(1);
      // xabar faqat yozilgan ikki so‘rovga (OTHER va 51)
      expect((await events()).length).toBe(eventsBefore + 2);

      // optovik va foydalanuvchi ID si — 400 details
      await expect(
        requests.create({
          wholesalerId: 'x',
          lotId: lot51.id,
          quantity: 1,
          actorId: ACTOR,
        }),
      ).rejects.toMatchObject({
        status: 400,
        response: { details: [{ field: 'wholesalerId' }] },
      });
      await expect(
        requests.create({
          wholesalerId: W,
          lotId: lot51.id,
          quantity: 1,
          actorId: '',
        }),
      ).rejects.toMatchObject({
        status: 400,
        response: { details: [{ field: 'actorId' }] },
      });
    });

    it('muddatsiz partiya: qoldiq ro‘yxatdagi taqsimot bilan bir xil (eng yangisiga birinchi), stock_lot_id null', async () => {
      // 61: eski — 10 keldi, 2 brak (8 yaroqli); yangi — 5; 6 tasi sotildi → omborda 7: yangisida 5, eskisida 2
      const older = await receive({ '61': [10, 10, 2] });
      const newer = await receive({ '61': [5, 5, 0] });
      await ship('9201', [{ variantId: '861', quantity: 6 }]);
      const lots = await lotsOf('61');
      expect(lots.map((lot) => [lot.shipmentId, lot.onHand])).toEqual([
        [newer.id, 5],
        [older.id, 2],
      ]);
      const old = lots[1];
      await expect(request(old.id, 3)).rejects.toMatchObject({
        status: 400,
        response: { message: 'quantity — 1 dan 2 gacha butun son' },
      });
      await expect(request(old.id, 2)).resolves.toMatchObject({
        lotId: old.id,
        quantity: 2,
      });
      expect(await rowsOf(old.id)).toEqual([
        expect.objectContaining({ stockLotId: null, variantId: '861' }),
      ]);
      // yangi partiya alohida — o‘zining so‘rovi bo‘lishi mumkin
      await expect(request(lots[0].id, 5)).resolves.toMatchObject({
        quantity: 5,
      });
      // so‘rovdan keyin ham taqsimot o‘sha (qoldiq o‘zgarmaydi)
      expect(
        (await lotsOf('61')).map((lot) => [
          lot.onHand,
          lot.returnRequest?.quantity,
        ]),
      ).toEqual([
        [5, 5],
        [2, 2],
      ]);
    });

    it('bir vaqtdagi ikki so‘rov: biri o‘tadi, ikkinchisi 409 (partiya qulfi); qisman UNIQUE indeks ham ushlaydi', async () => {
      await receive({ '64': [5, 5, 0] });
      const [lot] = await lotsOf('64');
      const results = await Promise.allSettled([
        request(lot.id, 1),
        request(lot.id, 2),
        request(lot.id, 3),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const failed of results.filter((r) => r.status === 'rejected'))
        expect((failed as PromiseRejectedResult).reason).toMatchObject({
          status: 409,
        });
      expect(await rowsOf(lot.id)).toHaveLength(1);
      // ikkinchi qavat — baza o‘zi ham ikkinchi ochiq so‘rovni qabul qilmaydi
      await expect(
        ds.query(
          `INSERT INTO inventory.lot_return_request
                  (shipment_item_id, wholesaler_id, variant_id, quantity, status, requested_by)
           VALUES ($1, $2, 864, 1, 'SCHEDULED', 1)`,
          [lot.id, W],
        ),
      ).rejects.toMatchObject({ driverError: { code: '23505' } });
    });

    it('SCHEDULED ham ochiq (409, ro‘yxatda); yopilgandan keyin (DONE, REJECTED) — yangi so‘rov mumkin, ro‘yxatda yangisi', async () => {
      await receive({ '66': [4, 4, 0] });
      const [lot] = await lotsOf('66');
      const first = await request(lot.id, 4);
      await ds.query(
        `UPDATE inventory.lot_return_request SET status = 'SCHEDULED' WHERE shipment_item_id = $1`,
        [lot.id],
      );
      expect((await lotsOf('66'))[0].returnRequest).toMatchObject({
        id: first.id,
        status: LotReturnRequestStatus.SCHEDULED,
      });
      await expect(request(lot.id, 1)).rejects.toMatchObject({ status: 409 });
      for (const closed of ['DONE', 'REJECTED']) {
        await ds.query(
          `UPDATE inventory.lot_return_request SET status = $2
            WHERE shipment_item_id = $1 AND status IN ('REQUESTED', 'SCHEDULED')`,
          [lot.id, closed],
        );
        expect((await lotsOf('66'))[0].returnRequest).toBeNull();
        const next = await request(lot.id, 1);
        expect((await lotsOf('66'))[0].returnRequest).toMatchObject({
          id: next.id,
          quantity: 1,
          status: LotReturnRequestStatus.REQUESTED,
        });
      }
      expect(await rowsOf(lot.id)).toHaveLength(3);
    });

    it('admin ro‘yxati: yangisi tepada, optovik va holat filtri, sahifa; partiya maydonlari; noto‘g‘ri filtr — 400 details', async () => {
      const tracked = await receive(
        { '71': [6, 6, 0, inDays(40)], '72': [3, 3, 0] },
        W2,
      );
      const [lot71] = await lotsOf('71', W2);
      const [lot72] = await lotsOf('72', W2);
      const first = await request(lot71.id, 6, 'Olib ketamiz', W2);
      const second = await request(lot72.id, 2, null, W2);
      await ds.query(
        `UPDATE inventory.lot_return_request SET status = 'DONE' WHERE shipment_item_id = $1`,
        [lot72.id],
      );

      const page = await requests.list({ wholesalerId: W2 });
      expect(page).toMatchObject({ total: 2, page: 1, limit: 20 });
      expect(page.items.map((item) => item.number)).toEqual([
        second.id,
        first.id,
      ]);
      expect(page.items[1]).toEqual({
        id: first.id.replace(/^RR-0*/, ''),
        number: first.id,
        status: LotReturnRequestStatus.REQUESTED,
        wholesalerId: W2,
        wholesalerName: null,
        lotId: lot71.id,
        lotNumber: tracked.number,
        shipmentId: tracked.id,
        stockLotId: lot71.stockLotId,
        productId: '71',
        productName: 'Mahsulot 71',
        variantId: '871',
        sku: 'SKU-71',
        batch: 'P-1',
        expiryDate: inDays(40),
        cell: 'A-01',
        quantity: 6,
        comment: 'Olib ketamiz',
        createdAt: first.createdAt,
        updatedAt: expect.any(Date),
        requestedBy: ACTOR,
        requestedByName: null,
        // BE-57: qaror va akt maydonlari — hali yo‘q
        pickupDate: null,
        rejectReason: null,
        decidedAt: null,
        actId: null,
      });
      expect(page.items[0]).toMatchObject({
        status: LotReturnRequestStatus.DONE,
        stockLotId: null,
        expiryDate: null,
        batch: null,
        comment: null,
      });
      await expect(
        requests.list({
          wholesalerId: W2,
          status: LotReturnRequestStatus.DONE,
        }),
      ).resolves.toMatchObject({ total: 1, items: [{ number: second.id }] });
      // sahifa: 1 tadan, 2-sahifa — eskisi
      await expect(
        requests.list({ wholesalerId: W2, page: 2, limit: 1 }),
      ).resolves.toMatchObject({
        total: 2,
        page: 2,
        limit: 1,
        items: [{ number: first.id }],
      });
      // filtrsiz — hamma optovik, yangisi tepada
      const all = await requests.list({});
      expect(all.total).toBeGreaterThan(2);
      expect(all.items[0].number).toBe(second.id);
      const ids = all.items.map((item) => Number(item.id));
      expect([...ids].sort((a, b) => b - a)).toEqual(ids);

      for (const [query, field] of [
        [{ status: 'OPEN' }, 'status'],
        [{ wholesalerId: '0' }, 'wholesalerId'],
        [{ page: 0 }, 'page'],
        [{ limit: 101 }, 'limit'],
      ] as const)
        await expect(requests.list(query as never)).rejects.toMatchObject({
          status: 400,
          response: { details: [{ field }] },
        });
    });
  },
);
