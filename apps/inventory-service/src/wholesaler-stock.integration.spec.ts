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
/** Band qilingan buyurtmalar testi optovigi (§9 in-progress). */
const W3 = '19';
/** Mahsulot kartasi «Qaytganlar» testi optovigi (§7). */
const W4 = '20';
const OTHER = '16';

const inDays = (days: number) => {
  const today = new Date().toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/** Mahsulot → optovik: 99 — boshqa optovik, 6x — W2, 7x — W3, 5x — W4, qolgani — W. */
const ownerOf = (productId: string) =>
  productId === '99'
    ? OTHER
    : productId.startsWith('6')
      ? W2
      : productId.startsWith('7')
        ? W3
        : productId.startsWith('5')
          ? W4
          : W;

/**
 * BE-25 (FE-23 §8, §9, §6.6) haqiqiy PostgreSQL da: optovik partiyalari, brak, brak akti, postavka egasi, bandni
 * ushlagan buyurtmalar.
 */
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
        // izoh posilka bo‘yicha bitta — boshqa optovik tovari haqida ham
        comment: 'Zaryadlovchi qutisi ezilgan',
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
      // aralash buyurtma izohi optovikka chiqmaydi (o‘zganing tovari haqida bo‘lishi mumkin)
      expect(items[0].comment).toBeNull();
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
      ).resolves.toEqual({ items: [], returnAct: null });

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
      expect(text).not.toContain('Zaryadlovchi qutisi ezilgan');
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
      expect(full).toContain('Izoh: Zaryadlovchi qutisi ezilgan');
      // faqat o‘z tovari bo‘lgan buyurtma — izoh kabinet aktida ham bor
      const ownOnly = inspectPdf(
        Buffer.from(
          (await returns.defectActPdf({ orderRef: '8201', variantIds })).base64,
          'base64',
        ),
      ).text;
      expect(ownOnly).toContain('Izoh: Qadog‘i ezilgan');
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

    it('§9 in-progress: bandni ushlagan buyurtmalar — faqat HELD, o‘z variantlari, mahsulot bo‘yicha bir marta, yangisi tepada, 20 tagacha', async () => {
      await receive(
        { '71': [40, 40, 0], '72': [10, 10, 0], '73': [5, 5, 0] },
        W3,
      );
      await receive({ '99': [10, 10, 0] }, OTHER);
      // 71 ning ikkinchi varianti (873 emas — 971): bitta buyurtma ikkala variantni band qilsa ham bir marta
      await inventory.inbound({
        variantId: '971',
        warehouseId: await inventory.hqWarehouseId(),
        quantity: 5,
        reason: 'Qabul (test)',
        actorId: '1',
        idempotencyKey: 'in-971',
      });
      const hold = (
        orderRef: string,
        items: Array<{ variantId: string; quantity: number }>,
      ) =>
        inventory.reserveAvailable({
          orderRef,
          items,
          idempotencyKey: `r-${orderRef}`,
        });
      // 71: 21 ta band buyurtma (eng eskisi — 9100), biri ikkala variantda; chegara 20
      for (let i = 0; i < 21; i++)
        await hold(String(9100 + i), [{ variantId: '871', quantity: 1 }]);
      await hold('9200', [
        { variantId: '871', quantity: 1 },
        { variantId: '971', quantity: 2 },
      ]);
      // upsell: bitta buyurtmada o‘z (72) va boshqa optovik (99) tovari
      await hold('9201', [
        { variantId: '872', quantity: 2 },
        { variantId: '899', quantity: 1 },
      ]);
      // topshirilgan (COMMITTED) va bekor qilingan (RELEASED) — bandni ushlamaydi
      await ship('9202', [{ variantId: '873', quantity: 1 }]);
      await hold('9203', [{ variantId: '872', quantity: 1 }]);
      await inventory.release({ orderRef: '9203', idempotencyKey: 'x-9203' });
      // faqat boshqa optovikniki
      await hold('9204', [{ variantId: '899', quantity: 1 }]);

      const own = [
        v('71'),
        { ...v('71'), variantId: '971', sku: 'SKU-71-2' },
        v('72'),
        v('73'),
      ];
      // boshqa optovik varianti kirib qolsa ham — tashlanadi
      const { items } = await stock.reservedOrders({
        wholesalerId: W3,
        variants: [...own, v('99')],
      });
      expect(items.map((item) => item.productId)).toEqual(['71', '72']);
      const first = items[0].orders;
      expect(first).toHaveLength(20);
      expect(first[0]).toBe('L-9200');
      expect(first.filter((order) => order === 'L-9200')).toHaveLength(1);
      expect(first.slice(1)).toEqual(
        Array.from({ length: 19 }, (_, i) => `L-${9120 - i}`),
      );
      expect(first).not.toContain('L-9101');
      expect(first).not.toContain('L-9100');
      expect(items[1]).toEqual({ productId: '72', orders: ['L-9201'] });
      expect(JSON.stringify(items)).not.toMatch(/9202|9203|9204/);

      // panel `reserved` bilan bir manba: band qilingan dona shu buyurtmalardan
      const summary = await stock.summary({ wholesalerId: W3, variants: own });
      expect(
        summary.items
          .filter((row) => row.productId === '72')
          .reduce((sum, row) => sum + row.reserved, 0),
      ).toBe(2);

      // variant yo‘q, boshqa optovik variantlari yoki noto‘g‘ri variant — bo‘sh; optovik ID si noto‘g‘ri — 400
      await expect(
        stock.reservedOrders({ wholesalerId: W3, variants: [] }),
      ).resolves.toEqual({ items: [] });
      await expect(
        stock.reservedOrders({ wholesalerId: W3, variants: [v('99')] }),
      ).resolves.toEqual({ items: [] });
      await expect(
        stock.reservedOrders({
          wholesalerId: W3,
          variants: [{ ...v('72'), variantId: 'x' }],
        }),
      ).resolves.toEqual({ items: [] });
      await expect(
        stock.reservedOrders({ wholesalerId: 'x', variants: own }),
      ).rejects.toMatchObject({
        status: 400,
        response: {
          details: [
            { field: 'wholesalerId', error: 'Optovik ID si noto‘g‘ri' },
          ],
        },
      });
    });

    it('§8: bir mahsulotda muddatli partiya va muddatsiz qator — muddatsiz qoldiq = ombor − partiyalar; Σ onHand = ombor qoldig‘i', async () => {
      // 41: muddatli 6 (200 kun) + muddatsiz 3; chiqim 4 — FEFO partiyadan (6 → 2), muddatsiz 3 qoladi
      const lotted = await receive({ '41': [6, 6, 0, inDays(200)] });
      const plain = await receive({ '41': [3, 3, 0] });
      await ship('8401', [{ variantId: '841', quantity: 4 }]);
      // 40: sotuvdan chiqqan partiya 6 (50 kun) + muddatsiz 3; chiqim 3 — chiqqan partiyadan olinmaydi, muddatsizdan
      const withdrawn = await receive({ '40': [6, 6, 0, inDays(50)] });
      const plain40 = await receive({ '40': [3, 3, 0] });
      await ship('8402', [{ variantId: '840', quantity: 3 }]);

      const byLine = async (productId: string) =>
        new Map(
          (await stock.lots({ wholesalerId: W, productId })).items.map(
            (item) => [item.shipmentId, item],
          ),
        );
      const onHand = async (variantId: string) =>
        Number(
          (
            await ds.query(
              `SELECT quantity_on_hand FROM inventory.stock WHERE variant_id = $1`,
              [variantId],
            )
          )[0].quantity_on_hand,
        );

      const p41 = await byLine('41');
      expect(p41.get(lotted.id)).toMatchObject({
        onHand: 2,
        status: WholesalerLotStatus.ON_SALE,
      });
      expect(p41.get(plain.id)).toMatchObject({
        onHand: 3,
        status: WholesalerLotStatus.ON_SALE,
      });
      expect([...p41.values()].reduce((sum, lot) => sum + lot.onHand, 0)).toBe(
        await onHand('841'),
      );

      const p40 = await byLine('40');
      expect(p40.get(withdrawn.id)).toMatchObject({
        onHand: 6,
        status: WholesalerLotStatus.WITHDRAWN,
      });
      expect(p40.get(plain40.id)).toMatchObject({
        onHand: 0,
        status: WholesalerLotStatus.EMPTY,
      });
      expect([...p40.values()].reduce((sum, lot) => sum + lot.onHand, 0)).toBe(
        await onHand('840'),
      );
    });

    it('§7 «Qaytganlar»: saralanib omborga qaytgani — faqat berilgan (buyurtma, variant) juftlari, yaroqlisi bor, oyna Toshkent kuni bilan; brak — panel bilan aynan bir son', async () => {
      await receive({ '51': [10, 10, 1], '52': [5, 5, 2] }, W4);
      await receive({ '99': [3, 3, 0] }, OTHER);
      const grade = async (
        orderRef: string,
        items: Array<{
          variantId: string;
          sellable: number;
          defective: number;
        }>,
        at: string,
      ) => {
        await ship(
          orderRef,
          items.map((item) => ({
            variantId: item.variantId,
            quantity: item.sellable + item.defective,
          })),
        );
        await returns.grade({ orderRef, items, actorId: '61' });
        await ds.query(
          `UPDATE inventory.return_inspection SET inspected_at = $2 WHERE order_ref = $1`,
          [orderRef, at],
        );
      };
      // yaroqli 1 + brak 1
      await grade(
        '8501',
        [{ variantId: '851', sellable: 1, defective: 1 }],
        '2026-12-05T10:00:00.000Z',
      );
      // aralash buyurtma: boshqa optovik tovari ham yaroqli
      await grade(
        '8502',
        [
          { variantId: '851', sellable: 1, defective: 0 },
          { variantId: '899', sellable: 1, defective: 0 },
        ],
        '2026-12-06T10:00:00.000Z',
      );
      // hammasi brak — omborga qaytmadi
      await grade(
        '8503',
        [{ variantId: '851', sellable: 0, defective: 1 }],
        '2026-12-06T11:00:00.000Z',
      );
      // oyna chegarasi: 2026-11-30 23:59:59.999 Toshkent — kirmaydi, 2026-12-01 00:00 — kiradi
      await grade(
        '8504',
        [{ variantId: '851', sellable: 1, defective: 0 }],
        '2026-11-30T18:59:59.999Z',
      );
      await grade(
        '8505',
        [{ variantId: '851', sellable: 1, defective: 0 }],
        '2026-11-30T19:00:00.000Z',
      );
      // juftlikda yo‘q (boshqa mahsulot yoki checkout bermagan buyurtma)
      await grade(
        '8506',
        [{ variantId: '852', sellable: 1, defective: 0 }],
        '2026-12-06T12:00:00.000Z',
      );
      await grade(
        '8507',
        [{ variantId: '851', sellable: 2, defective: 0 }],
        '2026-12-06T13:00:00.000Z',
      );

      const variants = [v('51'), v('52'), v('99')];
      const lines = ['8501', '8502', '8503', '8504', '8505', '8506'].map(
        (orderRef) => ({ orderRef, variantId: '851' }),
      );
      const input = {
        wholesalerId: W4,
        productId: '51',
        since: '2026-12-01',
        variants,
        // takror juft va noto‘g‘ri ID — tashlanadi
        lines: [
          ...lines,
          { orderRef: '8501', variantId: '851' },
          { orderRef: 'x', variantId: '851' },
        ],
      };
      const result = await stock.productReturns(input);
      expect(result.restocked).toEqual([
        { orderRef: '8502', quantity: 1, at: '2026-12-06T10:00:00.000Z' },
        { orderRef: '8501', quantity: 1, at: '2026-12-05T10:00:00.000Z' },
        { orderRef: '8505', quantity: 1, at: '2026-11-30T19:00:00.000Z' },
      ]);
      // brak — panel (summary) bilan aynan bir son, faqat shu mahsulot variantlari: qabulda 1 + saralashda 2
      const panel = await stock.summary({
        wholesalerId: W4,
        variants: [v('51')],
      });
      expect(result.defective).toBe(3);
      expect(result.defective).toBe(panel.totals.defective);
      // boshqa optovik qabuldagi braki kirmaydi (postavka optovigi)
      await expect(
        stock.productReturns({ ...input, wholesalerId: OTHER, lines: [] }),
      ).resolves.toEqual({ restocked: [], defective: 2 });
      // oyna bir kun oldin — chegaradan oldingisi ham
      await expect(
        stock.productReturns({ ...input, since: '2026-11-30' }),
      ).resolves.toMatchObject({
        restocked: [{}, {}, {}, { orderRef: '8504' }],
      });
      // chegara (50) hammasi brak buyurtmalar tashlangandan keyin: eng yangi 60 tasi hammasi brak bo‘lsa ham,
      // eskiroq 55 ta «omborga qaytdi» dan eng yangi 50 tasi chiqadi
      const bulk = Array.from({ length: 115 }, (_, i) => ({
        orderRef: String(9000 + i),
        variantId: '851',
        sellable: i < 55 ? 1 : 0,
        at: new Date(Date.UTC(2026, 11, 2, 0, i)).toISOString(),
      }));
      await ds.query(
        `INSERT INTO inventory.return_inspection
           (order_ref, variant_id, sellable_qty, defective_qty, inspected_by, inspected_at)
         SELECT o, v, s, 1 - s, 61, a
           FROM unnest($1::bigint[], $2::bigint[], $3::int[], $4::timestamptz[]) AS t(o, v, s, a)`,
        [
          bulk.map((row) => row.orderRef),
          bulk.map((row) => row.variantId),
          bulk.map((row) => row.sellable),
          bulk.map((row) => row.at),
        ],
      );
      const capped = await stock.productReturns({
        ...input,
        variants: [],
        lines: bulk.map(({ orderRef, variantId }) => ({ orderRef, variantId })),
      });
      expect(capped.restocked).toHaveLength(50);
      expect(capped.restocked[0]).toEqual({
        orderRef: '9054',
        quantity: 1,
        at: bulk[54].at,
      });
      expect(capped.restocked[49].orderRef).toBe('9005');
      await ds.query(
        `DELETE FROM inventory.return_inspection WHERE order_ref BETWEEN 9000 AND 9114`,
      );
      // saralash natijasi noyob (buyurtma, variant) indeksi bilan topiladi
      const spy = jest.spyOn(ds, 'query');
      await stock.productReturns({ ...input, variants: [] });
      const [sql, params] = spy.mock.calls[0] as [string, unknown[]];
      spy.mockRestore();
      const plan = await ds.transaction(async (manager) => {
        await manager.query('SET LOCAL enable_seqscan = off');
        return (await manager.query(`EXPLAIN ${sql}`, params)) as Array<{
          'QUERY PLAN': string;
        }>;
      });
      expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain(
        'uq_inventory_return_inspection',
      );
      // juft va variant yo‘q — so‘rovsiz bo‘sh
      const query = jest.spyOn(ds, 'query');
      await expect(
        stock.productReturns({ ...input, variants: [], lines: [] }),
      ).resolves.toEqual({ restocked: [], defective: 0 });
      expect(query).not.toHaveBeenCalled();
      // noto‘g‘ri optovik yoki oyna — 400 details
      for (const [over, field] of [
        [{ wholesalerId: 'x' }, 'wholesalerId'],
        [{ productId: '' }, 'productId'],
        [{ since: '2026-12-32' }, 'since'],
      ] as const)
        await expect(
          stock.productReturns({ ...input, ...over }),
        ).rejects.toMatchObject({
          status: 400,
          response: { details: [{ field }] },
        });
      expect(query).not.toHaveBeenCalled();
      query.mockRestore();
    });
  },
);
