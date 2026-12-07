import { NotFoundException } from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AttentionVariant,
  InboundShipmentStatus,
  WholesalerLotStatus,
} from '@app/common';
import { inspectPdf } from '@app/common/pdf/pdf-inspect';
import { INVENTORY_DB } from './database';
import { InboundService } from './inbound.service';
import { InventoryService } from './inventory.service';
import { ReturnInspectionService } from './return-inspection.service';
import { WholesalerAttentionService } from './wholesaler-attention.service';
import { WholesalerStockService } from './wholesaler-stock.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inbound va attention integration spec’lari bilan bir qulf — bitta `inventory` sxemasi. */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
/** Partiyalar testi optovigi; brak va akt testi — alohida (raqamlar aralashmasin). */
const W = '15';
const W2 = '18';
const OTHER = '16';

const inDays = (days: number) => {
  const today = new Date().toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/** Mahsulot → optovik: 99 — boshqa optovik, 6x — W2, qolgani — W. */
const ownerOf = (productId: string) =>
  productId === '99' ? OTHER : productId.startsWith('6') ? W2 : W;

/** BE-25 (FE-23 §8, §9, §6.6) haqiqiy PostgreSQL da: optovik partiyalari, brak, brak akti, postavka egasi. */
describeWithPostgres(
  'BE-25: optovik qoldiq sahifasi — partiyalar, brak, brak akti (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let ds: DataSource;
    let inventory: InventoryService;
    let inbound: InboundService;
    let returns: ReturnInspectionService;
    let attention: WholesalerAttentionService;
    let stock: WholesalerStockService;
    // katalog: mahsulot N → variant N+800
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
          if (pattern.cmd === 'catalog.wholesaler.admin-get')
            return of({
              name: 'Gadget Trade MChJ',
              tin: '305123456',
              contractNumber: 'K-12',
              contractDate: '2026-11-01',
            });
          if (pattern.cmd === 'inventory.variant-details')
            return of(
              (data.variantIds as string[]).map((variantId) => ({
                variantId,
                productName: `Mahsulot ${Number(variantId) - 800}`,
                sku: `SKU-${Number(variantId) - 800}`,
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

    /** E’lon qilib qabul qiladi: `lines` — mahsulot → [e’lon, kelgan, brak, muddat?]. */
    const receive = async (
      lines: Record<string, [number, number, number, string?]>,
      wholesalerId = W,
      comment?: string,
    ) => {
      const declared = await inbound.declare({
        wholesalerId,
        expectedAt: inDays(1),
        items: Object.entries(lines).map(([productId, [quantity]]) => ({
          productId,
          quantity,
        })),
        actorId: '61',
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
            ...(expiry ? { expiryDate: expiry } : {}),
          };
        }),
        comment,
        actorId: '61',
      });
    };
    /** Buyurtma band qilinib Elchi’ga topshiriladi (chiqim). */
    const ship = async (
      orderRef: string,
      items: Array<{ variantId: string; quantity: number }>,
    ) => {
      await inventory.reserveAvailable({
        orderRef,
        items,
        idempotencyKey: `r-${orderRef}`,
      });
      await inventory.commit({ orderRef, idempotencyKey: `c-${orderRef}` });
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
        {
          emit: jest.fn(() => of(undefined)),
        } as never,
      );
      returns = new ReturnInspectionService(ds, catalog as never);
      attention = new WholesalerAttentionService(ds, inventory);
      stock = new WholesalerStockService(ds);
    }, 300_000);

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS inventory CASCADE');
        await ds.destroy();
      }
      await lock?.end();
    });

    it('§8: partiya — qabul qilingan qator (yangisi tepada); qoldiq muddatlida partiyaning o‘zi, muddatsizda eng yangisida; WITHDRAWN, EMPTY, ogohlantirish', async () => {
      // 42 eski postavkada 10 keldi, 2 brak (8 yaroqli); 49 — 3 dona
      const older = await receive({ '42': [10, 10, 2], '49': [3, 3, 0] });
      // muddatli: 45 — 50 kun (sotuvdan chiqqan), 47 — 70 kun (10 kundan keyin chiqadi), 48 — 200 kun;
      // 46 — hammasi brak (partiya ochilmagan, muddat e’londagi)
      const tracked = await receive({
        '45': [6, 6, 0, inDays(50)],
        '46': [2, 2, 2, inDays(300)],
        '47': [4, 4, 0, inDays(70)],
        '48': [5, 5, 0, inDays(200)],
      });
      const newer = await receive({ '42': [5, 5, 0] });
      // qabul qilinmagan postavka va boshqa optovik — ro‘yxatga kirmaydi
      const pending = await inbound.declare({
        wholesalerId: W,
        expectedAt: inDays(2),
        items: [{ productId: '42', quantity: 7 }],
        actorId: '61',
      });
      await receive({ '99': [4, 4, 0] }, OTHER);
      // chiqim: 42 dan 6 (eski partiyadan), 49 — hammasi, 48 — 2 (FEFO partiyadan)
      await ship('8101', [
        { variantId: '842', quantity: 6 },
        { variantId: '849', quantity: 3 },
        { variantId: '848', quantity: 2 },
      ]);

      const { items } = await stock.lots({ wholesalerId: W });
      expect(items.map((lot) => lot.number)).toEqual([
        newer.number,
        ...Array(4).fill(tracked.number),
        older.number,
        older.number,
      ]);
      expect(items.every((lot) => lot.number.startsWith('PS-'))).toBe(true);
      expect(items.some((lot) => lot.shipmentId === pending.id)).toBe(false);
      expect(items.some((lot) => lot.productId === '99')).toBe(false);

      const lot = (shipmentId: string, productId: string) =>
        items.find(
          (item) =>
            item.shipmentId === shipmentId && item.productId === productId,
        )!;
      // 42: omborda 7 — eng yangi qatorga 5, eskisiga qolgan 2 (8 dan)
      expect(lot(newer.id, '42')).toMatchObject({
        id: newer.items[0].id,
        onHand: 5,
        status: WholesalerLotStatus.ON_SALE,
        stockLotId: null,
        expiryDate: null,
        daysLeft: null,
        saleUntil: null,
        expiryWarning: false,
      });
      expect(lot(older.id, '42')).toMatchObject({
        productName: 'Mahsulot 42',
        declared: 10,
        received: 10,
        defective: 2,
        onHand: 2,
        status: WholesalerLotStatus.ON_SALE,
        cell: 'A-01',
        batch: null,
      });
      expect(lot(older.id, '49')).toMatchObject({
        onHand: 0,
        status: WholesalerLotStatus.EMPTY,
      });
      // sotuvdan chiqqan — band qilish ham to‘silgan (bir xil shart)
      expect(lot(tracked.id, '45')).toMatchObject({
        onHand: 6,
        status: WholesalerLotStatus.WITHDRAWN,
        expiryDate: inDays(50),
        daysLeft: 50,
        saleUntil: inDays(-10),
        expiryWarning: false,
      });
      expect((await inventory.available(['845']))['845'] ?? 0).toBe(0);
      expect(lot(tracked.id, '47')).toMatchObject({
        onHand: 4,
        status: WholesalerLotStatus.ON_SALE,
        daysLeft: 70,
        saleUntil: inDays(10),
        expiryWarning: true,
      });
      expect(lot(tracked.id, '48')).toMatchObject({
        onHand: 3,
        status: WholesalerLotStatus.ON_SALE,
        saleUntil: inDays(140),
        expiryWarning: false,
      });
      expect(lot(tracked.id, '46')).toMatchObject({
        onHand: 0,
        status: WholesalerLotStatus.EMPTY,
        stockLotId: null,
        expiryDate: inDays(300),
        expiryWarning: false,
      });
      // muddatli partiya ID si — admin «Muddat» ro‘yxatidagi bilan bir xil
      const admin = await inbound.lots({ state: 'ALL' });
      for (const productId of ['45', '47', '48'])
        expect(lot(tracked.id, productId).stockLotId).toBe(
          admin.find((row) => row.variantId === String(Number(productId) + 800))
            ?.id,
        );

      // mahsulot kartasi: faqat shu mahsulot, taqsimot o‘sha
      expect(
        (await stock.lots({ wholesalerId: W, productId: '42' })).items.map(
          (item) => [item.shipmentId, item.onHand],
        ),
      ).toEqual([
        [newer.id, 5],
        [older.id, 2],
      ]);
      // boshqa optovik mahsuloti — bo‘sh; noto‘g‘ri ID — 400 details[productId]
      await expect(
        stock.lots({ wholesalerId: W, productId: '99' }),
      ).resolves.toEqual({ items: [] });
      await expect(
        stock.lots({ wholesalerId: OTHER, productId: '42' }),
      ).resolves.toEqual({ items: [] });
      await expect(
        stock.lots({ wholesalerId: W, productId: '0' }),
      ).rejects.toMatchObject({
        status: 400,
        response: { details: [{ field: 'productId' }] },
      });
    });

    it('§6.6: kabinetda boshqa optovik postavkasi va akti — 404; actAt — qabul vaqti, qabulgacha null', async () => {
      const received = await receive({ '44': [3, 3, 0] });
      expect(received.status).toBe(InboundShipmentStatus.RECEIVED);
      expect(received.actAt).toEqual(received.receivedAt);
      const declared = await inbound.declare({
        wholesalerId: W,
        expectedAt: inDays(1),
        items: [{ productId: '44', quantity: 1 }],
        actorId: '61',
      });
      expect(declared.actAt).toBeNull();

      await expect(
        inbound.get({ id: received.id, wholesalerId: W }),
      ).resolves.toMatchObject({ id: received.id });
      await expect(
        inbound.get({ id: received.id, wholesalerId: OTHER }),
      ).rejects.toThrow(new NotFoundException('Postavka topilmadi'));
      await expect(
        inbound.actPdf({ id: received.id, wholesalerId: OTHER }),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        inbound.actPdf({ id: received.id, wholesalerId: W }),
      ).resolves.toMatchObject({
        fileName: `qabul-akti_${received.number}.pdf`,
      });
    });

    it('§9: brak — qabuldagi va qaytgan posilkadagi, yangisi tepada; jami panel bilan bir xil; boshqa optovik braki chiqmaydi; brak akti faqat o‘z qatorlari bilan', async () => {
      const shipment = await receive(
        { '61': [10, 10, 2] },
        W2,
        '2 ta qopqog‘i singan',
      );
      await receive({ '62': [5, 5, 0], '63': [5, 5, 0] }, W2);
      await receive({ '99': [6, 6, 1] }, OTHER);
      await ship('8201', [{ variantId: '862', quantity: 2 }]);
      await returns.grade({
        orderRef: '8201',
        items: [{ variantId: '862', sellable: 1, defective: 1 }],
        comment: 'Qadog‘i ezilgan',
        actorId: '61',
      });
      // upsell: bitta buyurtmada ikki optovik tovari, ikkalasida brak
      await ship('8301', [
        { variantId: '863', quantity: 1 },
        { variantId: '899', quantity: 1 },
      ]);
      await returns.grade({
        orderRef: '8301',
        items: [
          { variantId: '863', sellable: 0, defective: 1 },
          { variantId: '899', sellable: 0, defective: 1 },
        ],
        actorId: '61',
      });
      // faqat boshqa optovik braki
      await ship('8302', [{ variantId: '899', quantity: 1 }]);
      await returns.grade({
        orderRef: '8302',
        items: [{ variantId: '899', sellable: 0, defective: 1 }],
        actorId: '61',
      });

      const own = [v('61'), v('62'), v('63')];
      // boshqa optovik varianti kirib qolsa ham — tashlanadi
      const { items } = await attention.defects({
        wholesalerId: W2,
        variants: [...own, v('99')],
      });
      expect(
        items.map((item) => [
          item.origin,
          item.productId,
          item.quantity,
          item.shipmentNumber,
          item.orderNumber,
          item.act?.number ?? null,
        ]),
      ).toEqual([
        ['RETURN', '63', 1, null, 'L-8301', 'BA-008301'],
        ['RETURN', '62', 1, null, 'L-8201', 'BA-008201'],
        ['RECEIVING', '61', 2, shipment.number, null, null],
      ]);
      expect(items[1]).toMatchObject({
        id: expect.stringMatching(/^RET-\d+$/),
        productName: 'Mahsulot 62',
        shipmentId: null,
        act: { id: 'BA-008201', number: 'BA-008201' },
        comment: 'Qadog‘i ezilgan',
        at: expect.any(Date),
      });
      expect(items[2]).toMatchObject({
        id: `RCV-${shipment.items[0].id}`,
        shipmentId: shipment.id,
        comment: '2 ta qopqog‘i singan',
        act: null,
        at: shipment.receivedAt,
      });

      // jami — panel `stockTotals.defective` bilan bir xil
      const summary = await stock.summary({ wholesalerId: W2, variants: own });
      expect(summary.totals.defective).toBe(4);
      expect(items.reduce((sum, item) => sum + item.quantity, 0)).toBe(
        summary.totals.defective,
      );
      // optovik yo‘q yoki noto‘g‘ri — bo‘sh
      await expect(
        attention.defects({ wholesalerId: 'x', variants: own }),
      ).resolves.toEqual({ items: [] });

      // brak akti: faqat o‘z qatori, BA- raqami bilan
      const variantIds = own.map((row) => row.variantId);
      const act = await returns.defectActPdf({
        orderRef: '8301',
        shipmentId: '1251177',
        variantIds,
      });
      expect(act.fileName).toBe('brak-akti_BA-008301.pdf');
      const { text } = inspectPdf(Buffer.from(act.base64, 'base64'));
      expect(text).toContain('Brak akti BA-008301 — buyurtma L-8301');
      expect(text).toContain('Elchi posilkasi: 1251177');
      expect(text).toContain('1.  Mahsulot 63 | SKU-63 | 1 | Brak');
      expect(text).not.toContain('Mahsulot 99');
      expect(text).toContain('Brak akti BA-008301 · 1 / 1 bet');
      // ombor (xodim) akti o‘zgarmagan — hamma qator
      const full = inspectPdf(
        Buffer.from(
          (await returns.defectActPdf({ orderRef: '8301' })).base64,
          'base64',
        ),
      ).text;
      expect(full).toContain('Brak akti — buyurtma 8301');
      expect(full).toContain('Mahsulot 99');
      // optovikning brak qatori yo‘q yoki saralash yo‘q — 404 (borligi oshkor qilinmaydi)
      await expect(
        returns.defectActPdf({ orderRef: '8302', variantIds }),
      ).rejects.toThrow(new NotFoundException('Akt topilmadi'));
      await expect(
        returns.defectActPdf({ orderRef: '9999', variantIds }),
      ).rejects.toThrow(new NotFoundException('Akt topilmadi'));
      await expect(
        returns.defectActPdf({ orderRef: '8201', variantIds: [] }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  },
);
