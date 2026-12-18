import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AttentionVariant,
  InboundShipmentDto,
  LotReturnRequestStatus,
  WHOLESALER_RETURN_ACT_CANCELLED_EVENT,
  WHOLESALER_RETURN_ACT_READY_EVENT,
  WholesalerReturnActStatus,
  WholesalerReturnLineSource,
} from '@app/common';
import { INVENTORY_DB } from './database';
import { InboundService } from './inbound.service';
import { InventoryService } from './inventory.service';
import { LotReturnRequestService } from './lot-return-request.service';
import { ReturnInspectionService } from './return-inspection.service';
import { WholesalerReturnService } from './wholesaler-return.service';
import { WholesalerStockService } from './wholesaler-stock.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inbound, attention, qoldiq va so‘rov integration spec’lari bilan bir qulf — bitta `inventory` sxemasi. */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const W = '35';
const W2 = '37';
const W3 = '38';
const OTHER = '36';
const ACTOR = '61';

const inDays = (days: number) => {
  const today = new Date().toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const dmy = (day: string) => day.split('-').reverse().join('.');

/** Mahsulot → optovik: 9x — OTHER, 5x — W2, 6x/7x/8x — W3, qolgani — W. */
const ownerOf = (productId: string) =>
  productId.startsWith('9')
    ? OTHER
    : productId.startsWith('5')
      ? W2
      : /^[678]/.test(productId)
        ? W3
        : W;
const v = (productId: string): AttentionVariant => ({
  wholesalerId: ownerOf(productId),
  productId,
  productName: `Mahsulot ${productId}`,
  variantId: String(Number(productId) + 800),
  sku: `SKU-${productId}`,
  onSale: true,
});
/** Katalog variantlari (gateway beradi). 45 — ataylab yo‘q: egasi aniqlanmagan saralash braki. */
const VARIANTS = ['41', '42', '43', '44', '51', '52', '61', '62', '63']
  .concat(['71', '72', '73', '81', '99'])
  .map(v);
const WHOLESALERS = [
  { id: W, name: 'Gadget Trade' },
  { id: W2, name: 'Vita Opt' },
  { id: W3, name: 'Uch Opt' },
];

/**
 * BE-57 (OMB-6) haqiqiy PostgreSQL da: optovikka topshirish sahifasi, akt tuzish (TC1 qismi, TC9), bir vaqtdagi akt,
 * bekor qilish, qaytarib olish qatori qoldig‘i (R4) va partiyalar hisobi tuzatishi.
 */
describeWithPostgres('BE-57: optovikka topshirish akti (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let inventory: InventoryService;
  let inbound: InboundService;
  let grading: ReturnInspectionService;
  let stock: WholesalerStockService;
  let requests: LotReturnRequestService;
  let returns: WholesalerReturnService;
  const catalog = {
    send: jest.fn((pattern: { cmd: string }, data: Record<string, unknown>) => {
      if (pattern.cmd === 'catalog.inventory.products')
        return of(
          (data.productIds as string[]).map((productId) => ({
            productId,
            productName: `Mahsulot ${productId}`,
            variantId: String(Number(productId) + 800),
            sku: `SKU-${productId}`,
            barcode: productId === '41' ? '4780000000041' : null,
            wholesalerId: ownerOf(productId),
            isBad: false,
          })),
        );
      throw new Error(`kutilmagan katalog so‘rovi: ${pattern.cmd}`);
    }),
  };

  /** E’lon qilib qabul qiladi: `lines` — mahsulot → [e’lon, kelgan, brak, muddat?]. */
  const receive = async (
    lines: Record<string, [number, number, number, string?]>,
    comment?: string,
  ): Promise<InboundShipmentDto> => {
    const wholesalerId = ownerOf(Object.keys(lines)[0]);
    const declared = await inbound.declare({
      wholesalerId,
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
      ...(comment ? { comment } : {}),
      actorId: ACTOR,
    });
  };
  const itemOf = (shipment: InboundShipmentDto, productId: string) =>
    shipment.items.find((item) => item.productId === productId)!.id;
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
    comment?: string,
  ) => {
    const variantId = String(Number(productId) + 800);
    await ship(orderRef, [{ variantId, quantity }]);
    await grading.grade({
      orderRef,
      items: [{ variantId, sellable: quantity - defective, defective }],
      ...(comment ? { comment } : {}),
      actorId: ACTOR,
    });
    const [row] = (await ds.query(
      `SELECT id::text FROM inventory.return_inspection WHERE order_ref = $1`,
      [orderRef],
    )) as Array<{ id: string }>;
    return row.id;
  };
  const lotOf = async (productId: string, index = 0) =>
    (await stock.lots({ wholesalerId: ownerOf(productId), productId })).items[
      index
    ];
  const request = async (productId: string, quantity: number, index = 0) =>
    requests.create({
      wholesalerId: ownerOf(productId),
      lotId: (await lotOf(productId, index)).id,
      quantity,
      comment: null,
      actorId: '501',
    });
  const create = (
    wholesalerId: string,
    lineIds: string[],
    quantities?: Array<{ lineId: string; quantity: number }>,
  ) =>
    returns.createAct({
      wholesalerId,
      lineIds,
      quantities,
      actorId: ACTOR,
      variants: VARIANTS,
    });
  const board = () =>
    returns.board({ variants: VARIANTS, wholesalers: WHOLESALERS });
  const groupOf = async (wholesalerId: string) =>
    (await board()).ready.find((group) => group.wholesalerId === wholesalerId);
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
  const count = async (table: string) =>
    Number(
      (
        (await ds.query(
          `SELECT COUNT(*)::int AS n FROM inventory.${table}`,
        )) as Array<{ n: number }>
      )[0].n,
    );
  const requestRow = async (number: string) =>
    (
      (await ds.query(
        `SELECT status, to_char(pickup_date, 'YYYY-MM-DD') AS "pickupDate", scheduled_by::text AS "scheduledBy",
                scheduled_at AS "scheduledAt"
           FROM inventory.lot_return_request WHERE id = $1`,
        [number.replace(/^RR-0*/, '')],
      )) as Array<Record<string, unknown>>
    )[0];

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

  it('sahifa: qabuldagi brak, saralashdagi brak (katalog egasi bilan), qaytarib olish so‘rovlari (REQUESTED va SCHEDULED); tartib, maydonlar, sonlar — number', async () => {
    const received = await receive(
      { '41': [10, 10, 3], '42': [5, 5, 0, inDays(200)] },
      '  2 tasi\u0085 ezilgan  ',
    );
    const untracked = await receive({ '43': [6, 6, 0], '44': [4, 4, 0] });
    await receive({ '45': [3, 3, 0] });
    const retId = await gradedDefect('9301', '43', 2, 1, 'Qadog‘i yirtilgan');
    // 45 — katalog variantlarida yo‘q: egasi aniqlanmaydi, sahifaga chiqmaydi
    await gradedDefect('9302', '45', 1, 1);
    const requested = await request('42', 2);
    const scheduled = await request('44', 3);
    await ds.query(
      `UPDATE inventory.lot_return_request
          SET status = 'SCHEDULED', pickup_date = $2, scheduled_at = now(), scheduled_by = 1
        WHERE id = $1`,
      [scheduled.id.replace(/^RR-0*/, ''), inDays(3)],
    );
    // boshqa optovik (katalog ro‘yxatida yo‘q — o‘chirilgan) — guruhi chiqmaydi
    await receive({ '99': [4, 4, 1] });

    const result = await board();
    expect(result).toMatchObject({
      upcoming: [],
      sortingReturns: 0,
      acts: [],
      handed: [],
      truncated: false,
    });
    expect(result.ready.map((group) => group.wholesalerId)).toEqual([W]);
    const [group] = result.ready;
    expect(group.wholesalerName).toBe('Gadget Trade');
    expect(group.lines).toEqual([
      {
        id: scheduled.id,
        source: WholesalerReturnLineSource.LOT_RETURN,
        productName: 'Mahsulot 44',
        sku: 'SKU-44',
        barcode: 'SKU-44',
        lot: untracked.number,
        basis: scheduled.id,
        basisAt: expect.any(Date),
        orderId: null,
        note: `Qaytarib olish so‘rovi ${scheduled.id} · sotuvdagi partiya, brak emas · olib ketish ${dmy(inDays(3))}`,
        quantity: 3,
        pickupDate: inDays(3),
        variantId: '844',
      },
      {
        id: requested.id,
        source: WholesalerReturnLineSource.LOT_RETURN,
        productName: 'Mahsulot 42',
        sku: 'SKU-42',
        barcode: 'SKU-42',
        lot: `${received.number} · P-1`,
        basis: requested.id,
        basisAt: requested.createdAt,
        orderId: null,
        note: `Qaytarib olish so‘rovi ${requested.id} · sotuvdagi partiya, brak emas`,
        quantity: 2,
        pickupDate: null,
        variantId: '842',
      },
      {
        id: `RCV-${itemOf(received, '41')}`,
        source: WholesalerReturnLineSource.INBOUND,
        productName: 'Mahsulot 41',
        sku: 'SKU-41',
        barcode: '4780000000041',
        lot: received.number,
        basis: received.number,
        basisAt: expect.any(Date),
        orderId: null,
        note: '2 tasi ezilgan',
        quantity: 3,
        pickupDate: null,
        variantId: '841',
      },
      {
        id: `RET-${retId}`,
        source: WholesalerReturnLineSource.RETURN,
        productName: 'Mahsulot 43',
        sku: 'SKU-43',
        barcode: 'SKU-43',
        lot: null,
        basis: 'BA-009301',
        basisAt: expect.any(Date),
        orderId: '9301',
        note: 'Qadog‘i yirtilgan',
        quantity: 1,
        pickupDate: null,
        variantId: '843',
      },
    ]);
    for (const line of group.lines) expect(typeof line.quantity).toBe('number');

    // katalog ro‘yxati berilmasa — filtrsiz (OTHER ham), nom — `Optovik #id`
    const unfiltered = await returns.board({ variants: VARIANTS });
    expect(
      unfiltered.ready.map((g) => [g.wholesalerId, g.wholesalerName]),
    ).toEqual([
      [W, `Optovik #${W}`],
      [OTHER, `Optovik #${OTHER}`],
    ]);
  });

  it('akt tuzish (TC1 qismi, R20): 3 brak + 5 partiya → bitta akt, 2 qator, Σ 8; REQUESTED → SCHEDULED (bugun); outbox act-ready; qatorlar sahifadan chiqadi', async () => {
    const shipment = await receive({
      '51': [10, 10, 3],
      '52': [8, 8, 0, inDays(200)],
    });
    const lot = await request('52', 5);
    const rcv = `RCV-${itemOf(shipment, '51')}`;
    expect((await groupOf(W2))!.lines.map((line) => line.id)).toEqual([
      lot.id,
      rcv,
    ]);

    const act = await create(W2, [rcv, lot.id.replace('RR-0000', 'rr-')]);
    expect(act).toMatchObject({
      id: expect.stringMatching(/^OT-\d{6}$/),
      wholesalerId: W2,
      wholesalerName: `Optovik #${W2}`,
      status: WholesalerReturnActStatus.AWAITING_SIGNATURE,
      createdBy: null,
      createdById: ACTOR,
      handedAt: null,
      handedBy: null,
      handedById: null,
      representative: null,
      proxyNo: null,
      objection: null,
      cancelledAt: null,
      totalQuantity: 8,
      defectQuantity: 3,
      lotReturnQuantity: 5,
      signedScan: null,
    });
    expect(act.number).toBe(act.id);
    expect(act.createdAt).toBeInstanceOf(Date);
    expect(
      act.lines.map((line) => [line.id, line.source, line.quantity]),
    ).toEqual([
      [lot.id, WholesalerReturnLineSource.LOT_RETURN, 5],
      [rcv, WholesalerReturnLineSource.INBOUND, 3],
    ]);
    expect(act.lines.reduce((sum, line) => sum + line.quantity, 0)).toBe(8);
    expect(act.lines[0]).toMatchObject({
      pickupDate: inDays(0),
      lot: `${shipment.number} · P-1`,
      barcode: 'SKU-52',
      note: `Qaytarib olish so‘rovi ${lot.id} · sotuvdagi partiya, brak emas · olib ketish ${dmy(inDays(0))}`,
    });
    for (const n of [
      act.totalQuantity,
      act.defectQuantity,
      ...act.lines.map((l) => l.quantity),
    ])
      expect(typeof n).toBe('number');

    // R2: aktga kirgan REQUESTED so‘rov — SCHEDULED, olib ketish kuni bugun, tuzgan xodim nomidan
    expect(await requestRow(lot.id)).toEqual({
      status: LotReturnRequestStatus.SCHEDULED,
      pickupDate: inDays(0),
      scheduledBy: ACTOR,
      scheduledAt: expect.any(Date),
    });
    const actId = act.id.replace(/^OT-0*/, '');
    expect(await events(WHOLESALER_RETURN_ACT_READY_EVENT)).toEqual([
      {
        aggregateType: 'wholesaler_return_act',
        aggregateId: actId,
        payload: {
          actId,
          number: act.id,
          wholesalerId: W2,
          totalQuantity: 8,
          defectQuantity: 3,
          lotReturnQuantity: 5,
          pickupDate: inDays(0),
          createdAt: act.createdAt.toISOString(),
        },
      },
    ]);
    const after = await board();
    expect(after.ready.find((g) => g.wholesalerId === W2)).toBeUndefined();
    expect(after.acts.map((a) => [a.id, a.wholesalerName])).toEqual([
      [act.id, 'Vita Opt'],
    ]);
    // qoldiq band qilinmaydi va kamaymaydi (topshirishda tekshiriladi)
    expect((await lotOf('52')).onHand).toBe(8);
  });

  it('TC9: qolganidan ko‘p — 409; boshqa aktdagi qator — 409 (akt nomi bilan); RR quantities da, takror kanonik ID, noto‘g‘ri ID — 400; yo‘q — 404; boshqa optovik va egasi aniqlanmagan — 409; xatoda hech narsa yozilmaydi', async () => {
    const shipment = await receive({ '61': [6, 6, 5], '62': [4, 4, 0] });
    const rcv = `RCV-${itemOf(shipment, '61')}`;
    const lot = await request('62', 2);
    const foreign = `RCV-${itemOf(await receive({ '99': [2, 2, 2] }), '99')}`;
    const unowned = `RET-${
      (
        (await ds.query(
          `SELECT id::text FROM inventory.return_inspection WHERE order_ref = 9302`,
        )) as Array<{ id: string }>
      )[0].id
    }`;
    const before = {
      acts: await count('wholesaler_return_act'),
      lines: await count('wholesaler_return_act_line'),
      events: (await events(WHOLESALER_RETURN_ACT_READY_EVENT)).length,
    };
    const conflict = (message: string) => ({ status: 409, message });
    const badRequest = (field: string) => ({
      status: 400,
      response: { details: [{ field }] },
    });

    await expect(
      create(W3, [rcv], [{ lineId: rcv, quantity: 6 }]),
    ).rejects.toMatchObject(
      conflict(`Mavjud brakdan ko‘p: ${rcv} — 5 dona bor, 6 so‘raldi`),
    );
    await expect(
      create(W3, [rcv, lot.id], [{ lineId: lot.id, quantity: 1 }]),
    ).rejects.toMatchObject(badRequest('quantities'));
    await expect(
      create(W3, [rcv], [{ lineId: 'RCV-1', quantity: 1 }]),
    ).rejects.toMatchObject(badRequest('quantities'));
    await expect(
      create(
        W3,
        [rcv],
        [
          { lineId: rcv, quantity: 1 },
          { lineId: rcv.toLowerCase(), quantity: 1 },
        ],
      ),
    ).rejects.toMatchObject(badRequest('quantities'));
    await expect(
      create(W3, [lot.id, lot.id.replace(/^RR-0*/, 'RR-')]),
    ).rejects.toMatchObject({
      status: 400,
      response: {
        details: [{ field: 'lineIds', error: `Qator takrorlangan: ${lot.id}` }],
      },
    });
    for (const lineIds of [['abc'], [], ['BA-000001'], 'RCV-1'])
      await expect(create(W3, lineIds as string[])).rejects.toMatchObject(
        badRequest('lineIds'),
      );
    await expect(create('0', [rcv])).rejects.toMatchObject(
      badRequest('wholesalerId'),
    );
    await expect(create(W3, [rcv, 'RCV-999999'])).rejects.toMatchObject({
      status: 404,
      message: 'Qator topilmadi: RCV-999999',
    });
    await expect(create(W3, [rcv, foreign])).rejects.toMatchObject(
      conflict(`Qator boshqa optovikka tegishli: ${foreign}`),
    );
    await expect(create(W3, [unowned])).rejects.toMatchObject(
      conflict(`Qator egasi aniqlanmadi: ${unowned}`),
    );
    expect({
      acts: await count('wholesaler_return_act'),
      lines: await count('wholesaler_return_act_line'),
      events: (await events(WHOLESALER_RETURN_ACT_READY_EVENT)).length,
    }).toEqual(before);
    expect((await requestRow(lot.id)).status).toBe(
      LotReturnRequestStatus.REQUESTED,
    );

    // qisman: 2 → qolgani 3; 4 so‘ralsa — 409; qolgani (3) — ikkinchi akt; keyin — 409 ikkala akt nomi bilan
    const first = await create(W3, [rcv], [{ lineId: rcv, quantity: 2 }]);
    expect(first.lines.map((line) => line.quantity)).toEqual([2]);
    expect((await groupOf(W3))!.lines.find((l) => l.id === rcv)).toMatchObject({
      quantity: 3,
    });
    await expect(
      create(W3, [rcv], [{ lineId: rcv, quantity: 4 }]),
    ).rejects.toMatchObject(
      conflict(`Mavjud brakdan ko‘p: ${rcv} — 3 dona bor, 4 so‘raldi`),
    );
    const second = await create(W3, [rcv]);
    expect(second.lines.map((line) => line.quantity)).toEqual([3]);
    await expect(create(W3, [rcv])).rejects.toMatchObject(
      conflict(`Qator allaqachon aktlarda (${first.id}, ${second.id}): ${rcv}`),
    );
    // so‘rov bitta aktda — o‘sha akt nomi bilan
    const third = await create(W3, [lot.id]);
    await expect(create(W3, [lot.id])).rejects.toMatchObject(
      conflict(`Qator allaqachon ${third.id} aktida: ${lot.id}`),
    );
  });

  it('bir vaqtdagi ikki akt bitta brak qatoriga (5 dan 3 + 3): biri o‘tadi, ikkinchisi 409 (manba qatori qulfi)', async () => {
    const shipment = await receive({ '63': [5, 5, 5] });
    const rcv = `RCV-${itemOf(shipment, '63')}`;
    const results = await Promise.allSettled([
      create(W3, [rcv], [{ lineId: rcv, quantity: 3 }]),
      create(W3, [rcv], [{ lineId: rcv, quantity: 3 }]),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const [failed] = results.filter(
      (r) => r.status === 'rejected',
    ) as PromiseRejectedResult[];
    expect(failed.reason).toMatchObject({
      status: 409,
      message: `Mavjud brakdan ko‘p: ${rcv} — 2 dona bor, 3 so‘raldi`,
    });
    expect((await groupOf(W3))!.lines.find((l) => l.id === rcv)).toMatchObject({
      quantity: 2,
    });
  });

  it('bekor qilish: qatorlar yana tayyor; takror — o‘z holicha, hodisa bitta; topshirilgan — 409; yo‘q yoki noto‘g‘ri — 404', async () => {
    const shipment = await receive({ '44': [3, 3, 2] });
    const rcv = `RCV-${itemOf(shipment, '44')}`;
    const act = await create(W, [rcv]);
    expect((await groupOf(W))!.lines.map((l) => l.id)).not.toContain(rcv);
    const eventsBefore = (await events(WHOLESALER_RETURN_ACT_CANCELLED_EVENT))
      .length;

    const cancelled = await returns.cancelAct({
      id: act.id.replace(/^OT-0*/, 'OT-0'),
      reason: '  Vakil\u0085 kelmadi ',
      actorId: ACTOR,
    });
    expect(cancelled).toMatchObject({
      id: act.id,
      status: WholesalerReturnActStatus.CANCELLED,
      cancelledAt: expect.any(Date),
      totalQuantity: 2,
    });
    const [row] = (await ds.query(
      `SELECT cancel_reason AS reason, cancelled_by::text AS "by" FROM inventory.wholesaler_return_act WHERE id = $1`,
      [act.id.replace(/^OT-0*/, '')],
    )) as Array<{ reason: string; by: string }>;
    expect(row).toEqual({ reason: 'Vakil kelmadi', by: ACTOR });
    expect((await groupOf(W))!.lines.find((l) => l.id === rcv)).toMatchObject({
      quantity: 2,
    });
    const cancelledEvents = await events(WHOLESALER_RETURN_ACT_CANCELLED_EVENT);
    expect(cancelledEvents).toHaveLength(eventsBefore + 1);
    expect(cancelledEvents.at(-1)).toEqual({
      aggregateType: 'wholesaler_return_act',
      aggregateId: act.id.replace(/^OT-0*/, ''),
      payload: {
        actId: act.id.replace(/^OT-0*/, ''),
        number: act.id,
        wholesalerId: W,
        cancelledAt: (cancelled.cancelledAt as Date).toISOString(),
      },
    });
    // takror — o‘sha akt, hodisasiz
    await expect(
      returns.cancelAct({ id: act.id, actorId: ACTOR }),
    ).resolves.toMatchObject({ status: WholesalerReturnActStatus.CANCELLED });
    expect(await events(WHOLESALER_RETURN_ACT_CANCELLED_EVENT)).toHaveLength(
      eventsBefore + 1,
    );
    // qator yana aktga kiradi
    const again = await create(W, [rcv]);
    await ds.query(
      `UPDATE inventory.wholesaler_return_act
          SET status = 'HANDED', handed_at = now(), handed_by = 1, representative = 'Vakil'
        WHERE id = $1`,
      [again.id.replace(/^OT-0*/, '')],
    );
    await expect(
      returns.cancelAct({ id: again.id, actorId: ACTOR }),
    ).rejects.toMatchObject({
      status: 409,
      message: 'Topshirilgan aktni bekor qilib bo‘lmaydi',
    });
    await expect(create(W, [rcv])).rejects.toMatchObject({
      status: 409,
      message: `Qator allaqachon optovikka topshirilgan: ${rcv}`,
    });
    for (const id of ['OT-999999', 'OT-0', 'abc', 'BA-000001'])
      await expect(
        returns.cancelAct({ id, actorId: ACTOR }),
      ).rejects.toMatchObject({ status: 404, message: 'Akt topilmadi' });
    await expect(
      returns.cancelAct({ id: act.id, actorId: 'x' }),
    ).rejects.toMatchObject({
      status: 400,
      response: { details: [{ field: 'actorId' }] },
    });
  });

  it('R4: qaytarib olish qatori — partiyada kam, band (sotuvdagi va muddatsiz: bo‘sh ≥ q; sotuvdan chiqqan partiya: omborda − q ≥ band) — 409, so‘rov o‘zgarmaydi', async () => {
    // 71: muddatli sotuvdagi partiya 5; so‘rov 5, keyin 3 tasi sotildi → partiyada 2
    await receive({ '71': [5, 5, 0, inDays(200)] });
    const shrunk = await request('71', 5);
    await ship('9401', [{ variantId: '871', quantity: 3 }]);
    await expect(create(W3, [shrunk.id])).rejects.toMatchObject({
      status: 409,
      message: `Partiyada 2 dona qoldi — aktda 5 (${shrunk.id})`,
    });
    // 72: sotuvdan chiqqan partiya 6 + muddatsiz 2; muddatsizi buyurtmaga band (2)
    await receive({ '72': [6, 6, 0, inDays(50)] });
    await receive({ '72': [2, 2, 0] });
    await reserve('9402', [{ variantId: '872', quantity: 2 }]);
    const untracked = await request('72', 2, 0);
    const withdrawn = await request('72', 6, 1);
    // muddatsiz: bo‘sh = 8 − 2 − 6 = 0 < 2 → 409 (TC6 oldindan; band bo‘shatilmaydi)
    await expect(create(W3, [untracked.id])).rejects.toMatchObject({
      status: 409,
      message: `2 dona buyurtmalarga band — band bo‘shamaguncha topshirib bo‘lmaydi (${untracked.id})`,
    });
    expect((await requestRow(untracked.id)).status).toBe(
      LotReturnRequestStatus.REQUESTED,
    );
    // sotuvdan chiqqan partiya: 8 − 6 = 2 ≥ band 2 → o‘tadi
    const act = await create(W3, [withdrawn.id]);
    expect(act.lotReturnQuantity).toBe(6);
    // band o‘z holicha (akt tuzish qoldiqqa tegmaydi)
    const [{ reserved }] = (await ds.query(
      `SELECT quantity_reserved AS reserved FROM inventory.stock WHERE variant_id = 872`,
    )) as Array<{ reserved: number }>;
    expect(reserved).toBe(2);
  });

  it('partiyalar hisobi (R4 tuzatish): muddatsiz yangi qatordan qaytarib olish topshirilsa — taqsimot to‘g‘ri, eski qator o‘zgarmaydi', async () => {
    const older = await receive({ '81': [10, 10, 0] });
    const newer = await receive({ '81': [5, 5, 0] });
    expect(
      (await stock.lots({ wholesalerId: W3, productId: '81' })).items.map(
        (lot) => [lot.shipmentId, lot.onHand],
      ),
    ).toEqual([
      [newer.id, 5],
      [older.id, 10],
    ]);
    const req = await request('81', 4, 0);
    // topshirish (keyingi bosqich) natijasi qo‘lda: HANDED akt qatori va ombor qoldig‘i −4
    const [act] = (await ds.query(
      `INSERT INTO inventory.wholesaler_return_act (wholesaler_id, status, created_by, handed_by, handed_at, representative)
       VALUES ($1, 'HANDED', 1, 1, now(), 'Vakil') RETURNING id::text`,
      [W3],
    )) as Array<{ id: string }>;
    await ds.query(
      `INSERT INTO inventory.wholesaler_return_act_line
              (act_id, source, source_id, variant_id, product_name, sku, scan_code, basis, shipment_item_id, quantity)
       VALUES ($1, 'LOT_RETURN', $2, 881, 'Mahsulot 81', 'SKU-81', 'SKU-81', $3, $4, 4)`,
      [act.id, req.id.replace(/^RR-0*/, ''), req.id, itemOf(newer, '81')],
    );
    await ds.query(
      `UPDATE inventory.stock SET quantity_on_hand = quantity_on_hand - 4 WHERE variant_id = 881`,
    );
    const lots = (await stock.lots({ wholesalerId: W3, productId: '81' }))
      .items;
    expect(lots.map((lot) => [lot.shipmentId, lot.onHand])).toEqual([
      [newer.id, 1],
      [older.id, 10],
    ]);
    // xom maydonlar o‘zgarmaydi
    expect(lots[0]).toMatchObject({ received: 5, defective: 0 });
  });

  it('chegaralar (R10): optovik guruhida 200 qatordan ko‘p — 200 ta, truncated', async () => {
    const [shipment] = (await ds.query(
      `INSERT INTO inventory.inbound_shipment (wholesaler_id, status, expected_at, declared_by, received_at)
       VALUES ($1, 'RECEIVED', CURRENT_DATE, 1, now() - interval '1 day') RETURNING id`,
      [W2],
    )) as Array<{ id: string }>;
    await ds.query(
      `INSERT INTO inventory.inbound_shipment_item
              (shipment_id, product_id, variant_id, product_name, sku, declared_qty, received_qty, defective_qty)
       SELECT $1, 5000 + n, 15000 + n, 'Mahsulot ' || n, 'SKU-' || n, 1, 1, 1 FROM generate_series(1, 205) n`,
      [shipment.id],
    );
    const result = await board();
    expect(result.truncated).toBe(true);
    const group = result.ready.find((g) => g.wholesalerId === W2)!;
    expect(group.lines).toHaveLength(200);
    expect(group.lines.every((l) => typeof l.quantity === 'number')).toBe(true);
  });
});
