import { BadRequestException } from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AttentionVariant,
  WHOLESALER_MOVEMENTS_LIMIT,
  WholesalerMovementType,
  WholesalerStockMovementDto,
} from '@app/common';
import { INVENTORY_DB } from './database';
import { InboundService } from './inbound.service';
import { InventoryService } from './inventory.service';
import { ReturnInspectionService } from './return-inspection.service';
import { WholesalerStockService } from './wholesaler-stock.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inbound, attention va qoldiq integration spec’lari bilan bir qulf — bitta `inventory` sxemasi. */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const W = '15';
const OTHER = '16';
/** `truncated` testi optovigi (1000 dan ko‘p harakat). */
const W5 = '21';

/** Mahsulot → optovik: 99 — boshqa optovik, 8x — W5, qolgani — W. */
const ownerOf = (productId: string) =>
  productId === '99' ? OTHER : productId.startsWith('8') ? W5 : W;

const today = () =>
  new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tashkent' });
const yesterday = () => {
  const date = new Date(`${today()}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
};

/**
 * BE-25 (FE-23 §9) haqiqiy PostgreSQL da: optovik harakatlar jurnali — har bir ombor harakati yozuvchisi (qabul, band,
 * bo‘shatish, chiqim, qaytish ikki yo‘l bilan, saralashdagi brak, tuzatish, qo‘lda kirim), qabuldagi brak (harakatsiz),
 * HQ dan boshqa ombor, aralash buyurtma, filtrlar, Toshkent kuni chegarasi, chegara va `truncated`.
 */
describeWithPostgres(
  'BE-25: optovik harakatlar jurnali — inventory (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let ds: DataSource;
    let inventory: InventoryService;
    let inbound: InboundService;
    let returns: ReturnInspectionService;
    let stock: WholesalerStockService;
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
    const v = (productId: string): AttentionVariant => ({
      wholesalerId: ownerOf(productId),
      productId,
      productName: `Mahsulot ${productId}`,
      variantId: String(Number(productId) + 800),
      sku: `SKU-${productId}`,
      onSale: true,
    });

    /** E’lon qilib qabul qiladi: `lines` — mahsulot → [e’lon, kelgan, brak]. */
    const receive = async (
      lines: Record<string, [number, number, number]>,
      wholesalerId = W,
    ) => {
      const declared = await inbound.declare({
        wholesalerId,
        expectedAt: today(),
        items: Object.entries(lines).map(([productId, [quantity]]) => ({
          productId,
          quantity,
        })),
        actorId: '61',
      });
      await inbound.receive({
        id: declared.id,
        items: declared.items.map((item) => {
          const [, got, bad] = lines[item.productId];
          return {
            itemId: item.id,
            receivedQty: got,
            defectiveQty: bad,
            cell: 'A-01',
          };
        }),
        actorId: '61',
      });
      return declared;
    };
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
    const lastMovementId = async () =>
      String(
        (
          (await ds.query(
            `SELECT MAX(id)::text AS id FROM inventory.stock_movement`,
          )) as Array<{ id: string }>
        )[0].id,
      );
    const journal = (input: Record<string, unknown> = {}) =>
      stock.movements({
        wholesalerId: W,
        variants: [v('42'), v('43')],
        from: today(),
        to: today(),
        ...input,
      });
    const detailsOf = async (input: Record<string, unknown>) => {
      const error = (await journal(input).catch((e: unknown) => e)) as {
        getResponse(): { details: Array<{ field: string }> };
      };
      expect(error).toBeInstanceOf(BadRequestException);
      return error.getResponse().details.map((d) => d.field);
    };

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
      returns = new ReturnInspectionService(ds, catalog as never);
      stock = new WholesalerStockService(ds);
    }, 300_000);

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS inventory CASCADE');
        await ds.destroy();
      }
      await lock?.end();
    });

    /** Asosiy ssenariy harakat ID lari (yaratilish tartibida). */
    const ids: Record<string, string> = {};
    let shipmentA = '';
    let shipmentB = '';
    let itemA42 = '';
    let itemA43 = '';

    it('har bir yozuvchi: tur, manba, hujjat, partiya, ishorali miqdor, keyingi qoldiq; yangisi tepada; qabuldagi brak harakatsiz qator', async () => {
      // 43: avval 4 dona keldi, bittasi band (qabuldagi brak qoldig‘i — shu oxirgi harakatdan)
      const b = await receive({ '43': [4, 4, 0] });
      shipmentB = b.id;
      ids.inbound43 = await lastMovementId();
      await reserve('9010', [{ variantId: '843', quantity: 1 }]);
      ids.reserve9010 = await lastMovementId();
      // 42: 10 keldi, 2 brak (kirim 8); 43: 3 keldi — hammasi brak (kirim harakati yo‘q)
      const a = await receive({ '42': [10, 10, 2], '43': [3, 3, 3] });
      shipmentA = a.id;
      itemA42 = a.items.find((item) => item.productId === '42')!.id;
      itemA43 = a.items.find((item) => item.productId === '43')!.id;
      ids.inbound42 = await lastMovementId();
      await ship('9001', [{ variantId: '842', quantity: 2 }]);
      ids.commit9001 = await lastMovementId();
      ids.reserve9001 = String(Number(ids.commit9001) - 1);
      await reserve('9002', [{ variantId: '842', quantity: 1 }]);
      ids.reserve9002 = await lastMovementId();
      await inventory.release({ orderRef: '9002', idempotencyKey: 'x-9002' });
      ids.release9002 = await lastMovementId();
      // qaytgan posilka saralandi: 2 yaroqli, 1 brak (RETURN_INSPECTION)
      await ship('9003', [{ variantId: '842', quantity: 3 }]);
      ids.commit9003 = await lastMovementId();
      ids.reserve9003 = String(Number(ids.commit9003) - 1);
      await returns.grade({
        orderRef: '9003',
        items: [{ variantId: '842', sellable: 2, defective: 1 }],
        actorId: '61',
      });
      ids.defect9003 = await lastMovementId();
      ids.return9003 = String(Number(ids.defect9003) - 1);
      // mijoz qaytargan (band bo‘yicha qaytish — RESERVATION)
      await ship('9004', [{ variantId: '842', quantity: 1 }]);
      ids.commit9004 = await lastMovementId();
      ids.reserve9004 = String(Number(ids.commit9004) - 1);
      await inventory.returnOrderItems({
        orderRef: '9004',
        items: [{ variantId: '842', quantity: 1 }],
        idempotencyKey: 'ret-9004',
        reason: 'Mijoz qaytardi',
      });
      ids.return9004 = await lastMovementId();
      const warehouseId = await inventory.hqWarehouseId();
      await inventory.adjust({
        variantId: '842',
        warehouseId,
        quantityDelta: 5,
        reason: 'Inventarizatsiya — ichki izoh',
        actorId: '3',
        idempotencyKey: 'adj-plus',
      });
      ids.adjustPlus = await lastMovementId();
      await inventory.adjust({
        variantId: '842',
        warehouseId,
        quantityDelta: -1,
        reason: 'Singan',
        actorId: '3',
        idempotencyKey: 'adj-minus',
      });
      ids.adjustMinus = await lastMovementId();
      await inventory.inbound({
        variantId: '842',
        warehouseId,
        quantity: 2,
        reason: 'Qo‘lda kirim',
        actorId: '3',
        idempotencyKey: 'manual-in',
      });
      ids.manual = await lastMovementId();
      // boshqa optovik: qabul (brak bilan) va upsell bilan aralash buyurtma
      await receive({ '99': [5, 5, 1] }, OTHER);
      await ship('9005', [
        { variantId: '842', quantity: 1 },
        { variantId: '899', quantity: 1 },
      ]);
      const [mixed] = (await ds.query(
        `SELECT
           (SELECT MAX(id)::text FROM inventory.stock_movement
             WHERE variant_id = 842 AND type = 'RESERVE') AS reserve,
           (SELECT MAX(id)::text FROM inventory.stock_movement
             WHERE variant_id = 842 AND type = 'COMMIT') AS commit`,
      )) as Array<{ reserve: string; commit: string }>;
      ids.reserve9005 = mixed.reserve;
      ids.commit9005 = mixed.commit;
      // HQ dan boshqa ombor (do‘kon ombori) harakati — jurnalga kirmaydi
      await ds.query(
        `WITH w AS (
           INSERT INTO inventory.warehouse (owner_type, owner_id, name) VALUES ('SHOP', 77, 'Do‘kon ombori')
           RETURNING id
         ), s AS (
           INSERT INTO inventory.stock (variant_id, warehouse_id, quantity_on_hand)
           SELECT 842, id, 5 FROM w RETURNING id, warehouse_id
         )
         INSERT INTO inventory.stock_movement (stock_id, variant_id, warehouse_id, type, quantity, on_hand_after, reserved_after)
         SELECT id, 842, warehouse_id, 'INBOUND', 5, 5, 0 FROM s`,
      );

      const { items, truncated } = await journal({
        // boshqa optovik varianti kirib qolsa ham — tashlanadi
        variants: [v('42'), v('43'), v('99')],
      });
      expect(truncated).toBe(false);
      const order = (kind: string, id: string) => ({
        kind,
        id,
        number: `L-${id}`,
      });
      const ps = (id: string) => `PS-${id.padStart(6, '0')}`;
      const adjustment = (id: string) => ({
        kind: 'ADJUSTMENT',
        id,
        number: `#${id}`,
      });
      const rows: Array<
        Pick<
          WholesalerStockMovementDto,
          | 'id'
          | 'type'
          | 'productId'
          | 'quantity'
          | 'onHand'
          | 'reserved'
          | 'lotNumber'
        > & { source: object; act: object | null }
      > = [
        // aralash buyurtma: faqat o‘z varianti (842), 899 yo‘q
        {
          id: ids.commit9005,
          type: WholesalerMovementType.SHIPPED,
          productId: '42',
          quantity: -1,
          onHand: 10,
          reserved: 0,
          lotNumber: null,
          source: order('ORDER', '9005'),
          act: null,
        },
        {
          id: ids.reserve9005,
          type: WholesalerMovementType.RESERVED,
          productId: '42',
          quantity: 1,
          onHand: 11,
          reserved: 1,
          lotNumber: null,
          source: order('ORDER', '9005'),
          act: null,
        },
        {
          id: ids.manual,
          type: WholesalerMovementType.RECEIVED,
          productId: '42',
          quantity: 2,
          onHand: 11,
          reserved: 0,
          lotNumber: null,
          source: adjustment(ids.manual),
          act: null,
        },
        {
          id: ids.adjustMinus,
          type: WholesalerMovementType.WRITTEN_OFF,
          productId: '42',
          quantity: -1,
          onHand: 9,
          reserved: 0,
          lotNumber: null,
          source: adjustment(ids.adjustMinus),
          act: null,
        },
        {
          id: ids.adjustPlus,
          type: WholesalerMovementType.RECEIVED,
          productId: '42',
          quantity: 5,
          onHand: 10,
          reserved: 0,
          lotNumber: null,
          source: adjustment(ids.adjustPlus),
          act: null,
        },
        {
          id: ids.return9004,
          type: WholesalerMovementType.RETURNED,
          productId: '42',
          quantity: 1,
          onHand: 5,
          reserved: 0,
          lotNumber: null,
          source: order('RETURN', '9004'),
          act: null,
        },
        {
          id: ids.commit9004,
          type: WholesalerMovementType.SHIPPED,
          productId: '42',
          quantity: -1,
          onHand: 4,
          reserved: 0,
          lotNumber: null,
          source: order('ORDER', '9004'),
          act: null,
        },
        {
          id: ids.reserve9004,
          type: WholesalerMovementType.RESERVED,
          productId: '42',
          quantity: 1,
          onHand: 5,
          reserved: 1,
          lotNumber: null,
          source: order('ORDER', '9004'),
          act: null,
        },
        {
          id: ids.defect9003,
          type: WholesalerMovementType.DEFECT,
          productId: '42',
          quantity: 1,
          onHand: 5,
          reserved: 0,
          lotNumber: null,
          source: order('RETURN', '9003'),
          act: { kind: 'DEFECT', id: 'BA-009003', number: 'BA-009003' },
        },
        {
          id: ids.return9003,
          type: WholesalerMovementType.RETURNED,
          productId: '42',
          quantity: 2,
          onHand: 5,
          reserved: 0,
          lotNumber: null,
          source: order('RETURN', '9003'),
          act: null,
        },
        {
          id: ids.commit9003,
          type: WholesalerMovementType.SHIPPED,
          productId: '42',
          quantity: -3,
          onHand: 3,
          reserved: 0,
          lotNumber: null,
          source: order('ORDER', '9003'),
          act: null,
        },
        {
          id: ids.reserve9003,
          type: WholesalerMovementType.RESERVED,
          productId: '42',
          quantity: 3,
          onHand: 6,
          reserved: 3,
          lotNumber: null,
          source: order('ORDER', '9003'),
          act: null,
        },
        {
          id: ids.release9002,
          type: WholesalerMovementType.RELEASED,
          productId: '42',
          quantity: -1,
          onHand: 6,
          reserved: 0,
          lotNumber: null,
          source: order('ORDER', '9002'),
          act: null,
        },
        {
          id: ids.reserve9002,
          type: WholesalerMovementType.RESERVED,
          productId: '42',
          quantity: 1,
          onHand: 6,
          reserved: 1,
          lotNumber: null,
          source: order('ORDER', '9002'),
          act: null,
        },
        {
          id: ids.commit9001,
          type: WholesalerMovementType.SHIPPED,
          productId: '42',
          quantity: -2,
          onHand: 6,
          reserved: 0,
          lotNumber: null,
          source: order('ORDER', '9001'),
          act: null,
        },
        {
          id: ids.reserve9001,
          type: WholesalerMovementType.RESERVED,
          productId: '42',
          quantity: 2,
          onHand: 8,
          reserved: 2,
          lotNumber: null,
          source: order('ORDER', '9001'),
          act: null,
        },
        // qabuldagi brak: kirim bilan bir vaqtda, undan tepada; hammasi brak (43) — oldingi oxirgi harakat qoldig‘i
        {
          id: `RCV-${itemA43}`,
          type: WholesalerMovementType.DEFECT,
          productId: '43',
          quantity: 3,
          onHand: 4,
          reserved: 1,
          lotNumber: ps(shipmentA),
          source: { kind: 'SHIPMENT', id: shipmentA, number: ps(shipmentA) },
          act: { kind: 'RECEIVING', id: shipmentA, number: ps(shipmentA) },
        },
        {
          id: `RCV-${itemA42}`,
          type: WholesalerMovementType.DEFECT,
          productId: '42',
          quantity: 2,
          onHand: 8,
          reserved: 0,
          lotNumber: ps(shipmentA),
          source: { kind: 'SHIPMENT', id: shipmentA, number: ps(shipmentA) },
          act: { kind: 'RECEIVING', id: shipmentA, number: ps(shipmentA) },
        },
        {
          id: ids.inbound42,
          type: WholesalerMovementType.RECEIVED,
          productId: '42',
          quantity: 8,
          onHand: 8,
          reserved: 0,
          lotNumber: ps(shipmentA),
          source: { kind: 'SHIPMENT', id: shipmentA, number: ps(shipmentA) },
          act: { kind: 'RECEIVING', id: shipmentA, number: ps(shipmentA) },
        },
        {
          id: ids.reserve9010,
          type: WholesalerMovementType.RESERVED,
          productId: '43',
          quantity: 1,
          onHand: 4,
          reserved: 1,
          lotNumber: null,
          source: order('ORDER', '9010'),
          act: null,
        },
        {
          id: ids.inbound43,
          type: WholesalerMovementType.RECEIVED,
          productId: '43',
          quantity: 4,
          onHand: 4,
          reserved: 0,
          lotNumber: ps(shipmentB),
          source: { kind: 'SHIPMENT', id: shipmentB, number: ps(shipmentB) },
          act: { kind: 'RECEIVING', id: shipmentB, number: ps(shipmentB) },
        },
      ];
      expect(
        items.map((item) => ({
          id: item.id,
          type: item.type,
          productId: item.productId,
          quantity: item.quantity,
          onHand: item.onHand,
          reserved: item.reserved,
          lotNumber: item.lotNumber,
          source: item.source,
          act: item.act,
        })),
      ).toEqual(rows);
      expect(items[0]).toMatchObject({
        productName: 'Mahsulot 42',
        at: expect.any(Date),
      });
      // tuzatish sababi, xodim, boshqa optovik varianti — javobda yo‘q. Vaqt (`at`) tekshirilmaydi: millisekundi ham
      // tasodifan 899 bo‘lishi mumkin (…37.899Z)
      const json = JSON.stringify(items.map((item) => ({ ...item, at: null })));
      expect(json).not.toMatch(
        /Inventarizatsiya|Singan|Qo‘lda|899|Mahsulot 99/,
      );
      for (let i = 1; i < items.length; i++)
        expect(new Date(items[i - 1].at).getTime()).toBeGreaterThanOrEqual(
          new Date(items[i].at).getTime(),
        );
    });

    it('tur filtri: FE turi bo‘yicha (DEFECT — qabuldagi brak bilan, RECEIVED — musbat tuzatish va qo‘lda kirim bilan); mahsulot filtri; boshqa optovik mahsuloti — []', async () => {
      const { items: all } = await journal();
      for (const type of Object.values(WholesalerMovementType)) {
        const { items } = await journal({ type });
        expect(items.map((item) => item.id)).toEqual(
          all.filter((item) => item.type === type).map((item) => item.id),
        );
      }
      expect(
        (await journal({ type: WholesalerMovementType.DEFECT })).items.map(
          (item) => item.id,
        ),
      ).toEqual([ids.defect9003, `RCV-${itemA43}`, `RCV-${itemA42}`]);
      expect(
        (await journal({ type: WholesalerMovementType.WRITTEN_OFF })).items,
      ).toHaveLength(1);
      expect(
        (await journal({ productId: '43' })).items.map((item) => item.id),
      ).toEqual([`RCV-${itemA43}`, ids.reserve9010, ids.inbound43]);
      expect(
        (
          await journal({
            productId: '43',
            type: WholesalerMovementType.RESERVED,
          })
        ).items,
      ).toHaveLength(1);
      // boshqa optovik mahsuloti: o‘z variantlarida yo‘q — bo‘sh
      await expect(journal({ productId: '99' })).resolves.toEqual({
        items: [],
        truncated: false,
      });
      // boshqa optovik variantlari berilsa ham (wholesalerId mos emas) — bo‘sh
      await expect(
        journal({ variants: [v('99')], productId: null }),
      ).resolves.toEqual({ items: [], truncated: false });
      await expect(journal({ variants: [] })).resolves.toEqual({
        items: [],
        truncated: false,
      });
    });

    it('noto‘g‘ri kirish — 400 details: sana, from > to, 92 kundan ko‘p, tur, mahsulot, optovik', async () => {
      expect(await detailsOf({ from: '2026-02-30' })).toEqual(['from']);
      expect(await detailsOf({ to: '14.01.2027' })).toEqual(['to']);
      expect(await detailsOf({ from: undefined })).toEqual(['from']);
      expect(await detailsOf({ from: '2026-12-08', to: '2026-12-07' })).toEqual(
        ['from'],
      );
      expect(await detailsOf({ from: '2026-01-01', to: '2026-04-03' })).toEqual(
        ['to'],
      );
      await expect(
        journal({ from: '2026-01-01', to: '2026-04-02' }),
      ).resolves.toMatchObject({ truncated: false });
      expect(await detailsOf({ type: 'COMMIT' })).toEqual(['type']);
      expect(await detailsOf({ productId: '0' })).toEqual(['productId']);
      expect(await detailsOf({ wholesalerId: 'x' })).toEqual(['wholesalerId']);
    });

    it('1000 dan ko‘p harakat — eng yangi 1000 tasi, truncated; filtr bilan kam bo‘lsa — truncated yo‘q', async () => {
      const warehouseId = await inventory.hqWarehouseId();
      await inventory.inbound({
        variantId: '881',
        warehouseId,
        quantity: 1,
        reason: 'Kirim',
        actorId: '3',
        idempotencyKey: 'w5-in',
      });
      await ds.query(
        `INSERT INTO inventory.stock_movement
           (stock_id, variant_id, warehouse_id, type, quantity, on_hand_after, reserved_after, created_at)
         SELECT s.id, 881, s.warehouse_id, 'RESERVE', 1, 1, 1, now() - make_interval(secs => g)
           FROM inventory.stock s, generate_series(1, $1::int) g
          WHERE s.variant_id = 881`,
        [WHOLESALER_MOVEMENTS_LIMIT + 1],
      );
      // 1001 harakat oxirgi ~17 daqiqada — kecha bilan (yarim tunda ham hammasi davrda)
      const { items, truncated } = await stock.movements({
        wholesalerId: W5,
        variants: [v('81')],
        from: yesterday(),
        to: today(),
      });
      expect(truncated).toBe(true);
      expect(items).toHaveLength(WHOLESALER_MOVEMENTS_LIMIT);
      // eng yangisi — qo‘lda kirim (qolganlari undan oldin)
      expect(items[0]).toMatchObject({
        type: WholesalerMovementType.RECEIVED,
        quantity: 1,
      });
      const received = await stock.movements({
        wholesalerId: W5,
        variants: [v('81')],
        from: yesterday(),
        to: today(),
        type: WholesalerMovementType.RECEIVED,
      });
      expect(received.truncated).toBe(false);
      expect(received.items).toHaveLength(1);
    });

    it('davr — Toshkent kunlari, ikkalasi ham kiradi: 23:59:59 oldingi kun, 00:00 shu kun; qabuldagi brak qabul vaqti bo‘yicha', async () => {
      const at = (id: string, time: string) =>
        ds.query(
          `UPDATE inventory.stock_movement SET created_at = $2::timestamptz WHERE id = $1`,
          [id, time],
        );
      await at(ids.inbound43, '2026-12-01T23:59:59.999+05:00');
      await at(ids.reserve9010, '2026-12-02T00:00:00+05:00');
      await at(ids.inbound42, '2026-12-02T23:59:59.999+05:00');
      await ds.query(
        `UPDATE inventory.inbound_shipment SET received_at = '2026-12-02T23:59:59.999+05:00' WHERE id = $1`,
        [shipmentA],
      );
      await at(ids.reserve9001, '2026-12-03T00:00:00+05:00');
      const day = async (from: string, to = from) =>
        (await journal({ from, to })).items.map((item) => item.id);
      expect(await day('2026-12-01')).toEqual([ids.inbound43]);
      expect(await day('2026-12-02')).toEqual([
        `RCV-${itemA43}`,
        `RCV-${itemA42}`,
        ids.inbound42,
        ids.reserve9010,
      ]);
      expect(await day('2026-12-03')).toEqual([ids.reserve9001]);
      expect(await day('2026-12-01', '2026-12-03')).toEqual([
        ids.reserve9001,
        `RCV-${itemA43}`,
        `RCV-${itemA42}`,
        ids.inbound42,
        ids.reserve9010,
        ids.inbound43,
      ]);
    });
  },
);
