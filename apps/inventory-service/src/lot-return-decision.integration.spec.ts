import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AttentionVariant,
  InboundShipmentDto,
  LOT_RETURN_REJECTED_EVENT,
  LOT_RETURN_SCHEDULED_EVENT,
  LotReturnRequestStatus,
} from '@app/common';
import { INVENTORY_DB } from './database';
import { InboundService } from './inbound.service';
import { LotReturnDecisionService } from './lot-return-decision.service';
import { LotReturnRequestService } from './lot-return-request.service';
import { WholesalerReturnService } from './wholesaler-return.service';
import { WholesalerStockService } from './wholesaler-stock.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inbound, attention, qoldiq va so‘rov integration spec’lari bilan bir qulf — bitta `inventory` sxemasi. */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const W = '35';
const ACTOR = '61';
const ADMIN = '7';

const inDays = (days: number) => {
  const today = new Date().toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const idOf = (number: string) => number.replace(/^RR-0*/, '');
const VARIANTS: AttentionVariant[] = ['41', '42', '43', '44', '45'].map(
  (productId) => ({
    wholesalerId: W,
    productId,
    productName: `Mahsulot ${productId}`,
    variantId: String(Number(productId) + 800),
    sku: `SKU-${productId}`,
    onSale: true,
  }),
);

/**
 * BE-57 (§4.6) haqiqiy PostgreSQL da: admin qaytarib olish so‘rovi bo‘yicha qaror — olib ketish kuni (chegaralar, qayta
 * belgilash, o‘zgarishsiz takror), rad etish (TC4), imzo kutayotgan aktdagi so‘rov, yopiq holat va akt tuzish bilan
 * bir vaqtdagi rad etish.
 */
describeWithPostgres(
  'BE-57: qaytarib olish so‘rovi qarori (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let ds: DataSource;
    let inbound: InboundService;
    let stock: WholesalerStockService;
    let requests: LotReturnRequestService;
    let returns: WholesalerReturnService;
    let decisions: LotReturnDecisionService;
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
                wholesalerId: W,
                isBad: false,
              })),
            );
          throw new Error(`kutilmagan katalog so‘rovi: ${pattern.cmd}`);
        },
      ),
    };

    /** Bitta mahsulotni qabul qilib, undan qaytarib olish so‘rovi yuboradi (`expiry` — kuzatiladigan partiya). */
    const requestFor = async (
      productId: string,
      received: number,
      quantity: number,
      expiry?: string,
    ) => {
      const declared = await inbound.declare({
        wholesalerId: W,
        expectedAt: inDays(1),
        items: [{ productId, quantity: received }],
        actorId: ACTOR,
      });
      const shipment: InboundShipmentDto = await inbound.receive({
        id: declared.id,
        items: declared.items.map((item) => ({
          itemId: item.id,
          receivedQty: received,
          defectiveQty: 0,
          cell: 'A-01',
          ...(expiry ? { batch: 'P-1', expiryDate: expiry } : {}),
        })),
        actorId: ACTOR,
      });
      const created = await requests.create({
        wholesalerId: W,
        lotId: shipment.items[0].id,
        quantity,
        comment: 'Olib ketamiz',
        actorId: '501',
      });
      return { shipment, request: created };
    };
    const events = (eventType: string) =>
      ds.query(
        `SELECT aggregate_type AS "aggregateType", aggregate_id AS "aggregateId", payload
         FROM inventory.outbox_event WHERE event_type = $1 ORDER BY id`,
        [eventType],
      ) as Promise<
        Array<{
          aggregateType: string;
          aggregateId: string;
          payload: Record<string, unknown>;
        }>
      >;
    const listed = async (number: string) =>
      (await requests.list({ wholesalerId: W, limit: 100 })).items.find(
        (item) => item.number === number,
      )!;
    const dbRow = async (number: string) =>
      (
        (await ds.query(
          `SELECT status, to_char(pickup_date, 'YYYY-MM-DD') AS "pickupDate", scheduled_by::text AS "scheduledBy",
                reject_reason AS "rejectReason", rejected_by::text AS "rejectedBy", rejected_at AS "rejectedAt"
           FROM inventory.lot_return_request WHERE id = $1`,
          [idOf(number)],
        )) as Array<Record<string, unknown>>
      )[0];
    const field400 = (field: string) =>
      expect.objectContaining({
        status: 400,
        response: expect.objectContaining({
          details: [expect.objectContaining({ field })],
        }),
      });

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
      inbound = new InboundService(
        ds,
        catalog as never,
        { emit: jest.fn(() => of(undefined)) } as never,
      );
      stock = new WholesalerStockService(ds);
      requests = new LotReturnRequestService(ds, stock);
      returns = new WholesalerReturnService(ds, stock);
      decisions = new LotReturnDecisionService(ds);
    }, 300_000);

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS inventory CASCADE');
        await ds.destroy();
      }
      await lock?.end();
    });

    it('kun belgilash: noto‘g‘ri, o‘tgan yoki 60 kundan keyingi kun — 400 details[pickupDate]; noto‘g‘ri ID va yo‘q so‘rov — 404; actorId — 400; hech narsa yozilmaydi', async () => {
      const { request } = await requestFor('41', 5, 2);
      for (const pickupDate of [
        undefined,
        20261220,
        '2026-02-30',
        '2026-13-01',
        '20261220',
        ` ${inDays(1)}`,
        inDays(-1),
        inDays(61),
      ])
        await expect(
          decisions.schedule({
            id: idOf(request.id),
            pickupDate,
            actorId: ADMIN,
          }),
        ).rejects.toEqual(field400('pickupDate'));
      await expect(
        decisions.schedule({
          id: idOf(request.id),
          pickupDate: inDays(1),
          actorId: 'admin',
        }),
      ).rejects.toEqual(field400('actorId'));
      for (const id of ['abc', '0', 'OT-000001', '', null, '99999'])
        await expect(
          decisions.schedule({ id, pickupDate: inDays(1), actorId: ADMIN }),
        ).rejects.toMatchObject({ status: 404, message: 'So‘rov topilmadi' });

      expect(await dbRow(request.id)).toMatchObject({
        status: LotReturnRequestStatus.REQUESTED,
        pickupDate: null,
        scheduledBy: null,
      });
      expect(await events(LOT_RETURN_SCHEDULED_EVENT)).toEqual([]);
    });

    it('kun belgilash: REQUESTED → SCHEDULED (60-kun, rescheduled false); o‘sha kun — o‘zgarishsiz, hodisasiz; boshqa kun (RR-… ID bilan) — rescheduled true; javob va ro‘yxat — pickupDate, decidedAt', async () => {
      const { shipment, request } = await requestFor('42', 8, 3, inDays(200));
      const id = idOf(request.id);
      const before = (await events(LOT_RETURN_SCHEDULED_EVENT)).length;

      const first = await decisions.schedule({
        id,
        pickupDate: inDays(60),
        actorId: ADMIN,
      });
      expect(first).toMatchObject({
        id,
        number: request.id,
        status: LotReturnRequestStatus.SCHEDULED,
        wholesalerId: W,
        wholesalerName: null,
        lotId: shipment.items[0].id,
        lotNumber: shipment.number,
        productName: 'Mahsulot 42',
        quantity: 3,
        comment: 'Olib ketamiz',
        pickupDate: inDays(60),
        rejectReason: null,
        decidedAt: expect.any(Date),
        actId: null,
      });
      expect(await dbRow(request.id)).toMatchObject({ scheduledBy: ADMIN });
      const scheduled = (await events(LOT_RETURN_SCHEDULED_EVENT)).slice(
        before,
      );
      expect(scheduled).toEqual([
        {
          aggregateType: 'lot_return_request',
          aggregateId: id,
          payload: {
            requestId: id,
            number: request.id,
            lotId: shipment.items[0].id,
            lotNumber: shipment.number,
            wholesalerId: W,
            productName: 'Mahsulot 42',
            sku: 'SKU-42',
            quantity: 3,
            pickupDate: inDays(60),
            rescheduled: false,
            scheduledAt: first.decidedAt!.toISOString(),
          },
        },
      ]);

      // o‘sha kun — o‘zgarishsiz: hodisa yo‘q, qaror payti o‘sha
      const same = await decisions.schedule({
        id,
        pickupDate: inDays(60),
        actorId: '8',
      });
      expect(same).toEqual(first);
      expect(await dbRow(request.id)).toMatchObject({ scheduledBy: ADMIN });
      expect((await events(LOT_RETURN_SCHEDULED_EVENT)).length).toBe(
        before + 1,
      );

      const moved = await decisions.schedule({
        id: request.id,
        pickupDate: inDays(0),
        actorId: '8',
      });
      expect(moved).toMatchObject({
        status: LotReturnRequestStatus.SCHEDULED,
        pickupDate: inDays(0),
      });
      expect(moved.decidedAt!.getTime()).toBeGreaterThanOrEqual(
        first.decidedAt!.getTime(),
      );
      const last = (await events(LOT_RETURN_SCHEDULED_EVENT)).at(-1)!;
      expect(last.payload).toMatchObject({
        pickupDate: inDays(0),
        rescheduled: true,
      });
      expect(await listed(request.id)).toEqual(moved);
    });

    it('rad etish (TC4): sababsiz, bo‘sh, qisqa yoki 500 dan uzun — 400 details[reason]; sabab bilan — REJECTED, tozalangan sabab, outbox; yopilgan so‘rov — 409, sahifadan chiqadi', async () => {
      const { request } = await requestFor('43', 6, 4);
      const id = idOf(request.id);
      for (const reason of [
        undefined,
        null,
        42,
        '',
        '   ',
        ' a\u0085\u202e ',
        'ab',
        'x'.repeat(501),
      ])
        await expect(
          decisions.reject({ id, reason, actorId: ADMIN }),
        ).rejects.toEqual(field400('reason'));
      expect(await events(LOT_RETURN_REJECTED_EVENT)).toEqual([]);

      const rejected = await decisions.reject({
        id,
        reason: '  Hujjat\u0000  yo‘q\u202e ',
        actorId: ADMIN,
      });
      expect(rejected).toMatchObject({
        number: request.id,
        status: LotReturnRequestStatus.REJECTED,
        pickupDate: null,
        rejectReason: 'Hujjat yo‘q',
        decidedAt: expect.any(Date),
        actId: null,
      });
      expect(await dbRow(request.id)).toMatchObject({
        rejectReason: 'Hujjat yo‘q',
        rejectedBy: ADMIN,
        rejectedAt: rejected.decidedAt,
      });
      expect(await events(LOT_RETURN_REJECTED_EVENT)).toEqual([
        {
          aggregateType: 'lot_return_request',
          aggregateId: id,
          payload: expect.objectContaining({
            requestId: id,
            number: request.id,
            wholesalerId: W,
            quantity: 4,
            reason: 'Hujjat yo‘q',
            rejectedAt: rejected.decidedAt!.toISOString(),
          }),
        },
      ]);
      expect(await listed(request.id)).toEqual(rejected);

      await expect(
        decisions.reject({ id, reason: 'Yana bir bor', actorId: ADMIN }),
      ).rejects.toMatchObject({
        status: 409,
        message: 'So‘rov holati: REJECTED',
      });
      await expect(
        decisions.schedule({ id, pickupDate: inDays(2), actorId: ADMIN }),
      ).rejects.toMatchObject({
        status: 409,
        message: 'So‘rov holati: REJECTED',
      });
      const board = await returns.board({
        variants: VARIANTS,
        wholesalers: [],
      });
      expect(
        board.ready.flatMap((group) => group.lines).map((line) => line.id),
      ).not.toContain(request.id);
      expect((await events(LOT_RETURN_REJECTED_EVENT)).length).toBe(1);
    });

    it('imzo kutayotgan aktdagi so‘rov: rad etish — 409 (akt nomi bilan), o‘zgarmaydi; kunini o‘zgartirish mumkin; ro‘yxatda actId; akt bekor qilingach — rad etiladi', async () => {
      const { request } = await requestFor('44', 5, 2);
      const id = idOf(request.id);
      const act = await returns.createAct({
        wholesalerId: W,
        lineIds: [request.id],
        actorId: ACTOR,
        variants: VARIANTS,
      });
      expect(await listed(request.id)).toMatchObject({
        status: LotReturnRequestStatus.SCHEDULED,
        pickupDate: inDays(0),
        actId: act.id,
      });

      await expect(
        decisions.reject({ id, reason: 'Hujjat yo‘q', actorId: ADMIN }),
      ).rejects.toMatchObject({
        status: 409,
        message: `So‘rov ${act.id} aktida — avval aktni bekor qiling`,
      });
      expect(await dbRow(request.id)).toMatchObject({
        status: LotReturnRequestStatus.SCHEDULED,
        rejectReason: null,
      });

      const moved = await decisions.schedule({
        id,
        pickupDate: inDays(3),
        actorId: ADMIN,
      });
      expect(moved).toMatchObject({ pickupDate: inDays(3), actId: act.id });
      expect(
        (await events(LOT_RETURN_SCHEDULED_EVENT)).at(-1)!.payload,
      ).toMatchObject({
        requestId: id,
        rescheduled: true,
        pickupDate: inDays(3),
      });

      await returns.cancelAct({ id: act.id, reason: null, actorId: ACTOR });
      expect((await listed(request.id)).actId).toBeNull();
      await expect(
        decisions.reject({ id, reason: 'Hujjat yo‘q', actorId: ADMIN }),
      ).resolves.toMatchObject({
        status: LotReturnRequestStatus.REJECTED,
        pickupDate: inDays(3),
        actId: null,
      });
    });

    it('yopiq holat (DONE, CANCELLED) — kun belgilash ham, rad etish ham 409', async () => {
      const { request } = await requestFor('45', 4, 1);
      const id = idOf(request.id);
      for (const status of [
        LotReturnRequestStatus.DONE,
        LotReturnRequestStatus.CANCELLED,
      ]) {
        await ds.query(
          `UPDATE inventory.lot_return_request SET status = $2 WHERE id = $1`,
          [id, status],
        );
        await expect(
          decisions.schedule({ id, pickupDate: inDays(1), actorId: ADMIN }),
        ).rejects.toMatchObject({
          status: 409,
          message: `So‘rov holati: ${status}`,
        });
        await expect(
          decisions.reject({ id, reason: 'Hujjat yo‘q', actorId: ADMIN }),
        ).rejects.toMatchObject({
          status: 409,
          message: `So‘rov holati: ${status}`,
        });
      }
    });

    it('akt tuzish va rad etish bir vaqtda (R5, so‘rov qatori qulfi): faqat bittasi o‘tadi, holat izchil', async () => {
      for (const round of [0, 1, 2]) {
        const { request } = await requestFor('41', 3, 1);
        const [created, rejected] = await Promise.allSettled([
          returns.createAct({
            wholesalerId: W,
            lineIds: [request.id],
            actorId: ACTOR,
            variants: VARIANTS,
          }),
          decisions.reject({
            id: idOf(request.id),
            reason: `Raund ${round}`,
            actorId: ADMIN,
          }),
        ]);
        expect(
          [created, rejected].filter((r) => r.status === 'fulfilled'),
        ).toHaveLength(1);
        const loser = (
          created.status === 'rejected' ? created : rejected
        ) as PromiseRejectedResult;
        expect(loser.reason).toMatchObject({ status: 409 });
        const row = await listed(request.id);
        if (created.status === 'fulfilled')
          expect(row).toMatchObject({
            status: LotReturnRequestStatus.SCHEDULED,
            actId: created.value.id,
            rejectReason: null,
          });
        else
          expect(row).toMatchObject({
            status: LotReturnRequestStatus.REJECTED,
            actId: null,
            rejectReason: `Raund ${round}`,
          });
      }
    });
  },
);
