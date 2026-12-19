import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  LOT_BLOCKED_EVENT,
  LOT_EXPIRY_WARNING_EVENT,
  LotExpiryWarningEvent,
} from '@app/common';
import { INVENTORY_DB } from './database';
import { InboundService } from './inbound.service';
import { LotExpiryWarningService } from './lot-expiry-warning.service';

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

/**
 * BE-58 (TZ 6.6 OMB-3, 6.12): partiya muddati haqida optovikka xabar — inventory tomoni, haqiqiy PostgreSQL. Blok
 * hodisasida partiya egasi; sotuvdan chiqishiga 14 kun qolganda ogohlantirish hodisasi outbox’da, partiyaga bir marta.
 */
describeWithPostgres('BE-58 partiya muddati — optovikka (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let inbound: InboundService;
  let warnings: LotExpiryWarningService;
  const notifications = {
    emit: jest.fn((..._args: unknown[]) => of(undefined)),
  };
  // katalog: mahsulot → yagona variant; 5x — A optovik, 6x — B optovik
  const catalog = {
    send: jest.fn((pattern: { cmd: string }, data: Record<string, unknown>) => {
      if (pattern.cmd === 'catalog.inventory.products')
        return of(
          (data.productIds as string[]).map((productId) => ({
            productId,
            productName: `Mahsulot ${productId}`,
            variantId: String(Number(productId) + 800),
            sku: `SKU-${productId}`,
            barcode: `47800${productId}`,
            wholesalerId: productId.startsWith('6') ? B : A,
            isBad: false,
          })),
        );
      throw new Error(`kutilmagan katalog so‘rovi: ${pattern.cmd}`);
    }),
  };

  /** Postavka e’loni va qabuli: bitta mahsulot, muddat bilan; postavka qatori va ombor partiyasi ID si qaytadi. */
  const receiveLot = async (input: {
    wholesalerId: string;
    productId: string;
    quantity: number;
    expiryInDays: number;
    batch?: string;
  }) => {
    const shipment = await inbound.declare({
      wholesalerId: input.wholesalerId,
      expectedAt: inDays(0),
      items: [{ productId: input.productId, quantity: input.quantity }],
      actorId: '61',
    });
    await inbound.receive({
      id: shipment.id,
      items: [
        {
          itemId: shipment.items[0].id,
          receivedQty: input.quantity,
          defectiveQty: 0,
          batch: input.batch ?? `B-${input.productId}`,
          expiryDate: inDays(input.expiryInDays),
          cell: 'C-01',
        },
      ],
      actorId: '61',
    });
    const [lot] = (await ds.query(
      `SELECT id::text FROM inventory.stock_lot WHERE shipment_item_id = $1`,
      [shipment.items[0].id],
    )) as Array<{ id: string }>;
    return {
      shipmentNumber: shipment.number,
      itemId: shipment.items[0].id,
      stockLotId: lot.id,
    };
  };

  const warningEvents = async () =>
    (
      (await ds.query(
        `SELECT aggregate_type AS "aggregateType", aggregate_id AS "aggregateId", payload
           FROM inventory.outbox_event WHERE event_type = $1 ORDER BY id`,
        [LOT_EXPIRY_WARNING_EVENT],
      )) as Array<{
        aggregateType: string;
        aggregateId: string;
        payload: LotExpiryWarningEvent;
      }>
    ).map((row) => ({ ...row }));
  /** Partiya sotuvdan chiqishiga `days` kun qoladigan qilib (muddat = sotuv chegarasi + 60). */
  const moveSaleUntil = (stockLotId: string, days: number) =>
    ds.query(
      `UPDATE inventory.stock_lot SET sellable_until = $2::date, expiry_date = $2::date + 60 WHERE id = $1`,
      [stockLotId, inDays(days)],
    );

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
    inbound = new InboundService(ds, catalog as never, notifications as never);
    warnings = new LotExpiryWarningService(ds);
  }, 120_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS inventory CASCADE');
      await ds.destroy();
    }
    await lock?.end();
  });

  beforeEach(async () => {
    notifications.emit.mockClear();
    await ds.query(
      `TRUNCATE inventory.stock_lot, inventory.outbox_event, inventory.inbound_shipment_item,
                inventory.inbound_shipment RESTART IDENTITY CASCADE`,
    );
  });

  it('TC1: muddatiga 60 kundan kam qolgan partiya — blok hodisasida partiya egasi, kabinet partiyasi va PS raqami', async () => {
    const a = await receiveLot({
      wholesalerId: A,
      productId: '51',
      quantity: 12,
      expiryInDays: 50,
    });
    expect(notifications.emit).toHaveBeenCalledTimes(1);
    expect(notifications.emit).toHaveBeenCalledWith(
      LOT_BLOCKED_EVENT,
      expect.objectContaining({
        eventId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        lots: [
          {
            lotId: a.stockLotId,
            sku: 'SKU-51',
            productName: 'Mahsulot 51',
            batch: 'B-51',
            expiryDate: inDays(50),
            sellableUntil: inDays(-10),
            quantity: 12,
            wholesalerId: A,
            wholesalerLotId: a.itemId,
            lotNumber: a.shipmentNumber,
            productId: '51',
          },
        ],
      }),
    );

    // kunlik tekshiruv: ikki optovikning partiyalari bitta hodisada, har biri o‘z egasi bilan
    await ds.query(`UPDATE inventory.stock_lot SET notified_at = NULL`);
    const b = await receiveLot({
      wholesalerId: B,
      productId: '61',
      quantity: 3,
      expiryInDays: 90,
    });
    await ds.query(
      `UPDATE inventory.stock_lot SET sellable_until = $2::date WHERE id = $1`,
      [b.stockLotId, inDays(-1)],
    );
    notifications.emit.mockClear();
    await inbound.dailyBlocked();
    const [[, event]] = notifications.emit.mock.calls as Array<
      [string, { lots: Array<Record<string, unknown>> }]
    >;
    expect(
      event.lots.map((lot) => [
        lot.lotId,
        lot.wholesalerId,
        lot.wholesalerLotId,
      ]),
    ).toEqual([
      [a.stockLotId, A, a.itemId],
      [b.stockLotId, B, b.itemId],
    ]);
  });

  it('TC2: qabuldayoq sotuvdan chiqishiga 14 kun — ogohlantirish shu tranzaksiyada outbox’da; kunlik ish takrorlamaydi', async () => {
    // 74 kun → sotuvdan chiqishiga 14 kun (60 kun qoida)
    const due = await receiveLot({
      wholesalerId: A,
      productId: '52',
      quantity: 40,
      expiryInDays: 74,
      batch: 'VD-2026',
    });
    // 15 kun — hali erta; 50 kun — sotuvdan chiqqan (blok xabari, ogohlantirish emas)
    await receiveLot({
      wholesalerId: A,
      productId: '53',
      quantity: 7,
      expiryInDays: 75,
    });
    await receiveLot({
      wholesalerId: A,
      productId: '54',
      quantity: 2,
      expiryInDays: 50,
    });
    const expected = {
      aggregateType: 'stock_lot',
      aggregateId: due.stockLotId,
      payload: {
        eventId: `lot-expiry-warning:${due.stockLotId}`,
        wholesalerId: A,
        lotId: due.itemId,
        stockLotId: due.stockLotId,
        lotNumber: due.shipmentNumber,
        productId: '52',
        productName: 'Mahsulot 52',
        sku: 'SKU-52',
        batch: 'VD-2026',
        expiryDate: inDays(74),
        sellableUntil: inDays(14),
        daysLeft: 14,
        quantity: 40,
      },
    };
    expect(await warningEvents()).toEqual([expected]);
    // kunlik ish (ertalab) — o‘sha partiya qayta tanlanmaydi
    await warnings.daily();
    await expect(warnings.warnExpiring()).resolves.toBe(0);
    expect(await warningEvents()).toEqual([expected]);
  });

  it('TC2: kunlik ish — sotuvdan chiqishiga 14 kun qolgan partiya bir marta; ertasi kuni takror yo‘q, endi yetgani oladi', async () => {
    // hammasi qabulda uzoq muddatli (ogohlantirish yo‘q), keyin sotuv chegarasi siljitiladi
    const due = await receiveLot({
      wholesalerId: A,
      productId: '52',
      quantity: 40,
      expiryInDays: 200,
    });
    const lastDay = await receiveLot({
      wholesalerId: B,
      productId: '62',
      quantity: 5,
      expiryInDays: 200,
    });
    const early = await receiveLot({
      wholesalerId: A,
      productId: '53',
      quantity: 7,
      expiryInDays: 200,
    });
    const empty = await receiveLot({
      wholesalerId: A,
      productId: '55',
      quantity: 1,
      expiryInDays: 200,
    });
    expect(await warningEvents()).toEqual([]);
    await moveSaleUntil(due.stockLotId, 14);
    await moveSaleUntil(lastDay.stockLotId, 0); // bugun oxirgi sotuv kuni
    await moveSaleUntil(early.stockLotId, 15); // hali erta
    await moveSaleUntil(empty.stockLotId, 10); // qoldig‘i 0 — xabar yo‘q
    await ds.query(
      `UPDATE inventory.stock_lot SET quantity = 0 WHERE id = $1`,
      [empty.stockLotId],
    );

    await warnings.daily();
    expect(await warningEvents()).toEqual([
      {
        aggregateType: 'stock_lot',
        aggregateId: lastDay.stockLotId,
        payload: expect.objectContaining({
          eventId: `lot-expiry-warning:${lastDay.stockLotId}`,
          wholesalerId: B,
          lotId: lastDay.itemId,
          sellableUntil: inDays(0),
          daysLeft: 0,
        }),
      },
      {
        aggregateType: 'stock_lot',
        aggregateId: due.stockLotId,
        payload: expect.objectContaining({
          eventId: `lot-expiry-warning:${due.stockLotId}`,
          wholesalerId: A,
          lotId: due.itemId,
          daysLeft: 14,
          quantity: 40,
        }),
      },
    ]);
    const warned = (await ds.query(
      `SELECT id::text FROM inventory.stock_lot WHERE expiry_warned_at IS NOT NULL`,
    )) as Array<{ id: string }>;
    expect(warned.map((row) => row.id).sort()).toEqual(
      [due.stockLotId, lastDay.stockLotId].sort(),
    );

    // takror ishga tushdi — yangi hodisa yo‘q
    await expect(warnings.warnExpiring()).resolves.toBe(0);
    // ertasi kuni: hamma partiya bir kun yaqinlashdi — ogohlantirilganlari qayta tanlanmaydi, 15 kunligi endi oladi
    await ds.query(
      `UPDATE inventory.stock_lot SET sellable_until = sellable_until - 1, expiry_date = expiry_date - 1`,
    );
    await expect(warnings.warnExpiring()).resolves.toBe(1);
    const next = await warningEvents();
    expect(next).toHaveLength(3);
    expect(next[2]).toMatchObject({
      aggregateId: early.stockLotId,
      payload: { wholesalerId: A, daysLeft: 14 },
    });
    await expect(warnings.warnExpiring()).resolves.toBe(0);
  });

  it('outbox’ga yozib bo‘lmasa — belgi ham qo‘yilmaydi (bitta tranzaksiya), keyingi ishga tushishda yuboriladi', async () => {
    const due = await receiveLot({
      wholesalerId: A,
      productId: '56',
      quantity: 4,
      expiryInDays: 200,
    });
    await moveSaleUntil(due.stockLotId, 10);
    await ds.query(
      `ALTER TABLE inventory.outbox_event ADD CONSTRAINT be58_no_warning
         CHECK (event_type <> '${LOT_EXPIRY_WARNING_EVENT}') NOT VALID`,
    );
    try {
      await expect(warnings.warnExpiring()).rejects.toThrow();
    } finally {
      await ds.query(
        'ALTER TABLE inventory.outbox_event DROP CONSTRAINT be58_no_warning',
      );
    }
    const [{ warnedAt }] = (await ds.query(
      `SELECT expiry_warned_at AS "warnedAt" FROM inventory.stock_lot WHERE id = $1`,
      [due.stockLotId],
    )) as Array<{ warnedAt: Date | null }>;
    expect(warnedAt).toBeNull();
    expect(await warningEvents()).toHaveLength(0);

    await expect(warnings.warnExpiring()).resolves.toBe(1);
    expect(await warningEvents()).toEqual([
      expect.objectContaining({ aggregateId: due.stockLotId }),
    ]);
  });

  it('ikki nusxa bir vaqtda — ogohlantirish bir marta (yetakchi qulf)', async () => {
    const due = await receiveLot({
      wholesalerId: A,
      productId: '57',
      quantity: 9,
      expiryInDays: 200,
    });
    await moveSaleUntil(due.stockLotId, 6);
    const other = new LotExpiryWarningService(ds);
    await Promise.all([warnings.daily(), other.daily(), warnings.daily()]);
    expect(await warningEvents()).toEqual([
      expect.objectContaining({ aggregateId: due.stockLotId }),
    ]);
  });
});
