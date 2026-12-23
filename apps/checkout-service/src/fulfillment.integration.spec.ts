import { HttpException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import PDFDocument from 'pdfkit';
import { Client } from 'pg';
import { defer, from } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CatalogOrderSnapshot,
  CheckoutDeliveryDestination,
  ErrorCode,
  LeadConfirmedEvent,
  LeadOrderActorType,
  LeadOrderStatus,
  LeadSource,
  OutboxEvent,
  OutboxService,
} from '@app/common';
import { CHECKOUT_DB } from './database';
import { CheckoutOutboxRelayService } from './checkout-outbox-relay.service';
import { ElchiCheckParcelsService } from './elchi-check.controller';
import { ElchiParcelEventsService } from './elchi-parcel-events.service';
import { FulfillmentService } from './fulfillment.service';
import { LeadOrderService } from './lead-order.service';
import { LeadOrderStatusService } from './lead-order-status.service';
import { Be60PickDateToday1800000060000 } from './migrations/1800000060000-be60-pick-date-today';
import { SellerOrdersService } from './seller-orders.service';
import { ShippingLabelService } from './shipping-label.service';
import { WarehouseReturnsService } from './warehouse-returns.service';
import { INVENTORY_DB } from '../../inventory-service/src/database';
import { InventoryService } from '../../inventory-service/src/inventory.service';
import { Reservation } from '../../inventory-service/src/entities/reservation.entity';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;

const VARIANT = '901';
const WAREHOUSE = { id: '61', role: 'WAREHOUSE' };

/** EXPLAIN (FORMAT JSON) tuguni — F6 testida LATERAL necha marta ishlagani. */
type PlanNode = {
  'Node Type'?: string;
  'Sort Key'?: string[];
  'Actual Loops'?: number;
  Plans?: PlanNode[];
};

/**
 * BE-19 haqiqiy PostgreSQL da (checkout va haqiqiy inventory): yig‘ish kuni, skaner, qadoq, yorliq, Elchi posilka
 * xabarlari va topshirish akti.
 */
describeWithPostgres(
  'BE-19 ombor: yig‘ish, qadoq, yorliq, topshirish (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let checkoutDs: DataSource;
    let inventoryDs: DataSource;
    let inventory: InventoryService;
    let orders: LeadOrderService;
    let status: LeadOrderStatusService;
    let fulfillment: FulfillmentService;
    let parcels: ElchiParcelEventsService;
    let relay: CheckoutOutboxRelayService;

    const rpc = (work: () => Promise<unknown>) =>
      defer(() =>
        from(
          work().catch((error: unknown) => {
            if (error instanceof HttpException) {
              const response = error.getResponse() as {
                message?: string;
                errorCode?: string;
              };
              throw {
                statusCode: error.getStatus(),
                message: response?.message ?? error.message,
                errorCode: response?.errorCode,
              };
            }
            throw error;
          }),
        ),
      );

    const offer: CatalogOrderSnapshot = {
      productId: '42',
      productName: 'Simsiz quloqchin',
      variantId: VARIANT,
      sku: 'Q-1',
      barcode: '4780012345678',
      wholesalerId: '15',
      weightGrams: 1_000,
      cpaAvailable: true,
      withdrawn: false,
      basePrice: 140_000,
      recommendedPrice: 251_000,
      approvedPrice: 251_000,
      affiliateFee: 65_000,
      callCenterFee: 10_000,
      hiddenDelivery: 11_000,
      platformService: 25_000,
      delivery: { mode: 'PARTIAL', shown: 30_000, elchiTariff: 40_000 },
    };

    const confirmed = (
      leadId: string,
      confirmedAt: string,
      quantity = 1,
    ): LeadConfirmedEvent => ({
      eventId: randomUUID(),
      leadId,
      source: LeadSource.LANDING,
      streamId: '301',
      affiliateId: '77',
      productId: '42',
      quantity,
      salePrice: 276_000,
      customerName: 'Dilnoza',
      customerPhone: '+998901234567',
      regionSoato: '1726',
      districtSoato: '1726262',
      addressLine: 'Chilonzor 5-mavze, 12-uy',
      whereDeliver: CheckoutDeliveryDestination.CENTER,
      confirmedBy: '41',
      addressConfirmedBy: '41',
      confirmedAt,
    });

    const orderOf = async (leadId: string) =>
      (
        (await checkoutDs.query(
          `SELECT o.id::text AS id, o.status, t.id::text AS "taskId", t.status AS "taskStatus",
                to_char(t.pick_date, 'YYYY-MM-DD') AS "pickDate"
           FROM checkout.sales_order o
           JOIN checkout.fulfillment_task t ON t.order_id = o.id
          WHERE o.lead_id = $1`,
          [leadId],
        )) as Array<Record<string, string>>
      )[0];

    const created = (orderId: string, token: string) =>
      parcels.onCreated({
        eventId: `elchi.parcel.created:${orderId}`,
        orderId,
        shipmentId: String(1_251_100 + Number(orderId)),
        qrCodeToken: token,
        trackingUrl: `https://elchi.uz/t/${token}`,
        toBePaid: 306_000,
        createdAt: new Date().toISOString(),
      });

    beforeAll(async () => {
      if (!new URL(url!).pathname.toLowerCase().includes('test'))
        throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
      lock = new Client({ connectionString: url });
      await lock.connect();
      await lock.query('SELECT pg_advisory_lock($1)', [
        INVENTORY_SCHEMA_TEST_LOCK,
      ]);
      await lock.query('SELECT pg_advisory_lock($1)', [
        CHECKOUT_SCHEMA_TEST_LOCK,
      ]);
      for (const schema of ['checkout', 'inventory']) {
        await lock.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await lock.query(`CREATE SCHEMA ${schema}`);
      }
      checkoutDs = await new DataSource({
        type: 'postgres',
        url,
        schema: 'checkout',
        entities: CHECKOUT_DB.entities as never,
        migrations: CHECKOUT_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
      inventoryDs = await new DataSource({
        type: 'postgres',
        url,
        schema: 'inventory',
        entities: INVENTORY_DB.entities as never,
        migrations: INVENTORY_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
      inventory = new InventoryService(inventoryDs);
      await inventory.inbound({
        variantId: VARIANT,
        warehouseId: await inventory.hqWarehouseId(),
        quantity: 20,
        reason: 'Qabul (test)',
        actorId: '1',
        idempotencyKey: 'in-1',
      });

      const catalog = { send: () => rpc(async () => offer) };
      const inventoryClient = {
        send: (pattern: { cmd: string }, data: Record<string, unknown>) =>
          rpc(async () => {
            if (pattern.cmd === 'inventory.reserve')
              return inventory.reserveAvailable(data as never);
            if (pattern.cmd === 'inventory.release')
              return inventory.release(data as never);
            if (pattern.cmd === 'inventory.commit')
              return inventory.commit(data as never);
            // BE-25 (OMB-2): yig‘ish ro‘yxatidagi yacheyka
            if (pattern.cmd === 'inventory.variant-cells')
              return (data.variantIds as string[]).map((variantId) => ({
                variantId,
                cell: variantId === VARIANT ? 'B-02-1' : null,
              }));
            throw new Error(`kutilmagan ombor so‘rovi: ${pattern.cmd}`);
          }),
      };
      const integration = {
        send: (pattern: { cmd: string }) =>
          rpc(async () => {
            // BE-25: yig‘ish ro‘yxatidagi viloyat va tuman nomlari
            if (pattern.cmd === 'integration.geo.region-tree')
              return [
                {
                  satoCode: '1726',
                  name: 'Toshkent shahri',
                  districts: [
                    { satoCode: '1726262', name: 'Chilonzor tumani' },
                  ],
                },
              ];
            if (pattern.cmd !== 'integration.geo.resolve-address')
              throw new Error(`kutilmagan so‘rov: ${pattern.cmd}`);
            return {
              ok: true,
              regionName: 'Toshkent shahri',
              districtName: 'Chilonzor tumani',
            };
          }),
      };
      const outbox = new OutboxService(checkoutDs.getRepository(OutboxEvent));
      status = new LeadOrderStatusService(
        checkoutDs,
        outbox,
        inventoryClient as never,
      );
      orders = new LeadOrderService(
        checkoutDs,
        outbox,
        status,
        catalog as never,
        inventoryClient as never,
      );
      fulfillment = new FulfillmentService(
        checkoutDs,
        status,
        new ShippingLabelService(),
        integration as never,
        inventoryClient as never,
      );
      parcels = new ElchiParcelEventsService(checkoutDs);
      const quiet = { emit: () => from([undefined]) };
      relay = new CheckoutOutboxRelayService(
        outbox,
        quiet as never,
        quiet as never,
        quiet as never,
        inventoryClient as never,
      );
    });

    afterAll(async () => {
      for (const [ds, schema] of [
        [checkoutDs, 'checkout'],
        [inventoryDs, 'inventory'],
      ] as const)
        if (ds?.isInitialized) {
          await ds.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
          await ds.destroy();
        }
      await lock?.end();
    });

    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    /** Faqat soat suriladi, taymerlar haqiqiy (PostgreSQL ishlayveradi). */
    const clockAt = (iso: string) =>
      jest.useFakeTimers({
        now: new Date(iso),
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });

    it('BE-60 TC1, TC2: 09:00 va 16:30 da tasdiqlangan — ikkalasi darhol bugungi ro‘yxatda; TC3: ertasi kuni — kechikkan', async () => {
      // Toshkent UTC+5: 09:00 = 04:00 UTC, 16:30 = 11:30 UTC
      await orders.onLeadConfirmed(
        confirmed('7001', '2026-12-15T04:00:00Z', 2),
      );
      await orders.onLeadConfirmed(confirmed('7002', '2026-12-15T11:30:00Z'));
      const [first, second] = [await orderOf('7001'), await orderOf('7002')];
      expect(first).toMatchObject({
        pickDate: '2026-12-15',
        taskStatus: 'TO_PICK',
      });
      expect(second).toMatchObject({
        pickDate: '2026-12-15',
        taskStatus: 'TO_PICK',
      });

      // 16:30:05 — kun berilmagan so‘rov (`GET warehouse/pick-list`): ikkalasi ham bor, kechikkan emas
      clockAt('2026-12-15T11:30:05Z');
      const today = await fulfillment.pickList();
      expect(today.date).toBe('2026-12-15');
      expect(today.items.map((item) => [item.orderId, item.overdue])).toEqual([
        [first.id, false],
        [second.id, false],
      ]);
      expect(today.counts).toMatchObject({ toPick: 2, overdue: 0 });
      expect(today.items[0]).toMatchObject({
        orderNumber: `L-${first.id}`,
        sku: 'Q-1',
        barcode: '4780012345678',
        quantity: 2,
        pickedQty: 0,
        // BE-25 (FE-17): yorliqdagi ma’lumot — mijoz, manzil, summa, tasdiq vaqti
        customerName: 'Dilnoza',
        regionName: 'Toshkent shahri',
        districtName: 'Chilonzor tumani',
        deliveryMode: 'CENTER',
        codAmount: 276_000 * 2 + 30_000,
        confirmedAt: '2026-12-15T04:00:00.000Z',
        packedAt: null,
        lines: [{ cell: 'B-02-1', weightKg: 1 }],
        parcel: {
          elchiState: 'PENDING',
          labelReady: false,
          qrCodeToken: null,
        },
      });
      expect(today.items[1]).toMatchObject({
        confirmedAt: '2026-12-15T11:30:00.000Z',
        pickDate: '2026-12-15',
      });

      // ertasi kuni: yig‘ilmay qolganlar — kechikkan
      clockAt('2026-12-16T04:00:00Z');
      const nextDay = await fulfillment.pickList();
      expect(nextDay.date).toBe('2026-12-16');
      expect(nextDay.items.map((item) => [item.orderId, item.overdue])).toEqual(
        [
          [first.id, true],
          [second.id, true],
        ],
      );
      expect(nextDay.counts).toMatchObject({ toPick: 2, overdue: 2 });
    });

    it('TC2: boshqa SKU skanerlandi → 409 WRONG_ITEM va jurnalda; to‘g‘ri skaner — «Yig‘ilmoqda», hamma dona — «Yig‘ildi»', async () => {
      const order = await orderOf('7001');
      await expect(
        fulfillment.scan(order.taskId, 'BOSHQA-SKU', WAREHOUSE),
      ).rejects.toMatchObject({
        status: 409,
        response: { errorCode: ErrorCode.WRONG_ITEM },
      });
      // qadoqlash yopiq: hali yig‘ilmagan
      await expect(
        fulfillment.pack(order.taskId, WAREHOUSE),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        fulfillment.scan(order.taskId, '4780012345678', WAREHOUSE),
      ).resolves.toMatchObject({
        status: 'TO_PICK',
        pickedQty: 1,
        quantity: 2,
      });
      await expect(orderOf('7001')).resolves.toMatchObject({
        status: 'PICKING',
      });
      // shtrix-kod bor — SKU ni qo‘lda terib o‘tkazib bo‘lmaydi; xabarda kutilgan kod yo‘q
      const typed = fulfillment.scan(order.taskId, 'Q-1', WAREHOUSE);
      await expect(typed).rejects.toMatchObject({
        status: 409,
        response: { errorCode: ErrorCode.WRONG_ITEM },
      });
      await typed.catch((error: HttpException) =>
        expect(JSON.stringify(error.getResponse())).not.toContain(
          '4780012345678',
        ),
      );
      await expect(
        fulfillment.scan(order.taskId, ' 4780012345678 ', WAREHOUSE),
      ).resolves.toMatchObject({ status: 'PICKED', pickedQty: 2 });
      await expect(
        fulfillment.scan(order.taskId, '4780012345678', WAREHOUSE),
      ).rejects.toMatchObject({ status: 409 });

      const scans = (await checkoutDs.query(
        `SELECT code, matched, actor_id::text AS actor FROM checkout.fulfillment_scan
        WHERE task_id = $1 ORDER BY id`,
        [order.taskId],
      )) as Array<Record<string, unknown>>;
      expect(scans).toEqual([
        { code: 'BOSHQA-SKU', matched: false, actor: '61' },
        { code: '4780012345678', matched: true, actor: '61' },
        { code: 'Q-1', matched: false, actor: '61' },
        { code: '4780012345678', matched: true, actor: '61' },
      ]);
    });

    it('qadoq: buyurtma «Qadoqlandi»; yorliq Elchi posilkasisiz — 409', async () => {
      const order = await orderOf('7001');
      await expect(
        fulfillment.pack(order.taskId, WAREHOUSE),
      ).resolves.toMatchObject({ status: 'PACKED' });
      await expect(orderOf('7001')).resolves.toMatchObject({
        status: 'PACKED',
        taskStatus: 'PACKED',
      });
      await expect(fulfillment.label(order.id)).rejects.toMatchObject({
        status: 409,
      });
    });

    it('TC3: Elchi posilkasi yaratildi → yorliqda Elchi raqami, QR va operator tasdiqlagan manzil (telefon, viloyat, tuman)', async () => {
      const order = await orderOf('7001');
      await created(order.id, 'tok-7001');
      // takror xabar bir marta ishlanadi
      await parcels.onCreated({
        eventId: `elchi.parcel.created:${order.id}`,
        orderId: order.id,
        shipmentId: '999',
        qrCodeToken: 'boshqa',
        trackingUrl: null,
        toBePaid: 1,
        createdAt: new Date().toISOString(),
      });
      const data = await fulfillment.labelData(order.id);
      expect(data).toMatchObject({
        shipmentId: String(1_251_100 + Number(order.id)),
        qrCodeToken: 'tok-7001',
        senderName: 'Elchi Market',
        buyerName: 'Dilnoza',
        buyerPhone: '+998901234567',
        regionName: 'Toshkent shahri',
        districtName: 'Chilonzor tumani',
        deliveryAddress: 'Chilonzor 5-mavze, 12-uy',
        codAmount: 306_000,
        items: [{ productName: 'Simsiz quloqchin', quantity: 2 }],
      });

      const text = jest.spyOn(PDFDocument.prototype, 'text');
      const pdf = await fulfillment.label(order.id);
      expect(Buffer.from(pdf.base64, 'base64').subarray(0, 5).toString()).toBe(
        '%PDF-',
      );
      const printed = text.mock.calls.map((call) => String(call[0])).join('\n');
      for (const expected of [
        String(1_251_100 + Number(order.id)),
        'tok-7001',
        '+998901234567',
        'Toshkent shahri',
        'Chilonzor 5-mavze, 12-uy',
      ])
        expect(printed).toContain(expected);

      // pick-list: posilka tayyor
      const list = await fulfillment.pickList('2026-12-16');
      expect(
        list.items.find((item) => item.orderId === order.id)?.parcel,
      ).toEqual({
        elchiState: 'CREATED',
        shipmentId: String(1_251_100 + Number(order.id)),
        labelReady: true,
        error: null,
        qrCodeToken: 'tok-7001', // BE-25: yorliqdagi QR — topshirish skani uchun
        // BE-95: bo‘linmagan buyurtma — 1/1
        seq: 1,
        count: 1,
      });
    });

    it('TC4: topshirish akti — tayyor bo‘lmagan posilka bo‘lsa butun akt rad; aks holda aktdagi son = topshirilgan posilkalar, band chiqimga', async () => {
      const first = await orderOf('7001');
      const second = await orderOf('7002');
      // 7002 ni yig‘ib qadoqlaymiz va posilkasini yaratamiz
      await fulfillment.scan(second.taskId, '4780012345678', WAREHOUSE);
      await fulfillment.pack(second.taskId, WAREHOUSE);
      await created(second.id, 'tok-7002');
      // 7003 — qadoqlanmagan
      await orders.onLeadConfirmed(confirmed('7003', '2026-12-16T05:00:00Z'));
      const third = await orderOf('7003');
      await created(third.id, 'tok-7003');

      await expect(
        fulfillment.handover(['tok-7001', 'tok-7003', 'yo‘q'], WAREHOUSE),
      ).rejects.toMatchObject({ status: 409 });
      await expect(orderOf('7001')).resolves.toMatchObject({
        status: 'PACKED',
      });
      const [{ acts }] = (await checkoutDs.query(
        `SELECT COUNT(*)::int AS acts FROM checkout.handover_act`,
      )) as Array<{ acts: number }>;
      expect(acts).toBe(0);

      const act = await fulfillment.handover(
        ['tok-7001', 'tok-7002', 'tok-7001'],
        WAREHOUSE,
      );
      expect(act.parcelCount).toBe(2);
      expect(act.items).toHaveLength(act.parcelCount);
      expect(act.items.map((item) => item.qrCodeToken)).toEqual([
        'tok-7001',
        'tok-7002',
      ]);
      // ombor buyrug‘i outbox’da: relay yetkazadi (har 10 s; testda bir necha o‘tish)
      for (let tick = 0; tick < 5; tick++) await relay.relayPending();
      for (const order of [first, second]) {
        await expect(
          orderOf(order.id === first.id ? '7001' : '7002'),
        ).resolves.toMatchObject({
          status: 'HANDED_TO_ELCHI',
          taskStatus: 'HANDED_OVER',
        });
        // band chiqimga aylandi (BE-16: chiqim topshirishda)
        await expect(
          inventoryDs
            .getRepository(Reservation)
            .findOneByOrFail({ orderRef: order.id }),
        ).resolves.toMatchObject({ status: 'COMMITTED' });
      }
      const [{ handed }] = (await checkoutDs.query(
        `SELECT COUNT(*)::int AS handed FROM checkout.parcel WHERE handover_act_id = $1`,
        [act.id],
      )) as Array<{ handed: number }>;
      expect(handed).toBe(act.parcelCount);
      await expect(fulfillment.act(act.id)).resolves.toEqual(act);
      const pdf = await fulfillment.actPdf(act.id);
      expect(Buffer.from(pdf.base64, 'base64').subarray(0, 5).toString()).toBe(
        '%PDF-',
      );
      // topshirilganlar ro‘yxatdan chiqdi
      const list = await fulfillment.pickList('2026-12-16');
      expect(list.items.map((item) => item.orderId)).toEqual([third.id]);
      // javob yo‘qolib qayta yuborilsa — o‘sha akt (yangi akt yo‘q); faqat bir qismi — rad
      await expect(
        fulfillment.handover(['tok-7002', 'tok-7001'], WAREHOUSE),
      ).resolves.toMatchObject({ id: act.id, parcelCount: 2 });
      await expect(
        fulfillment.handover(['tok-7001'], WAREHOUSE),
      ).rejects.toMatchObject({ status: 409 });
      const [{ total }] = (await checkoutDs.query(
        `SELECT COUNT(*)::int AS total FROM checkout.handover_act`,
      )) as Array<{ total: number }>;
      expect(total).toBe(1);

      // BE-25 (FE-17 «Oldingi aktlar»): ro‘yxat — karta bilan bir xil shakl, yangisi tepada, sahifalab.
      // ID va vaqt tartibi ataylab har xil: `older` — ID kattaroq, vaqti eng eski; `newest` — ID ham, vaqt ham eng
      // katta. [newest, act, older] ni faqat `created_at DESC` beradi (ID bo‘yicha har qanday tartib boshqacha).
      const [older] = (await checkoutDs.query(
        `INSERT INTO checkout.handover_act (parcel_count, created_by, created_at)
         VALUES (1, 9, now() - interval '1 day') RETURNING id::text AS id`,
      )) as Array<{ id: string }>;
      const [newest] = (await checkoutDs.query(
        `INSERT INTO checkout.handover_act (parcel_count, created_by, created_at)
         VALUES (1, 9, now() + interval '1 hour') RETURNING id::text AS id`,
      )) as Array<{ id: string }>;
      try {
        const page = await fulfillment.acts({ page: 1, limit: 20 });
        expect(page).toMatchObject({ total: 3, page: 1, limit: 20 });
        expect(page.items.map((item) => item.id)).toEqual([
          newest.id,
          act.id,
          older.id,
        ]);
        expect(page.items[1]).toEqual(act);
        expect(page.items[2]).toMatchObject({
          parcelCount: 1,
          createdBy: '9',
          items: [],
        });
        await expect(fulfillment.acts({ page: 2, limit: 1 })).resolves.toEqual({
          items: [act],
          total: 3,
          page: 2,
          limit: 1,
        });
        await expect(fulfillment.acts({ page: 3, limit: 1 })).resolves.toEqual({
          items: [await fulfillment.act(older.id)],
          total: 3,
          page: 3,
          limit: 1,
        });
        // RPC to‘g‘ridan chaqirilsa ham chegara: limit ≤ 100, sahifa ≥ 1
        await expect(
          fulfillment.acts({ page: -3, limit: 5_000 }),
        ).resolves.toMatchObject({ page: 1, limit: 100, total: 3 });
        await expect(fulfillment.acts({ page: 9, limit: 20 })).resolves.toEqual(
          { items: [], total: 3, page: 9, limit: 20 },
        );
      } finally {
        await checkoutDs.query(
          `DELETE FROM checkout.handover_act WHERE id = ANY($1::bigint[])`,
          [[older.id, newest.id]],
        );
      }
    });

    it('BE-46 TC3: Elchi tekshiruvi posilkalari — topshirilganlar; yopilgani 14 kun ichida o‘zgargan bo‘lsa; chegara', async () => {
      const check = new ElchiCheckParcelsService(checkoutDs);
      const first = await orderOf('7001');
      const second = await orderOf('7002');
      const shipment = (orderId: string) => String(1_251_100 + Number(orderId));
      // 7003 — Elchi posilkasi bor, lekin topshirilmagan: tekshiruvga kirmaydi
      await expect(check.parcels()).resolves.toEqual({
        parcels: [first, second].map((order) => ({
          orderId: order.id,
          orderNumber: `L-${order.id}`,
          shipmentId: shipment(order.id),
          status: LeadOrderStatus.HANDED_TO_ELCHI,
          codAmount: expect.any(Number),
          productName: 'Simsiz quloqchin',
        })),
        truncated: false,
      });
      const [{ cod }] = (await checkoutDs.query(
        `SELECT cod_amount::text AS cod FROM checkout.parcel WHERE sales_order_id = $1`,
        [first.id],
      )) as Array<{ cod: string }>;
      expect((await check.parcels()).parcels[0].codAmount).toBe(Number(cod));
      await expect(check.parcels({ limit: 1 })).resolves.toMatchObject({
        parcels: [{ orderId: first.id }],
        truncated: true,
      });
      // moliya farq chiqqanlarini qayta o‘qiydi — faqat shu buyurtmalar; noto‘g‘ri ID tashlanadi
      await expect(
        check.parcels({ orderIds: [second.id, 'x', '99999999999999999999'] }),
      ).resolves.toMatchObject({
        parcels: [{ orderId: second.id }],
        truncated: false,
      });
      await expect(check.parcels({ orderIds: ['x'] })).resolves.toEqual({
        parcels: [],
        truncated: false,
      });
      // FE-19 §5: posilka tavsifi — buyurtmaning birinchi tovari va qolgan qatorlar soni « +N»; qatorlar buyurtma
      // bo‘yicha sanaladi (boshqa posilkadagisi ham — moliyadagi `order_fact` bilan bir qoida)
      const productOf = async (orderId: string) =>
        (await check.parcels({ orderIds: [orderId] })).parcels[0]?.productName;
      const [extra] = (await checkoutDs.query(
        `INSERT INTO checkout.sales_order_item
           (parcel_id, product_id, product_name, variant_id, quantity, unit_price, line_total,
            sku, barcode, wholesaler_id)
         SELECT p.id, 43, 'Termos 1 l', 902, 1, 120000, 120000, 'T-1', '4780012345999', 16
           FROM checkout.parcel p WHERE p.sales_order_id = $1
         RETURNING id::text AS id`,
        [second.id],
      )) as Array<{ id: string }>;
      let other: { id: string } | undefined;
      try {
        await expect(productOf(second.id)).resolves.toBe('Simsiz quloqchin +1');
        await expect(productOf(first.id)).resolves.toBe('Simsiz quloqchin');
        const [added] = (await checkoutDs.query(
          `INSERT INTO checkout.parcel (sales_order_id, shop_id, subtotal) VALUES ($1, 16, 0)
           RETURNING id::text AS id`,
          [second.id],
        )) as Array<{ id: string }>;
        other = added;
        await checkoutDs.query(
          `INSERT INTO checkout.sales_order_item
             (parcel_id, product_id, product_name, variant_id, quantity, unit_price, line_total)
           VALUES ($1, 44, 'Choynak', 903, 1, 90000, 90000)`,
          [added.id],
        );
        // Elchi raqamisiz posilka tekshiruvga kirmaydi, lekin uning tovari buyurtma qatori sifatida sanaladi
        const listed = (await check.parcels()).parcels;
        expect(listed.map((parcel) => parcel.orderId)).toEqual([
          first.id,
          second.id,
        ]);
        expect(listed[1].productName).toBe('Simsiz quloqchin +2');

        // P8: ikkinchi posilka ham Elchi’ga topshirildi va buyurtmaning eng kichik ID li qatori («Dazmol») — unda,
        // birinchi posilkadagi «Simsiz quloqchin» dan oldin. Ikkala posilkada bir xil tavsif: buyurtmaning birinchi
        // tovari (`sales_order_item.id` tartibida, posilkadan qat’i nazar) va qolgan qatorlar soni (moliyadagi
        // `order_fact` ham event’dagi `items[0]` — `ORDER BY i.id` buyurtma bo‘yicha)
        const otherShipment = String(1_351_100 + Number(second.id));
        await checkoutDs.query(
          `UPDATE checkout.parcel
              SET elchi_shipment_id = $2,
                  handed_over_at = (SELECT handed_over_at + interval '1 minute' FROM checkout.parcel
                                     WHERE sales_order_id = $3 AND id <> $1)
            WHERE id = $1`,
          [added.id, otherShipment, second.id],
        );
        await checkoutDs.query(
          `INSERT INTO checkout.sales_order_item
             (id, parcel_id, product_id, product_name, variant_id, quantity, unit_price, line_total)
           SELECT MIN(id) - 1, $1, 45, 'Dazmol', 904, 1, 150000, 150000 FROM checkout.sales_order_item`,
          [added.id],
        );
        const both = (await check.parcels()).parcels;
        expect(
          both.map((parcel) => [
            parcel.orderId,
            parcel.shipmentId,
            parcel.productName,
          ]),
        ).toEqual([
          [first.id, shipment(first.id), 'Simsiz quloqchin'],
          [second.id, shipment(second.id), 'Dazmol +3'],
          [second.id, otherShipment, 'Dazmol +3'],
        ]);
        await expect(productOf(second.id)).resolves.toBe('Dazmol +3');

        // F6: tovar nomi (LATERAL) LIMIT dan keyin — faqat qaytadigan qatorlar uchun (3 nomzod, LIMIT 2 → 2 marta)
        const query = jest.spyOn(checkoutDs, 'query');
        await expect(check.parcels({ limit: 1 })).resolves.toMatchObject({
          parcels: [{ orderId: first.id, productName: 'Simsiz quloqchin' }],
          truncated: true,
        });
        const [sql, params] = query.mock.calls[0] as [string, unknown[]];
        query.mockRestore();
        const [
          {
            'QUERY PLAN': [plan],
          },
        ] = (await checkoutDs.query(
          `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, FORMAT JSON) ${sql}`,
          params,
        )) as Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>;
        const nodes: PlanNode[] = [];
        const walk = (node: PlanNode) => {
          nodes.push(node);
          node.Plans?.forEach(walk);
        };
        walk(plan.Plan);
        const has = (node: PlanNode, test: (n: PlanNode) => boolean): boolean =>
          test(node) || (node.Plans ?? []).some((child) => has(child, test));
        // LATERAL ichidagi `ORDER BY i.id` va posilkalar chegarasi (`ORDER BY p.handed_over_at, o.id LIMIT`)
        const byItem = (node: PlanNode) => node['Sort Key']?.join() === 'i.id';
        const parcelLimit = nodes.filter(
          (node) =>
            node['Node Type'] === 'Limit' &&
            has(node, (n) => n['Sort Key']?.[0] === 'p.handed_over_at'),
        );
        expect(parcelLimit).toHaveLength(1);
        expect(has(parcelLimit[0], byItem)).toBe(false);
        // LATERAL ga LIMIT dan o‘tgan 2 qator kiradi (hamma 3 nomzod emas; Memoize bo‘lsa ham shu son)
        const join = nodes.filter(
          (node) => node.Plans?.[1] && has(node.Plans[1], byItem),
        );
        expect(join).toHaveLength(1);
        expect(join[0].Plans![1]['Actual Loops']).toBe(2);
      } finally {
        await checkoutDs.query(
          `DELETE FROM checkout.sales_order_item
            WHERE id = $1 OR parcel_id = $2::bigint`,
          [extra.id, other?.id ?? null],
        );
        if (other)
          await checkoutDs.query(`DELETE FROM checkout.parcel WHERE id = $1`, [
            other.id,
          ]);
      }
      await expect(productOf(second.id)).resolves.toBe('Simsiz quloqchin');
      // yopilgan (pul o‘tkazilgan) buyurtma: 14 kundan eski — chiqadi, yangi — qoladi
      try {
        await checkoutDs.query(
          `UPDATE checkout.sales_order SET status = 'REMITTED', updated_at = now() - interval '20 days' WHERE id = $1`,
          [second.id],
        );
        expect(
          (await check.parcels()).parcels.map((parcel) => parcel.orderId),
        ).toEqual([first.id]);
        await checkoutDs.query(
          `UPDATE checkout.sales_order SET updated_at = now() - interval '2 days' WHERE id = $1`,
          [second.id],
        );
        expect((await check.parcels()).parcels[1]).toMatchObject({
          orderId: second.id,
          status: LeadOrderStatus.REMITTED,
        });
        // rad etilgan — Elchi bozorga qaytargunicha ochiq: 14 kundan eski bo‘lsa ham tekshiriladi
        await checkoutDs.query(
          `UPDATE checkout.sales_order SET status = 'REFUSED', updated_at = now() - interval '40 days' WHERE id = $1`,
          [second.id],
        );
        expect((await check.parcels()).parcels[1]).toMatchObject({
          orderId: second.id,
          status: LeadOrderStatus.REFUSED,
        });
      } finally {
        await checkoutDs.query(
          `UPDATE checkout.sales_order SET status = 'HANDED_TO_ELCHI', updated_at = now() WHERE id = $1`,
          [second.id],
        );
      }
    });

    it('bekor qilingan buyurtma ro‘yxatdan chiqadi; Elchi posilkasi yaratilmasa — sabab ro‘yxatda va yorliqda', async () => {
      const third = await orderOf('7003');
      await status.cancel({
        orderId: third.id,
        reason: 'Mijoz rad etdi',
        actor: { type: LeadOrderActorType.USER, id: '41' },
      });
      await expect(orderOf('7003')).resolves.toMatchObject({
        taskStatus: 'CANCELLED',
      });
      await expect(
        fulfillment.scan(third.taskId, '4780012345678', WAREHOUSE),
      ).rejects.toMatchObject({ status: 409 });
      // bekor qilingan buyurtma yorlig‘i chiqmaydi
      await created(third.id, 'tok-7003b');
      await expect(fulfillment.label(third.id)).rejects.toMatchObject({
        status: 409,
      });
      await parcels.onCancelled({
        eventId: `elchi.parcel.cancelled:${third.id}:1`,
        orderId: third.id,
        shipmentId: '1',
        message: null,
        at: new Date().toISOString(),
      });

      await orders.onLeadConfirmed(confirmed('7004', '2026-12-16T05:00:00Z'));
      const fourth = await orderOf('7004');
      await parcels.onFailed({
        eventId: `elchi.parcel.failed:${fourth.id}:x`,
        orderId: fourth.id,
        reason: 'DISTRICT_NOT_FOUND',
        message: 'Tuman Elchi’da topilmadi',
        at: new Date().toISOString(),
      });
      const list = await fulfillment.pickList('2026-12-16');
      expect(list.items.map((item) => item.orderId)).toEqual([fourth.id]);
      expect(list.items[0].parcel).toMatchObject({
        elchiState: 'FAILED',
        labelReady: false,
        error: 'DISTRICT_NOT_FOUND: Tuman Elchi’da topilmadi',
      });
      await expect(fulfillment.label(fourth.id)).rejects.toMatchObject({
        status: 409,
        response: { message: expect.stringContaining('yaratilmadi') },
      });
    });

    it('admin ro‘yxati va kartasi posilkani parcel jadvalidan ko‘radi (BE-70: eski ko‘rinish yo‘q)', async () => {
      const admin = new SellerOrdersService(checkoutDs);
      const order = await orderOf('7001');
      const card = await admin.adminGetOrder(order.id);
      expect(card.sellerOrders).toHaveLength(1);
      expect(card.sellerOrders[0]).toMatchObject({
        elchiShipmentId: String(1_251_100 + Number(order.id)),
        hasQrToken: true,
      });
      const page = await admin.adminListOrders({ source: 'LANDING' });
      expect(page.items.find((item) => item.id === order.id)).toMatchObject({
        sellersCount: 1,
        shipmentsCount: 1,
      });
    });

    it('buyurtma holati boshqa yo‘l bilan o‘zgarsa (Elchi webhook, BE-21) vazifa ham ergashadi', async () => {
      await orders.onLeadConfirmed(confirmed('7005', '2026-12-16T05:00:00Z'));
      const order = await orderOf('7005');
      const elchi = { type: LeadOrderActorType.ELCHI, id: null };
      for (const to of ['PICKING', 'PACKED'])
        await status.transition({
          orderId: order.id,
          to: to as never,
          actor: elchi,
        });
      await expect(orderOf('7005')).resolves.toMatchObject({
        taskStatus: 'PACKED',
      });
      await status.transition({
        orderId: order.id,
        to: 'HANDED_TO_ELCHI' as never,
        actor: elchi,
      });
      await expect(orderOf('7005')).resolves.toMatchObject({
        taskStatus: 'HANDED_OVER',
      });
      const list = await fulfillment.pickList('2026-12-16');
      expect(list.items.map((item) => item.orderId)).not.toContain(order.id);
    });

    it('admin yorliq partiyasi: lid buyurtmasi o‘z yorlig‘i bilan, tayyor bo‘lmagani sababi bilan', async () => {
      const ready = await orderOf('7001');
      const notReady = await orderOf('7004');
      await expect(
        fulfillment.leadOrderIds([ready.id, notReady.id, '999999', 'x']),
      ).resolves.toEqual([ready.id, notReady.id]);
      const { labels, skipped } = await fulfillment.collectLabels([
        ready.id,
        notReady.id,
      ]);
      expect(labels.map((label) => label.buyerPhone)).toEqual([
        '+998901234567',
      ]);
      expect(skipped).toEqual([
        {
          orderId: notReady.id,
          reason: expect.stringContaining('yaratilmadi'),
        },
      ]);
    });

    it('BE-25: geo va ombor javob bermasa ham ro‘yxat qaytadi — nom va yacheykasiz; posilka tayyor bo‘lsa QR va Elchi summasi', async () => {
      const down = {
        send: () => rpc(async () => Promise.reject(new Error('yo‘q'))),
      };
      const bare = new FulfillmentService(
        checkoutDs,
        status,
        new ShippingLabelService(),
        down as never,
        down as never,
      );
      await orders.onLeadConfirmed(confirmed('7950', '2026-12-15T05:00:00Z'));
      const order = await orderOf('7950');
      await created(order.id, 'qr-7950');
      const item = (await bare.pickList('2026-12-15')).items.find(
        (row) => row.orderId === order.id,
      );
      expect(item).toMatchObject({
        customerName: 'Dilnoza',
        regionName: null,
        districtName: null,
        codAmount: 306_000, // Elchi javobidagi summa — yorliqdagidek
        lines: [{ cell: null, weightKg: 1 }],
        parcel: { labelReady: true, qrCodeToken: 'qr-7950' },
      });
      await checkoutDs.query(
        `UPDATE checkout.fulfillment_task SET status = 'CANCELLED' WHERE order_id = $1`,
        [order.id],
      );
    });

    it('mavjud bo‘lmagan sana — 400 (500 emas)', async () => {
      await expect(fulfillment.pickList('2026-02-30')).rejects.toMatchObject({
        status: 400,
      });
    });

    it('bo‘sh shtrix-kod — SKU bilan yig‘iladi (vazifa qotib qolmaydi)', async () => {
      const saved = offer.barcode;
      offer.barcode = '  ';
      try {
        await orders.onLeadConfirmed(confirmed('7006', '2026-12-16T05:00:00Z'));
      } finally {
        offer.barcode = saved;
      }
      const order = await orderOf('7006');
      await expect(
        fulfillment.scan(order.taskId, 'Q-1', WAREHOUSE),
      ).resolves.toMatchObject({ status: 'PICKED' });
    });

    it('BE-34: ikki tovarli posilka — har tovar o‘z kodi bilan alohida sanaladi; to‘liq yig‘ilgani qayta — 409', async () => {
      await orders.onLeadConfirmed(confirmed('7301', '2026-12-16T05:00:00Z'));
      const order = await orderOf('7301');
      // saytdan ko‘p tovarli buyurtma kabi: posilkaga ikkinchi tovar (bitta dona)
      await checkoutDs.query(
        `INSERT INTO checkout.sales_order_item
           (parcel_id, product_id, product_name, variant_id, quantity, unit_price, line_total,
            sku, barcode, wholesaler_id)
         SELECT p.id, 43, 'Termos 1 l', 902, 1, 120000, 120000, 'T-1', '4780012345999', 16
           FROM checkout.parcel p WHERE p.sales_order_id = $1`,
        [order.id],
      );
      await checkoutDs.query(
        `UPDATE checkout.fulfillment_task SET required_qty = required_qty + 1 WHERE id = $1`,
        [order.taskId],
      );
      // yig‘ish ro‘yxatida posilkaning hamma tovari (birinchisi va jami emas)
      const list = await fulfillment.pickList('2026-12-16');
      expect(
        list.items.find((item) => item.taskId === order.taskId)?.lines,
      ).toEqual([
        expect.objectContaining({
          barcode: '4780012345678',
          quantity: 1,
          pickedQty: 0,
        }),
        expect.objectContaining({
          productName: 'Termos 1 l',
          barcode: '4780012345999',
          quantity: 1,
          pickedQty: 0,
        }),
      ]);
      await expect(
        fulfillment.scan(order.taskId, '4780012345678', WAREHOUSE),
      ).resolves.toMatchObject({
        status: 'TO_PICK',
        pickedQty: 1,
        quantity: 2,
      });
      await expect(
        fulfillment.scan(order.taskId, '4780012345678', WAREHOUSE),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          message: expect.stringContaining('hamma dona yig‘ilgan'),
        }),
      });
      await expect(
        fulfillment.scan(order.taskId, '4780012345999', WAREHOUSE),
      ).resolves.toMatchObject({ status: 'PICKED', pickedQty: 2 });
    });

    it('BE-17: qaytayotgan posilka saralash ro‘yxatida — Elchi raqami va tovarlar bilan', async () => {
      await orders.onLeadConfirmed(confirmed('7201', '2026-12-16T05:00:00Z'));
      const order = await orderOf('7201');
      await created(order.id, 'tok-7201');
      const system = { type: LeadOrderActorType.SYSTEM, id: null };
      for (const to of [
        'PICKING',
        'PACKED',
        'HANDED_TO_ELCHI',
        'IN_TRANSIT',
        'REFUSED',
        'RETURNING',
      ])
        await status.transition({
          orderId: order.id,
          to,
          actor: system,
          reason: null,
        } as never);
      const returns = new WarehouseReturnsService(checkoutDs);
      const listed = (await returns.list()).find(
        (row) => row.orderId === order.id,
      );
      expect(listed).toMatchObject({
        status: 'RETURNING',
        shipmentId: String(1_251_100 + Number(order.id)),
        items: [{ variantId: VARIANT, sku: 'Q-1', quantity: 1 }],
      });
      await expect(returns.info({ orderId: order.id })).resolves.toMatchObject({
        orderId: order.id,
        status: 'RETURNING',
      });
      await expect(returns.info({ orderId: '999999' })).rejects.toMatchObject({
        status: 404,
      });
    });

    it('BE-60: Toshkent yarim tuni — 23:59 dagi tasdiq shu kun ro‘yxatida, 00:00 dagisi yangi kunda', async () => {
      await orders.onLeadConfirmed(confirmed('7601', '2026-12-20T18:59:59Z'));
      await orders.onLeadConfirmed(confirmed('7602', '2026-12-20T19:00:00Z'));
      const [late, early] = [await orderOf('7601'), await orderOf('7602')];
      expect([late.pickDate, early.pickDate]).toEqual([
        '2026-12-20',
        '2026-12-21',
      ]);
      const listed = async () => {
        const page = await fulfillment.pickList();
        return {
          date: page.date,
          tasks: page.items
            .filter((item) => [late.id, early.id].includes(item.orderId))
            .map((item) => [item.orderId, item.overdue]),
        };
      };
      clockAt('2026-12-20T18:59:59.500Z');
      await expect(listed()).resolves.toEqual({
        date: '2026-12-20',
        tasks: [[late.id, false]],
      });
      // UTC da hali 20-dekabr, Toshkentda 21-dekabr
      clockAt('2026-12-20T19:00:01Z');
      await expect(listed()).resolves.toEqual({
        date: '2026-12-21',
        tasks: [
          [late.id, true],
          [early.id, false],
        ],
      });
    });

    it('BE-60 migratsiyasi: ertangi sanali ochiq vazifalar bugunga ko‘chadi; yopilgan, bugungi va kechikkanlar o‘zgarmaydi; takror — hech narsa', async () => {
      await inventory.inbound({
        variantId: VARIANT,
        warehouseId: await inventory.hqWarehouseId(),
        quantity: 10,
        reason: 'Qabul (test)',
        actorId: '1',
        idempotencyKey: 'in-60',
      });
      // [lid, vazifa holati, sana (bugundan farqi), migratsiyadan keyingi farq]
      const cases: Array<[string, string, number, number]> = [
        ['7701', 'TO_PICK', 1, 0],
        ['7702', 'PICKED', 1, 0],
        ['7703', 'PACKED', 1, 0],
        ['7704', 'HANDED_OVER', 1, 1],
        ['7705', 'CANCELLED', 1, 1],
        ['7706', 'TO_PICK', 0, 0],
        ['7707', 'TO_PICK', -1, -1],
      ];
      for (const [leadId] of cases)
        await orders.onLeadConfirmed(
          confirmed(leadId, new Date().toISOString()),
        );
      const taskIds = new Map<string, string>();
      for (const [leadId] of cases)
        taskIds.set(leadId, (await orderOf(leadId)).taskId);

      const migration = new Be60PickDateToday1800000060000();
      // ro‘yxatda (`database.ts`) bor va servis bazasida o‘zi yurgan
      await expect(
        checkoutDs.query(
          `SELECT name FROM checkout.migrations WHERE name = $1`,
          [migration.name],
        ),
      ).resolves.toEqual([{ name: migration.name }]);
      const q = checkoutDs.createQueryRunner();
      // sanalar va migratsiya bitta tranzaksiyada: `now()` bir xil (test yarim tunda ham yiqilmaydi)
      await q.startTransaction();
      let today: string;
      try {
        const shifts = async () => {
          const rows = (await q.query(
            `SELECT id::text AS id, pick_date - (now() AT TIME ZONE 'Asia/Tashkent')::date AS shift
               FROM checkout.fulfillment_task WHERE id = ANY($1::bigint[])`,
            [[...taskIds.values()]],
          )) as Array<{ id: string; shift: number }>;
          return cases.map(([leadId]) => [
            leadId,
            rows.find((row) => row.id === taskIds.get(leadId))!.shift,
          ]);
        };
        const expected = cases.map(([leadId, , , after]) => [leadId, after]);
        // kun — Toshkent bo‘yicha, sessiya vaqt zonasidan qat’i nazar: UTC−12 va UTC+14 dan kamida bittasida sana
        // Toshkentnikidan doim farq qiladi (test istalgan soatda shuni tekshiradi)
        for (const zone of ['Etc/GMT+12', 'Pacific/Kiritimati']) {
          await q.query(`SET LOCAL TIME ZONE '${zone}'`);
          for (const [leadId, taskStatus, shift] of cases)
            await q.query(
              `UPDATE checkout.fulfillment_task
                  SET status = $2::varchar,
                      picked_qty = CASE WHEN $2::varchar IN ('PICKED', 'PACKED', 'HANDED_OVER') THEN required_qty ELSE 0 END,
                      pick_date = (now() AT TIME ZONE 'Asia/Tashkent')::date + $3::int
                WHERE id = $1`,
              [taskIds.get(leadId), taskStatus, shift],
            );
          await migration.up(q);
          await expect(shifts()).resolves.toEqual(expected);
        }

        // takror: bironta qator yangilanmaydi
        await q.query(
          `UPDATE checkout.fulfillment_task SET updated_at = '2020-01-01T00:00:00Z'`,
        );
        await migration.up(q);
        await expect(shifts()).resolves.toEqual(expected);
        await expect(
          q.query(
            `SELECT COUNT(*)::int AS touched FROM checkout.fulfillment_task
              WHERE updated_at <> '2020-01-01T00:00:00Z'`,
          ),
        ).resolves.toEqual([{ touched: 0 }]);
        [{ today }] = (await q.query(
          `SELECT to_char(now() AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS today`,
        )) as Array<{ today: string }>;
        await q.commitTransaction();
      } catch (error) {
        await q.rollbackTransaction();
        throw error;
      } finally {
        await q.release();
      }

      // ko‘chganlar bugungi ro‘yxatda, kechikkan emas; yopilganlar yo‘q
      const page = await fulfillment.pickList(today);
      expect(
        cases.map(([leadId]) => {
          const item = page.items.find(
            (row) => row.taskId === taskIds.get(leadId),
          );
          return [leadId, item ? item.overdue : null];
        }),
      ).toEqual([
        ['7701', false],
        ['7702', false],
        ['7703', false],
        ['7704', null],
        ['7705', null],
        ['7706', false],
        ['7707', true],
      ]);
    });
  },
);
