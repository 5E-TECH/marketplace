import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  STOCK_COUNT_DISCREPANCY_EVENT,
  StockCountDiscrepancyEvent,
  StockCountKind,
  StockCountStatus,
} from '@app/common';
import { AdminInventoryQueryService } from './admin-inventory-query.service';
import { INVENTORY_DB } from './database';
import { Stock } from './entities/stock.entity';
import { StockMovement } from './entities/stock-movement.entity';
import { InventoryService } from './inventory.service';
import { StockCountService } from './stock-count.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inventory sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const ADMIN = '501';
const KEEPER = '502';

/**
 * BE-97 (TZ 6.6 OMB-7) haqiqiy PostgreSQL da: vazifa (to‘liq va tanlab), sanash paytida band qilish va topshirish
 * to‘xtamaydi (snapshot + keyingi harakatlar), 0,5% chegarasi va xabar (outbox, bir marta), farqni tasdiqlash
 * `ADJUST` bilan va kunlik avtomatik vazifa.
 */
describeWithPostgres('BE-97 inventarizatsiya (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let inventory: InventoryService;
  let service: StockCountService;
  let hq: string;
  const catalog = {
    send: jest.fn((pattern: { cmd: string }, data: Record<string, unknown>) => {
      if (pattern.cmd === 'inventory.variant-details')
        return of(
          (data.variantIds as string[]).map((variantId) => ({
            wholesalerId: '15',
            wholesalerName: 'Optovik',
            variantId,
            productId: String(Number(variantId) - 800),
            productName: `Mahsulot ${variantId}`,
            variantName: null,
            sku: `SKU-${variantId}`,
            barcode: null,
          })),
        );
      throw new Error(`kutilmagan katalog so‘rovi: ${pattern.cmd}`);
    }),
  };

  /** HQ ga kirim va yacheyka. */
  const stockUp = async (variantId: string, quantity: number, cell: string) => {
    await inventory.inbound({
      variantId,
      warehouseId: hq,
      quantity,
      reason: 'Test kirimi',
      actorId: KEEPER,
      idempotencyKey: `in-${variantId}-${quantity}-${cell}`,
    });
    await ds.query(
      `UPDATE inventory.stock SET cell = $2 WHERE variant_id = $1`,
      [variantId, cell],
    );
  };

  let orders = 0;
  const reserve = async (variantId: string, quantity: number) => {
    const orderRef = String(7000 + ++orders);
    await inventory.reserveAvailable({
      orderRef,
      items: [{ variantId, quantity }],
      idempotencyKey: `r-${orderRef}`,
    });
    return orderRef;
  };

  const onHand = async (variantId: string) =>
    Number(
      (
        (await ds.query(
          `SELECT quantity_on_hand FROM inventory.stock WHERE variant_id = $1`,
          [variantId],
        )) as Array<{ quantity_on_hand: number }>
      )[0].quantity_on_hand,
    );

  const events = async () =>
    (
      (await ds.query(
        `SELECT payload FROM inventory.outbox_event WHERE event_type = $1 ORDER BY id`,
        [STOCK_COUNT_DISCREPANCY_EVENT],
      )) as Array<{ payload: StockCountDiscrepancyEvent }>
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
    service = new StockCountService(
      ds,
      inventory,
      new AdminInventoryQueryService(
        ds.getRepository(Stock),
        ds.getRepository(StockMovement),
        catalog as never,
      ),
    );
    hq = await inventory.hqWarehouseId();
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
      `TRUNCATE inventory.stock_count_line, inventory.stock_count, inventory.stock_lot, inventory.outbox_event,
                inventory.stock_movement, inventory.reservation_item, inventory.reservation,
                inventory.stock, inventory.inventory_operation RESTART IDENTITY CASCADE`,
    );
    orders = 0;
  });

  it('to‘liq sanash: hamma qoldiqli SKU yacheyka bo‘yicha; sanash paytida band qilish va topshirish ishlaydi, kutilgan = snapshot + keyingi harakatlar', async () => {
    await stockUp('901', 100, 'B-02');
    await stockUp('902', 40, 'A-01');
    await stockUp('903', 10, 'C-01');
    await stockUp('904', 5, 'A-02');
    await inventory.adjust({
      variantId: '904',
      warehouseId: hq,
      quantityDelta: -5,
      goodStock: true,
      reason: 'Hammasi brak',
      actorId: ADMIN,
      idempotencyKey: 'zero-904',
    });

    const count = await service.create({ kind: StockCountKind.FULL }, ADMIN);
    expect(count).toMatchObject({
      number: 'INV-000001',
      kind: StockCountKind.FULL,
      status: StockCountStatus.OPEN,
      createdBy: ADMIN,
    });
    // Qoldig‘i 0 SKU kirmaydi; yacheyka tartibida
    expect(
      count.lines.map((line) => [
        line.cell,
        line.variantId,
        line.snapshotOnHand,
      ]),
    ).toEqual([
      ['A-01', '902', 40],
      ['B-02', '901', 100],
      ['C-01', '903', 10],
    ]);
    expect(count.lines[0]).toMatchObject({ sku: 'SKU-902', counted: null });

    // Sanash paytida: band qilish va Elchi’ga topshirish to‘xtamaydi
    const order = await reserve('901', 3);
    await inventory.commit({ orderRef: order, idempotencyKey: `c-${order}` });
    await reserve('902', 2);

    const recorded = await service.record(
      count.id,
      [
        { variantId: '901', counted: 97 },
        { variantId: '902', counted: 40 },
      ],
      KEEPER,
    );
    const line901 = recorded.lines.find((line) => line.variantId === '901')!;
    expect(line901).toMatchObject({
      snapshotOnHand: 100,
      expected: 97,
      movedSinceSnapshot: -3,
      diff: 0,
      overLimit: false,
    });
    expect(recorded.totals).toMatchObject({
      lines: 3,
      countedLines: 2,
      expected: 137,
      counted: 137,
      diffQuantity: 0,
      overLimit: false,
    });

    // Bir vaqtda bitta ochiq vazifa
    await expect(
      service.create({ kind: StockCountKind.SAMPLE }, ADMIN),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('0,5% chegarasi: aynan 0,5% — xabarsiz; oshsa — hamma qator sanalgach bitta xabar, qayta kiritish ikkinchisini bermaydi', async () => {
    await stockUp('911', 1000, 'A-01');
    await stockUp('912', 400, 'A-02');

    const first = await service.create({ kind: StockCountKind.FULL }, ADMIN);
    const exact = await service.record(
      first.id,
      [
        { variantId: '911', counted: 995 },
        { variantId: '912', counted: 400 },
      ],
      KEEPER,
    );
    expect(exact.lines.find((line) => line.variantId === '911')).toMatchObject({
      diff: -5,
      diffPercent: 0.5,
      overLimit: false,
    });
    expect(exact.totals.overLimit).toBe(false);
    expect(exact.notifiedAt).toBeNull();
    expect(await events()).toEqual([]);
    await service.cancel(first.id, 'Qayta sanaymiz', ADMIN);

    const second = await service.create({ kind: StockCountKind.FULL }, ADMIN);
    // Bitta qator sanalgan — hali xabar yo‘q
    await service.record(
      second.id,
      [{ variantId: '911', counted: 990 }],
      KEEPER,
    );
    expect(await events()).toEqual([]);
    const done = await service.record(
      second.id,
      [{ variantId: '912', counted: 398 }],
      KEEPER,
    );
    expect(done.totals).toMatchObject({
      countedLines: 2,
      diffQuantity: 12,
      diffPercent: 0.86,
      linesOverLimit: 1,
      overLimit: true,
    });
    expect(done.notifiedAt).not.toBeNull();
    expect(await events()).toEqual([
      {
        eventId: `stock-count:${second.id}:discrepancy`,
        countId: second.id,
        number: second.number,
        kind: StockCountKind.FULL,
        linesOverLimit: 1,
        diffQuantity: 12,
        diffPercent: 0.86,
      },
    ]);
    await service.record(
      second.id,
      [{ variantId: '911', counted: 980 }],
      KEEPER,
    );
    expect(await events()).toHaveLength(1);
  });

  it('farqni tasdiqlash: hamma qator sanalmaguncha yopilmaydi; ADJUST sabab bilan, qoldiq farqqa o‘zgaradi, keyingi harakat saqlanadi', async () => {
    await stockUp('921', 50, 'A-01');
    await stockUp('922', 20, 'A-02');
    await stockUp('923', 8, 'A-03');
    const count = await service.create({ kind: StockCountKind.FULL }, ADMIN);
    await service.record(
      count.id,
      [
        { variantId: '921', counted: 47 },
        { variantId: '922', counted: 21 },
      ],
      KEEPER,
    );
    await expect(
      service.close(count.id, 'Oylik sanash', ADMIN),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        message: '1 ta SKU hali sanalmagan',
      }),
    });
    await service.record(count.id, [{ variantId: '923', counted: 8 }], KEEPER);

    // Kiritishdan keyin, yopishdan oldin yana topshirish — farq kiritilgandagicha qoladi
    const order = await reserve('921', 2);
    await inventory.commit({ orderRef: order, idempotencyKey: `c-${order}` });

    const closed = await service.close(count.id, 'Oylik sanash', ADMIN);
    expect(closed).toMatchObject({
      status: StockCountStatus.CLOSED,
      closedBy: ADMIN,
      closeReason: 'Oylik sanash',
    });
    expect(closed.lines.map((line) => [line.variantId, line.adjusted])).toEqual(
      [
        ['921', -3],
        ['922', 1],
        ['923', null],
      ],
    );
    expect(await onHand('921')).toBe(45);
    expect(await onHand('922')).toBe(21);
    expect(await onHand('923')).toBe(8);
    const adjusts = (await ds.query(
      `SELECT variant_id::text AS "variantId", quantity, reason, actor_id::text AS "actorId"
         FROM inventory.stock_movement WHERE type = 'ADJUST' ORDER BY id`,
    )) as Array<Record<string, unknown>>;
    expect(adjusts).toEqual([
      {
        variantId: '921',
        quantity: -3,
        reason: 'Inventarizatsiya INV-000001: Oylik sanash',
        actorId: ADMIN,
      },
      {
        variantId: '922',
        quantity: 1,
        reason: 'Inventarizatsiya INV-000001: Oylik sanash',
        actorId: ADMIN,
      },
    ]);
    // Yopilgan vazifa — o‘zgarmaydi
    await expect(
      service.record(count.id, [{ variantId: '921', counted: 1 }], KEEPER),
    ).rejects.toMatchObject({ status: 409 });
    await expect(service.close(count.id, 'Yana', ADMIN)).rejects.toMatchObject({
      status: 409,
    });
  });

  it('band qilingandan kam sanalgan — yopish rad, qoldiq va holat o‘zgarmaydi; noma’lum SKU va takror qator — 400, yopish — 409', async () => {
    await stockUp('931', 10, 'A-01');
    await reserve('931', 6);
    const count = await service.create({ kind: StockCountKind.FULL }, ADMIN);
    await expect(
      service.record(count.id, [{ variantId: '999', counted: 1 }], KEEPER),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.record(
        count.id,
        [
          { variantId: '931', counted: 1 },
          { variantId: '931', counted: 2 },
        ],
        KEEPER,
      ),
    ).rejects.toMatchObject({ status: 400 });
    await service.record(count.id, [{ variantId: '931', counted: 4 }], KEEPER);
    await expect(
      service.close(count.id, 'Kamomad', ADMIN),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({
        message: expect.stringContaining('Variant 931'),
      }),
    });
    expect(await onHand('931')).toBe(10);
    expect((await service.get(count.id)).status).toBe(StockCountStatus.OPEN);
  });

  it('tanlab sanash: eng uzoq sanalmagan SKU lar; kunlik avtomatik vazifa — kuniga bitta, ochiq vazifa bo‘lsa ochilmaydi', async () => {
    for (const [variantId, cell] of [
      ['941', 'A-01'],
      ['942', 'A-02'],
      ['943', 'A-03'],
      ['944', 'A-04'],
    ])
      await stockUp(variantId, 10, cell);
    const first = await service.create(
      { kind: StockCountKind.SAMPLE, size: 2 },
      ADMIN,
    );
    expect(first.lines.map((line) => line.variantId)).toEqual(['941', '942']);
    await service.record(
      first.id,
      [
        { variantId: '941', counted: 10 },
        { variantId: '942', counted: 10 },
      ],
      KEEPER,
    );
    await service.close(first.id, 'Kunlik tanlov', ADMIN);
    const second = await service.create(
      { kind: StockCountKind.SAMPLE, size: 3 },
      ADMIN,
    );
    // Qatorlar yacheyka tartibida: hech sanalmagan 943, 944 va eng oldin sanalgan 941
    expect(second.lines.map((line) => line.variantId)).toEqual([
      '941',
      '943',
      '944',
    ]);
    await service.cancel(second.id, 'Test', ADMIN);

    const auto = await service.openDaily();
    expect(auto).toMatchObject({
      createdBy: null,
      status: StockCountStatus.OPEN,
    });
    const expectedKind = new Date()
      .toLocaleDateString('sv-SE', { timeZone: 'Asia/Tashkent' })
      .endsWith('-01')
      ? StockCountKind.FULL
      : StockCountKind.SAMPLE;
    expect(auto!.kind).toBe(expectedKind);
    expect(await service.openDaily()).toBeNull();
    await service.cancel(auto!.id, 'Test', ADMIN);
    // Bugun avtomatik vazifa ochilgan — yopilgan bo‘lsa ham ikkinchisi yo‘q
    expect(await service.openDaily()).toBeNull();

    const page = await service.list({ limit: 2 });
    expect(page).toMatchObject({ total: 3, page: 1, limit: 2, totalPages: 2 });
    expect(page.items.map((item) => item.number)).toEqual([
      'INV-000003',
      'INV-000002',
    ]);
  });
});
