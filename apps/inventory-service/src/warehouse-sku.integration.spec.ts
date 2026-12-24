import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CATALOG_VARIANT_BY_CODE,
  CatalogVariantByCode,
  WarehouseCodeLookup,
} from '@app/common';
import { barcodeWidths, decodeCode128 } from '../test/code128-reader';
import { INVENTORY_DB } from './database';
import { InboundService } from './inbound.service';
import { InventoryService } from './inventory.service';
import { WarehouseSkuService } from './warehouse-sku.service';
import { WholesalerStockService } from './wholesaler-stock.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inventory sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const ACTOR = '61';

const inDays = (days: number) => {
  const today = new Date().toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/** Katalog: mahsulot N → variant N+800; 12 — shtrix-kodli, 13 va 14 — bir xil shtrix-kod. */
const variant = (productId: string): CatalogVariantByCode => ({
  variantId: String(Number(productId) + 800),
  productId,
  productName: `Mahsulot ${productId}`,
  variantName: null,
  sku: `SKU-${productId}`,
  barcode:
    productId === '12'
      ? '4780012345678'
      : productId === '13' || productId === '14'
        ? 'DUP-1'
        : null,
  wholesalerId: '15',
});
const PRODUCTS = ['11', '12', '13', '14'].map(variant);

/** Yig‘ish skaneri qoidasi (checkout `fulfillment.service.ts`, BE-19): shtrix-kod bo‘lsa — u, bo‘lmasa SKU. */
const pickScannerCode = (v: CatalogVariantByCode) =>
  v.barcode?.trim() || v.sku.trim();

/**
 * BE-59 (TZ 6.6 OMB-2) haqiqiy PostgreSQL da: kod skani (SKU, shtrix-kod, yacheyka), yacheykadan yacheykaga
 * ko‘chirish (qoldiq o‘zgarmaydi, jurnalda), partiya yacheykasi saqlanishi, yacheyka ma’lumotnomasi (takror — 409),
 * qabulda yacheyka ma’lumotnomaga bog‘lanishi va SKU yorlig‘i (Code128 yig‘ish skanerida taniladi).
 */
describeWithPostgres('BE-59 ombor SKU va yacheykalar (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let inventory: InventoryService;
  let inbound: InboundService;
  let service: WarehouseSkuService;
  const catalog = {
    send: jest.fn((pattern: { cmd: string }, data: Record<string, unknown>) => {
      if (pattern.cmd === 'catalog.inventory.products')
        return of(
          (data.productIds as string[]).map((productId) => ({
            ...variant(productId),
            isBad: false,
          })),
        );
      if (pattern.cmd === CATALOG_VARIANT_BY_CODE)
        return of(
          PRODUCTS.filter(
            (v) => v.sku === data.code || v.barcode === data.code,
          ),
        );
      if (pattern.cmd === 'inventory.variant-details')
        return of(
          PRODUCTS.filter((v) =>
            (data.variantIds as string[]).includes(v.variantId),
          ),
        );
      throw new Error(`kutilmagan katalog so‘rovi: ${pattern.cmd}`);
    }),
  };

  const receive = async (
    productId: string,
    quantity: number,
    cell: string,
    expiryInDays?: number,
  ) => {
    const shipment = await inbound.declare({
      wholesalerId: '15',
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
          defectiveQty: 0,
          cell,
          ...(expiryInDays !== undefined
            ? { batch: `B-${productId}`, expiryDate: inDays(expiryInDays) }
            : {}),
        },
      ],
      actorId: ACTOR,
    });
  };

  const sku = async (code: string) => {
    const found = await service.lookup({ code });
    if (found.type !== 'SKU') throw new Error(`SKU kutilgandi: ${code}`);
    return found.sku;
  };
  const cellItems = async (code: string) => {
    const found = await service.lookup({ code, type: 'cell' });
    if (found.type !== 'CELL') throw new Error(`yacheyka kutilgandi: ${code}`);
    return found;
  };
  const cellQty = (view: Awaited<ReturnType<typeof sku>>) =>
    Object.fromEntries(view.cells.map((c) => [c.code, c.quantity]));
  const total = async (variantId: string) =>
    (
      (await ds.query(
        `SELECT quantity_on_hand AS "onHand" FROM inventory.stock WHERE variant_id = $1`,
        [variantId],
      )) as Array<{ onHand: number }>
    )[0].onHand;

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
    service = new WarehouseSkuService(ds, catalog as never);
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
      `TRUNCATE inventory.stock_cell, inventory.warehouse_cell, inventory.warehouse_setting, inventory.stock_lot,
                inventory.outbox_event, inventory.inbound_shipment_item, inventory.inbound_shipment,
                inventory.stock_movement, inventory.reservation_item, inventory.reservation,
                inventory.stock, inventory.inventory_operation RESTART IDENTITY CASCADE`,
    );
  });

  it('migratsiya: mavjud yacheykalar (stock.cell, postavka qatori) ma’lumotnomaga, partiyaga o‘z yacheykasi', async () => {
    await receive('11', 5, 'k-01', 200);
    await ds.undoLastMigration(); // saqlash kunlari (BE-118)
    await ds.undoLastMigration(); // brak rasmlari (BE-25, FE-18) — undan keyingi migratsiya
    await ds.undoLastMigration();
    // eski holat: BE-17 qabulida kichik harfda yozilgan yacheyka; ma’lumotnoma yo‘q
    expect(
      await ds.query(`SELECT to_regclass('inventory.warehouse_cell') AS t`),
    ).toEqual([{ t: null }]);
    await ds.runMigrations();
    expect(
      await ds.query(`SELECT code, zone FROM inventory.warehouse_cell`),
    ).toEqual([{ code: 'K-01', zone: 'K' }]);
    const view = await sku('SKU-11');
    expect(view.cells).toEqual([
      { code: 'K-01', zone: 'K', quantity: 5, primary: true },
    ]);
    expect(view.lots.map((lot) => lot.cell)).toEqual(['K-01']);
  });

  it('TC1: SKU skani — qoldiq, band, partiyalar (muddat, yacheyka), oxirgi harakatlar; shtrix-kod bilan ham', async () => {
    await receive('11', 40, 'a-01', 200);
    await inventory.reserveAvailable({
      orderRef: '9001',
      items: [{ variantId: '811', quantity: 3 }],
      idempotencyKey: 'r-9001',
    });
    const view = await sku('SKU-11');
    expect(view).toMatchObject({
      variantId: '811',
      sku: 'SKU-11',
      scanCode: 'SKU-11',
      onHand: 40,
      reserved: 3,
      blocked: 0,
      available: 37,
      cell: 'A-01',
      cells: [{ code: 'A-01', zone: 'A', quantity: 40, primary: true }],
    });
    expect(view.lots).toEqual([
      expect.objectContaining({
        batch: 'B-11',
        expiryDate: inDays(200),
        quantity: 40,
        cell: 'A-01',
        blocked: false,
      }),
    ]);
    expect(view.movements.map((m) => m.type)).toEqual(['RESERVE', 'INBOUND']);

    await receive('12', 6, 'A-02');
    const byBarcode = await sku('4780012345678');
    expect(byBarcode).toMatchObject({
      variantId: '812',
      scanCode: '4780012345678',
      onHand: 6,
      cell: 'A-02',
    });
    // katalogda bor, omborda yo‘q — nol qoldiq bilan
    expect(await sku('SKU-13')).toMatchObject({
      onHand: 0,
      cells: [],
      cell: null,
    });
  });

  it('TC2: yacheyka skani — undagi tovarlar va partiyalar (katta-kichik harf farqsiz)', async () => {
    await receive('11', 10, 'A-01', 200);
    await receive('12', 4, 'A-01');
    const found = await cellItems('a-01');
    expect(found.cell).toMatchObject({
      code: 'A-01',
      zone: 'A',
      isActive: true,
      quantity: 14,
      skuCount: 2,
    });
    expect(found.items).toEqual([
      expect.objectContaining({
        variantId: '811',
        sku: 'SKU-11',
        quantity: 10,
        primary: true,
        lots: [expect.objectContaining({ quantity: 10, cell: 'A-01' })],
      }),
      expect.objectContaining({
        variantId: '812',
        sku: 'SKU-12',
        quantity: 4,
        lots: [],
      }),
    ]);
    // `type` berilmasa ham — avval yacheyka
    expect((await service.lookup({ code: 'A-01' })).type).toBe('CELL');
  });

  it('TC3, mezon 2 va 4: 10 dona A-01 → B-02 — jami qoldiq o‘zgarmaydi, jurnalda; partiya yacheykasi yo‘qolmaydi', async () => {
    await receive('11', 40, 'A-01', 200);
    await service.createCell({ code: 'B-02', actorId: ACTOR });
    const moved = await service.move({
      variantId: '811',
      fromCell: 'A-01',
      toCell: 'b-02',
      quantity: 10,
      actorId: ACTOR,
    });
    expect(moved.onHand).toBe(40);
    expect(await total('811')).toBe(40);
    expect(cellQty(moved)).toEqual({ 'A-01': 30, 'B-02': 10 });
    expect(moved.lots).toEqual([
      expect.objectContaining({ quantity: 40, cell: 'A-01' }),
    ]);
    expect(moved.movements[0]).toMatchObject({
      type: 'TRANSFER',
      quantity: 10,
      onHandAfter: 40,
      reason: 'Yacheyka A-01 → B-02',
      referenceType: 'CELL_MOVE',
      actorId: ACTOR,
    });
    const b02 = await cellItems('B-02');
    expect(b02.items).toEqual([
      expect.objectContaining({
        variantId: '811',
        quantity: 10,
        primary: false,
      }),
    ]);

    // partiya bilan: 5 dona — partiya bo‘linadi (muddat va partiya raqami saqlanadi), jami o‘zgarmaydi
    const lotId = moved.lots[0].id;
    const withLot = await service.move({
      variantId: '811',
      fromCell: 'A-01',
      toCell: 'B-02',
      quantity: 5,
      lotId,
      actorId: ACTOR,
    });
    expect(cellQty(withLot)).toEqual({ 'A-01': 25, 'B-02': 15 });
    expect(
      withLot.lots.map((lot) => [
        lot.cell,
        lot.quantity,
        lot.batch,
        lot.expiryDate,
      ]),
    ).toEqual([
      ['A-01', 35, 'B-11', inDays(200)],
      ['B-02', 5, 'B-11', inDays(200)],
    ]);
    // orqaga: B-02 → A-01 (asosiy yacheykaga) — B-02 da 0, qator o‘chadi
    const back = await service.move({
      variantId: '811',
      fromCell: 'B-02',
      toCell: 'A-01',
      quantity: 15,
      actorId: ACTOR,
    });
    expect(cellQty(back)).toEqual({ 'A-01': 40 });
    expect(
      await ds.query(`SELECT count(*)::int AS n FROM inventory.stock_cell`),
    ).toEqual([{ n: 0 }]);
    expect(await total('811')).toBe(40);
  });

  it('optovik kabineti jurnali: yacheyka ko‘chirishi chiqmaydi (qoldiq o‘zgarmagan)', async () => {
    await receive('11', 6, 'A-01');
    await service.createCell({ code: 'B-02', actorId: ACTOR });
    await service.move({
      variantId: '811',
      fromCell: 'A-01',
      toCell: 'B-02',
      quantity: 2,
      actorId: ACTOR,
    });
    const journal = await new WholesalerStockService(ds).movements({
      wholesalerId: '15',
      variants: [
        {
          wholesalerId: '15',
          variantId: '811',
          productId: '11',
          productName: 'Mahsulot 11',
          sku: 'SKU-11',
        },
      ],
      from: inDays(0),
      to: inDays(0),
    });
    expect(journal.items.map((item) => item.quantity)).toEqual([6]);
  });

  it('ko‘chirish rad: yacheykada yetarli emas, noma’lum va nofaol yacheyka, bir xil yacheyka, boshqa yacheykadagi partiya', async () => {
    await receive('11', 8, 'A-01', 200);
    const b02 = await service.createCell({ code: 'B-02', actorId: ACTOR });
    const base = { variantId: '811', actorId: ACTOR };
    await expect(
      service.move({ ...base, fromCell: 'A-01', toCell: 'B-02', quantity: 9 }),
    ).rejects.toThrow(/A-01 da bu tovardan 8 dona bor/);
    await expect(
      service.move({ ...base, fromCell: 'B-02', toCell: 'A-01', quantity: 1 }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.move({ ...base, fromCell: 'A-01', toCell: 'Z-99', quantity: 1 }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.move({ ...base, fromCell: 'A-01', toCell: 'a-01', quantity: 1 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.move({
        ...base,
        variantId: '813',
        fromCell: 'A-01',
        toCell: 'B-02',
        quantity: 1,
      }),
    ).rejects.toThrow(/omborda yo‘q/);
    await service.updateCell({ id: b02.id, isActive: false });
    await expect(
      service.move({ ...base, fromCell: 'A-01', toCell: 'B-02', quantity: 1 }),
    ).rejects.toThrow(/faol emas/);
    await service.updateCell({ id: b02.id, isActive: true });
    await service.move({
      ...base,
      fromCell: 'A-01',
      toCell: 'B-02',
      quantity: 2,
    });
    const [lot] = (await sku('SKU-11')).lots;
    await expect(
      service.move({
        ...base,
        fromCell: 'B-02',
        toCell: 'A-01',
        quantity: 1,
        lotId: lot.id,
      }),
    ).rejects.toThrow(/B-02 da emas/);
    // rad etilganlar jurnalga yozilmaydi, qoldiq joyida
    expect(
      (await sku('SKU-11')).movements.filter((m) => m.type === 'TRANSFER'),
    ).toHaveLength(1);
    expect(await total('811')).toBe(8);
  });

  it('mezon 4 (qabul): yangi postavka boshqa yacheykaga — eski dona va partiya o‘z yacheykasida qoladi; yig‘ish ro‘yxati', async () => {
    await receive('11', 20, 'A-01', 200);
    await receive('11', 5, 'C-03', 300);
    const view = await sku('SKU-11');
    expect(view.onHand).toBe(25);
    expect(view.cells).toEqual([
      { code: 'C-03', zone: 'C', quantity: 5, primary: true },
      { code: 'A-01', zone: 'A', quantity: 20, primary: false },
    ]);
    expect(view.lots.map((lot) => [lot.cell, lot.quantity])).toEqual([
      ['A-01', 20],
      ['C-03', 5],
    ]);
    // yig‘ish ro‘yxati (checkout → inventory): asosiy yacheykada dona bor — u
    expect(await inbound.variantCells(['811'])).toEqual([
      { variantId: '811', cell: 'C-03', zone: 'C' },
    ]);
    // asosiy yacheykadagi hamma dona ko‘chdi — yig‘uvchi eng ko‘p dona turgan yacheykaga
    await service.move({
      variantId: '811',
      fromCell: 'C-03',
      toCell: 'A-01',
      quantity: 5,
      actorId: ACTOR,
    });
    expect(await inbound.variantCells(['811'])).toEqual([
      { variantId: '811', cell: 'A-01', zone: 'A' },
    ]);
  });

  it('chiqimdan keyin: boshqa yacheykalar jami qoldiqdan oshmaydi (joylashuv = omborda)', async () => {
    await receive('11', 10, 'A-01');
    await service.createCell({ code: 'B-02', actorId: ACTOR });
    await service.move({
      variantId: '811',
      fromCell: 'A-01',
      toCell: 'B-02',
      quantity: 8,
      actorId: ACTOR,
    });
    await inventory.reserveAvailable({
      orderRef: '9101',
      items: [{ variantId: '811', quantity: 7 }],
      idempotencyKey: 'r-9101',
    });
    await inventory.commit({ orderRef: '9101', idempotencyKey: 'c-9101' });
    const view = await sku('SKU-11');
    expect(view.onHand).toBe(3);
    expect(cellQty(view)).toEqual({ 'A-01': 0, 'B-02': 3 });
    expect((await cellItems('B-02')).cell.quantity).toBe(3);
  });

  it('TC4 va TC8: SKU yorlig‘i — Code128 yig‘ish skaneri taniydigan kod, SKU va yacheyka; o‘lcham sozlamadan', async () => {
    await receive('11', 3, 'A-01');
    await receive('12', 3, 'B-05');
    for (const [variantId, cell] of [
      ['811', 'A-01'],
      ['812', 'B-05'],
    ]) {
      const document = await service.label({ variantId });
      expect(document.contentType).toBe('application/pdf');
      const pdf = Buffer.from(document.base64, 'base64');
      const info = PRODUCTS.find((v) => v.variantId === variantId)!;
      // skaner o‘qigan kod = yig‘ishdagi tovar kodi (BE-19 qoidasi) → to‘g‘ri tovar
      const scanned = decodeCode128(barcodeWidths(pdf));
      expect(scanned).toBe(pickScannerCode(info));
      const text = pdf.toString('latin1');
      expect(text).toMatch(/\/MediaBox \[0 0 283\.46\d* 170\.07\d*\]/);
      const { inspectPdf } = await import('@app/common/pdf/pdf-inspect');
      const pages = inspectPdf(pdf);
      expect(pages.text).toContain(info.sku);
      expect(pages.text).toContain(cell);
      expect(pages.text).toContain(info.productName);
    }
    expect((await service.label({ variantId: '811' })).fileName).toBe(
      'sku-SKU-11.pdf',
    );
    const copies = await service.label({
      variantId: '811',
      copies: 3,
      cell: 'b-05',
    });
    const { inspectPdf } = await import('@app/common/pdf/pdf-inspect');
    const inspected = inspectPdf(Buffer.from(copies.base64, 'base64'));
    expect(inspected.pages).toHaveLength(3);
    expect(inspected.text).toContain('B-05');

    expect(await service.labelSettings()).toEqual({
      widthMm: 100,
      heightMm: 60,
    });
    await service.setLabelSettings({
      widthMm: 58,
      heightMm: 40,
      actorId: ACTOR,
    });
    const small = await service.label({ variantId: '811' });
    expect(Buffer.from(small.base64, 'base64').toString('latin1')).toMatch(
      /\/MediaBox \[0 0 164\.40\d* 113\.38\d*\]/,
    );
    await expect(
      service.setLabelSettings({ widthMm: 10, heightMm: 40, actorId: ACTOR }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.label({ variantId: '899' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      service.label({ variantId: '811', cell: 'Z-99' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('TC6: noma’lum kod — 404, tushunarli xato; bir nechta tovardagi shtrix-kod — 409', async () => {
    await receive('11', 1, 'A-01');
    const error = await service
      .lookup({ code: 'NOPE-404' })
      .catch((e: NotFoundException) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toEqual({
      message:
        'Kod topilmadi: «NOPE-404» — bunday SKU, shtrix-kod yoki yacheyka yo‘q',
      errorCode: 'CODE_NOT_FOUND',
    });
    // yacheyka deb aniq so‘ralsa — SKU kodi topilmaydi
    await expect(
      service.lookup({ code: 'SKU-11', type: 'cell' }),
    ).rejects.toThrow(/bunday yacheyka yo‘q/);
    await expect(
      service.lookup({ code: 'A-01', type: 'sku' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.lookup({ code: 'DUP-1' })).rejects.toThrow(
      /SKU-13, SKU-14/,
    );
    await expect(service.lookup({ code: '  ' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('TC7: yacheyka ma’lumotnomasi — takror nom 409 (katta-kichik harf farqsiz), tahrir, ro‘yxat', async () => {
    const a = await service.createCell({ code: 'a-01', actorId: ACTOR });
    expect(a).toMatchObject({ code: 'A-01', zone: 'A', quantity: 0 });
    await expect(
      service.createCell({ code: 'A-01', actorId: ACTOR }),
    ).rejects.toBeInstanceOf(ConflictException);
    const error = await service
      .createCell({ code: 'a-01', zone: 'X', actorId: ACTOR })
      .catch((e: ConflictException) => e);
    expect((error as ConflictException).getResponse()).toEqual({
      message: 'Yacheyka A-01 allaqachon bor',
      errorCode: 'CELL_EXISTS',
    });
    const b = await service.createCell({
      code: 'B-02',
      zone: 'sovuq',
      actorId: ACTOR,
    });
    expect(b.zone).toBe('SOVUQ');
    await expect(
      service.updateCell({ id: b.id, code: 'a-01' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.createCell({ code: 'A 01!', actorId: ACTOR }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateCell({ id: '999', zone: 'A' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    // qabulda yozilgan yacheyka — ma’lumotnomaga; nomini o‘zgartirsak — SKU asosiy yacheykasi ham
    await receive('11', 4, 'C-07');
    const c = (await service.cells({ search: 'c-0' })).items[0];
    expect(c).toMatchObject({
      code: 'C-07',
      zone: 'C',
      quantity: 4,
      skuCount: 1,
    });
    await service.updateCell({ id: c.id, code: 'C-08' });
    expect((await sku('SKU-11')).cells).toEqual([
      { code: 'C-08', zone: 'C', quantity: 4, primary: true },
    ]);
    await service.updateCell({ id: c.id, isActive: false });
    await expect(receive('12', 1, 'c-08')).rejects.toThrow(/faol emas/);

    const page = await service.cells({ page: 1, limit: 2 });
    expect(page.total).toBe(3);
    expect(page.items.map((cell) => cell.code)).toEqual(['A-01', 'B-02']);
    expect(
      (await service.cells({ active: false })).items.map((cell) => cell.code),
    ).toEqual(['C-08']);
    expect(
      (await service.cells({ zone: 'sovuq' })).items.map((cell) => cell.code),
    ).toEqual(['B-02']);
  });

  it('lookup natijasi turi: SKU va CELL (diskriminant)', async () => {
    await receive('11', 1, 'A-01');
    const types = await Promise.all(
      ['SKU-11', 'A-01'].map((code) => service.lookup({ code })),
    );
    expect(types.map((t: WarehouseCodeLookup) => t.type)).toEqual([
      'SKU',
      'CELL',
    ]);
  });
});
