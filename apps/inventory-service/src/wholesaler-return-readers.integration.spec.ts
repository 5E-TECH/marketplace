import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AttentionVariant,
  InboundShipmentDto,
  InboundShipmentStatus,
  WholesalerMovementActKind,
  WholesalerMovementSourceKind,
  WholesalerMovementType,
  WholesalerReturnActDto,
} from '@app/common';
import { AdminInventoryQueryService } from './admin-inventory-query.service';
import { INVENTORY_DB } from './database';
import { Stock } from './entities/stock.entity';
import { StockMovement } from './entities/stock-movement.entity';
import { InboundService } from './inbound.service';
import { InventoryService } from './inventory.service';
import { LotReturnRequestService } from './lot-return-request.service';
import { ReturnInspectionService } from './return-inspection.service';
import { WholesalerAttentionService } from './wholesaler-attention.service';
import { WholesalerReturnService } from './wholesaler-return.service';
import { WholesalerStockService } from './wholesaler-stock.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inbound, attention, qoldiq va so‘rov integration spec’lari bilan bir qulf — bitta `inventory` sxemasi. */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const W = '35';
/** >200 topshirilgan qator sinovi uchun alohida optovik (xom SQL bilan). */
const W_MANY = '37';
const ACTOR = '61';

const tashkentDay = (days = 0) => {
  const today = new Date().toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const variantOf = (productId: string) => String(Number(productId) + 800);
const v = (productId: string): AttentionVariant => ({
  wholesalerId: W,
  productId,
  productName: `Mahsulot ${productId}`,
  variantId: variantOf(productId),
  sku: `SKU-${productId}`,
  onSale: false,
});
const VARIANTS = ['11', '12', '13'].map(v);
const shipmentCode = (id: string) => `PS-${id.padStart(6, '0')}`;

/**
 * BE-57 (R7, R8, §4.7, §4.8) haqiqiy PostgreSQL da: OT-akt topshirilgach brak o‘quvchilari — kabinet brak ro‘yxati va
 * `returnAct`, «Diqqat talab qiladi» (brak va SHIPMENT_DEFECT), panel `defective`, admin qoldiq `defect`, harakatlar
 * jurnali (WRITTEN_OFF + HANDOVER OT-…), so‘rov kuni; qolgani > 0 sharti chegaradan oldin (>200 topshirilgan qator).
 */
describeWithPostgres(
  'BE-57: OT hisobi — brak o‘quvchilari (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let ds: DataSource;
    let inventory: InventoryService;
    let inbound: InboundService;
    let grading: ReturnInspectionService;
    let stock: WholesalerStockService;
    let requests: LotReturnRequestService;
    let returns: WholesalerReturnService;
    let attention: WholesalerAttentionService;
    let admin: AdminInventoryQueryService;
    const catalog = {
      send: jest.fn(
        (pattern: { cmd: string }, data: Record<string, unknown>) => {
          if (pattern.cmd === 'catalog.inventory.products')
            return of(
              (data.productIds as string[]).map((productId) => ({
                productId,
                productName: `Mahsulot ${productId}`,
                variantId: variantOf(productId),
                sku: `SKU-${productId}`,
                barcode: null,
                wholesalerId: W,
                isBad: false,
              })),
            );
          if (pattern.cmd === 'inventory.variant-details') return of([]);
          throw new Error(`kutilmagan katalog so‘rovi: ${pattern.cmd}`);
        },
      ),
    };

    /** E’lon qilib qabul qiladi: `lines` — mahsulot → [e’lon, kelgan, brak, muddat?]. */
    const receive = async (
      lines: Record<string, [number, number, number, string?]>,
    ): Promise<InboundShipmentDto> => {
      const declared = await inbound.declare({
        wholesalerId: W,
        expectedAt: tashkentDay(1),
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
        actorId: ACTOR,
      });
    };
    const rcvOf = (shipment: InboundShipmentDto) =>
      `RCV-${shipment.items[0].id}`;
    const ship = async (
      orderRef: string,
      productId: string,
      quantity: number,
    ) => {
      const items = [{ variantId: variantOf(productId), quantity }];
      await inventory.reserveAvailable({
        orderRef,
        items,
        idempotencyKey: `r-${orderRef}`,
      });
      await inventory.commit({ orderRef, idempotencyKey: `c-${orderRef}` });
    };
    const request = async (productId: string, quantity: number) =>
      requests.create({
        wholesalerId: W,
        lotId: (await stock.lots({ wholesalerId: W, productId })).items[0].id,
        quantity,
        comment: null,
        actorId: '501',
      });
    const create = (lineIds: string[]) =>
      returns.createAct({
        wholesalerId: W,
        lineIds,
        actorId: ACTOR,
        variants: VARIANTS,
      });
    const handover = async (
      act: WholesalerReturnActDto,
    ): Promise<WholesalerReturnActDto> =>
      (
        await returns.handoverAct({
          id: act.id,
          representative: 'Karimov Akmal',
          scans: act.lines.map((line) => ({
            barcode: line.barcode,
            quantity: line.quantity,
          })),
          actorId: '62',
        })
      ).act;

    /** Bitta optovik bo‘yicha hamma brak o‘quvchilari — bir paytdagi ko‘rinish. */
    const readers = async (sold = [{ productId: '11', quantity: 1 }]) => {
      const defects = await attention.defects({
        wholesalerId: W,
        variants: VARIANTS,
      });
      const attn = await attention.attention({
        variants: VARIANTS,
        wholesalerIds: [W],
      });
      const panel = await stock.summary({
        wholesalerId: W,
        variants: VARIANTS,
        sold,
      });
      const adminRows = await admin.stock({
        variantId: variantOf('11'),
      } as never);
      return {
        defects,
        defectSum: defects.items.reduce((sum, item) => sum + item.quantity, 0),
        byWholesaler: attn.defectByWholesaler.find((r) => r.wholesalerId === W),
        shipments: attn.defectShipments,
        panel,
        row11: panel.items.find((item) => item.productId === '11')!,
        adminDefect: adminRows.items[0].defect,
      };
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
      grading = new ReturnInspectionService(ds, catalog as never);
      stock = new WholesalerStockService(ds);
      requests = new LotReturnRequestService(ds, stock);
      returns = new WholesalerReturnService(ds, stock);
      attention = new WholesalerAttentionService(ds, inventory);
      admin = new AdminInventoryQueryService(
        ds.getRepository(Stock),
        ds.getRepository(StockMovement),
        catalog as never,
      );
    }, 300_000);

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS inventory CASCADE');
        await ds.destroy();
      }
      await lock?.end();
    });

    it('TC7: 3 dona brak (qabul 2 + saralash 1) topshirildi — kabinet, «Diqqat», SHIPMENT_DEFECT, panel va admin −3; returnAct imzo kutganda bor, keyin null; sotilgan va yo‘ldagi o‘zgarmaydi; jurnal WRITTEN_OFF + OT', async () => {
      const s1 = await receive({ '11': [10, 10, 2] });
      const s2 = await receive({ '11': [5, 4, 1] });
      const lotShipment = await receive({
        '12': [8, 8, 0, tashkentDay(200)],
        '13': [4, 4, 0, tashkentDay(200)],
      });
      expect(s1.status).toBe(InboundShipmentStatus.DISCREPANCY);
      // saralashdagi brak: 3 dona qaytdi, 1 tasi brak; boshqa buyurtma yo‘lda (sotilgan 1 + mijozga yo‘lda 1)
      await ship('7001', '11', 3);
      await grading.grade({
        orderRef: '7001',
        items: [{ variantId: variantOf('11'), sellable: 2, defective: 1 }],
        actorId: ACTOR,
      });
      const [inspection] = (await ds.query(
        `SELECT id::text FROM inventory.return_inspection WHERE order_ref = 7001`,
      )) as Array<{ id: string }>;
      await ship('7002', '11', 2);
      const rr = await request('12', 2);

      const before = await readers();
      expect(before.defects.returnAct).toBeNull();
      expect(before.defectSum).toBe(4);
      expect(before.panel.totals.defective).toBe(before.defectSum);
      expect(before.adminDefect).toBe(4);
      expect(before.byWholesaler).toMatchObject({
        quantity: 4,
        fromReceiving: 3,
        receivingCodes: [shipmentCode(s2.id), shipmentCode(s1.id)],
        fromReturns: 1,
        returnCodes: ['L-7001'],
      });
      expect(before.shipments.map((s) => [s.code, s.defect]).sort()).toEqual(
        [
          [shipmentCode(s1.id), 2],
          [shipmentCode(s2.id), 1],
        ].sort(),
      );
      expect(before.row11).toMatchObject({ sold: 1, outForDelivery: 1 });

      // imzo kutayotgan akt: brak hali qaytarilmagan — sonlar o‘zgarmaydi, returnAct — faqat brak donasi (RR kirmaydi)
      const act = await create([rcvOf(s1), `RET-${inspection.id}`, rr.id]);
      const awaiting = await readers();
      expect(awaiting.defects.returnAct).toEqual({
        id: act.id,
        number: act.id,
        readyAt: new Date(act.createdAt).toISOString(),
        quantity: 3,
      });
      expect(typeof awaiting.defects.returnAct!.quantity).toBe('number');
      expect(awaiting.defectSum).toBe(4);
      expect(awaiting.byWholesaler?.quantity).toBe(4);
      expect(awaiting.adminDefect).toBe(4);
      expect(awaiting.panel.totals.defective).toBe(4);

      await handover(act);
      const after = await readers();
      expect(after.defects.returnAct).toBeNull();
      expect(after.defectSum).toBe(before.defectSum - 3);
      expect(after.defects.items).toEqual([
        expect.objectContaining({ id: rcvOf(s2), quantity: 1 }),
      ]);
      expect(after.byWholesaler).toMatchObject({
        quantity: before.byWholesaler!.quantity - 3,
        fromReceiving: 1,
        receivingCodes: [shipmentCode(s2.id)],
        fromReturns: 0,
        returnCodes: [],
      });
      // S1: kam/ortiq yo‘q, braki to‘liq topshirildi — ro‘yxatdan tushdi; S2: kam kelgan + 1 brak qoldi
      expect(after.shipments.map((s) => [s.code, s.defect])).toEqual([
        [shipmentCode(s2.id), 1],
      ]);
      expect(after.panel.totals.defective).toBe(
        before.panel.totals.defective - 3,
      );
      expect(after.panel.totals.defective).toBe(after.defectSum);
      expect(after.adminDefect).toBe(before.adminDefect - 3);
      expect(typeof after.adminDefect).toBe('number');
      // harakatlar va shippedNet o‘zgarmaydi (R8)
      expect(after.row11).toMatchObject({
        sold: before.row11.sold,
        outForDelivery: before.row11.outForDelivery,
        returned: before.row11.returned,
        onHand: before.row11.onHand,
      });
      // mahsulot kartasi — panel bilan bir hisob
      await expect(
        stock.productReturns({
          wholesalerId: W,
          productId: '11',
          since: tashkentDay(-30),
          variants: VARIANTS,
          lines: [],
        } as never),
      ).resolves.toMatchObject({ defective: 1 });

      // jurnal (R7): har akt qatori — WRITTEN_OFF, manba va hujjat OT-…, partiya PS-… (saralashdagida null)
      const journal = await stock.movements({
        wholesalerId: W,
        variants: VARIANTS,
        from: tashkentDay(),
        to: tashkentDay(),
        type: WholesalerMovementType.WRITTEN_OFF,
      });
      const ot = {
        kind: WholesalerMovementSourceKind.HANDOVER,
        id: act.id,
        number: act.id,
      };
      const otAct = {
        kind: WholesalerMovementActKind.HANDOVER,
        id: act.id,
        number: act.id,
      };
      const onHand11 = after.row11.onHand;
      expect(
        [...journal.items].sort(
          (a, b) =>
            a.quantity - b.quantity || a.productId.localeCompare(b.productId),
        ),
      ).toEqual([
        expect.objectContaining({
          type: WholesalerMovementType.WRITTEN_OFF,
          productId: '11',
          quantity: -2,
          onHand: onHand11,
          lotNumber: shipmentCode(s1.id),
          source: ot,
          act: otAct,
        }),
        expect.objectContaining({
          type: WholesalerMovementType.WRITTEN_OFF,
          productId: '12',
          quantity: -2,
          onHand: 6,
          lotNumber: shipmentCode(lotShipment.id),
          source: ot,
          act: otAct,
        }),
        expect.objectContaining({
          type: WholesalerMovementType.WRITTEN_OFF,
          productId: '11',
          quantity: -1,
          onHand: onHand11,
          lotNumber: null,
          source: ot,
          act: otAct,
        }),
      ]);
      // turi filtrsiz ham shu uchtasi WRITTEN_OFF (boshqa tur emas)
      const all = await stock.movements({
        wholesalerId: W,
        variants: VARIANTS,
        from: tashkentDay(),
        to: tashkentDay(),
      });
      expect(
        all.items.filter((item) => item.source.kind === ot.kind),
      ).toHaveLength(3);

      // faqat qaytarib olish qatori bor akt — returnAct baribir null (brak emas); partiyada olib ketish kuni ko‘rinadi
      const rr13 = await request('13', 1);
      const lotOnly = await create([rr13.id]);
      expect(lotOnly.lotReturnQuantity).toBe(1);
      expect(
        (await attention.defects({ wholesalerId: W, variants: VARIANTS }))
          .returnAct,
      ).toBeNull();
      const [lot13] = (await stock.lots({ wholesalerId: W, productId: '13' }))
        .items;
      expect(lot13.returnRequest).toEqual(
        expect.objectContaining({
          id: rr13.id,
          status: 'SCHEDULED',
          pickupDate: tashkentDay(),
        }),
      );
      const [lot12] = (await stock.lots({ wholesalerId: W, productId: '12' }))
        .items;
      // topshirilgan so‘rov yopiq — partiyada ochiq so‘rov yo‘q
      expect(lot12.returnRequest).toBeNull();
    });

    it('R8: 201 ta yangi qator to‘liq topshirilgan + 1 eski ochiq qator — kabinet, «Diqqat» va SHIPMENT_DEFECT da eski qator chiqadi (chegaradan oldin filtr)', async () => {
      const [old] = (await ds.query(
        `WITH s AS (
           INSERT INTO inventory.inbound_shipment (wholesaler_id, status, expected_at, declared_by, received_by, received_at)
           VALUES ($1, 'DISCREPANCY', CURRENT_DATE - 40, 1, 1, now() - interval '30 days')
           RETURNING id
         )
         INSERT INTO inventory.inbound_shipment_item
                (shipment_id, product_id, variant_id, product_name, sku, declared_qty, received_qty, defective_qty)
         SELECT id, 70, 870, 'Eski brak', 'OLD-1', 2, 2, 2 FROM s
         RETURNING shipment_id::text AS "shipmentId", id::text`,
        [W_MANY],
      )) as Array<{ shipmentId: string; id: string }>;
      const fresh = (await ds.query(
        `WITH s AS (
           INSERT INTO inventory.inbound_shipment (wholesaler_id, status, expected_at, declared_by, received_by, received_at)
           SELECT $1, 'DISCREPANCY', CURRENT_DATE, 1, 1, now() - g * interval '1 minute'
             FROM generate_series(1, 201) g
           RETURNING id
         )
         INSERT INTO inventory.inbound_shipment_item
                (shipment_id, product_id, variant_id, product_name, sku, declared_qty, received_qty, defective_qty)
         SELECT id, 70, 870, 'Yangi brak', 'NEW-1', 1, 1, 1 FROM s
         RETURNING id::text`,
        [W_MANY],
      )) as Array<{ id: string }>;
      expect(fresh).toHaveLength(201);
      const [handedAct] = (await ds.query(
        `INSERT INTO inventory.wholesaler_return_act
                (wholesaler_id, status, created_by, handed_by, handed_at, representative)
         VALUES ($1, 'HANDED', 1, 1, now(), 'Vakil')
         RETURNING id::text`,
        [W_MANY],
      )) as Array<{ id: string }>;
      await ds.query(
        `INSERT INTO inventory.wholesaler_return_act_line
                (act_id, source, source_id, variant_id, product_name, sku, scan_code, basis, shipment_item_id, quantity)
         SELECT $1, 'INBOUND', x.id, 870, 'Yangi brak', 'NEW-1', 'NEW-1', 'PS-1', x.id, 1
           FROM unnest($2::bigint[]) AS x(id)`,
        [handedAct.id, fresh.map((row) => row.id)],
      );

      const defects = await attention.defects({
        wholesalerId: W_MANY,
        variants: [],
      });
      expect(defects.items).toEqual([
        expect.objectContaining({
          id: `RCV-${old.id}`,
          quantity: 2,
          shipmentNumber: shipmentCode(old.shipmentId),
        }),
      ]);
      expect(defects.returnAct).toBeNull();
      const attn = await attention.attention({
        variants: [],
        wholesalerIds: [W_MANY],
      });
      expect(
        attn.defectByWholesaler.filter((row) => row.wholesalerId === W_MANY),
      ).toEqual([
        expect.objectContaining({
          wholesalerId: W_MANY,
          quantity: 2,
          fromReceiving: 2,
          receivingCodes: [shipmentCode(old.shipmentId)],
        }),
      ]);
      // 201 ta yangi DISCREPANCY postavka — kam/ortiqsiz, braki topshirilgan: chegara (200) ularni emas, eskisini oladi
      expect(attn.defectShipments).toEqual([
        expect.objectContaining({
          shipmentId: old.shipmentId,
          wholesalerId: W_MANY,
          defect: 2,
        }),
      ]);
      // admin: variant bo‘yicha qolgan brak — eski qatorning o‘zi
      await ds.query(
        `INSERT INTO inventory.stock (variant_id, warehouse_id, quantity_on_hand, quantity_reserved)
         SELECT 870, w.id, 0, 0 FROM inventory.warehouse w WHERE w.owner_type = 'HQ' LIMIT 1`,
      );
      const page = await admin.stock({ variantId: '870' } as never);
      expect(page.items.map((row) => row.defect)).toEqual([2]);
    });
  },
);
