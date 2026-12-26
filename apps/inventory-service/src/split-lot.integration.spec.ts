import { Client } from 'pg';
import { defer, Observable, of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  LOT_EXPIRY_WARNING_EVENT,
  LotBlockedEvent,
  LotReturnRequestStatus,
  STALE_LOTS_WEEKLY_EVENT,
  StaleLotsWeeklyEvent,
  STORAGE_DAILY_EVENT,
  StorageDailyEvent,
  WholesalerLotStatus,
} from '@app/common';
import { INVENTORY_DB } from './database';
import { InboundService } from './inbound.service';
import { InventoryService } from './inventory.service';
import { LotExpiryWarningService } from './lot-expiry-warning.service';
import { LotReturnRequestService } from './lot-return-request.service';
import { StaleLotsService } from './stale-lots.service';
import { StorageDayService } from './storage-day.service';
import { WarehouseSkuService } from './warehouse-sku.service';
import { WholesalerReturnService } from './wholesaler-return.service';
import { WholesalerStockService } from './wholesaler-stock.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inventory sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const W = '15';
const ACTOR = '61';

/** Bugundan `days` kun keyingi sana (Toshkent). */
const inDays = (days: number) => {
  const today = new Date().toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const variantOf = (productId: string) => String(Number(productId) + 800);

/**
 * BE-59 haqiqiy PostgreSQL da: partiya yacheykalar orasida bo‘linsa ham (bitta postavka qatorida bir necha `stock_lot`)
 * optovik uchun bitta partiya — ro‘yxat, `LIMIT`, qaytarib olish so‘rovi, OT-akt va topshirish, 90 kunlik ro‘yxat va
 * saqlash soni. Bo‘linish — haqiqiy ko‘chirish (`WarehouseSkuService.move`) bilan.
 */
describeWithPostgres('BE-59 bo‘lingan partiya (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let inventory: InventoryService;
  let inbound: InboundService;
  let sku: WarehouseSkuService;
  let stock: WholesalerStockService;
  let requests: LotReturnRequestService;
  let returns: WholesalerReturnService;
  let stale: StaleLotsService;
  const variant = (productId: string) => ({
    variantId: variantOf(productId),
    productId,
    productName: `Mahsulot ${productId}`,
    variantName: null,
    sku: `SKU-${productId}`,
    barcode: null,
    wholesalerId: W,
    isBad: false,
  });
  const catalog = {
    send: jest.fn((pattern: { cmd: string }, data: Record<string, unknown>) => {
      if (pattern.cmd === 'catalog.inventory.products')
        return of((data.productIds as string[]).map(variant));
      if (pattern.cmd === 'inventory.variant-details')
        return of(
          (data.variantIds as string[]).map((id) =>
            variant(String(Number(id) - 800)),
          ),
        );
      throw new Error(`kutilmagan katalog so‘rovi: ${pattern.cmd}`);
    }),
  };

  const notifications = {
    emit: jest.fn((): Observable<unknown> => of(undefined)),
  };

  /** Qabul qilingan partiya (postavka qatori ID si); `expiryInDays` siz — muddatsiz. */
  const receive = async (
    productId: string,
    quantity: number,
    over: {
      expiryInDays?: number;
      cell?: string;
      daysAgo?: number;
      defective?: number;
    } = {},
  ) => {
    const shipment = await inbound.declare({
      wholesalerId: W,
      expectedAt: inDays(0),
      items: [{ productId, quantity }],
      actorId: ACTOR,
    });
    await inbound.receive({
      id: shipment.id,
      items: [
        {
          itemId: shipment.items[0].id,
          receivedQty: quantity,
          defectiveQty: over.defective ?? 0,
          cell: over.cell ?? 'A-01',
          ...(over.expiryInDays === undefined
            ? {}
            : {
                batch: `P-${shipment.id}`,
                expiryDate: inDays(over.expiryInDays),
              }),
        },
      ],
      actorId: ACTOR,
    });
    if (over.daysAgo)
      await ds.query(
        `UPDATE inventory.inbound_shipment SET received_at = now() - make_interval(days => $2) WHERE id = $1`,
        [shipment.id, over.daysAgo],
      );
    return shipment.items[0].id;
  };
  const move = (
    productId: string,
    quantity: number,
    fromCell: string,
    toCell: string,
    lotId?: string,
  ) =>
    sku.move({
      variantId: variantOf(productId),
      fromCell,
      toCell,
      quantity,
      lotId,
      actorId: ACTOR,
    });
  /** Postavka qatorining bo‘laklari (ID tartibida): `[yacheyka, dona]`. */
  const parts = async (itemId: string) =>
    (await ds.query(
      `SELECT l.id::text, c.code AS cell, l.quantity FROM inventory.stock_lot l
         LEFT JOIN inventory.warehouse_cell c ON c.id = l.cell_id
        WHERE l.shipment_item_id = $1 ORDER BY l.id`,
      [itemId],
    )) as Array<{ id: string; cell: string; quantity: number }>;
  const partQty = async (itemId: string) =>
    (await parts(itemId)).map((part) => [part.cell, part.quantity]);
  /** Partiyani bo‘ladi: `moves` — asl bo‘lakdan (A-01) boshqa yacheykaga. */
  const split = async (
    productId: string,
    itemId: string,
    moves: Record<string, number>,
  ) => {
    const [first] = await parts(itemId);
    for (const [cell, quantity] of Object.entries(moves))
      await move(productId, quantity, first.cell, cell, first.id);
  };
  /** SKU joylashuvi (skan ko‘rinishi): yacheyka → dona; `moves` ga tegmaydi. */
  const placement = async (productId: string) => {
    const { cells } = await sku['skuView']('1', variant(productId));
    return Object.fromEntries(
      cells.filter((c) => c.quantity > 0).map((c) => [c.code, c.quantity]),
    );
  };
  const stockCells = async () =>
    (
      (await ds.query(
        `SELECT c.code, sc.quantity FROM inventory.stock_cell sc
           JOIN inventory.warehouse_cell c ON c.id = sc.cell_id ORDER BY c.code`,
      )) as Array<{ code: string; quantity: number }>
    ).map((row) => [row.code, row.quantity]);
  const stockOf = async (productId: string) =>
    (
      (await ds.query(
        `SELECT quantity_on_hand AS "onHand", quantity_reserved AS reserved FROM inventory.stock WHERE variant_id = $1`,
        [variantOf(productId)],
      )) as Array<{ onHand: number; reserved: number }>
    )[0];
  const lots = async (productId?: string) =>
    (await stock.lots({ wholesalerId: W, productId })).items;

  let orders = 0;
  const reserve = async (productId: string, quantity: number) => {
    const orderRef = String(9000 + ++orders);
    await inventory.reserveAvailable({
      orderRef,
      items: [{ variantId: variantOf(productId), quantity }],
      idempotencyKey: `r-${orderRef}`,
    });
    return orderRef;
  };
  const sell = async (productId: string, quantity: number) => {
    const orderRef = await reserve(productId, quantity);
    await inventory.commit({ orderRef, idempotencyKey: `c-${orderRef}` });
  };
  const request = (lotId: string, quantity: number) =>
    requests.create({ wholesalerId: W, lotId, quantity, actorId: '501' });
  const createAct = (lineIds: string[]) =>
    returns.createAct({
      wholesalerId: W,
      lineIds,
      actorId: ACTOR,
      variants: [],
    });
  const handover = (actId: string, productId: string, quantity: number) =>
    returns.handoverAct({
      id: actId,
      representative: 'Karimov Akmal',
      scans: [{ barcode: `SKU-${productId}`, quantity }],
      actorId: ACTOR,
    });
  const outbox = async <T>(eventType: string) =>
    (
      (await ds.query(
        `SELECT payload FROM inventory.outbox_event WHERE event_type = $1 ORDER BY id`,
        [eventType],
      )) as Array<{ payload: T }>
    ).map((row) => row.payload);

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
    inbound = new InboundService(ds, catalog as never, notifications as never);
    sku = new WarehouseSkuService(ds, catalog as never);
    stock = new WholesalerStockService(ds);
    requests = new LotReturnRequestService(ds, stock);
    returns = new WholesalerReturnService(ds, stock);
    stale = new StaleLotsService(ds, stock);
  }, 300_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS inventory CASCADE');
      await ds.destroy();
    }
    await lock?.end();
  });

  beforeEach(async () => {
    await ds.query(
      `TRUNCATE inventory.storage_day, inventory.storage_day_count, inventory.stale_lot_notice,
                inventory.wholesaler_return_act_line, inventory.wholesaler_return_act,
                inventory.lot_return_request, inventory.stock_cell, inventory.warehouse_cell, inventory.stock_lot,
                inventory.outbox_event, inventory.inbound_shipment_item, inventory.inbound_shipment,
                inventory.stock_movement, inventory.reservation_item, inventory.reservation, inventory.stock,
                inventory.inventory_operation RESTART IDENTITY CASCADE`,
    );
    for (const code of ['A-01', 'B-02', 'C-03'])
      await sku.createCell({ code, actorId: ACTOR });
  });

  it('ro‘yxat: ikki bo‘lak — bitta qator, `onHand` yig‘indi; `stockLotId` — asl bo‘lak, `cell` — qabuldagi yacheyka; qolgan maydonlar o‘zgarmaydi', async () => {
    const itemId = await receive('11', 10, { expiryInDays: 200 });
    const before = await lots('11');
    expect(before).toHaveLength(1);
    await split('11', itemId, { 'B-02': 4 });
    expect(await partQty(itemId)).toEqual([
      ['A-01', 6],
      ['B-02', 4],
    ]);
    // ko‘chirish optovikka ko‘rinmaydi: qator avvalgisi bilan aynan bir xil
    expect(await lots('11')).toEqual(before);
    expect(before[0]).toMatchObject({
      id: itemId,
      stockLotId: (await parts(itemId))[0].id,
      onHand: 10,
      status: WholesalerLotStatus.ON_SALE,
      expiryDate: inDays(200),
      daysLeft: 200,
      saleUntil: inDays(140),
      cell: 'A-01',
      expiryWarning: false,
    });
  });

  it('`LIMIT` bo‘laklarni emas, partiyalarni sanaydi; muddatsiz partiya hisobi o‘zgarmaydi', async () => {
    const plain = await receive('11', 7);
    const older = await receive('11', 5, { expiryInDays: 300 });
    const newer = await receive('11', 10, { expiryInDays: 200 });
    await split('11', newer, { 'B-02': 4, 'C-03': 1 });
    const limited = await stock.lotItems(ds.manager, {
      wholesalerId: W,
      productId: null,
      limit: 2,
    });
    expect(limited.map((lot) => [lot.id, lot.onHand])).toEqual([
      [newer, 10],
      [older, 5],
    ]);
    // muddatsiz qoldiq = 22 − (10 + 5) — bo‘linishdan ta’sirlanmaydi
    expect((await lots('11')).map((lot) => [lot.id, lot.onHand])).toEqual([
      [newer, 10],
      [older, 5],
      [plain, 7],
    ]);
  });

  it('so‘rov chegarasi — jami dona: 11 — 400, 10 — qabul; akt tuziladi va topshiriladi, bo‘laklar va `stock_cell` 0', async () => {
    const itemId = await receive('11', 10, { expiryInDays: 200 });
    await split('11', itemId, { 'B-02': 4 });
    await expect(request(itemId, 11)).rejects.toMatchObject({
      status: 400,
      message: 'quantity — 1 dan 10 gacha butun son',
    });
    const rr = await request(itemId, 10);
    const [row] = (await ds.query(
      `SELECT stock_lot_id::text AS "stockLotId" FROM inventory.lot_return_request`,
    )) as Array<{ stockLotId: string }>;
    expect(row.stockLotId).toBe((await parts(itemId))[0].id);
    expect((await lots('11'))[0].returnRequest).toMatchObject({
      id: rr.id,
      quantity: 10,
    });

    const act = await createAct([rr.id]);
    expect(act.totalQuantity).toBe(10);
    expect((await handover(act.id, '11', 10)).transitioned).toBe(true);
    expect(await stockOf('11')).toEqual({ onHand: 0, reserved: 0 });
    expect(await partQty(itemId)).toEqual([
      ['A-01', 0],
      ['B-02', 0],
    ]);
    expect(await stockCells()).toEqual([]);
    expect(await lots('11')).toMatchObject([
      { id: itemId, onHand: 0, status: WholesalerLotStatus.EMPTY },
    ]);
    expect((await requests.list({})).items).toMatchObject([
      { status: LotReturnRequestStatus.DONE, batch: 'P-1', quantity: 10 },
    ]);
    await expect(request(itemId, 1)).rejects.toMatchObject({
      status: 409,
      message: 'Partiyada qoldiq yo‘q',
    });
  });

  it('qisman topshirish: asl bo‘lakdan boshlab kamayadi, `stock_cell` faqat shu bo‘lak olgancha; boshqa partiya va joyi tegilmaydi', async () => {
    const itemId = await receive('11', 10, { expiryInDays: 200 });
    const other = await receive('11', 50, { expiryInDays: 100 });
    await split('11', itemId, { 'B-02': 4, 'C-03': 3 }); // A 3, B 4, C 3
    await split('11', other, { 'B-02': 20 }); // A 30, B 20
    const act = await createAct([(await request(itemId, 5)).id]);
    await handover(act.id, '11', 5); // A dan 3, B dan 2
    expect(await partQty(itemId)).toEqual([
      ['A-01', 0],
      ['B-02', 2],
      ['C-03', 3],
    ]);
    expect(await partQty(other)).toEqual([
      ['A-01', 30],
      ['B-02', 20],
    ]);
    // joylashuv partiyalar bilan mos: A 30, B 2 + 20, C 3; jami = omborda
    expect(await stockOf('11')).toEqual({ onHand: 55, reserved: 0 });
    expect(await placement('11')).toEqual({
      'A-01': 30,
      'B-02': 22,
      'C-03': 3,
    });
    expect((await lots('11')).map((lot) => [lot.id, lot.onHand])).toEqual([
      [other, 50],
      [itemId, 5],
    ]);
  });

  it('bo‘laklar ID si 9 va 10: tartib son bo‘yicha — avval asl bo‘lak (9)', async () => {
    await ds.query(`SELECT setval('inventory.stock_lot_id_seq', 8)`);
    const itemId = await receive('11', 10, { expiryInDays: 200 });
    await split('11', itemId, { 'B-02': 4 });
    expect((await parts(itemId)).map((part) => part.id)).toEqual(['9', '10']);
    expect((await lots('11'))[0].stockLotId).toBe('9');
    const act = await createAct([(await request(itemId, 5)).id]);
    await handover(act.id, '11', 5);
    expect(await partQty(itemId)).toEqual([
      ['A-01', 1],
      ['B-02', 4],
    ]);
    expect(await placement('11')).toEqual({ 'A-01': 1, 'B-02': 4 });
  });

  it('bitta aktda bir SKU ning ikki bo‘lingan partiyasi, asosiy yacheyka bo‘linishdan keyin o‘zgargan', async () => {
    const first = await receive('11', 10, { expiryInDays: 200 });
    await split('11', first, { 'B-02': 4 });
    const second = await receive('11', 8, { expiryInDays: 100, cell: 'C-03' }); // asosiy — endi C-03
    await split('11', second, { 'B-02': 3 });
    expect(await placement('11')).toEqual({ 'A-01': 6, 'B-02': 7, 'C-03': 5 });
    const act = await createAct([
      (await request(first, 7)).id,
      (await request(second, 6)).id,
    ]);
    await handover(act.id, '11', 13);
    expect(await partQty(first)).toEqual([
      ['A-01', 0],
      ['B-02', 3],
    ]);
    expect(await partQty(second)).toEqual([
      ['C-03', 0],
      ['B-02', 2],
    ]);
    expect(await stockOf('11')).toEqual({ onHand: 5, reserved: 0 });
    expect(await placement('11')).toEqual({ 'B-02': 5 });
  });

  it('bo‘laklardan biri 0 (sotilgan): partiya bo‘sh emas — qolgani so‘raladi va topshiriladi; hammasi 0 — bitta `EMPTY` qator', async () => {
    const itemId = await receive('11', 10, { expiryInDays: 200 });
    await split('11', itemId, { 'B-02': 4 });
    await sell('11', 6); // FEFO: asl bo‘lak tugadi
    const [, second] = await parts(itemId);
    expect(await partQty(itemId)).toEqual([
      ['A-01', 0],
      ['B-02', 4],
    ]);
    expect(await lots('11')).toMatchObject([
      {
        id: itemId,
        stockLotId: second.id,
        onHand: 4,
        status: WholesalerLotStatus.ON_SALE,
      },
    ]);
    await expect(request(itemId, 5)).rejects.toMatchObject({ status: 400 });
    const act = await createAct([(await request(itemId, 3)).id]);
    await handover(act.id, '11', 3);
    expect(await partQty(itemId)).toEqual([
      ['A-01', 0],
      ['B-02', 1],
    ]);
    expect(await placement('11')).toEqual({ 'B-02': 1 });

    await sell('11', 1);
    expect(await lots('11')).toMatchObject([
      { id: itemId, onHand: 0, status: WholesalerLotStatus.EMPTY },
    ]);
  });

  it('sotuvdan chiqqan partiya: bitta `WITHDRAWN` qator; hamma bo‘laklari topshiriladi, band va yaxshi partiya joyida; band to‘ssa — 409, hech narsa o‘zgarmaydi', async () => {
    const good = await receive('11', 3, { expiryInDays: 200 });
    const itemId = await receive('11', 9, { expiryInDays: 30 });
    await split('11', itemId, { 'B-02': 5 });
    await reserve('11', 3);
    expect(await lots('11')).toMatchObject([
      { id: itemId, onHand: 9, status: WholesalerLotStatus.WITHDRAWN },
      { id: good, onHand: 3, status: WholesalerLotStatus.ON_SALE },
    ]);
    const act = await createAct([(await request(itemId, 9)).id]);
    await handover(act.id, '11', 9);
    expect(await stockOf('11')).toEqual({ onHand: 3, reserved: 3 });
    expect(await partQty(itemId)).toEqual([
      ['A-01', 0],
      ['B-02', 0],
    ]);
    expect(await partQty(good)).toEqual([['A-01', 3]]);
    expect(await placement('11')).toEqual({ 'A-01': 3 });

    // sotuvdagi bo‘lingan partiya to‘liq band
    const held = await receive('12', 10, { expiryInDays: 200 });
    await split('12', held, { 'B-02': 4 });
    const heldAct = await createAct([(await request(held, 8)).id]);
    await reserve('12', 3);
    await expect(handover(heldAct.id, '12', 8)).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/^3 dona buyurtmalarga band/),
    });
    expect(await partQty(held)).toEqual([
      ['A-01', 6],
      ['B-02', 4],
    ]);
    expect(await placement('12')).toEqual({ 'A-01': 6, 'B-02': 4 });
  });

  it('akt tuzilgandan keyin bo‘linsa ham topshiriladi; bo‘laklar jami yetmasa — 409 va hech narsa o‘zgarmaydi', async () => {
    const itemId = await receive('11', 10, { expiryInDays: 200 });
    const act = await createAct([(await request(itemId, 9)).id]);
    await split('11', itemId, { 'B-02': 7 }); // so‘rovdagi `stock_lot_id` da endi 3 dona
    await sell('11', 2); // jami 8 < 9
    await expect(handover(act.id, '11', 9)).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/^Partiyada 8 dona qoldi — aktda 9/),
    });
    expect(await partQty(itemId)).toEqual([
      ['A-01', 1],
      ['B-02', 7],
    ]);
    await returns.cancelAct({ id: act.id, actorId: ACTOR });

    const second = await receive('12', 10, { expiryInDays: 200 });
    const secondAct = await createAct([(await request(second, 9)).id]);
    await split('12', second, { 'B-02': 7 });
    await handover(secondAct.id, '12', 9);
    expect(await partQty(second)).toEqual([
      ['A-01', 0],
      ['B-02', 1],
    ]);
    expect(await placement('12')).toEqual({ 'B-02': 1 });
  });

  it('partiyasiz ko‘chirilgan dona: bo‘lak yacheykasida yozuv kam bo‘lsa — manfiy bo‘lmaydi, jami joylashuv = omborda', async () => {
    const itemId = await receive('11', 10, { expiryInDays: 200 });
    await split('11', itemId, { 'B-02': 6 });
    await move('11', 5, 'B-02', 'A-01'); // `lotId` siz: partiya B-02 da 6, joyda esa 1
    const act = await createAct([(await request(itemId, 8)).id]);
    await handover(act.id, '11', 8); // A dan 4, B dan 4 (yozuvda 1)
    expect(await stockOf('11')).toEqual({ onHand: 2, reserved: 0 });
    expect(await partQty(itemId)).toEqual([
      ['A-01', 0],
      ['B-02', 2],
    ]);
    expect(await stockCells()).toEqual([]);
    expect(await placement('11')).toEqual({ 'A-01': 2 });
  });

  it('ko‘chirish va topshirish bir vaqtda: dona yo‘qolmaydi va ko‘paymaydi', async () => {
    const itemId = await receive('11', 20, { expiryInDays: 200 });
    await split('11', itemId, { 'B-02': 8 });
    const act = await createAct([(await request(itemId, 9)).id]);
    const [first] = await parts(itemId);
    const results = await Promise.allSettled([
      move('11', 5, 'A-01', 'C-03', first.id),
      handover(act.id, '11', 9),
      move('11', 3, 'A-01', 'B-02', first.id),
    ]);
    // ko‘chirish faqat «yacheykada yetarli emas» bilan rad bo‘lishi mumkin
    expect(results[1].status).toBe('fulfilled');
    for (const result of results)
      if (result.status === 'rejected')
        expect(result.reason).toMatchObject({ status: 409 });
    expect((await requests.list({})).items[0].status).toBe(
      LotReturnRequestStatus.DONE,
    );
    expect(await stockOf('11')).toEqual({ onHand: 11, reserved: 0 });
    // joylashuv bo‘laklar bilan aynan mos
    const byCell: Record<string, number> = {};
    for (const [cell, quantity] of await partQty(itemId))
      if (Number(quantity) > 0)
        byCell[cell] = (byCell[cell] ?? 0) + Number(quantity);
    expect(await placement('11')).toEqual(byCell);
    expect(Object.values(byCell).reduce((sum, qty) => sum + qty, 0)).toBe(11);
  });

  it('bo‘linmagan partiya asosiydan boshqa yacheykada: topshirishda `stock_cell` o‘sha yacheykadan kamayadi', async () => {
    // butunlay ko‘chirilgan (asosiy — A-01)
    const moved = await receive('11', 10, { expiryInDays: 200 });
    await receive('11', 50, { expiryInDays: 100 });
    await split('11', moved, { 'B-02': 10 });
    expect(await partQty(moved)).toEqual([['B-02', 10]]);
    const act = await createAct([(await request(moved, 7)).id]);
    await handover(act.id, '11', 7);
    expect(await placement('11')).toEqual({ 'A-01': 50, 'B-02': 3 });
    expect(await stockCells()).toEqual([['B-02', 3]]);

    // ko‘chirishsiz: keyingi postavka boshqa yacheykaga keldi — asosiy endi C-03, eskisi A-01 da qoldi
    const older = await receive('12', 10, { expiryInDays: 200 });
    await receive('12', 50, { expiryInDays: 100, cell: 'C-03' });
    const olderAct = await createAct([(await request(older, 10)).id]);
    await handover(olderAct.id, '12', 10);
    expect(await placement('12')).toEqual({ 'C-03': 50 });

    // asosiy yacheykadagi partiya — avvalgidek, boshqa yacheykadagi dona tegilmaydi
    const plain = await receive('13', 10, { expiryInDays: 200 });
    await move('13', 4, 'A-01', 'B-02'); // `lotId` siz: partiya A-01 da
    const plainAct = await createAct([(await request(plain, 5)).id]);
    await handover(plainAct.id, '13', 5);
    expect(await placement('13')).toEqual({ 'A-01': 1, 'B-02': 4 });
  });

  it('sotuvdan chiqishi yaqin (BE-58): bo‘lingan partiyaga bitta ogohlantirish, jami dona bilan; ogohlantirilgandan keyin bo‘linsa — qayta bormaydi', async () => {
    const itemId = await receive('11', 10, { expiryInDays: 200 });
    await split('11', itemId, { 'B-02': 4, 'C-03': 1 });
    await sell('11', 5); // asl bo‘lak bo‘sh: qolgani B-02 4, C-03 1
    const [, second] = await parts(itemId);
    await ds.query(
      `UPDATE inventory.stock_lot SET sellable_until = $1::date, expiry_date = $1::date + 60`,
      [inDays(10)],
    );
    const warnings = new LotExpiryWarningService(ds);
    await expect(warnings.warnExpiring()).resolves.toBe(1);
    expect(await outbox(LOT_EXPIRY_WARNING_EVENT)).toEqual([
      expect.objectContaining({
        eventId: `lot-expiry-warning:${second.id}`,
        lotId: itemId,
        stockLotId: second.id,
        quantity: 5,
        daysLeft: 10,
      }),
    ]);
    await expect(warnings.warnExpiring()).resolves.toBe(0);

    // qabuldayoq ogohlantirilgan, keyin bo‘lingan; asl bo‘lak sotilib tugasa ham
    const warned = await receive('12', 10, { expiryInDays: 70 });
    expect(await outbox(LOT_EXPIRY_WARNING_EVENT)).toHaveLength(2);
    await split('12', warned, { 'B-02': 4 });
    await expect(warnings.warnExpiring()).resolves.toBe(0);
    await sell('12', 6);
    await expect(warnings.warnExpiring()).resolves.toBe(0);
    expect(await outbox(LOT_EXPIRY_WARNING_EVENT)).toHaveLength(2);
  });

  it('sotuvdan chiqdi (BE-58): bo‘lingan partiya xabarda bitta qator, jami dona bilan; keyin bo‘linsa — qayta bormaydi', async () => {
    const itemId = await receive('11', 10, { expiryInDays: 200 });
    const whole = await receive('12', 3, { expiryInDays: 200 });
    await split('11', itemId, { 'B-02': 4 });
    await ds.query(`UPDATE inventory.stock_lot SET sellable_until = $1::date`, [
      inDays(-1),
    ]);
    notifications.emit.mockClear();
    await inbound.dailyBlocked();
    const [[, event]] = notifications.emit.mock.calls as unknown as Array<
      [string, LotBlockedEvent]
    >;
    expect(
      event.lots.map((lot) => [lot.wholesalerLotId, lot.lotId, lot.quantity]),
    ).toEqual([
      [itemId, (await parts(itemId))[0].id, 10],
      [whole, (await parts(whole))[0].id, 3],
    ]);
    await split('11', itemId, { 'C-03': 2 });
    await inbound.dailyBlocked();
    // eski bo‘lagi haqida xabar berilgan, yangisining belgisi yo‘q — baribir qayta bormaydi
    await ds.query(
      `UPDATE inventory.stock_lot SET notified_at = NULL WHERE id = $1`,
      [(await parts(itemId))[2].id],
    );
    await inbound.dailyBlocked();
    expect(notifications.emit).toHaveBeenCalledTimes(1);
  });

  it('sotuvdan chiqdi (BE-58): xabar yiqilgan paytda bo‘linsa — yo‘qolmaydi, keyingi kuni jami dona bilan; ish o‘qigandan keyin bo‘linsa ham jami dona', async () => {
    const itemId = await receive('11', 10, { expiryInDays: 200 });
    const other = await receive('12', 8, { expiryInDays: 200 });
    await ds.query(
      `UPDATE inventory.stock_lot SET sellable_until = $1::date WHERE shipment_item_id = $2`,
      [inDays(-1), itemId],
    );
    const sent = () =>
      (
        notifications.emit.mock.calls as unknown as Array<
          [string, LotBlockedEvent]
        >
      ).map(([, event]) =>
        event.lots.map((lot) => [lot.wholesalerLotId, lot.quantity]),
      );
    // belgi qo‘yilgan, xabar ketayotganda partiya bo‘linadi (belgi yangi bo‘lakka ko‘chadi), xabar esa yiqiladi
    notifications.emit.mockClear().mockReturnValueOnce(
      defer(async () => {
        await split('11', itemId, { 'B-02': 4 });
        throw new Error('RMQ yo‘q');
      }),
    );
    await inbound.dailyBlocked();
    // asl bo‘lak shu orada hisobdan chiqarildi — xabar qolgan bo‘lak uchun baribir boradi
    const [original] = await parts(itemId);
    await inventory.adjust({
      variantId: variantOf('11'),
      warehouseId: '1',
      quantityDelta: -6,
      reason: 'test',
      actorId: ACTOR,
      idempotencyKey: 'adjust-11',
      lotId: original.id,
    });
    expect(sent()).toEqual([[[itemId, 10]]]);
    await inbound.dailyBlocked();
    await inbound.dailyBlocked();
    expect(sent().slice(1)).toEqual([[[itemId, 4]]]);

    // kunlik ish ID larni o‘qib bo‘lgach partiya bo‘lindi: xabarda faqat o‘qilgan bo‘lak emas, jami dona
    const [first] = await parts(other);
    await split('12', other, { 'B-02': 3 });
    await ds.query(`UPDATE inventory.stock_lot SET sellable_until = $1::date`, [
      inDays(-1),
    ]);
    notifications.emit.mockClear();
    await inbound.notifyBlocked([first.id], true);
    await inbound.dailyBlocked();
    expect(sent()).toEqual([[[other, 8]]]);
  });

  /**
   * Bir vaqtdagi amallar aniq tartibda: `lockSql` alohida ulanishda ushlab turilganda `start` amallarni boshlaydi
   * (`track`), keyin qulf bo‘shaydi. Natija — hammasining yakuni; test yiqilsa ham amallar tugashi kutiladi.
   */
  const whileLocked = async (
    lockSql: string,
    start: (track: (action: Promise<unknown>) => void) => Promise<void>,
  ) => {
    const started: Promise<unknown>[] = [];
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query(lockSql);
      await start((action) => {
        action.catch(() => undefined);
        started.push(action);
      });
    } finally {
      await client.end();
      await Promise.allSettled(started);
    }
    return Promise.allSettled(started);
  };
  /**
   * Qulf kutayotgan amallar soni `count` ga yetguncha (5 s gacha), `query` — shu matnli so‘rovlargina. Spec’lar
   * orasidagi umumiy qulf sanalmaydi.
   */
  const waiting = async (count: number, query = '') => {
    for (let i = 0; i < 100; i++) {
      const [{ n }] = (await ds.query(
        `SELECT COUNT(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query NOT LIKE 'SELECT pg_advisory_lock%' AND position($1::text IN query) > 0`,
        [query],
      )) as Array<{ n: number }>;
      if (n >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`qulf kutayotgan amal ${count} ta bo‘lmadi`);
  };

  it('qulflar: so‘rov yozilayotganda partiyani qisman ko‘chirish — deadlock yo‘q; bir vaqtdagi ikkinchi so‘rov baribir 409', async () => {
    const itemId = await receive('11', 10, { expiryInDays: 200 });
    const [first] = await parts(itemId);
    // birinchi so‘rov INSERT oldida to‘xtaydi: postavka qatori qulfi unda
    const results = await whileLocked(
      `LOCK TABLE inventory.lot_return_request IN SHARE MODE`,
      async (track) => {
        track(request(itemId, 10));
        await waiting(1);
        track(request(itemId, 3));
        await waiting(1, 'FOR NO KEY UPDATE OF i'); // qator qulfini kutadi
        track(move('11', 4, 'A-01', 'B-02', first.id));
        // ko‘chirish ularni kutmasdan tugaydi (5 s gacha)
        for (let i = 0; i < 100 && (await parts(itemId)).length < 2; i++)
          await new Promise((resolve) => setTimeout(resolve, 50));
        expect(await partQty(itemId)).toEqual([
          ['A-01', 6],
          ['B-02', 4],
        ]);
      },
    );
    expect(results).toMatchObject([
      { status: 'fulfilled', value: { quantity: 10 } },
      {
        status: 'rejected',
        reason: {
          status: 409,
          message: 'Bu partiya bo‘yicha so‘rov allaqachon yuborilgan',
        },
      },
      { status: 'fulfilled' },
    ]);
  }, 20_000);

  it('qulflar: braki ham bor aktni topshirish va qisman ko‘chirish bir vaqtda — deadlock yo‘q, dona yo‘qolmaydi', async () => {
    const itemId = await receive('11', 12, { expiryInDays: 200, defective: 2 });
    const act = await createAct([
      `RCV-${itemId}`,
      (await request(itemId, 9)).id,
    ]);
    const [first] = await parts(itemId);
    // ko‘chirish partiya qulfida to‘xtaydi (qoldiq qulfi unda); topshirish postavka qatorini olib, qoldiqni kutadi
    const results = await whileLocked(
      `SELECT 1 FROM inventory.stock_lot WHERE id = ${first.id} FOR UPDATE`,
      async (track) => {
        track(move('11', 4, 'A-01', 'B-02', first.id));
        await waiting(1);
        track(handover(act.id, '11', 11));
        await waiting(2);
      },
    );
    expect(results).toMatchObject([
      { status: 'fulfilled' },
      { status: 'fulfilled', value: { transitioned: true } },
    ]);
    expect(await stockOf('11')).toEqual({ onHand: 1, reserved: 0 });
    expect(await partQty(itemId)).toEqual([
      ['A-01', 0],
      ['B-02', 1],
    ]);
    expect(await placement('11')).toEqual({ 'B-02': 1 });
  }, 20_000);

  it('90 kunlik ro‘yxat, haftalik xabar va saqlash soni: bo‘lingan partiya bitta, dona ikki marta sanalmaydi', async () => {
    const itemId = await receive('11', 100, {
      expiryInDays: 400,
      daysAgo: 100,
    });
    const whole = await receive('12', 5, { daysAgo: 100 });
    await split('11', itemId, { 'B-02': 30, 'C-03': 20 });
    const { items } = await stale.wholesalerLots({ wholesalerId: W });
    expect(items.map((lot) => [lot.id, lot.onHand, lot.totalOnHand])).toEqual([
      [itemId, 100, 100],
      [whole, 5, 5],
    ]);
    expect(await stale.adminList({})).toMatchObject({ total: 2 });

    await new StorageDayService(ds, stale).run();
    const [day] = await outbox<StorageDailyEvent>(STORAGE_DAILY_EVENT);
    expect(day.lots.map((lot) => [lot.lotId, lot.quantity])).toEqual([
      [itemId, 100],
      [whole, 5],
    ]);

    expect(await stale.notifyNow()).toMatchObject({ wholesalers: 1, lots: 2 });
    const [week] = await outbox<StaleLotsWeeklyEvent>(STALE_LOTS_WEEKLY_EVENT);
    expect(week).toMatchObject({ lotCount: 2, quantity: 105 });
  });
});
