import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import { STORAGE_DAILY_EVENT, StorageDailyEvent } from '@app/common';
import { INVENTORY_DB } from './database';
import { InboundService } from './inbound.service';
import { InventoryService } from './inventory.service';
import { LotReturnRequestService } from './lot-return-request.service';
import { StaleLotsService } from './stale-lots.service';
import {
  STORAGE_BACKFILL_DAYS,
  StorageDayService,
} from './storage-day.service';
import { WholesalerStockService } from './wholesaler-stock.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inventory sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const A = '15';
const B = '17';

/** Bugundan `days` kun keyingi sana (Toshkent). */
const inDays = (days: number) => {
  const today = new Date().toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
/** Mahsulot → optovik: 6x — B, qolgani — A; variant = mahsulot + 800. */
const ownerOf = (productId: string) => (productId.startsWith('6') ? B : A);
const variantOf = (productId: string) => String(Number(productId) + 800);

/**
 * BE-118 (TZ 6.6 OMB-9) haqiqiy PostgreSQL da: pullik saqlash uchun kunlik son — BE-98 ta’rifi bilan bir xil, 90-kun
 * chegarasi Toshkent kuni bilan, bir kun bir marta, o‘tkazib yuborilgan kun to‘ldiriladi, lekin ortiqcha hisoblanmaydi.
 */
describeWithPostgres('BE-118 saqlash kuni (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let inventory: InventoryService;
  let inbound: InboundService;
  let stock: WholesalerStockService;
  let stale: StaleLotsService;
  let service: StorageDayService;
  const catalog = {
    send: jest.fn((_: unknown, data: Record<string, unknown>) =>
      of(
        (data.productIds as string[]).map((productId) => ({
          productId,
          productName: `Mahsulot ${productId}`,
          variantId: variantOf(productId),
          sku: `SKU-${productId}`,
          barcode: null,
          wholesalerId: ownerOf(productId),
          isBad: false,
        })),
      ),
    ),
  };

  /** Qabul qilingan partiya; `receivedAt` — Toshkent mahalliy vaqti (`YYYY-MM-DD HH:MM:SS`). */
  const receiveLot = async (
    productId: string,
    quantity: number,
    receivedAt: string,
    over: { defective?: number; expiryInDays?: number } = {},
  ) => {
    const shipment = await inbound.declare({
      wholesalerId: ownerOf(productId),
      expectedAt: inDays(0),
      items: [{ productId, quantity }],
      actorId: '61',
    });
    await inbound.receive({
      id: shipment.id,
      items: [
        {
          itemId: shipment.items[0].id,
          receivedQty: quantity,
          defectiveQty: over.defective ?? 0,
          cell: 'C-01',
          ...(over.expiryInDays === undefined
            ? {}
            : {
                batch: `B-${productId}`,
                expiryDate: inDays(over.expiryInDays),
              }),
        },
      ],
      actorId: '61',
    });
    await ds.query(
      `UPDATE inventory.inbound_shipment SET received_at = $2::timestamp AT TIME ZONE 'Asia/Tashkent' WHERE id = $1`,
      [shipment.id, receivedAt],
    );
    return { id: shipment.items[0].id, number: shipment.number };
  };
  const daysAgo = (days: number) => `${inDays(-days)} 12:00:00`;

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
  /** Qoldiqni tuzatish harakati (kamayish yoki ko‘payish), `at` — Toshkent mahalliy vaqti. */
  const adjust = async (productId: string, delta: number, at?: string) => {
    await ds.query(
      `WITH s AS (UPDATE inventory.stock SET quantity_on_hand = quantity_on_hand + $2
                   WHERE variant_id = $1 RETURNING *)
       INSERT INTO inventory.stock_movement
         (stock_id, variant_id, warehouse_id, type, quantity, on_hand_after, reserved_after, reason, created_at)
       SELECT id, variant_id, warehouse_id, 'ADJUST', $2, quantity_on_hand, quantity_reserved, 'test',
              COALESCE($3::timestamp AT TIME ZONE 'Asia/Tashkent', now()) FROM s`,
      [variantOf(productId), delta, at ?? null],
    );
  };
  const events = async (day?: string) =>
    (
      (await ds.query(
        `SELECT payload FROM inventory.outbox_event WHERE event_type = $1 AND ($2::text IS NULL OR payload->>'day' = $2)
          ORDER BY id`,
        [STORAGE_DAILY_EVENT, day ?? null],
      )) as Array<{ payload: StorageDailyEvent }>
    ).map((r) => r.payload);
  /** `day` hodisasidagi mahsulot → dona. */
  const counted = async (day: string) =>
    Object.fromEntries(
      (await events(day)).flatMap((e) =>
        e.lots.map((lot) => [lot.productId, lot.quantity]),
      ),
    );
  const today = () => inDays(0);
  const closeDay = (day: string) =>
    ds.query(`INSERT INTO inventory.storage_day (day) VALUES ($1::date)`, [
      day,
    ]);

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
    stale = new StaleLotsService(ds, stock);
    service = new StorageDayService(ds, stale);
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
                inventory.lot_return_request, inventory.stock_lot, inventory.outbox_event,
                inventory.inbound_shipment_item, inventory.inbound_shipment, inventory.stock_movement,
                inventory.reservation_item, inventory.reservation, inventory.stock,
                inventory.inventory_operation RESTART IDENTITY CASCADE`,
    );
  });

  it('90-kun chegarasi Toshkent kuni bilan: 90 kun oldin 23:59 — kiradi, 89 kun oldin 00:00 — yo‘q; ro‘yxat BE-98 bilan bir xil', async () => {
    const in90 = await receiveLot('11', 100, `${inDays(-90)} 23:59:59`);
    await receiveLot('12', 5, `${inDays(-89)} 00:00:00`);
    await receiveLot('61', 8, daysAgo(120));

    expect(await service.run()).toEqual({ days: [today()], events: 2 });
    const [a, b] = (await events()).sort((x, y) =>
      x.wholesalerId.localeCompare(y.wholesalerId),
    );
    expect(a).toEqual({
      eventId: `storage:${A}:${today()}`,
      wholesalerId: A,
      day: today(),
      staleDays: 90,
      lots: [
        {
          lotId: in90.id,
          lotNumber: in90.number,
          productId: '11',
          productName: 'Mahsulot 11',
          sku: 'SKU-11',
          quantity: 100,
        },
      ],
    });
    expect(b.wholesalerId).toBe(B);
    // kabinetdagi «sotilmagan tovar» ro‘yxati bilan aynan bir xil partiya va dona
    const list = await stale.wholesalerLots({ wholesalerId: A });
    expect(list.items.map((l) => [l.id, l.onHand])).toEqual(
      a.lots.map((l) => [l.lotId, l.quantity]),
    );
  });

  it('TC2: sotilgan tovar hisobdan chiqdi; band qilingan va qaytarish so‘ralgan dona turibdi; brak, topshirilgan va muddati sabab chiqqan — yo‘q', async () => {
    await receiveLot('11', 100, daysAgo(100)); // bittasi sotiladi
    await receiveLot('12', 40, daysAgo(100)); // band
    const asked = await receiveLot('13', 30, daysAgo(100)); // qaytarib olish so‘ralgan
    await receiveLot('14', 20, daysAgo(100), { defective: 5 }); // 5 brak
    await receiveLot('15', 10, daysAgo(100)); // 4 dona ombordan chiqdi (topshirildi, hisobdan chiqarildi)
    await receiveLot('16', 9, daysAgo(100), { expiryInDays: 30 }); // sotuvdan chiqqan
    await sell('11', 1);
    await reserve('12', 15);
    await new LotReturnRequestService(ds, stock).create({
      wholesalerId: A,
      lotId: asked.id,
      quantity: 30,
      actorId: '501',
    });
    await adjust('15', -4);

    await service.run();
    expect(await counted(today())).toEqual({
      '12': 40,
      '13': 30,
      '14': 15,
      '15': 6,
    });
  });

  it('bir kun bir marta: qayta ishga tushish, parallel nusxalar va qoldiq o‘zgarishi yangi hodisa bermaydi', async () => {
    await receiveLot('11', 100, daysAgo(100));
    const other = new StorageDayService(ds, stale);
    await Promise.all([service.run(), other.run(), service.run()]);
    await adjust('11', -50);
    await receiveLot('12', 5, daysAgo(100));
    expect(await service.run()).toEqual({ days: [], events: 0 });
    expect(await events()).toHaveLength(1);
    expect(await counted(today())).toEqual({ '11': 100 });
  });

  it('yarim yiqilgan kun: bitta optovik yozilmasa kun yopilmaydi, keyingi ishda faqat o‘sha yoziladi', async () => {
    await receiveLot('11', 100, daysAgo(100));
    await receiveLot('61', 8, daysAgo(100));
    await ds.query(
      `ALTER TABLE inventory.storage_day_count ADD CONSTRAINT test_fail CHECK (wholesaler_id <> ${B})`,
    );
    try {
      expect(await service.run()).toEqual({ days: [], events: 1 });
    } finally {
      await ds.query(
        `ALTER TABLE inventory.storage_day_count DROP CONSTRAINT test_fail`,
      );
    }
    expect((await events()).map((e) => e.wholesalerId)).toEqual([A]);
    expect(await service.run()).toEqual({ days: [today()], events: 1 });
    expect((await events()).map((e) => e.wholesalerId)).toEqual([A, B]);
  });

  it('o‘tkazib yuborilgan kun: 90 kun o‘sha kunga nisbatan; o‘shandan beri qo‘shilgan dona olinmaydi, chiqib ketgani ham', async () => {
    await closeDay(inDays(-3));
    await receiveLot('11', 100, daysAgo(200));
    await receiveLot('12', 7, daysAgo(91)); // kecha 90 kun, undan oldin 89
    await receiveLot('13', 50, daysAgo(200));
    await adjust('13', 20, `${inDays(-1)} 00:00:00`); // kecha qaytgan 20 dona
    await adjust('13', -10, `${inDays(-1)} 15:00:00`);
    await receiveLot('14', 6, daysAgo(200)); // bugun sotilgan: kechagi kunda turgan edi
    await sell('14', 1);
    expect(await service.run()).toEqual({
      days: [today(), inDays(-1), inDays(-2)],
      events: 3,
    });
    // bugun — hozirgi holat (partiya chegarasi — kelgan 50 dona)
    expect(await counted(today())).toEqual({ '11': 100, '12': 7, '13': 50 });
    // kecha — 13: hozir 50, kecha boshidan beri +20 → 30 (aniq turgani); 14: qolgan 5 dona
    expect(await counted(inDays(-1))).toEqual({
      '11': 100,
      '12': 7,
      '13': 30,
      '14': 5,
    });
    expect(await counted(inDays(-2))).toEqual({
      '11': 100,
      '13': 30,
      '14': 5,
    });
    expect(
      await ds.query(
        `SELECT backfilled, COUNT(*)::int AS n FROM inventory.storage_day_count GROUP BY 1 ORDER BY 1`,
      ),
    ).toEqual([
      { backfilled: false, n: 1 },
      { backfilled: true, n: 2 },
    ]);
    expect(await service.run()).toEqual({ days: [], events: 0 });
  });

  it('birinchi ishga tushish — faqat bugun; uzoq to‘xtashdan keyin 31 kungacha to‘ldiriladi', async () => {
    await receiveLot('11', 1, daysAgo(300));
    expect((await service.run())?.days).toEqual([today()]);
    await ds.query('DELETE FROM inventory.storage_day');
    await closeDay(inDays(-60));
    const run = await service.run();
    expect(run?.days).toHaveLength(STORAGE_BACKFILL_DAYS + 1);
    expect(run?.days.at(-1)).toBe(inDays(-STORAGE_BACKFILL_DAYS));
    // bugungi kun oldin yozilgan — ikkinchi hodisa yo‘q
    expect(await events(today())).toHaveLength(1);
  });

  it('yacheykaga bo‘lingan partiya (BE-59): hamma bo‘lagi bitta partiya bo‘lib sanaladi', async () => {
    const lot = await receiveLot('11', 100, daysAgo(100), {
      expiryInDays: 400,
    });
    const split = (quantity: number) =>
      ds.query(
        `WITH src AS (UPDATE inventory.stock_lot SET quantity = quantity - $2
                       WHERE id = (SELECT MIN(id) FROM inventory.stock_lot WHERE shipment_item_id = $1) RETURNING *)
         INSERT INTO inventory.stock_lot
           (variant_id, warehouse_id, shipment_item_id, batch, expiry_date, sellable_until, quantity)
         SELECT variant_id, warehouse_id, shipment_item_id, batch, expiry_date, sellable_until, $2 FROM src`,
        [lot.id, quantity],
      );
    await split(30);
    await split(20);
    await service.run();
    expect((await events())[0].lots).toMatchObject([
      { lotId: lot.id, quantity: 100 },
    ]);
    // kabinet ro‘yxatida ham haq olinadigan son ko‘rinadi
    const [item] = (await stale.wholesalerLots({ wholesalerId: A })).items;
    expect(item.totalOnHand).toBe(100);
  });
});
