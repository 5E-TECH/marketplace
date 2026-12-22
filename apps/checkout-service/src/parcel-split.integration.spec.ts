import { HttpException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { defer, from } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CatalogOrderSnapshot,
  CheckoutDeliveryDestination,
  ElchiWebhookDto,
  LeadConfirmedEvent,
  LeadOrderStatus,
  LeadSource,
  OrderStatusChangedEvent,
  OutboxEvent,
  OutboxService,
} from '@app/common';
import { CHECKOUT_DB } from './database';
import { ElchiLeadWebhookService } from './elchi-lead-webhook.service';
import { ElchiParcelEventsService } from './elchi-parcel-events.service';
import { FulfillmentService } from './fulfillment.service';
import { LeadOrderService } from './lead-order.service';
import { LeadOrderStatusService } from './lead-order-status.service';
import { ORDER_SPLIT_WEIGHT_ENV } from './parcel-split';
import { SellerOrdersService } from './seller-orders.service';
import { ShippingLabelService } from './shipping-label.service';
import { INVENTORY_DB } from '../../inventory-service/src/database';
import { InventoryService } from '../../inventory-service/src/inventory.service';
import { Reservation } from '../../inventory-service/src/entities/reservation.entity';
import { splitDelivered } from '../../finance-service/src/ledger/split';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** Boshqa checkout/inventory spec’lari bilan bir xil qulflar (sxemalarni DROP/CREATE qiladi). */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;

const VARIANT = '901';
const WAREHOUSE = { id: '61', role: 'WAREHOUSE' };
/** Sinov chegarasi: 20 kg (EQ-28 javobi hali yo‘q — haqiqiy qiymat sozlamada). */
const TEST_LIMIT_GRAMS = '20000';
const PRICE = 276_000;
const DELIVERY = 30_000;

/**
 * BE-95 (TZ 6.5 BUY-5) haqiqiy PostgreSQL da: og‘ir buyurtma ikki posilkaga bo‘linadi (checkout, haqiqiy inventory,
 * ombor, Elchi posilka xabarlari va webhook). TC1 — ikki posilka va yorliqlar, TC2 — ikkalasi yetkazilganda
 * «Yetkazildi» va taqsimot bir marta.
 */
describeWithPostgres('BE-95 bir buyurtma — ikki posilka (PostgreSQL)', () => {
  let lock: Client | undefined;
  let checkoutDs: DataSource;
  let inventoryDs: DataSource;
  let inventory: InventoryService;
  let orders: LeadOrderService;
  let fulfillment: FulfillmentService;
  let parcels: ElchiParcelEventsService;
  let webhook: ElchiLeadWebhookService;
  let previousLimit: string | undefined;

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
    productName: 'Gantel 6 kg',
    variantId: VARIANT,
    sku: 'G-6',
    barcode: '4780012345678',
    wholesalerId: '15',
    weightGrams: 6_000,
    cpaAvailable: true,
    withdrawn: false,
    basePrice: 140_000,
    recommendedPrice: 251_000,
    approvedPrice: 251_000,
    affiliateFee: 65_000,
    callCenterFee: 10_000,
    hiddenDelivery: 11_000,
    platformService: 25_000,
    delivery: { mode: 'PARTIAL', shown: DELIVERY, elchiTariff: 40_000 },
  };

  const confirmed = (leadId: string, quantity: number): LeadConfirmedEvent => ({
    eventId: randomUUID(),
    leadId,
    source: LeadSource.LANDING,
    streamId: '301',
    affiliateId: '77',
    productId: '42',
    quantity,
    salePrice: PRICE,
    customerName: 'Dilnoza',
    customerPhone: '+998901234567',
    regionSoato: '1726',
    districtSoato: '1726262',
    addressLine: 'Chilonzor 5-mavze, 12-uy',
    whereDeliver: CheckoutDeliveryDestination.CENTER,
    confirmedBy: '41',
    addressConfirmedBy: '41',
    confirmedAt: '2026-12-15T08:55:00Z',
  });

  const orderIdOf = async (leadId: string) =>
    (
      (await checkoutDs.query(
        `SELECT id::text AS id FROM checkout.sales_order WHERE lead_id = $1`,
        [leadId],
      )) as Array<{ id: string }>
    )[0].id;

  const parcelsOf = (orderId: string) =>
    checkoutDs.query(
      `SELECT p.id::text AS id, p.parcel_seq AS seq, p.parcel_count AS count,
                p.subtotal::int AS subtotal, p.cod_amount::int AS cod, p.delivery_fee::int AS "deliveryFee",
                t.id::text AS "taskId", t.required_qty AS "requiredQty",
                (SELECT json_agg(json_build_object('quantity', i.quantity, 'splitOf', i.split_of::text,
                                                   'id', i.id::text) ORDER BY i.id)
                   FROM checkout.sales_order_item i WHERE i.parcel_id = p.id) AS items
           FROM checkout.parcel p
           JOIN checkout.fulfillment_task t ON t.parcel_id = p.id
          WHERE p.sales_order_id = $1
          ORDER BY p.parcel_seq`,
      [orderId],
    ) as Promise<
      Array<{
        id: string;
        seq: number;
        count: number;
        subtotal: number;
        cod: number;
        deliveryFee: number;
        taskId: string;
        requiredQty: number;
        items: Array<{ quantity: number; splitOf: string | null; id: string }>;
      }>
    >;

  const statusOf = async (orderId: string) =>
    (
      (await checkoutDs.query(
        'SELECT status FROM checkout.sales_order WHERE id = $1',
        [orderId],
      )) as Array<{ status: LeadOrderStatus }>
    )[0].status;

  const statusEvents = async (orderId: string) =>
    (
      (await checkoutDs.query(
        `SELECT payload FROM checkout.outbox_event
            WHERE event_type = 'order.status.changed' AND aggregate_id = $1
            ORDER BY id`,
        [orderId],
      )) as Array<{ payload: OrderStatusChangedEvent }>
    ).map((row) => row.payload);

  const shipmentOf = (orderId: string, seq: number) =>
    String(1_251_100 + Number(orderId) * 10 + seq);

  /** Elchi integratsiyasi posilkani yaratdi (BE-20 → BE-19), 2-posilka `parcelSeq` bilan. */
  const created = (orderId: string, seq: number, toBePaid: number | null) =>
    parcels.onCreated({
      eventId: `elchi.parcel.created:${orderId}${seq > 1 ? `:p${seq}` : ''}`,
      orderId,
      ...(seq > 1 ? { parcelSeq: seq } : {}),
      shipmentId: shipmentOf(orderId, seq),
      qrCodeToken: `qr-${orderId}-${seq}`,
      trackingUrl: null,
      toBePaid,
      createdAt: new Date().toISOString(),
    });

  const hook = (
    orderId: string,
    seq: number,
    status: ElchiWebhookDto['status'],
  ): ElchiWebhookDto => ({
    eventId: randomUUID(),
    type: 'shipment.status_changed',
    shipmentId: shipmentOf(orderId, seq),
    externalOrderId: `mp-order:${orderId}${seq > 1 ? `-p${seq}` : ''}`,
    status,
    occurredAt: new Date().toISOString(),
  });

  const scanAll = async (taskId: string, times: number) => {
    for (let i = 0; i < times; i++)
      await fulfillment.scan(taskId, '4780012345678', WAREHOUSE);
  };

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    previousLimit = process.env[ORDER_SPLIT_WEIGHT_ENV];
    process.env[ORDER_SPLIT_WEIGHT_ENV] = TEST_LIMIT_GRAMS;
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
      quantity: 50,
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
          if (pattern.cmd === 'inventory.variant-cells') return [];
          throw new Error(`kutilmagan ombor so‘rovi: ${pattern.cmd}`);
        }),
    };
    const integration = {
      send: (pattern: { cmd: string }) =>
        rpc(async () => {
          if (pattern.cmd === 'integration.geo.region-tree') return [];
          return {
            ok: true,
            regionName: 'Toshkent shahri',
            districtName: 'Chilonzor tumani',
          };
        }),
    };
    const outbox = new OutboxService(checkoutDs.getRepository(OutboxEvent));
    const status = new LeadOrderStatusService(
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
    webhook = new ElchiLeadWebhookService(checkoutDs, outbox, status);
  });

  afterAll(async () => {
    if (previousLimit === undefined) delete process.env[ORDER_SPLIT_WEIGHT_ENV];
    else process.env[ORDER_SPLIT_WEIGHT_ENV] = previousLimit;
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

  it('chegaradan yengil buyurtma — bitta posilka (oldingi xatti-harakat)', async () => {
    // 3 × 6 kg = 18 kg ≤ 20 kg
    await orders.onLeadConfirmed(confirmed('9500', 3));
    const orderId = await orderIdOf('9500');
    expect(await parcelsOf(orderId)).toMatchObject([
      { seq: 1, count: 1, requiredQty: 3, items: [{ quantity: 3 }] },
    ]);
    const [event] = await statusEvents(orderId);
    expect(event.parcels).toBeUndefined();
  });

  it('TC1: chegaradan og‘ir buyurtma → 2 posilka, ikkala yorliqda bitta buyurtma raqami va 1/2, 2/2', async () => {
    // 5 × 6 kg = 30 kg > 20 kg → 3 dona (18 kg) va 2 dona (12 kg)
    await orders.onLeadConfirmed(confirmed('9501', 5));
    const orderId = await orderIdOf('9501');
    const rows = await parcelsOf(orderId);
    expect(rows).toMatchObject([
      {
        seq: 1,
        count: 2,
        subtotal: PRICE * 3,
        deliveryFee: DELIVERY,
        cod: PRICE * 3 + DELIVERY,
        requiredQty: 3,
        items: [{ quantity: 3, splitOf: null }],
      },
      {
        seq: 2,
        count: 2,
        subtotal: PRICE * 2,
        deliveryFee: 0,
        cod: PRICE * 2,
        requiredQty: 2,
        items: [{ quantity: 2, splitOf: rows[0].items[0].id }],
      },
    ]);
    // band — butun buyurtma bo‘yicha bitta (5 dona)
    const reservations = await inventoryDs
      .getRepository(Reservation)
      .find({ where: { orderRef: orderId }, relations: { items: true } });
    expect(
      reservations.map((r) =>
        r.items.reduce((sum, item) => sum + Number(item.quantity), 0),
      ),
    ).toEqual([5]);

    // «Tasdiqlandi»: tovarlar butun buyurtma (moliya uchun bitta qator), posilkalar — Elchi uchun alohida
    const [event] = await statusEvents(orderId);
    expect(event.items).toHaveLength(1);
    expect(event.items[0]).toMatchObject({ quantity: 5 });
    expect(event.codAmount).toBe(PRICE * 5 + DELIVERY);
    expect(event.parcels).toMatchObject([
      {
        seq: 1,
        count: 2,
        codAmount: PRICE * 3 + DELIVERY,
        deliveryCost: DELIVERY,
        items: [{ productId: '42', quantity: 3, weightGrams: 6_000 }],
      },
      {
        seq: 2,
        count: 2,
        codAmount: PRICE * 2,
        deliveryCost: 0,
        items: [{ productId: '42', quantity: 2 }],
      },
    ]);

    // 2-posilka hali yaratilmagan — buyurtma yorlig‘i chiqmaydi (yarmi yopishtirilib adashmasin)
    await created(orderId, 1, PRICE * 3 + DELIVERY);
    await expect(fulfillment.label(orderId)).rejects.toThrow(
      /posilkasi 2\/2 hali yaratilmagan/,
    );
    await created(orderId, 2, null);

    const labels = await fulfillment.labelsData(orderId);
    expect(labels).toMatchObject([
      {
        salesOrderId: orderId,
        shipmentId: shipmentOf(orderId, 1),
        qrCodeToken: `qr-${orderId}-1`,
        parcelSeq: 1,
        parcelCount: 2,
        codAmount: PRICE * 3 + DELIVERY,
        items: [{ quantity: 3 }],
      },
      {
        salesOrderId: orderId,
        shipmentId: shipmentOf(orderId, 2),
        qrCodeToken: `qr-${orderId}-2`,
        parcelSeq: 2,
        parcelCount: 2,
        // Elchi summasi kelmagan — posilka COD i
        codAmount: PRICE * 2,
        items: [{ quantity: 2 }],
      },
    ]);
    const document = await fulfillment.label(orderId);
    expect(document.fileName).toBe('shipments-2.pdf');
    expect(
      Buffer.from(document.base64, 'base64').subarray(0, 4).toString(),
    ).toBe('%PDF');
    // partiya: buyurtma ikkala yorlig‘i bilan
    const batch = await fulfillment.collectLabels([orderId]);
    expect(batch.skipped).toEqual([]);
    expect(batch.labels.map((label) => label.parcelSeq)).toEqual([1, 2]);

    // yig‘ish ro‘yxatida — ikki vazifa, bitta buyurtma raqami
    const list = await fulfillment.pickList('2026-12-15');
    expect(
      list.items
        .filter((item) => item.orderId === orderId)
        .map((item) => [
          item.orderNumber,
          item.quantity,
          `${item.parcel.seq}/${item.parcel.count}`,
          item.codAmount,
        ]),
    ).toEqual([
      [`L-${orderId}`, 3, '1/2', PRICE * 3 + DELIVERY],
      [`L-${orderId}`, 2, '2/2', PRICE * 2],
    ]);
  });

  it('ombor: «Qadoqlandi» va «Elchi’ga topshirildi» ikkala posilka bilan; band chiqimga bir marta', async () => {
    const orderId = await orderIdOf('9501');
    const [first, second] = await parcelsOf(orderId);
    await scanAll(first.taskId, 3);
    await fulfillment.pack(first.taskId, WAREHOUSE);
    expect(await statusOf(orderId)).toBe(LeadOrderStatus.PICKING);
    await scanAll(second.taskId, 2);
    await fulfillment.pack(second.taskId, WAREHOUSE);
    expect(await statusOf(orderId)).toBe(LeadOrderStatus.PACKED);

    await fulfillment.handover([`qr-${orderId}-1`], WAREHOUSE);
    expect(await statusOf(orderId)).toBe(LeadOrderStatus.PACKED);
    const [reservation] = await inventoryDs
      .getRepository(Reservation)
      .find({ where: { orderRef: orderId } });
    expect(reservation.status).toBe('HELD');

    await fulfillment.handover([`qr-${orderId}-2`], WAREHOUSE);
    expect(await statusOf(orderId)).toBe(LeadOrderStatus.HANDED_TO_ELCHI);
    // ombor buyrug‘i commit dan keyin darhol yuboriladi (kutilmaydi) — natijani kutamiz
    let committed = '';
    for (let tick = 0; tick < 40 && committed !== 'COMMITTED'; tick++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      committed = (
        await inventoryDs
          .getRepository(Reservation)
          .findOneByOrFail({ orderRef: orderId })
      ).status;
    }
    expect(committed).toBe('COMMITTED');
    const handovers = (await statusEvents(orderId)).filter(
      (event) => event.status === LeadOrderStatus.HANDED_TO_ELCHI,
    );
    expect(handovers).toHaveLength(1);
  });

  it('TC2: ikkala posilka yetkazildi → buyurtma «Yetkazildi», taqsimot bir marta', async () => {
    const orderId = await orderIdOf('9501');
    // 1-posilka yo‘lda, 2-si hali yo‘q — buyurtma kutadi
    await expect(
      webhook.process(hook(orderId, 1, 'on_the_road')),
    ).resolves.toMatchObject({ result: 'NOOP' });
    expect(await statusOf(orderId)).toBe(LeadOrderStatus.HANDED_TO_ELCHI);
    await expect(
      webhook.process(hook(orderId, 2, 'on_the_road')),
    ).resolves.toMatchObject({ result: 'APPLIED', status: 'IN_TRANSIT' });

    // 1-posilka yetkazildi (va takror xabar) — buyurtma hali «Yo‘lda»
    await expect(
      webhook.process(hook(orderId, 1, 'sold')),
    ).resolves.toMatchObject({ result: 'NOOP' });
    await webhook.process(hook(orderId, 1, 'delivered'));
    expect(await statusOf(orderId)).toBe(LeadOrderStatus.IN_TRANSIT);
    // kech kelgan «yo‘lda» 1-posilkani orqaga surmaydi
    await webhook.process(hook(orderId, 1, 'on_the_road'));

    await expect(
      webhook.process(hook(orderId, 2, 'sold')),
    ).resolves.toMatchObject({ result: 'APPLIED', status: 'DELIVERED' });
    expect(await statusOf(orderId)).toBe(LeadOrderStatus.DELIVERED);
    // takror va kech xabarlar holatni o‘zgartirmaydi
    await webhook.process(hook(orderId, 2, 'sold'));
    await webhook.process(hook(orderId, 1, 'sold'));

    const journal = (await checkoutDs.query(
      `SELECT detail FROM checkout.elchi_webhook_event
          WHERE order_id = $1 AND result = 'NOOP' AND detail LIKE 'bo‘lingan%' LIMIT 1`,
      [orderId],
    )) as unknown[];
    expect(journal).toHaveLength(1);

    // moliya: «Yetkazildi» hodisasi bitta, tovar qatori bo‘linmagan buyurtmadagidek (5 dona) — taqsimot bir marta
    const delivered = (await statusEvents(orderId)).filter(
      (event) => event.status === LeadOrderStatus.DELIVERED,
    );
    expect(delivered).toHaveLength(1);
    expect(delivered[0].items).toMatchObject([{ quantity: 5 }]);
    const lines = splitDelivered(delivered[0]);
    expect(lines.reduce((sum, line) => sum + line.amount, 0)).toBe(0);
    expect(
      lines
        .filter((line) => line.account !== 'COD_CLEARING')
        .reduce((sum, line) => sum + line.amount, 0),
    ).toBe(PRICE * 5);
  });

  it('admin ro‘yxatida bo‘lingan buyurtma bitta qator', async () => {
    const orderId = await orderIdOf('9501');
    const list = (await new SellerOrdersService(checkoutDs).adminListOrders({
      page: 1,
      limit: 100,
    } as never)) as {
      items: Array<{ id: string | number }>;
    };
    expect(
      list.items.filter((item) => String(item.id) === orderId),
    ).toHaveLength(1);
  });

  it('TC3 (checkout): takroriy «posilka yaratildi» xabari posilkani o‘zgartirmaydi, uchinchi posilka yo‘q', async () => {
    const orderId = await orderIdOf('9501');
    await created(orderId, 2, null);
    const rows = await parcelsOf(orderId);
    expect(rows.map((row) => row.seq)).toEqual([1, 2]);
  });
});
