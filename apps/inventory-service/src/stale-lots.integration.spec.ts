import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  LotReturnRequestStatus,
  STALE_LOTS_WEEKLY_EVENT,
  StaleLotsWeeklyEvent,
} from '@app/common';
import { INVENTORY_DB } from './database';
import { InboundService } from './inbound.service';
import { InventoryService } from './inventory.service';
import { LotReturnRequestService } from './lot-return-request.service';
import { StaleLotsService } from './stale-lots.service';
import { WholesalerStockService } from './wholesaler-stock.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inventory sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const A = '15';
const B = '17';
const ACTOR = '501';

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
 * BE-98 (TZ 6.6 OMB-8) haqiqiy PostgreSQL da: 90 kundan beri sotilmagan partiya — ro‘yxat (optovik faqat o‘ziniki,
 * admin hammasi), chegara (89 kun — yo‘q, 90+ — bor), SKU ning oxirgi sotuvi, haftalik xabar (outbox, optovikka haftasiga
 * bitta, takroriy ishga tushirish ikkinchi xabar bermaydi) va ro‘yxatdan qaytarib olish so‘rovi (BE-57 yo‘li).
 */
describeWithPostgres('BE-98 sotilmagan tovar (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let inventory: InventoryService;
  let inbound: InboundService;
  let stock: WholesalerStockService;
  let requests: LotReturnRequestService;
  let service: StaleLotsService;
  const catalog = {
    send: jest.fn((pattern: { cmd: string }, data: Record<string, unknown>) => {
      if (pattern.cmd === 'catalog.inventory.products')
        return of(
          (data.productIds as string[]).map((productId) => ({
            productId,
            productName: `Mahsulot ${productId}`,
            variantId: variantOf(productId),
            sku: `SKU-${productId}`,
            barcode: null,
            wholesalerId: ownerOf(productId),
            isBad: false,
          })),
        );
      throw new Error(`kutilmagan katalog so‘rovi: ${pattern.cmd}`);
    }),
  };

  /**
   * Bitta mahsulot postavkasi: e’lon, qabul (muddat berilsa — ombor partiyasi bilan) va qabul vaqtini `daysAgo` kun
   * oldinga surish. Postavka qatori (kabinet partiyasi) ID si va raqami qaytadi.
   */
  const receiveLot = async (input: {
    productId: string;
    quantity: number;
    daysAgo: number;
    expiryInDays?: number;
  }) => {
    const shipment = await inbound.declare({
      wholesalerId: ownerOf(input.productId),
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
          cell: 'C-01',
          ...(input.expiryInDays !== undefined
            ? {
                batch: `B-${input.productId}`,
                expiryDate: inDays(input.expiryInDays),
              }
            : {}),
        },
      ],
      actorId: '61',
    });
    await ds.query(
      `UPDATE inventory.inbound_shipment SET received_at = now() - $2::int * interval '1 day' WHERE id = $1`,
      [shipment.id, input.daysAgo],
    );
    return { id: shipment.items[0].id, number: shipment.number };
  };

  /** Sotuv: band qilib Elchi’ga topshirish (`COMMIT`), keyin sotuv vaqtini `daysAgo` kun oldinga surish. */
  let orders = 0;
  const sell = async (productId: string, quantity: number, daysAgo: number) => {
    const orderRef = String(9000 + ++orders);
    await inventory.reserveAvailable({
      orderRef,
      items: [{ variantId: variantOf(productId), quantity }],
      idempotencyKey: `r-${orderRef}`,
    });
    await inventory.commit({ orderRef, idempotencyKey: `c-${orderRef}` });
    await ds.query(
      `UPDATE inventory.stock_movement SET created_at = now() - $2::int * interval '1 day'
        WHERE id = (SELECT max(id) FROM inventory.stock_movement WHERE variant_id = $1 AND type = 'COMMIT')`,
      [variantOf(productId), daysAgo],
    );
  };

  const ids = async (wholesalerId: string) =>
    (await service.wholesalerLots({ wholesalerId })).items.map((lot) => lot.id);
  const weeklyEvents = async () =>
    (await ds.query(
      `SELECT aggregate_type AS "aggregateType", aggregate_id AS "aggregateId", payload
         FROM inventory.outbox_event WHERE event_type = $1 ORDER BY id`,
      [STALE_LOTS_WEEKLY_EVENT],
    )) as Array<{
      aggregateType: string;
      aggregateId: string;
      payload: StaleLotsWeeklyEvent;
    }>;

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
    service = new StaleLotsService(ds, stock);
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
      `TRUNCATE inventory.stale_lot_notice, inventory.lot_return_request, inventory.stock_lot,
                inventory.outbox_event, inventory.inbound_shipment_item, inventory.inbound_shipment,
                inventory.stock_movement, inventory.reservation_item, inventory.reservation,
                inventory.stock, inventory.inventory_operation RESTART IDENTITY CASCADE`,
    );
  });

  it('TC1/TC2: qabuldan 89 va 60 kun — ro‘yxatda yo‘q; 90 va 91 kun, sotuvsiz — bor (eng uzoq sotilmagani tepada)', async () => {
    await receiveLot({ productId: '11', quantity: 5, daysAgo: 89 });
    await receiveLot({ productId: '14', quantity: 5, daysAgo: 60 });
    const day90 = await receiveLot({
      productId: '12',
      quantity: 7,
      daysAgo: 90,
    });
    const day91 = await receiveLot({
      productId: '13',
      quantity: 40,
      daysAgo: 91,
    });

    const { staleDays, items } = await service.wholesalerLots({
      wholesalerId: A,
    });
    expect(staleDays).toBe(90);
    expect(items).toEqual([
      {
        id: day91.id,
        number: day91.number,
        stockLotId: null,
        batch: null,
        productId: '13',
        productName: 'Mahsulot 13',
        sku: 'SKU-13',
        variantId: '813',
        receivedAt: expect.any(Date),
        lastSaleAt: null,
        daysWithoutSale: 91,
        onHand: 40,
        totalOnHand: 40,
        expiryDate: null,
        notifiedAt: null,
        returnRequest: null,
      },
      expect.objectContaining({
        id: day90.id,
        daysWithoutSale: 90,
        onHand: 7,
      }),
    ]);
  });

  it('oxirgi sotuvdan 90 kun: 30 kun oldin sotilgan SKU — yo‘q, 95 kun oldin — bor; qoldiqsiz va muddati sabab chiqqan partiya — yo‘q', async () => {
    const lot = await receiveLot({
      productId: '21',
      quantity: 10,
      daysAgo: 200,
    });
    await sell('21', 3, 30);
    expect(await ids(A)).toEqual([]);

    await ds.query(
      `UPDATE inventory.stock_movement SET created_at = now() - interval '95 days' WHERE type = 'COMMIT'`,
    );
    const [item] = (await service.wholesalerLots({ wholesalerId: A })).items;
    expect(item).toMatchObject({
      id: lot.id,
      daysWithoutSale: 95,
      onHand: 7,
      lastSaleAt: expect.any(Date),
    });

    // sotuv qabuldan oldin bo‘lgan (eski partiyadan) — sotuvsiz kunlar qabul kunidan
    const newer = await receiveLot({
      productId: '21',
      quantity: 4,
      daysAgo: 92,
    });
    expect(
      (await service.wholesalerLots({ wholesalerId: A })).items.map((l) => [
        l.id,
        l.daysWithoutSale,
      ]),
    ).toEqual([
      // muddatsiz qoldiq eng yangi qatordan taqsimlanadi: yangi partiya 4, eskisi 11 − 4 = 7
      [lot.id, 95],
      [newer.id, 92],
    ]);

    // hammasi sotilgan partiya va muddati sabab sotuvdan chiqqan partiya (BE-58 xabari) ro‘yxatga kirmaydi
    await receiveLot({ productId: '22', quantity: 2, daysAgo: 120 });
    await sell('22', 2, 100);
    await receiveLot({
      productId: '23',
      quantity: 6,
      daysAgo: 120,
      expiryInDays: 50,
    });
    // muddatli, sotuvdagi partiya — ombor partiyasi bilan kiradi
    const tracked = await receiveLot({
      productId: '24',
      quantity: 9,
      daysAgo: 100,
      expiryInDays: 400,
    });
    const items = (await service.wholesalerLots({ wholesalerId: A })).items;
    expect(items.map((l) => l.id)).toEqual([tracked.id, lot.id, newer.id]);
    expect(items[0]).toMatchObject({
      stockLotId: expect.stringMatching(/^\d+$/),
      batch: 'B-24',
      expiryDate: inDays(400),
      onHand: 9,
    });
  });

  it('begona optovik partiyasi ko‘rinmaydi; admin hammasini ko‘radi — optovik va mahsulot filtri, sahifa', async () => {
    const own = await receiveLot({
      productId: '31',
      quantity: 5,
      daysAgo: 100,
    });
    const foreign = await receiveLot({
      productId: '61',
      quantity: 8,
      daysAgo: 130,
    });

    expect(await ids(A)).toEqual([own.id]);
    expect(await ids(B)).toEqual([foreign.id]);
    // optovik boshqaning mahsuloti bo‘yicha so‘rasa — bo‘sh
    expect(
      (await service.wholesalerLots({ wholesalerId: A, productId: '61' }))
        .items,
    ).toEqual([]);

    const all = await service.adminList({});
    expect(all).toMatchObject({ staleDays: 90, total: 2, page: 1, limit: 20 });
    expect(
      all.items.map((l) => [l.id, l.wholesalerId, l.wholesalerName]),
    ).toEqual([
      [foreign.id, B, null],
      [own.id, A, null],
    ]);
    expect(
      (await service.adminList({ wholesalerId: A })).items.map((l) => l.id),
    ).toEqual([own.id]);
    expect(
      (await service.adminList({ productId: '61' })).items.map((l) => l.id),
    ).toEqual([foreign.id]);
    const second = await service.adminList({ page: 2, limit: 1 });
    expect([second.total, second.items.map((l) => l.id)]).toEqual([
      2,
      [own.id],
    ]);

    await expect(
      service.wholesalerLots({ wholesalerId: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.adminList({ limit: 101 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.adminList({ wholesalerId: '0' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('haftalik xabar: optovikka bitta hodisa (outbox, eventId hafta bo‘yicha); takroriy ishga tushirish ikkinchi xabar bermaydi; keyingi hafta — yana', async () => {
    const a1 = await receiveLot({ productId: '41', quantity: 5, daysAgo: 120 });
    const a2 = await receiveLot({ productId: '42', quantity: 3, daysAgo: 95 });
    await receiveLot({ productId: '43', quantity: 9, daysAgo: 89 }); // hali erta
    const b1 = await receiveLot({ productId: '64', quantity: 8, daysAgo: 100 });

    const first = await service.notifyNow();
    expect(first).toMatchObject({ ran: true, wholesalers: 2, lots: 3 });
    expect(new Date(`${first.weekStart}T00:00:00Z`).getUTCDay()).toBe(1);
    const events = await weeklyEvents();
    expect(events).toEqual([
      {
        aggregateType: 'wholesaler',
        aggregateId: A,
        payload: {
          eventId: `stale-lots:${A}:${first.weekStart}`,
          wholesalerId: A,
          weekStart: first.weekStart,
          staleDays: 90,
          lotCount: 2,
          quantity: 8,
          lots: [
            {
              lotId: a1.id,
              lotNumber: a1.number,
              productId: '41',
              productName: 'Mahsulot 41',
              sku: 'SKU-41',
              batch: null,
              onHand: 5,
              receivedOn: inDays(-120),
              lastSaleOn: null,
              daysWithoutSale: 120,
            },
            expect.objectContaining({ lotId: a2.id, daysWithoutSale: 95 }),
          ],
        },
      },
      {
        aggregateType: 'wholesaler',
        aggregateId: B,
        payload: expect.objectContaining({
          eventId: `stale-lots:${B}:${first.weekStart}`,
          wholesalerId: B,
          lotCount: 1,
          lots: [expect.objectContaining({ lotId: b1.id, onHand: 8 })],
        }),
      },
    ]);
    // ro‘yxatda — partiya kirgan xabar vaqti
    expect(
      (await service.wholesalerLots({ wholesalerId: A })).items.map(
        (l) => l.notifiedAt,
      ),
    ).toEqual([expect.any(Date), expect.any(Date)]);

    // takror (cron qayta ishga tushdi yoki admin qo‘lda): yangi sotilmagan partiya chiqsa ham — shu hafta xabar yo‘q
    await receiveLot({ productId: '44', quantity: 2, daysAgo: 91 });
    expect(await service.notifyNow()).toMatchObject({
      ran: true,
      weekStart: first.weekStart,
      wholesalers: 0,
      lots: 0,
    });
    expect(await weeklyEvents()).toHaveLength(2);
    const [{ notices }] = (await ds.query(
      `SELECT count(*)::int AS notices FROM inventory.stale_lot_notice`,
    )) as Array<{ notices: number }>;
    expect(notices).toBe(3);

    // boshqa nusxa ishlayotgan payt (yetakchi qulf band) — hech narsa yozilmaydi
    const holder = new Client({ connectionString: url });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        `SELECT pg_advisory_xact_lock(2201, hashtext('inventory-stale-lots-weekly'))`,
      );
      expect(await service.notifyNow()).toMatchObject({
        ran: false,
        wholesalers: 0,
      });
    } finally {
      await holder.query('ROLLBACK');
      await holder.end();
    }

    // keyingi hafta (dushanba — joriy haftadan 7 kun keyin): yana xabar — hamma sotilmagani, yangi partiya ham
    const monday = new Date(`${first.weekStart}T00:00:00Z`);
    monday.setUTCDate(monday.getUTCDate() + 7);
    const nextWeek = monday.toISOString().slice(0, 10);
    jest
      .spyOn(
        service as unknown as { weekStart: () => Promise<string> },
        'weekStart',
      )
      .mockResolvedValueOnce(nextWeek);
    expect(await service.notifyNow()).toEqual({
      ran: true,
      weekStart: nextWeek,
      wholesalers: 2,
      lots: 4,
    });
    const next = (await weeklyEvents()).slice(2);
    expect(next.map((e) => [e.payload.eventId, e.payload.lotCount])).toEqual([
      [`stale-lots:${A}:${nextWeek}`, 3],
      [`stale-lots:${B}:${nextWeek}`, 1],
    ]);
  });

  it('TC3: ro‘yxatdan «Qaytarib olish» — BE-57 so‘rovi REQUESTED; ro‘yxatda so‘rov ko‘rinadi, haftalik xabarga kirmaydi; begona optovik so‘ray olmaydi', async () => {
    const lot = await receiveLot({
      productId: '51',
      quantity: 12,
      daysAgo: 100,
    });
    const other = await receiveLot({
      productId: '52',
      quantity: 4,
      daysAgo: 100,
    });
    const [item] = (await service.wholesalerLots({ wholesalerId: A })).items;
    expect(item.id).toBe(lot.id);

    // boshqa optovik shu partiyani so‘rasa — «Partiya topilmadi» (BE-25)
    await expect(
      requests.create({
        wholesalerId: B,
        lotId: item.id,
        quantity: 1,
        actorId: ACTOR,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const created = await requests.create({
      wholesalerId: A,
      lotId: item.id,
      quantity: item.onHand,
      comment: '90 kun sotilmadi',
      actorId: ACTOR,
    });
    expect(created).toMatchObject({
      id: 'RR-000001',
      lotId: lot.id,
      quantity: 12,
      status: LotReturnRequestStatus.REQUESTED,
    });

    // so‘rov qoldiqni o‘zgartirmaydi — partiya ro‘yxatda, «so‘rov yuborilgan»
    const after = (await service.wholesalerLots({ wholesalerId: A })).items;
    expect(after.find((l) => l.id === lot.id)).toMatchObject({
      onHand: 12,
      returnRequest: {
        id: 'RR-000001',
        quantity: 12,
        status: LotReturnRequestStatus.REQUESTED,
      },
    });
    // admin ham ko‘radi
    expect(
      (await service.adminList({ wholesalerId: A })).items.find(
        (l) => l.id === lot.id,
      )?.returnRequest?.status,
    ).toBe(LotReturnRequestStatus.REQUESTED);

    // haftalik xabarda faqat so‘ralmagan partiya
    expect(await service.notifyNow()).toMatchObject({
      wholesalers: 1,
      lots: 1,
    });
    const [event] = await weeklyEvents();
    expect(event.payload.lots.map((l) => l.lotId)).toEqual([other.id]);
  });
});
