import { ArgumentsHost } from '@nestjs/common';
import { Client } from 'pg';
import { firstValueFrom, of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AttentionVariant,
  ErrorCode,
  InboundShipmentDto,
  LotReturnRequestStatus,
  RpcHttpExceptionFilter,
  STOCK_DEPLETED_EVENT,
  StockMovementType,
  WHOLESALER_RETURN_ACT_HANDED_EVENT,
  WholesalerReturnActDto,
  WholesalerReturnActStatus,
  WholesalerReturnLineSource,
  WholesalerReturnScanCheck,
  wholesalerReturnScanProblemOf,
} from '@app/common';
import { INVENTORY_DB } from './database';
import { InboundService } from './inbound.service';
import { InventoryService } from './inventory.service';
import { LotReturnRequestService } from './lot-return-request.service';
import { ReturnInspectionService } from './return-inspection.service';
import { returnedQtyJoin } from './wholesaler-return.queries';
import { WholesalerReturnService } from './wholesaler-return.service';
import { WholesalerStockService } from './wholesaler-stock.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inbound, attention, qoldiq va so‘rov integration spec’lari bilan bir qulf — bitta `inventory` sxemasi. */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const W = '35';
const ACTOR = '61';
const WAREHOUSE_ACTOR = '62';

const inDays = (days: number) => {
  const today = new Date().toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const variantOf = (productId: string) => String(Number(productId) + 800);
const v = (productId: string): AttentionVariant => ({
  wholesalerId: W,
  productId,
  productName: `Mahsulot ${productId}`,
  variantId: variantOf(productId),
  sku: `SKU-${productId}`,
  onSale: true,
});
/** Katalog variantlari (gateway beradi) — saralashdagi brak egasi (R6). */
const VARIANTS = ['42'].map(v);
const idOf = (number: string) => number.replace(/^[A-Z]+-0*/, '');

/**
 * BE-57 (OMB-6, §4.3) haqiqiy PostgreSQL da: vakilga topshirish — TC1 (to‘liq), TC2 (skan xatosi, hech narsa
 * o‘zgarmaydi), TC3 (takror), TC6 (band), TC7 (faqat brak), R4 (partiya qoidasi qulf ostida, qator-ma-qator), bir
 * vaqtdagi ikki topshirish, kirish (400) va «Offer qoldig‘i tugadi» faqat bo‘sh qoldiq 0 ga tushganda.
 */
describeWithPostgres(
  'BE-57: optovikka topshirish — vakilga berish (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let ds: DataSource;
    let inventory: InventoryService;
    let inbound: InboundService;
    let grading: ReturnInspectionService;
    let stock: WholesalerStockService;
    let requests: LotReturnRequestService;
    let returns: WholesalerReturnService;
    const catalog = {
      send: jest.fn(
        (pattern: { cmd: string }, data: Record<string, unknown>) => {
          if (pattern.cmd === 'catalog.inventory.products')
            return of(
              (data.productIds as string[]).map((productId) => ({
                productId,
                productName: `Mahsulot ${productId}`,
                variantId: variantOf(productId),
                sku: `SKU-${productId}`,
                barcode: productId === '11' ? '4780000000011' : null,
                wholesalerId: W,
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
    ): Promise<InboundShipmentDto> => {
      const declared = await inbound.declare({
        wholesalerId: W,
        expectedAt: inDays(1),
        items: Object.entries(lines).map(([productId, [quantity]]) => ({
          productId,
          quantity,
        })),
        actorId: ACTOR,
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
        actorId: ACTOR,
      });
    };
    const rcvOf = (shipment: InboundShipmentDto, productId: string) =>
      `RCV-${shipment.items.find((item) => item.productId === productId)!.id}`;
    const reserve = (
      orderRef: string,
      items: Array<{ variantId: string; quantity: number }>,
    ) =>
      inventory.reserveAvailable({
        orderRef,
        items,
        idempotencyKey: `r-${orderRef}`,
      });
    const ship = async (
      orderRef: string,
      items: Array<{ variantId: string; quantity: number }>,
    ) => {
      await reserve(orderRef, items);
      await inventory.commit({ orderRef, idempotencyKey: `c-${orderRef}` });
    };
    /** Qaytgan posilka: `quantity` dona topshirilib, `defective` tasi brak deb saralanadi. */
    const gradedDefect = async (
      orderRef: string,
      productId: string,
      quantity: number,
      defective: number,
    ) => {
      const variantId = variantOf(productId);
      await ship(orderRef, [{ variantId, quantity }]);
      await grading.grade({
        orderRef,
        items: [{ variantId, sellable: quantity - defective, defective }],
        actorId: ACTOR,
      });
      const [row] = (await ds.query(
        `SELECT id::text FROM inventory.return_inspection WHERE order_ref = $1`,
        [orderRef],
      )) as Array<{ id: string }>;
      return `RET-${row.id}`;
    };
    const request = async (productId: string, quantity: number, index = 0) =>
      requests.create({
        wholesalerId: W,
        lotId: (await stock.lots({ wholesalerId: W, productId })).items[index]
          .id,
        quantity,
        comment: null,
        actorId: '501',
      });
    const create = (lineIds: string[]) =>
      returns.createAct({
        wholesalerId: W,
        lineIds,
        actorId: ACTOR,
        variants: VARIANTS,
      });
    const handover = (
      act: Pick<WholesalerReturnActDto, 'id'>,
      scans: Array<{ barcode: string; quantity: number }>,
      extra: Record<string, unknown> = {},
    ) =>
      returns.handoverAct({
        id: act.id,
        representative: 'Karimov Akmal',
        scans,
        actorId: WAREHOUSE_ACTOR,
        ...extra,
      });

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
    const stockOf = async (productId: string) =>
      (
        (await ds.query(
          `SELECT quantity_on_hand AS "onHand", quantity_reserved AS reserved
           FROM inventory.stock WHERE variant_id = $1`,
          [variantOf(productId)],
        )) as Array<{ onHand: number; reserved: number }>
      )[0];
    const lotsOf = (productId: string) =>
      ds.query(
        `SELECT id::text, quantity FROM inventory.stock_lot WHERE variant_id = $1 ORDER BY id`,
        [variantOf(productId)],
      ) as Promise<Array<{ id: string; quantity: number }>>;
    const requestStatus = async (number: string) =>
      (
        (await ds.query(
          `SELECT status, done_at AS "doneAt" FROM inventory.lot_return_request WHERE id = $1`,
          [idOf(number)],
        )) as Array<{ status: string; doneAt: Date | null }>
      )[0];
    const actStatus = async (number: string) =>
      (
        (await ds.query(
          `SELECT status FROM inventory.wholesaler_return_act WHERE id = $1`,
          [idOf(number)],
        )) as Array<{ status: string }>
      )[0].status;
    const actLines = (number: string) =>
      ds.query(
        `SELECT id::text, source, source_id::text AS "sourceId" FROM inventory.wholesaler_return_act_line
        WHERE act_id = $1 ORDER BY id`,
        [idOf(number)],
      ) as Promise<Array<{ id: string; source: string; sourceId: string }>>;
    const movementsOf = (lineIds: string[]) =>
      ds.query(
        `SELECT variant_id::text AS "variantId", type, quantity, on_hand_after AS "onHandAfter",
              reserved_after AS "reservedAfter", reference_type AS "referenceType",
              reference_id::text AS "referenceId", reason, actor_id::text AS "actorId"
         FROM inventory.stock_movement
        WHERE reference_type = 'WHOLESALER_RETURN_LINE' AND reference_id = ANY($1::bigint[])
        ORDER BY id`,
        [lineIds],
      ) as Promise<Array<Record<string, unknown>>>;
    const count = async (table: string, where = 'TRUE') =>
      Number(
        (
          (await ds.query(
            `SELECT COUNT(*)::int AS n FROM inventory.${table} WHERE ${where}`,
          )) as Array<{ n: number }>
        )[0].n,
      );
    const returnedOf = async (
      source: WholesalerReturnLineSource,
      table: string,
      id: string,
    ) =>
      Number(
        (
          (await ds.query(
            `SELECT rt.qty FROM inventory.${table} x ${returnedQtyJoin(source, 'rt', 'x.id')} WHERE x.id = $1`,
            [id],
          )) as Array<{ qty: number }>
        )[0].qty,
      );
    /** Hech narsa o‘zgarmaganini solishtirish uchun: qoldiq, partiyalar, so‘rovlar, aktlar, harakatlar, outbox. */
    const snapshot = async (productIds: string[], numbers: string[]) => ({
      stocks: await Promise.all(productIds.map(stockOf)),
      lots: await Promise.all(productIds.map(lotsOf)),
      requests: await Promise.all(
        numbers
          .filter((n) => n.startsWith('RR-'))
          .map(async (n) => (await requestStatus(n)).status),
      ),
      acts: await Promise.all(
        numbers.filter((n) => n.startsWith('OT-')).map(actStatus),
      ),
      movements: await count('stock_movement'),
      outbox: await count('outbox_event'),
    });
    const offerOutOfStock = async (productId: string) =>
      (await events(STOCK_DEPLETED_EVENT)).filter((e) =>
        (e.payload.variantIds as string[]).includes(variantOf(productId)),
      ).length;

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
      grading = new ReturnInspectionService(ds, catalog as never);
      stock = new WholesalerStockService(ds);
      requests = new LotReturnRequestService(ds, stock);
      returns = new WholesalerReturnService(ds, stock);
    }, 300_000);

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS inventory CASCADE');
        await ds.destroy();
      }
      await lock?.end();
    });

    it('TC1: brak 3 + partiya 5 → skanlar (bo‘shliq, kichik harf, takror kod qo‘shiladi) → HANDED; brak qaytarilgan 3, partiya va ombor −5, ikki harakat (−3 ombor o‘zgarmaydi, −5), so‘rov DONE, outbox act-handed', async () => {
      const defects = await receive({ '11': [10, 10, 3] });
      const lotShipment = await receive({ '12': [8, 8, 0, inDays(200)] });
      const rr = await request('12', 5);
      const rcv = rcvOf(defects, '11');
      const act = await create([rcv, rr.id]);
      const depletedBefore = (await events(STOCK_DEPLETED_EVENT)).length;

      const scans = [
        { barcode: '4780 0000 00011', quantity: 2 },
        { barcode: '4780000000011', quantity: 1 },
        { barcode: ' sku-12 ', quantity: 5 },
      ];
      // R20: 2 qator, 8 dona skanerlandi
      expect(scans.reduce((sum, s) => sum + s.quantity, 0)).toBe(8);
      const result = await handover(act, scans, {
        representative: '  Karimov\u0085 Akmal ‎',
        proxyNo: ' 17/12 ',
        objection: '  1 ta quti\n\u0007 ezilgan ',
      });
      expect(result.transitioned).toBe(true);
      expect(result.act).toMatchObject({
        id: act.id,
        status: WholesalerReturnActStatus.HANDED,
        handedById: WAREHOUSE_ACTOR,
        representative: 'Karimov Akmal',
        proxyNo: '17/12',
        objection: '1 ta quti ezilgan',
        totalQuantity: 8,
        defectQuantity: 3,
        lotReturnQuantity: 5,
        cancelledAt: null,
      });
      expect(result.act.handedAt).toBeInstanceOf(Date);
      for (const n of [
        result.act.totalQuantity,
        result.act.defectQuantity,
        result.act.lotReturnQuantity,
        ...result.act.lines.map((line) => line.quantity),
      ])
        expect(typeof n).toBe('number');

      // brak hisobi: qaytarilgan 3 (kabinet / diqqat / panel shu bo‘lakdan oladi)
      expect(
        await returnedOf(
          WholesalerReturnLineSource.INBOUND,
          'inbound_shipment_item',
          idOf(rcv),
        ),
      ).toBe(3);
      expect(await stockOf('11')).toEqual({ onHand: 7, reserved: 0 });
      expect(await stockOf('12')).toEqual({ onHand: 3, reserved: 0 });
      expect((await lotsOf('12')).map((lot) => lot.quantity)).toEqual([3]);
      const [lot] = (await stock.lots({ wholesalerId: W, productId: '12' }))
        .items;
      expect(lot).toMatchObject({
        shipmentId: lotShipment.id,
        onHand: 3,
        returnRequest: null,
      });

      const lines = await actLines(act.id);
      const lineOf = (source: string) =>
        lines.find((line) => line.source === source)!.id;
      expect(await movementsOf(lines.map((line) => line.id))).toEqual([
        {
          variantId: variantOf('11'),
          type: StockMovementType.RETURN_TO_SUPPLIER,
          quantity: -3,
          onHandAfter: 7,
          reservedAfter: 0,
          referenceType: 'WHOLESALER_RETURN_LINE',
          referenceId: lineOf(WholesalerReturnLineSource.INBOUND),
          reason: `${act.id} · ${rcv} · brak`,
          actorId: WAREHOUSE_ACTOR,
        },
        {
          variantId: variantOf('12'),
          type: StockMovementType.RETURN_TO_SUPPLIER,
          quantity: -5,
          onHandAfter: 3,
          reservedAfter: 0,
          referenceType: 'WHOLESALER_RETURN_LINE',
          referenceId: lineOf(WholesalerReturnLineSource.LOT_RETURN),
          reason: `${act.id} · ${rr.id} · qaytarib olish`,
          actorId: WAREHOUSE_ACTOR,
        },
      ]);
      expect(await requestStatus(rr.id)).toEqual({
        status: LotReturnRequestStatus.DONE,
        doneAt: expect.any(Date),
      });
      expect(await events(WHOLESALER_RETURN_ACT_HANDED_EVENT)).toEqual([
        {
          aggregateType: 'wholesaler_return_act',
          aggregateId: idOf(act.id),
          payload: {
            actId: idOf(act.id),
            number: act.id,
            wholesalerId: W,
            totalQuantity: 8,
            defectQuantity: 3,
            lotReturnQuantity: 5,
            requestIds: [idOf(rr.id)],
            handedAt: (result.act.handedAt as Date).toISOString(),
          },
        },
      ]);
      // bo‘sh qoldiq 8 → 3: «Offer qoldig‘i tugadi» yo‘q
      expect(await events(STOCK_DEPLETED_EVENT)).toHaveLength(depletedBefore);
      const board = await returns.board({ variants: VARIANTS });
      expect(board.acts.map((a) => a.id)).not.toContain(act.id);
      expect(board.handed.map((a) => a.id)).toContain(act.id);
    });

    it('TC2: aktda yo‘q kod — 409 WRONG_ITEM; son farqi va skanerlanmagan kod — 409; extra/details RPC orqali o‘tadi; hech narsa o‘zgarmaydi', async () => {
      const defects = await receive({ '21': [6, 6, 2] });
      await receive({ '22': [5, 5, 0] });
      const rr = await request('22', 3);
      const act = await create([rcvOf(defects, '21'), rr.id]);
      const before = await snapshot(['21', '22'], [rr.id, act.id]);
      expect(before.requests).toEqual([LotReturnRequestStatus.SCHEDULED]);

      const unknown = (await handover(act, [
        { barcode: 'SKU-21', quantity: 2 },
        { barcode: 'sku-22', quantity: 3 },
        { barcode: 'xyz 1', quantity: 1 },
      ]).catch((e: unknown) => e)) as {
        status: number;
        message: string;
        response: Record<string, unknown>;
      };
      expect(unknown).toMatchObject({
        status: 409,
        message: 'Aktda yo‘q tovar skanerlandi: XYZ1',
        response: {
          errorCode: ErrorCode.WRONG_ITEM,
          details: [
            { field: 'scans', error: 'Aktda yo‘q tovar skanerlandi: XYZ1' },
          ],
          extra: {
            scanCheck: WholesalerReturnScanCheck.UNKNOWN_CODE,
            unknownCodes: '["XYZ1"]',
            mismatches: '[]',
          },
        },
      });
      // gateway’ga RPC filtri orqali yetadi (audit — R19)
      const rpc = (await firstValueFrom(
        new RpcHttpExceptionFilter().catch(
          unknown as never,
          {} as ArgumentsHost,
        ),
      ).catch((e: unknown) => e)) as Record<string, unknown>;
      expect(rpc).toMatchObject({
        statusCode: 409,
        errorCode: ErrorCode.WRONG_ITEM,
        details: [{ field: 'scans' }],
      });
      expect(wholesalerReturnScanProblemOf(rpc.extra)).toEqual({
        unknownCodes: ['XYZ1'],
        mismatches: [],
      });
      expect(await snapshot(['21', '22'], [rr.id, act.id])).toEqual(before);

      await expect(
        handover(act, [
          { barcode: 'SKU-21', quantity: 1 },
          { barcode: 'SKU-22', quantity: 3 },
        ]),
      ).rejects.toMatchObject({
        status: 409,
        message:
          'Skanerlangan son aktdagi bilan mos emas: SKU-21 — aktda 2, skanerlandi 1',
        response: {
          errorCode: ErrorCode.CONFLICT,
          details: [
            {
              field: 'scans',
              error:
                'Skanerlangan son aktdagi bilan mos emas: SKU-21 — aktda 2, skanerlandi 1',
            },
          ],
          extra: {
            scanCheck: WholesalerReturnScanCheck.QUANTITY_MISMATCH,
            unknownCodes: '[]',
            mismatches: '[{"code":"SKU-21","expected":2,"scanned":1}]',
          },
        },
      });
      const missing = (await handover(act, [
        { barcode: 'SKU-21', quantity: 2 },
        { barcode: 'SKU-21', quantity: 1 },
      ]).catch((e: unknown) => e)) as { response: { extra: unknown } };
      expect(wholesalerReturnScanProblemOf(missing.response.extra)).toEqual({
        unknownCodes: [],
        // akt qatorlari tartibida: avval qaytarib olish, keyin brak
        mismatches: [
          { code: 'SKU-22', expected: 3, scanned: 0 },
          { code: 'SKU-21', expected: 2, scanned: 3 },
        ],
      });
      expect(await snapshot(['21', '22'], [rr.id, act.id])).toEqual(before);
      expect(before.acts).toEqual([
        WholesalerReturnActStatus.AWAITING_SIGNATURE,
      ]);
    });

    it('TC3: takroriy topshirish — o‘sha HANDED akt, transitioned false, skan tekshirilmaydi, yangi harakat va hodisa yo‘q; bekor qilingan — 409, yo‘q — 404', async () => {
      const defects = await receive({ '23': [3, 3, 1] });
      const rcv = rcvOf(defects, '23');
      const act = await create([rcv]);
      const first = await handover(act, [{ barcode: 'SKU-23', quantity: 1 }]);
      expect(first.transitioned).toBe(true);
      const before = await snapshot(['23'], [act.id]);

      const again = await handover(act, [{ barcode: 'BOSHQA', quantity: 9 }], {
        representative: 'Boshqa vakil',
      });
      expect(again.transitioned).toBe(false);
      expect(again.act).toEqual(first.act);
      expect(await snapshot(['23'], [act.id])).toEqual(before);

      const other = await receive({ '24': [2, 2, 1] });
      const cancelled = await create([rcvOf(other, '24')]);
      await returns.cancelAct({ id: cancelled.id, actorId: ACTOR });
      await expect(
        handover(cancelled, [{ barcode: 'SKU-24', quantity: 1 }]),
      ).rejects.toMatchObject({ status: 409, message: 'Akt bekor qilingan' });
      for (const id of ['OT-999999', 'abc'])
        await expect(
          handover({ id }, [{ barcode: 'SKU-24', quantity: 1 }]),
        ).rejects.toMatchObject({ status: 404, message: 'Akt topilmadi' });
    });

    it('TC6: sotuvdagi partiya to‘liq band — 409, band va hammasi joyida; sotuvdan chiqqan partiya bo‘sh qoldiq 0 da ham topshiriladi (band saqlanadi, «Offer» xabari yo‘q)', async () => {
      await receive({ '31': [5, 5, 0, inDays(200)] });
      const rr = await request('31', 3);
      const act = await create([rr.id]);
      await reserve('9601', [{ variantId: variantOf('31'), quantity: 5 }]);
      const before = await snapshot(['31'], [rr.id, act.id]);
      await expect(
        handover(act, [{ barcode: 'SKU-31', quantity: 3 }]),
      ).rejects.toMatchObject({
        status: 409,
        message: `5 dona buyurtmalarga band — band bo‘shamaguncha topshirib bo‘lmaydi (${rr.id})`,
      });
      expect(await snapshot(['31'], [rr.id, act.id])).toEqual(before);
      expect(before.stocks).toEqual([{ onHand: 5, reserved: 5 }]);
      const [reservation] = (await ds.query(
        `SELECT status FROM inventory.reservation WHERE order_ref = 9601`,
      )) as Array<{ status: string }>;
      expect(reservation.status).toBe('HELD');

      // sotuvdan chiqqan partiya 6 + muddatsiz 2 (band 2): bo‘sh = 8 − 2 − 6 = 0
      await receive({ '32': [6, 6, 0, inDays(50)] });
      await receive({ '32': [2, 2, 0] });
      await reserve('9602', [{ variantId: variantOf('32'), quantity: 2 }]);
      const withdrawn = await request('32', 6, 1);
      const blockedAct = await create([withdrawn.id]);
      const depletedBefore = await offerOutOfStock('32');
      const result = await handover(blockedAct, [
        { barcode: 'SKU-32', quantity: 6 },
      ]);
      expect(result.transitioned).toBe(true);
      expect(await stockOf('32')).toEqual({ onHand: 2, reserved: 2 });
      expect((await lotsOf('32')).map((lot) => lot.quantity)).toEqual([0]);
      const lines = await actLines(blockedAct.id);
      expect(await movementsOf(lines.map((l) => l.id))).toMatchObject([
        { quantity: -6, onHandAfter: 2, reservedAfter: 2 },
      ]);
      expect(await offerOutOfStock('32')).toBe(depletedBefore);
    });

    it('TC7: faqat brak (ikki qabul + saralash, 3 dona) — qoldiq o‘zgarmaydi, uch harakat, qaytarilgan hisob, so‘rovsiz hodisa', async () => {
      const first = await receive({ '41': [4, 4, 1] });
      const second = await receive({ '41': [3, 3, 1] });
      await receive({ '42': [5, 5, 0] });
      const ret = await gradedDefect('9701', '42', 2, 1);
      const act = await create([rcvOf(first, '41'), rcvOf(second, '41'), ret]);
      expect(act).toMatchObject({ defectQuantity: 3, lotReturnQuantity: 0 });
      const stocksBefore = [await stockOf('41'), await stockOf('42')];
      const depleted = (await events(STOCK_DEPLETED_EVENT)).length;

      const result = await handover(act, [
        { barcode: 'SKU-41', quantity: 2 },
        { barcode: 'SKU-42', quantity: 1 },
      ]);
      expect(result.transitioned).toBe(true);
      expect([await stockOf('41'), await stockOf('42')]).toEqual(stocksBefore);
      const movements = await movementsOf(
        (await actLines(act.id)).map((l) => l.id),
      );
      expect(movements.map((m) => [m.variantId, m.quantity])).toEqual([
        [variantOf('41'), -1],
        [variantOf('41'), -1],
        [variantOf('42'), -1],
      ]);
      expect(movements.map((m) => m.onHandAfter)).toEqual([
        stocksBefore[0].onHand,
        stocksBefore[0].onHand,
        stocksBefore[1].onHand,
      ]);
      expect(
        await returnedOf(
          WholesalerReturnLineSource.RETURN,
          'return_inspection',
          idOf(ret),
        ),
      ).toBe(1);
      expect((await events(WHOLESALER_RETURN_ACT_HANDED_EVENT)).at(-1)).toEqual(
        expect.objectContaining({
          payload: expect.objectContaining({
            actId: idOf(act.id),
            defectQuantity: 3,
            lotReturnQuantity: 0,
            requestIds: [],
          }),
        }),
      );
      expect(await events(STOCK_DEPLETED_EVENT)).toHaveLength(depleted);
    });

    it('R4: bir variantning ikki muddatsiz qatori yig‘indisi qatorlar qoldig‘idan ko‘p — 409 (oldingi qatorlar qo‘llangan bo‘lsa ham), partiyalar o‘zgarmaydi; yetarli bo‘lsa — qator-ma-qator to‘g‘ri hisob', async () => {
      const older = await receive({ '51': [10, 10, 0] });
      const newer = await receive({ '51': [5, 5, 0] });
      await receive({ '51': [4, 4, 0, inDays(200)] });
      // partiyalar: muddatli (4), yangi muddatsiz (5), eski muddatsiz (10) — so‘rovlar shu tartibda
      const tracked = await request('51', 3, 0);
      const fromNewer = await request('51', 5, 1);
      const fromOlder = await request('51', 10, 2);
      const act = await create([fromOlder.id, tracked.id, fromNewer.id]);
      // 2 dona muddatsiz tovar hisobdan chiqdi: muddatsiz jami 13 < 5 + 10
      await ds.query(
        `UPDATE inventory.stock SET quantity_on_hand = quantity_on_hand - 2 WHERE variant_id = $1`,
        [variantOf('51')],
      );
      const numbers = [tracked.id, fromNewer.id, fromOlder.id, act.id];
      const before = await snapshot(['51'], numbers);
      await expect(
        handover(act, [{ barcode: 'SKU-51', quantity: 18 }]),
      ).rejects.toMatchObject({
        status: 409,
        message: `Partiyada 8 dona qoldi — aktda 10 (${fromOlder.id})`,
      });
      expect(await snapshot(['51'], numbers)).toEqual(before);
      expect(before.lots[0].map((lot) => lot.quantity)).toEqual([4]);

      await ds.query(
        `UPDATE inventory.stock SET quantity_on_hand = quantity_on_hand + 2 WHERE variant_id = $1`,
        [variantOf('51')],
      );
      const result = await handover(act, [{ barcode: 'SKU-51', quantity: 18 }]);
      expect(result.transitioned).toBe(true);
      expect(await stockOf('51')).toEqual({ onHand: 1, reserved: 0 });
      expect((await lotsOf('51')).map((lot) => lot.quantity)).toEqual([1]);
      const lots = (await stock.lots({ wholesalerId: W, productId: '51' }))
        .items;
      expect(lots.map((lot) => [lot.shipmentId, lot.onHand])).toEqual([
        [expect.any(String), 1],
        [newer.id, 0],
        [older.id, 0],
      ]);
      const movements = await movementsOf(
        (await actLines(act.id)).map((l) => l.id),
      );
      expect(movements.map((m) => [m.quantity, m.onHandAfter])).toEqual([
        [-3, 16],
        [-5, 11],
        [-10, 1],
      ]);
    });

    it('R4: muddatli partiyada aktdagidan kam qoldi — 409, hech narsa o‘zgarmaydi (422 emas)', async () => {
      await receive({ '61': [5, 5, 0, inDays(200)] });
      const rr = await request('61', 5);
      const act = await create([rr.id]);
      await ship('9801', [{ variantId: variantOf('61'), quantity: 2 }]);
      const before = await snapshot(['61'], [rr.id, act.id]);
      await expect(
        handover(act, [{ barcode: 'SKU-61', quantity: 5 }]),
      ).rejects.toMatchObject({
        status: 409,
        message: `Partiyada 3 dona qoldi — aktda 5 (${rr.id})`,
      });
      expect(await snapshot(['61'], [rr.id, act.id])).toEqual(before);
    });

    it('bir vaqtdagi ikki topshirish — bitta o‘tish, bitta harakatlar to‘plami, bitta hodisa; bo‘sh qoldiq 3 → 0: «Offer qoldig‘i tugadi» bir marta', async () => {
      const defects = await receive({ '71': [4, 4, 2] });
      await receive({ '72': [3, 3, 0] });
      const rr = await request('72', 3);
      const act = await create([rcvOf(defects, '71'), rr.id]);
      const scans = [
        { barcode: 'SKU-71', quantity: 2 },
        { barcode: 'SKU-72', quantity: 3 },
      ];
      const results = await Promise.all([
        handover(act, scans),
        handover(act, scans),
      ]);
      expect(results.map((r) => r.transitioned).sort()).toEqual([false, true]);
      expect(results.map((r) => r.act.status)).toEqual([
        WholesalerReturnActStatus.HANDED,
        WholesalerReturnActStatus.HANDED,
      ]);
      expect(
        await movementsOf((await actLines(act.id)).map((l) => l.id)),
      ).toHaveLength(2);
      expect(
        (await events(WHOLESALER_RETURN_ACT_HANDED_EVENT)).filter(
          (e) => e.aggregateId === idOf(act.id),
        ),
      ).toHaveLength(1);
      expect(await stockOf('72')).toEqual({ onHand: 0, reserved: 0 });
      expect(await offerOutOfStock('72')).toBe(1);
      expect(await offerOutOfStock('71')).toBe(0);
    });

    it('kirish: faqat boshqaruv belgilaridan iborat vakil — 400 details[representative]; noto‘g‘ri skan, matn va actorId — 400; hech narsa o‘zgarmaydi', async () => {
      const defects = await receive({ '81': [2, 2, 1] });
      const act = await create([rcvOf(defects, '81')]);
      const before = await snapshot(['81'], [act.id]);
      const scans = [{ barcode: 'SKU-81', quantity: 1 }];
      const badRequest = (field: string) => ({
        status: 400,
        response: { details: [{ field }] },
      });
      for (const representative of [
        '\u0085‎ \u0007\t',
        '',
        null,
        42,
        'x'.repeat(121),
      ])
        await expect(
          handover(act, scans, { representative }),
        ).rejects.toMatchObject(badRequest('representative'));
      await expect(handover(act, scans, { proxyNo: 7 })).rejects.toMatchObject(
        badRequest('proxyNo'),
      );
      await expect(
        handover(act, scans, { objection: 'x'.repeat(1001) }),
      ).rejects.toMatchObject(badRequest('objection'));
      for (const bad of [
        [],
        'SKU-81',
        [{ barcode: '   ', quantity: 1 }],
        [{ barcode: 'SKU-81', quantity: 0 }],
        [{ barcode: 'SKU-81', quantity: 1.5 }],
        [{ barcode: 'x'.repeat(101), quantity: 1 }],
      ])
        await expect(handover(act, bad as never, {})).rejects.toMatchObject(
          badRequest('scans'),
        );
      await expect(
        handover(act, scans, { actorId: 'x' }),
      ).rejects.toMatchObject(badRequest('actorId'));
      expect(await snapshot(['81'], [act.id])).toEqual(before);

      // ixtiyoriylar bo‘sh — null
      const result = await handover(act, scans, {
        proxyNo: ' \u0085 ',
        objection: '',
      });
      expect(result.act).toMatchObject({ proxyNo: null, objection: null });
    });
  },
);
