import { HttpException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { defer, from } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CatalogOrderSnapshot,
  CheckoutDeliveryDestination,
  DeliveryKind,
  elchiTariffFor,
  ErrorCode,
  LEAD_ORDER_RPC,
  LeadConfirmedEvent,
  LeadConfirmedVia,
  LeadOrderActorType,
  LeadOrderStatus,
  LeadSource,
  OrderStatusChangedEvent,
  OutboxEvent,
  OutboxService,
  TZ_DEFAULT_ELCHI_TARIFF,
} from '@app/common';
import { CHECKOUT_DB } from './database';
import { LeadOrderService } from './lead-order.service';
import { LeadOrderStatusService } from './lead-order-status.service';
import { CheckoutOutboxRelayService } from './checkout-outbox-relay.service';
import { SellerOrdersService } from './seller-orders.service';
import { LeadReturnService } from './lead-return.service';
import { ReturnPhotoService } from './return-photo.service';
import { ReturnRequestQueryService } from './return-request-query.service';
import { INVENTORY_DB } from '../../inventory-service/src/database';
import { InventoryService } from '../../inventory-service/src/inventory.service';
import { ReservationSweeperService } from '../../inventory-service/src/reservation-sweeper.service';
import { splitDelivered } from '../../finance-service/src/ledger/split';
import {
  ParcelService,
  fiscalProblem,
} from '../../elchi-integration/src/parcel.service';
import { Reservation } from '../../inventory-service/src/entities/reservation.entity';
import { Stock } from '../../inventory-service/src/entities/stock.entity';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inventory spec’lari bilan bir xil (inventory sxemasini DROP/CREATE qiladi). */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
/** checkout sxemasini DROP/CREATE qiladigan spec’lar ketma-ket. */
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;

const PRODUCT = '42';
const VARIANT = '901';
/** BE-34: saytdan ko‘p tovarli buyurtma — ikkinchi tovar, boshqa optovikniki. */
const PRODUCT2 = '43';
const VARIANT2 = '902';
const ACTOR = {
  type: LeadOrderActorType.USER,
  id: '41',
  role: 'OPERATOR_LEAD',
};

/**
 * BE-18 haqiqiy PostgreSQL da: checkout (hamma migratsiya) va HAQIQIY inventory servisi (HQ ombor, BE-16).
 * Katalog — namuna (narx nusxasi TZ 2.5 misoli: tasdiqlangan 251 000, sahifa narxi 276 000).
 */
describeWithPostgres('BE-18 liddan buyurtma (PostgreSQL)', () => {
  let lock: Client | undefined;
  let checkoutDs: DataSource;
  let inventoryDs: DataSource;
  let inventory: InventoryService;
  let orders: LeadOrderService;
  let status: LeadOrderStatusService;
  let admin: SellerOrdersService;
  let catalogDown = false;
  /** Ombor umuman javob bermaydi. */
  let inventoryDown = false;
  /** Band qilinadi, lekin javob yo‘qoladi (504). */
  let loseReserveReply = false;
  let relay: CheckoutOutboxRelayService;
  let offer: CatalogOrderSnapshot;
  let offer2: CatalogOrderSnapshot;
  /** BE-110: so‘rovda `repeat: true` bo‘lsa katalog qaytaradigan takroriy narx taklifi (undefined — maydon yo‘q). */
  let repeatQuote: CatalogOrderSnapshot['repeat'];
  const catalogCalls: unknown[] = [];
  const inventoryCalls: Array<{ cmd: string; data: Record<string, unknown> }> =
    [];

  /** RMQ orqali kelgandek: servis xatosi `{statusCode, message, errorCode}` bo‘lib qaytadi (RpcHttpExceptionFilter). */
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

  const baseOffer = (weightGrams = 1_000): CatalogOrderSnapshot => ({
    productId: PRODUCT,
    productName: 'Simsiz quloqchin',
    variantId: VARIANT,
    sku: 'Q-1',
    barcode: '4780012345678',
    wholesalerId: '15',
    weightGrams,
    cpaAvailable: true,
    withdrawn: false,
    basePrice: 140_000,
    recommendedPrice: 251_000,
    approvedPrice: 251_000,
    affiliateFee: 65_000,
    callCenterFee: 10_000,
    hiddenDelivery: 11_000,
    platformService: 25_000,
    // FE-26: tanlanmagan tur (eshikkacha) — katalog nusxasidan
    delivery: {
      mode: 'PARTIAL',
      shown: 30_000,
      elchiTariff: 40_000,
      shownOther: 50_000,
    },
    fiscal: {
      mxikCode: '03304001001000000',
      packageCode: '1500012',
      wholesalerTin: '305123456',
    },
  });

  const confirmed = (
    over: Partial<LeadConfirmedEvent> = {},
  ): LeadConfirmedEvent => ({
    eventId: randomUUID(),
    leadId: '5001',
    source: LeadSource.LANDING,
    streamId: '301',
    affiliateId: '77',
    productId: PRODUCT,
    quantity: 1,
    salePrice: 276_000,
    customerName: 'Dilnoza',
    customerPhone: '+998901234567',
    regionSoato: '1726',
    districtSoato: '1726262',
    addressLine: 'Chilonzor 5-mavze, 12-uy',
    whereDeliver: CheckoutDeliveryDestination.CENTER,
    confirmedBy: '41',
    addressConfirmedBy: '41',
    confirmedAt: new Date().toISOString(),
    ...over,
  });

  const orderOfLead = async (leadId: string) =>
    (
      (await checkoutDs.query(
        `SELECT id::text, status, delivery_address AS "deliveryAddress",
                customer_phone AS "customerPhone", customer_id AS "customerId",
                source, lead_id::text AS "leadId", stream_id::text AS "streamId",
                affiliate_id::text AS "affiliateId", wholesaler_id::text AS "wholesalerId",
                delivery_shown::int AS "deliveryShown", delivery_cost::int AS "deliveryCost",
                delivery_shown_other::int AS "deliveryShownOther",
                weight_grams AS "weightGrams", cod_amount::int AS "codAmount",
                total_amount::int AS "totalAmount"
           FROM checkout.sales_order WHERE lead_id = $1`,
        [leadId],
      )) as Array<Record<string, unknown>>
    )[0];

  const outboxOf = async (eventType: string, aggregateId: string) =>
    (await checkoutDs.getRepository(OutboxEvent).find({
      where: { eventType, aggregateId },
      order: { id: 'ASC' },
    })) as OutboxEvent[];

  const reservationOf = (orderRef: string) =>
    inventoryDs.getRepository(Reservation).findOneByOrFail({ orderRef });

  const stockRow = async () => {
    const hq = await inventory.hqWarehouseId();
    return inventoryDs
      .getRepository(Stock)
      .findOneByOrFail({ variantId: VARIANT, warehouseId: hq });
  };

  const inbound = async (quantity: number, key: string) =>
    inventory.inbound({
      variantId: VARIANT,
      warehouseId: await inventory.hqWarehouseId(),
      quantity,
      reason: 'Qabul (test)',
      actorId: '1',
      idempotencyKey: key,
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

    const catalog = {
      send: (pattern: { cmd: string }, data: Record<string, unknown>) =>
        rpc(async () => {
          catalogCalls.push({ pattern, data });
          if (catalogDown)
            throw new HttpException('katalog javob bermadi', 503);
          if (pattern.cmd === LEAD_ORDER_RPC.CATALOG_SNAPSHOT_MANY) {
            const kind =
              data.whereDeliver === 'ADDRESS'
                ? DeliveryKind.ADDRESS
                : DeliveryKind.CENTER;
            const lines = data.items as Array<{
              productId: string;
              quantity: number;
            }>;
            const snapshots = lines.map((line) =>
              line.productId === PRODUCT
                ? data.repeat === true && repeatQuote !== undefined
                  ? { ...offer, repeat: repeatQuote }
                  : offer
                : line.productId === PRODUCT2
                  ? offer2
                  : null,
            );
            if (snapshots.some((snap) => !snap))
              return { items: snapshots, delivery: null };
            const weight = lines.reduce(
              (sum, line, index) =>
                sum + snapshots[index]!.weightGrams * line.quantity,
              0,
            );
            const tariff = elchiTariffFor(
              TZ_DEFAULT_ELCHI_TARIFF,
              weight,
              kind,
            );
            // eng og‘ir bir donaning tarifi (ikkalasi ham «qisman», ko‘rinadigan 30 000)
            const unitTariff = Math.max(
              ...snapshots.map((snap) =>
                elchiTariffFor(
                  TZ_DEFAULT_ELCHI_TARIFF,
                  snap!.weightGrams,
                  kind,
                ),
              ),
            );
            return {
              items: snapshots,
              delivery: {
                mode: 'PARTIAL',
                shown: Math.min(tariff, 30_000 + (tariff - unitTariff)),
                elchiTariff: tariff,
              },
            };
          }
          if (pattern.cmd !== LEAD_ORDER_RPC.CATALOG_SNAPSHOT)
            throw new Error(`kutilmagan katalog so‘rovi: ${pattern.cmd}`);
          const quantity = Number(data.quantity);
          const kind =
            data.whereDeliver === 'ADDRESS'
              ? DeliveryKind.ADDRESS
              : DeliveryKind.CENTER;
          const tariff = elchiTariffFor(
            TZ_DEFAULT_ELCHI_TARIFF,
            offer.weightGrams * quantity,
            kind,
          );
          const unitTariff = elchiTariffFor(
            TZ_DEFAULT_ELCHI_TARIFF,
            offer.weightGrams,
            kind,
          );
          return {
            ...offer,
            ...(data.repeat === true && repeatQuote !== undefined
              ? { repeat: repeatQuote }
              : {}),
            delivery: {
              ...offer.delivery,
              elchiTariff: tariff,
              shown: Math.min(tariff, 30_000 + (tariff - unitTariff)),
            },
          };
        }),
    };
    const inventoryClient = {
      send: (pattern: { cmd: string }, data: Record<string, unknown>) =>
        rpc(async () => {
          inventoryCalls.push({ cmd: pattern.cmd, data });
          if (inventoryDown)
            throw new HttpException('ombor javob bermadi', 504);
          if (pattern.cmd === 'inventory.reserve') {
            const reserved = await inventory.reserveAvailable(data as never);
            if (loseReserveReply)
              throw new HttpException('javob yo‘qoldi', 504);
            return reserved;
          }
          if (pattern.cmd === 'inventory.release')
            return inventory.release(data as never);
          if (pattern.cmd === 'inventory.commit')
            return inventory.commit(data as never);
          throw new Error(`kutilmagan ombor so‘rovi: ${pattern.cmd}`);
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
    admin = new SellerOrdersService(checkoutDs);
    const quiet = { emit: () => from([undefined]) };
    relay = new CheckoutOutboxRelayService(
      outbox,
      quiet as never,
      quiet as never,
      quiet as never,
      inventoryClient as never,
    );
    await inbound(10, 'in-1');
  });

  beforeEach(() => {
    offer = baseOffer();
    offer2 = {
      ...baseOffer(2_000),
      productId: PRODUCT2,
      productName: 'Termos 1 l',
      variantId: VARIANT2,
      sku: 'T-1',
      barcode: '4780012345999',
      wholesalerId: '16',
      approvedPrice: 120_000,
      recommendedPrice: 120_000,
      basePrice: 60_000,
      affiliateFee: 25_000,
      callCenterFee: 10_000,
      hiddenDelivery: 11_000,
      platformService: 14_000,
    };
    catalogDown = false;
    inventoryDown = false;
    loseReserveReply = false;
    repeatQuote = undefined;
  });

  const makeDue = (leadId: string) =>
    checkoutDs.query(
      `UPDATE checkout.lead_order_request SET next_attempt_at = now() - interval '1 second' WHERE lead_id = $1`,
      [leadId],
    );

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

  it('TC1/TC0/TC11: lid tasdiqlandi → 1 s ichida buyurtma: narx nusxasi, tasdiqlangan manzil, sahifa va sotuvchi', async () => {
    const started = Date.now();
    const event = confirmed();
    await expect(orders.onLeadConfirmed(event)).resolves.toMatchObject({
      accepted: true,
    });
    expect(Date.now() - started).toBeLessThan(1_000);

    const order = await orderOfLead('5001');
    expect(order).toMatchObject({
      status: LeadOrderStatus.CONFIRMED,
      source: LeadSource.LANDING,
      leadId: '5001',
      streamId: '301',
      affiliateId: '77',
      wholesalerId: '15',
      customerId: null,
      // manzilda telefon yo‘q — alohida ustunda
      deliveryAddress: 'Chilonzor 5-mavze, 12-uy',
      customerPhone: '+998901234567',
      deliveryShown: 30_000,
      deliveryShownOther: 50_000,
      deliveryCost: 40_000,
      weightGrams: 1_000,
      codAmount: 306_000,
      totalAmount: 306_000,
    });
    expect(String(order.deliveryAddress)).not.toContain('+998');

    const [item] = (await checkoutDs.query(
      `SELECT i.unit_price::int AS "salePrice", i.approved_price::int AS "approvedPrice",
              i.base_price::int AS "basePrice", i.markup::int AS markup,
              i.variant_id::text AS "variantId", i.sku, i.mxik_code AS "mxikCode",
              i.package_code AS "packageCode", i.wholesaler_tin AS "wholesalerTin"
         FROM checkout.sales_order_item i
         JOIN checkout.parcel s ON s.id = i.parcel_id
        WHERE s.sales_order_id = $1`,
      [order.id],
    )) as Array<Record<string, unknown>>;
    // TC11: tasdiqlangan narx, bazaviy narx va ustama 25 000 alohida (TZ 2.5 misoli)
    expect(item).toEqual({
      salePrice: 276_000,
      approvedPrice: 251_000,
      basePrice: 140_000,
      markup: 25_000,
      variantId: VARIANT,
      sku: 'Q-1',
      // BE-41: chek nusxasi — buyurtma paytidagi kodlar va optovik STIR i
      mxikCode: '03304001001000000',
      packageCode: '1500012',
      wholesalerTin: '305123456',
    });

    const [created] = await outboxOf('order.status.changed', String(order.id));
    const payload = created.payload as unknown as OrderStatusChangedEvent;
    expect(payload).toMatchObject({
      orderId: order.id,
      orderNumber: `L-${String(order.id)}`,
      leadId: '5001',
      source: 'LANDING',
      streamId: '301',
      affiliateId: '77',
      wholesalerId: '15',
      status: 'CONFIRMED',
      previousStatus: null,
      recipient: {
        name: 'Dilnoza',
        phone: '+998901234567',
        regionSoato: '1726',
        districtSoato: '1726262',
        addressLine: 'Chilonzor 5-mavze, 12-uy',
        whereDeliver: 'CENTER',
      },
      items: [
        {
          productId: PRODUCT,
          wholesalerId: '15',
          sku: 'Q-1',
          quantity: 1,
          weightGrams: 1_000,
          approvedPrice: 251_000,
          basePrice: 140_000,
          salePrice: 276_000,
          split: {
            affiliateFee: 65_000,
            callCenterFee: 10_000,
            hiddenDelivery: 11_000,
            platformService: 25_000,
          },
          fiscal: {
            mxikCode: '03304001001000000',
            packageCode: '1500012',
            wholesalerTin: '305123456',
          },
        },
      ],
      delivery: { mode: 'PARTIAL', cost: 30_000, elchiTariff: 40_000 },
      codAmount: 306_000,
      parcel: null,
    });
    // BE-81: tasdiqlagan operator va lid tasdiqlangan payt (buyurtma yaratilgan payt emas)
    const [request] = (await checkoutDs.query(
      `SELECT payload->>'confirmedAt' AS at FROM checkout.lead_order_request WHERE order_id = $1`,
      [order.id],
    )) as Array<{ at: string }>;
    expect(payload).toMatchObject({
      confirmedBy: '41',
      confirmedAt: request.at,
    });
    // shartnoma: Elchi integratsiyasi (BE-20) shu hodisadan posilka yaratadi — tekshiruvidan o‘tadi
    const parcels = Object.create(ParcelService.prototype) as {
      invalidReason(event: OrderStatusChangedEvent): string | null;
    };
    expect(parcels.invalidReason(payload)).toBeNull();
    // BE-41 TC3: qisman rejim — chek jami (276 000 + ko‘rinadigan yetkazish 30 000) = COD = sotuvchi sahifasidagi jami
    expect(fiscalProblem(payload)).toBeNull();

    // band — HQ dan, muddatsiz (TC8 asosi)
    const reserve = inventoryCalls.find((c) => c.cmd === 'inventory.reserve');
    expect(reserve?.data).not.toHaveProperty('ttlMs');
    await expect(reservationOf(String(order.id))).resolves.toMatchObject({
      status: 'HELD',
      expiresAt: null,
    });
  });

  it('TC0: narx keyin o‘zgarsa ham buyurtma narxi va sahifa/sotuvchi o‘zgarmaydi', async () => {
    offer = { ...baseOffer(), approvedPrice: 260_000, basePrice: 150_000 };
    const order = await orderOfLead('5001');
    const result = await status.transition({
      orderId: String(order.id),
      to: LeadOrderStatus.PICKING,
      actor: ACTOR,
    });
    expect(result).toMatchObject({ status: 'PICKING', idempotent: false });
    const events = await outboxOf('order.status.changed', String(order.id));
    const picking = events[events.length - 1]
      .payload as unknown as OrderStatusChangedEvent;
    expect(picking).toMatchObject({
      previousStatus: 'CONFIRMED',
      status: 'PICKING',
      streamId: '301',
      affiliateId: '77',
    });
    expect(picking.items[0]).toMatchObject({
      approvedPrice: 251_000,
      basePrice: 140_000,
      salePrice: 276_000,
    });
  });

  it('BE-100 TC1 (NRX-10): bazaviy narx 140 000 → 150 000 tasdiqlandi — yangi lid buyurtmasi yangi narxda, avvalgisi eski narxda', async () => {
    // catalog nusxasi BE-100 tasdig‘idan keyin (`base-price-request.integration.spec`): bazaviy — yangi, mijoz narxi
    // o‘zgarmagan, platforma xizmati 10 000 ga kam
    offer = { ...baseOffer(), basePrice: 150_000, platformService: 15_000 };
    await orders.onLeadConfirmed(confirmed({ leadId: '5100' }));
    const itemOf = async (leadId: string) =>
      (
        (await checkoutDs.query(
          `SELECT i.base_price::int AS "basePrice", i.approved_price::int AS "approvedPrice",
                  i.unit_price::int AS "salePrice"
             FROM checkout.sales_order_item i
             JOIN checkout.parcel s ON s.id = i.parcel_id
             JOIN checkout.sales_order o ON o.id = s.sales_order_id
            WHERE o.lead_id = $1`,
          [leadId],
        )) as Array<Record<string, number>>
      )[0];
    await expect(itemOf('5100')).resolves.toEqual({
      basePrice: 150_000,
      approvedPrice: 251_000,
      salePrice: 276_000,
    });
    await expect(itemOf('5001')).resolves.toEqual({
      basePrice: 140_000,
      approvedPrice: 251_000,
      salePrice: 276_000,
    });
    const fresh = await orderOfLead('5100');
    const [created] = await outboxOf('order.status.changed', String(fresh.id));
    expect(
      (created.payload as unknown as OrderStatusChangedEvent).items[0],
    ).toMatchObject({
      basePrice: 150_000,
      split: { platformService: 15_000 },
    });
  });

  it('TC6: takroriy hodisa (va shu lidga yangi hodisa) → ikkinchi buyurtma yo‘q', async () => {
    const event = confirmed({ leadId: '5002' });
    await orders.onLeadConfirmed(event);
    await expect(orders.onLeadConfirmed(event)).resolves.toEqual({
      accepted: false,
    });
    await expect(
      orders.onLeadConfirmed(confirmed({ leadId: '5002' })),
    ).resolves.toEqual({ accepted: false });
    const [{ count }] = (await checkoutDs.query(
      `SELECT COUNT(*)::int AS count FROM checkout.sales_order WHERE lead_id = 5002`,
    )) as Array<{ count: number }>;
    expect(count).toBe(1);
    const reservations = await inventoryDs
      .getRepository(Reservation)
      .countBy({ orderRef: String((await orderOfLead('5002')).id) });
    expect(reservations).toBe(1);
  });

  it('TC8: tasdiqdan 31 daqiqa keyin band saqlangan — sweeper bo‘shatmadi', async () => {
    const order = await orderOfLead('5002');
    const sweeper = new ReservationSweeperService(
      inventoryDs.getRepository(Reservation),
      inventory,
    );
    await sweeper.sweepExpired(new Date(Date.now() + 31 * 60_000));
    await expect(reservationOf(String(order.id))).resolves.toMatchObject({
      status: 'HELD',
    });
  });

  it('TC3: «Tasdiqlandi» da sabab bilan bekor → «Bekor qilindi», band darhol bo‘shadi, hodisa Elchi integratsiyasiga', async () => {
    const order = await orderOfLead('5002');
    const before = await stockRow();
    await expect(
      status.cancel({ orderId: String(order.id), reason: '', actor: ACTOR }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      status.cancel({
        orderId: String(order.id),
        reason: 'Mijoz fikridan qaytdi',
        actor: ACTOR,
      }),
    ).resolves.toMatchObject({ status: 'CANCELLED', idempotent: false });
    await expect(reservationOf(String(order.id))).resolves.toMatchObject({
      status: 'RELEASED',
    });
    await expect(stockRow()).resolves.toMatchObject({
      quantityReserved: before.quantityReserved - 1,
      quantityOnHand: before.quantityOnHand,
    });
    const events = await outboxOf('order.status.changed', String(order.id));
    expect(
      (events[events.length - 1].payload as unknown as OrderStatusChangedEvent)
        .status,
    ).toBe('CANCELLED');
    // takroriy bekor — idempotent
    await expect(
      status.cancel({
        orderId: String(order.id),
        reason: 'Takror',
        actor: ACTOR,
      }),
    ).resolves.toMatchObject({ idempotent: true });
  });

  it('TC2/TC4: Elchi’ga topshirishda band chiqimga aylanadi; topshirilgandan keyin bekor va «Yetkazildi → Yo‘lda» — rad va jurnalda', async () => {
    const order = await orderOfLead('5001'); // PICKING da
    const id = String(order.id);
    const before = await stockRow();
    await status.transition({
      orderId: id,
      to: LeadOrderStatus.PACKED,
      actor: ACTOR,
    });
    await status.transition({
      orderId: id,
      to: LeadOrderStatus.HANDED_TO_ELCHI,
      actor: ACTOR,
    });
    await expect(reservationOf(id)).resolves.toMatchObject({
      status: 'COMMITTED',
    });
    await expect(stockRow()).resolves.toMatchObject({
      quantityOnHand: before.quantityOnHand - 1,
      quantityReserved: before.quantityReserved - 1,
    });

    // TC4: topshirilgan buyurtmani bekor qilib bo‘lmaydi
    await expect(
      status.cancel({ orderId: id, reason: 'Kech qoldi', actor: ACTOR }),
    ).rejects.toMatchObject({ status: 409 });

    const elchi = { type: LeadOrderActorType.ELCHI, id: null };
    await status.transition({
      orderId: id,
      to: LeadOrderStatus.IN_TRANSIT,
      actor: elchi,
    });
    await status.transition({
      orderId: id,
      to: LeadOrderStatus.DELIVERED,
      actor: elchi,
    });
    // TC2: orqaga — rad
    await expect(
      status.transition({
        orderId: id,
        to: LeadOrderStatus.IN_TRANSIT,
        actor: elchi,
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: { errorCode: ErrorCode.INVALID_STATE },
    });
    const journal = (await checkoutDs.query(
      `SELECT from_status AS "from", to_status AS "to", accepted, actor_type AS "actorType"
         FROM checkout.order_status_history WHERE order_id = $1 ORDER BY id`,
      [id],
    )) as Array<Record<string, unknown>>;
    expect(journal).toEqual([
      { from: null, to: 'CONFIRMED', accepted: true, actorType: 'SYSTEM' },
      { from: 'CONFIRMED', to: 'PICKING', accepted: true, actorType: 'USER' },
      { from: 'PICKING', to: 'PACKED', accepted: true, actorType: 'USER' },
      {
        from: 'PACKED',
        to: 'HANDED_TO_ELCHI',
        accepted: true,
        actorType: 'USER',
      },
      {
        from: 'HANDED_TO_ELCHI',
        to: 'CANCELLED',
        accepted: false,
        actorType: 'USER',
      },
      {
        from: 'HANDED_TO_ELCHI',
        to: 'IN_TRANSIT',
        accepted: true,
        actorType: 'ELCHI',
      },
      {
        from: 'IN_TRANSIT',
        to: 'DELIVERED',
        accepted: true,
        actorType: 'ELCHI',
      },
      {
        from: 'DELIVERED',
        to: 'IN_TRANSIT',
        accepted: false,
        actorType: 'ELCHI',
      },
    ]);
    await expect(orderOfLead('5001')).resolves.toMatchObject({
      status: 'DELIVERED',
    });
    // shartnoma: moliya (BE-22) «Yetkazildi» hodisasidan taqsimot yozadi (ikki tomonlama, jami 0)
    const events = await outboxOf('order.status.changed', id);
    const delivered = events[events.length - 1]
      .payload as unknown as OrderStatusChangedEvent;
    expect(delivered.status).toBe('DELIVERED');
    const lines = splitDelivered(delivered);
    expect(lines.reduce((sum, line) => sum + line.amount, 0)).toBe(0);
    const amount = (kind: string) =>
      lines.find((line) => line.lineKind === kind)?.amount;
    expect(amount('COD_RECEIVABLE')).toBe(-276_000);
    // TZ 2.5 misoli: ustama 25 000 dan sotuvchiga 85% — 21 250
    expect(amount('AFFILIATE_MARKUP')).toBe(21_250);
    expect(amount('WHOLESALER_BASE')).toBe(140_000);
  });

  it('TC9: oxirgi dona boshqa buyurtmaga band → buyurtma yo‘q, order.create-failed ketdi, «tasdiqlandi» hodisasi yo‘q', async () => {
    const free = await stockRow();
    const available = free.quantityOnHand - free.quantityReserved;
    // qoldiqni bitta donagacha band qilamiz va oxirgisini boshqa lid oladi
    await orders.onLeadConfirmed(
      confirmed({ leadId: '5003', quantity: available - 1 }),
    );
    await orders.onLeadConfirmed(confirmed({ leadId: '5004' }));
    expect(await orderOfLead('5004')).toBeDefined();

    await expect(
      orders.onLeadConfirmed(confirmed({ leadId: '5005' })),
    ).resolves.toMatchObject({ accepted: true });
    expect(await orderOfLead('5005')).toBeUndefined();
    const [request] = (await checkoutDs.query(
      `SELECT status, failure_reason AS reason FROM checkout.lead_order_request WHERE lead_id = 5005`,
    )) as Array<Record<string, unknown>>;
    expect(request).toEqual({ status: 'FAILED', reason: 'OUT_OF_STOCK' });
    const [failed] = await outboxOf('order.create-failed', '5005');
    expect(failed.payload).toMatchObject({
      leadId: '5005',
      reason: 'OUT_OF_STOCK',
    });

    // qoldiq kelgach lid qayta tasdiqlansa — yangi so‘rov, buyurtma yaratiladi
    await inbound(5, 'in-2');
    await orders.onLeadConfirmed(confirmed({ leadId: '5005' }));
    await expect(orderOfLead('5005')).resolves.toMatchObject({
      status: 'CONFIRMED',
    });
  });

  it('TC5: 4,2 kg → Elchi tarifi 48 000 (3 kg dan og‘ir — qayta hisoblanadi)', async () => {
    offer = baseOffer(4_200);
    await orders.onLeadConfirmed(confirmed({ leadId: '5006' }));
    await expect(orderOfLead('5006')).resolves.toMatchObject({
      weightGrams: 4_200,
      deliveryCost: 48_000,
      // bir donaning o‘zi 4,2 kg: tarif farqi tovar narxida yashirilgan (BE-09), mijoz 30 000 ko‘radi
      deliveryShown: 30_000,
      codAmount: 306_000,
    });
  });

  it('BUY-4: jami og‘irlik 3 kg dan oshsa (2 × 2 kg) — mijozga ko‘rinadigan yetkazish ham oshadi', async () => {
    offer = baseOffer(2_000);
    await orders.onLeadConfirmed(confirmed({ leadId: '5010', quantity: 2 }));
    await expect(orderOfLead('5010')).resolves.toMatchObject({
      weightGrams: 4_000,
      deliveryCost: 44_000,
      // 30 000 + (44 000 − 40 000)
      deliveryShown: 34_000,
      codAmount: 2 * 276_000 + 34_000,
    });
  });

  it('katalog javob bermasa — so‘rov qoladi va keyin buyurtma yaratiladi (lid yo‘qolmaydi)', async () => {
    catalogDown = true;
    await orders.onLeadConfirmed(confirmed({ leadId: '5007' }));
    expect(await orderOfLead('5007')).toBeUndefined();
    const [pending] = (await checkoutDs.query(
      `SELECT status, attempts FROM checkout.lead_order_request WHERE lead_id = 5007`,
    )) as Array<Record<string, unknown>>;
    expect(pending).toEqual({ status: 'PENDING', attempts: 1 });

    catalogDown = false;
    await checkoutDs.query(
      `UPDATE checkout.lead_order_request SET next_attempt_at = now() - interval '1 second' WHERE lead_id = 5007`,
    );
    await expect(orders.processDue()).resolves.toBe(1);
    await expect(orderOfLead('5007')).resolves.toMatchObject({
      status: 'CONFIRMED',
    });
  });

  it('offer sotuvdan olingan yoki hodisa xato — buyurtma yo‘q, lid sababi bilan navbatga qaytadi', async () => {
    offer = { ...baseOffer(), withdrawn: true };
    await orders.onLeadConfirmed(confirmed({ leadId: '5008' }));
    const [withdrawn] = await outboxOf('order.create-failed', '5008');
    expect(withdrawn.payload).toMatchObject({ reason: 'OFFER_UNAVAILABLE' });

    await orders.onLeadConfirmed(
      confirmed({ leadId: '5009', customerPhone: '90 123 45 67' }),
    );
    const [invalid] = await outboxOf('order.create-failed', '5009');
    expect(invalid.payload).toMatchObject({ reason: 'INVALID_ORDER' });
    expect(await orderOfLead('5008')).toBeUndefined();
    expect(await orderOfLead('5009')).toBeUndefined();
  });

  it('band qilindi, javob yo‘qoldi, keyin offer sotuvdan olindi → so‘rov rad etiladi va band bo‘shaydi (abadiy qolmaydi)', async () => {
    await inbound(5, 'in-3');
    loseReserveReply = true;
    await orders.onLeadConfirmed(confirmed({ leadId: '5011' }));
    const [request] = (await checkoutDs.query(
      `SELECT status, order_id::text AS "orderId" FROM checkout.lead_order_request WHERE lead_id = 5011`,
    )) as Array<{ status: string; orderId: string }>;
    expect(request.status).toBe('PENDING');
    await expect(reservationOf(request.orderId)).resolves.toMatchObject({
      status: 'HELD',
    });

    loseReserveReply = false;
    offer = { ...baseOffer(), withdrawn: true };
    await makeDue('5011');
    await orders.processDue();
    const [failed] = (await checkoutDs.query(
      `SELECT status, failure_reason AS reason FROM checkout.lead_order_request WHERE lead_id = 5011`,
    )) as Array<Record<string, unknown>>;
    expect(failed).toEqual({ status: 'FAILED', reason: 'OFFER_UNAVAILABLE' });
    await expect(reservationOf(request.orderId)).resolves.toMatchObject({
      status: 'RELEASED',
    });
    expect(await orderOfLead('5011')).toBeUndefined();
  });

  it('bekor qilishda ombor javob bermasa — buyurtma bekor, band outbox orqali keyin bo‘shaydi (holat va ombor ajralmaydi)', async () => {
    await orders.onLeadConfirmed(confirmed({ leadId: '5012' }));
    const order = await orderOfLead('5012');
    const id = String(order.id);
    inventoryDown = true;
    await expect(
      status.cancel({ orderId: id, reason: 'Mijoz rad etdi', actor: ACTOR }),
    ).resolves.toMatchObject({ status: 'CANCELLED' });
    await expect(reservationOf(id)).resolves.toMatchObject({ status: 'HELD' });
    const [command] = await outboxOf('inventory.release', id);
    expect(command).toMatchObject({
      status: 'PENDING',
      payload: { orderRef: id, idempotencyKey: `lead-order-cancel:${id}` },
    });

    // ombor ishlamayotganda ham «Bekor qilindi» hodisasi ketadi (Elchi posilkasi bekor qilinsin) — buyruq o‘z oqimida
    for (let tick = 0; tick < 5; tick++) await relay.relayPending();
    const statusEvents = await outboxOf('order.status.changed', id);
    expect(
      statusEvents.map((event) => [
        (event.payload as unknown as OrderStatusChangedEvent).status,
        event.status,
      ]),
    ).toEqual([
      ['CONFIRMED', 'PROCESSED'],
      ['CANCELLED', 'PROCESSED'],
    ]);
    await expect(outboxOf('inventory.release', id)).resolves.toMatchObject([
      { status: 'PENDING' },
    ]);

    inventoryDown = false;
    // relay har 10 s da; bir o‘tishda har oqimning faqat birinchi kutilayotgan yozuvi (tartib saqlanadi)
    for (let tick = 0; tick < 5; tick++) await relay.relayPending();
    await expect(reservationOf(id)).resolves.toMatchObject({
      status: 'RELEASED',
    });
    const [sent] = await outboxOf('inventory.release', id);
    expect(sent.status).toBe('PROCESSED');
  });

  it('sahifa narxi tasdiqlangan narxdan past (lid kelgandan keyin narx oshgan) — buyurtma yo‘q, band yo‘q, lid navbatga', async () => {
    offer = { ...baseOffer(), approvedPrice: 280_000, platformService: 54_000 };
    await orders.onLeadConfirmed(confirmed({ leadId: '5013' }));
    expect(await orderOfLead('5013')).toBeUndefined();
    const [failed] = await outboxOf('order.create-failed', '5013');
    expect(failed.payload).toMatchObject({ reason: 'PRICE_CHANGED' });
    const [request] = (await checkoutDs.query(
      `SELECT id::text AS id FROM checkout.lead_order_request WHERE lead_id = 5013`,
    )) as Array<{ id: string }>;
    const reserves = inventoryCalls.filter(
      (call) =>
        call.cmd === 'inventory.reserve' &&
        call.data.idempotencyKey === `lead-order:${request.id}`,
    );
    expect(reserves).toHaveLength(0);
  });

  it('admin ro‘yxati va kartasi: manba, lid, niqoblangan telefon, narx nusxasi va holat jurnali', async () => {
    const page = await admin.adminListOrders({ source: 'LANDING' });
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((item) => item.source === 'LANDING')).toBe(true);
    expect(page.items[0]).toMatchObject({
      phoneMasked: '****4567',
    });
    expect(JSON.stringify(page)).not.toContain('+998901234567');

    const delivered = await orderOfLead('5001');
    const card = await admin.adminGetOrder(String(delivered.id));
    expect(card).toMatchObject({
      customerId: null,
      status: 'DELIVERED',
      lead: {
        source: 'LANDING',
        leadId: '5001',
        customerPhone: '+998901234567',
        deliveryCost: 40_000,
        codAmount: 306_000,
      },
    });
    expect(card.sellerOrders[0].items[0].priceSnapshot).toMatchObject({
      approvedPrice: 251_000,
      markup: 25_000,
    });
    expect(card.lead?.statusHistory).toHaveLength(8);

    const statuses = await admin.adminListOrders({ status: 'DELIVERED' });
    expect(statuses.items.map((item) => item.id)).toContain(
      String(delivered.id),
    );
  });

  it('bazada: lid buyurtmasi T5 dan tashqari holatga o‘tmaydi (CHECK)', async () => {
    const order = await orderOfLead('5006');
    await expect(
      checkoutDs.query(
        `UPDATE checkout.sales_order SET status = 'DRAFT' WHERE id = $1`,
        [order.id],
      ),
    ).rejects.toThrow(/chk_checkout_sales_order_lead/);
  });

  describe('BE-110: takroriy xarid (SAYT-5)', () => {
    /** EQ-29 tanlanmagan — sinov qiymati 3%: takroriy narx 200 000, ulush 6 000. */
    const QUOTE = {
      price: 200_000,
      normalPrice: 251_000,
      share: 6_000,
      sharePercent: 3,
      // 200 000 − 140 000 − 6 000 − 10 000 − 11 000
      platformService: 33_000,
    };
    const lastCatalogData = () =>
      (
        catalogCalls[catalogCalls.length - 1] as {
          data: Record<string, unknown>;
        }
      ).data;
    /** Shu telefonning sotuvchi (77) sahifasidan yetkazilgan buyurtmasi. */
    const deliveredLanding = async (leadId: string, phone: string) => {
      await orders.onLeadConfirmed(
        confirmed({ leadId, customerPhone: phone, salePrice: 251_000 }),
      );
      const order = await orderOfLead(leadId);
      await checkoutDs.query(
        `INSERT INTO checkout.order_status_history (order_id, from_status, to_status, accepted, actor_type)
         VALUES ($1, 'IN_TRANSIT', 'DELIVERED', TRUE, 'ELCHI')`,
        [order.id],
      );
      return String(order.id);
    };
    const siteLead = (leadId: string, phone: string) =>
      confirmed({
        leadId,
        source: LeadSource.SITE,
        streamId: null,
        affiliateId: null,
        salePrice: 251_000,
        customerPhone: phone,
      });
    const itemOf = async (orderId: string) =>
      (
        (await checkoutDs.query(
          `SELECT i.unit_price::int AS "unitPrice", i.approved_price::int AS "approvedPrice",
                  i.markup::int AS markup, i.affiliate_fee::int AS "affiliateFee",
                  i.platform_service::int AS "platformService"
             FROM checkout.sales_order_item i JOIN checkout.parcel p ON p.id = i.parcel_id
            WHERE p.sales_order_id = $1`,
          [orderId],
        )) as Array<Record<string, number>>
      )[0];
    const repeatRow = async (orderId: string) =>
      (
        (await checkoutDs.query(
          `SELECT affiliate_id::text AS "affiliateId", first_order_id::text AS "firstOrderId",
                  share_percent::float8 AS "sharePercent"
             FROM checkout.order_repeat_purchase WHERE order_id = $1`,
          [orderId],
        )) as Array<Record<string, unknown>>
      )[0];

    beforeAll(() => inbound(10, 'in-be110'));

    it('TC1 / qabul 1–2: takroriy SITE buyurtma — narx pastroq, haq = ulush, asl sotuvchi hodisada → moliyada 6 000', async () => {
      const phone = '+998935550101';
      const first = await deliveredLanding('8001', phone);
      repeatQuote = QUOTE;
      await orders.onLeadConfirmed(siteLead('8002', phone));
      expect(lastCatalogData()).toMatchObject({ repeat: true });
      const order = await orderOfLead('8002');
      expect(order).toMatchObject({
        source: LeadSource.SITE,
        affiliateId: null,
        codAmount: 200_000 + 30_000,
      });
      expect(await itemOf(String(order.id))).toEqual({
        unitPrice: 200_000,
        approvedPrice: 200_000,
        markup: 0,
        affiliateFee: 6_000,
        platformService: 33_000,
      });
      expect(await repeatRow(String(order.id))).toEqual({
        affiliateId: '77',
        firstOrderId: first,
        sharePercent: 3,
      });
      const [changed] = await outboxOf(
        'order.status.changed',
        String(order.id),
      );
      const event = changed.payload as unknown as OrderStatusChangedEvent;
      expect(event.repeat).toEqual({
        affiliateId: '77',
        firstOrderId: first,
        sharePercent: 3,
      });
      // moliya taqsimoti (BE-22): yetkazilganda ulush asl sotuvchiga
      const lines = splitDelivered({
        ...event,
        status: LeadOrderStatus.DELIVERED,
      });
      expect(lines.find((l) => l.account === 'AFFILIATE')).toMatchObject({
        ownerId: '77',
        lineKind: 'AFFILIATE_FEE',
        amount: 6_000,
      });
    });

    it('TC3: takroriy narx qizil (katalog taklif bermadi) — odatiy narx, belgi yo‘q', async () => {
      const phone = '+998935550102';
      await deliveredLanding('8011', phone);
      repeatQuote = null;
      await orders.onLeadConfirmed(siteLead('8012', phone));
      expect(lastCatalogData()).toMatchObject({ repeat: true });
      const order = await orderOfLead('8012');
      expect(await itemOf(String(order.id))).toMatchObject({
        unitPrice: 251_000,
        approvedPrice: 251_000,
        affiliateFee: 65_000,
      });
      expect(await repeatRow(String(order.id))).toBeUndefined();
      const [changed] = await outboxOf(
        'order.status.changed',
        String(order.id),
      );
      expect(changed.payload).not.toHaveProperty('repeat');
    });

    it('yetkazilgan buyurtmasi yo‘q yoki birinchisi saytdan — takroriy emas, katalogga belgi ketmaydi', async () => {
      repeatQuote = QUOTE;
      await orders.onLeadConfirmed(siteLead('8021', '+998935550103'));
      expect(lastCatalogData()).not.toHaveProperty('repeat');
      const plain = await orderOfLead('8021');
      expect((await itemOf(String(plain.id))).unitPrice).toBe(251_000);
      // birinchi yetkazilgani asosiy saytdan (sotuvchisiz) — olib kelgan sotuvchi yo‘q
      await checkoutDs.query(
        `INSERT INTO checkout.order_status_history (order_id, from_status, to_status, accepted, actor_type)
         VALUES ($1, 'IN_TRANSIT', 'DELIVERED', TRUE, 'ELCHI')`,
        [plain.id],
      );
      await deliveredLanding('8022', '+998935550103');
      await orders.onLeadConfirmed(siteLead('8023', '+998935550103'));
      expect(lastCatalogData()).not.toHaveProperty('repeat');
      expect(
        (await itemOf(String((await orderOfLead('8023')).id))).unitPrice,
      ).toBe(251_000);
    });

    it('BE-109: ulush birinchi yetkazilgan xariddan 12 oy — keyin odatiy narx, asl sotuvchi yo‘q', async () => {
      await inbound(4, 'in-be109'); // shu testdagi to‘rt buyurtmaga
      repeatQuote = QUOTE;
      const firstAt = '2026-01-31T23:30:00+05:00';
      const cases = [
        ['8051', '8052', '+998935550106', '2027-01-31T23:29:59+05:00', true],
        ['8053', '8054', '+998935550107', '2027-01-31T23:30:00+05:00', false],
      ] as const;
      for (const [firstLead, nextLead, phone, confirmedAt, repeat] of cases) {
        const first = await deliveredLanding(firstLead, phone);
        await checkoutDs.query(
          `UPDATE checkout.order_status_history SET created_at = $2 WHERE order_id = $1 AND to_status = 'DELIVERED'`,
          [first, firstAt],
        );
        await orders.onLeadConfirmed({
          ...siteLead(nextLead, phone),
          confirmedAt,
        });
        const { id } = await orderOfLead(nextLead);
        expect(await itemOf(String(id))).toMatchObject(
          repeat
            ? { unitPrice: 200_000, affiliateFee: 6_000 }
            : { unitPrice: 251_000 },
        );
        expect(await repeatRow(String(id))).toEqual(
          repeat
            ? { affiliateId: '77', firstOrderId: first, sharePercent: 3 }
            : undefined,
        );
      }
    });

    it('aralash savat: taklifli qator takroriy narxda (soni 2), taklifsiz qator odatiy, uning haqi platformaga', async () => {
      const phone = '+998935550105';
      await deliveredLanding('8041', phone);
      await inventory.inbound({
        variantId: VARIANT2,
        warehouseId: await inventory.hqWarehouseId(),
        // aynan 1 dona — shu buyurtmaga band bo‘ladi (BE-34 TC10 qoldiq 0 ni kutadi)
        quantity: 1,
        reason: 'Qabul (test)',
        actorId: '1',
        idempotencyKey: 'in-be110-mixed',
      });
      repeatQuote = QUOTE;
      await orders.onLeadConfirmed(
        confirmed({
          leadId: '8042',
          source: LeadSource.SITE,
          streamId: null,
          affiliateId: null,
          customerPhone: phone,
          productId: PRODUCT,
          quantity: 2,
          salePrice: 251_000,
          items: [
            { productId: PRODUCT, quantity: 2, salePrice: 251_000 },
            { productId: PRODUCT2, quantity: 1, salePrice: 120_000 },
          ],
        }),
      );
      expect(lastCatalogData()).toMatchObject({ repeat: true });
      const order = await orderOfLead('8042');
      const items = (await checkoutDs.query(
        `SELECT i.product_id::text AS "productId", i.unit_price::int AS "unitPrice",
                i.affiliate_fee::int AS "affiliateFee", i.platform_service::int AS "platformService"
           FROM checkout.sales_order_item i JOIN checkout.parcel p ON p.id = i.parcel_id
          WHERE p.sales_order_id = $1 ORDER BY i.id`,
        [order.id],
      )) as Array<Record<string, unknown>>;
      expect(items).toEqual([
        {
          productId: PRODUCT,
          unitPrice: 200_000,
          affiliateFee: 6_000,
          platformService: 33_000,
        },
        {
          productId: PRODUCT2,
          unitPrice: 120_000,
          affiliateFee: 0,
          platformService: 14_000 + 25_000,
        },
      ]);
      const [changed] = await outboxOf(
        'order.status.changed',
        String(order.id),
      );
      const lines = splitDelivered({
        ...(changed.payload as unknown as OrderStatusChangedEvent),
        status: LeadOrderStatus.DELIVERED,
      });
      // asl sotuvchiga faqat takroriy qator ulushi: 6 000 × 2
      expect(
        lines
          .filter((l) => l.account === 'AFFILIATE')
          .map((l) => [l.ownerId, l.lineKind, l.amount]),
      ).toEqual([['77', 'AFFILIATE_FEE', 12_000]]);
      expect(lines.reduce((sum, l) => sum + l.amount, 0)).toBe(0);
    });

    it('sotuvchi sahifasi lidi takroriy rejimga o‘tmaydi', async () => {
      const phone = '+998935550104';
      await deliveredLanding('8031', phone);
      repeatQuote = QUOTE;
      await orders.onLeadConfirmed(
        confirmed({ leadId: '8032', customerPhone: phone, salePrice: 251_000 }),
      );
      expect(lastCatalogData()).not.toHaveProperty('repeat');
      expect(
        (await itemOf(String((await orderOfLead('8032')).id))).unitPrice,
      ).toBe(251_000);
    });
  });

  describe('BE-34: saytdan ko‘p tovarli buyurtma', () => {
    const site = (leadId: string, over: Partial<LeadConfirmedEvent> = {}) =>
      confirmed({
        leadId,
        source: LeadSource.SITE,
        streamId: null,
        affiliateId: null,
        productId: PRODUCT,
        quantity: 1,
        salePrice: 251_000,
        items: [
          { productId: PRODUCT, quantity: 1, salePrice: 251_000 },
          { productId: PRODUCT2, quantity: 2, salePrice: 120_000 },
        ],
        confirmedVia: LeadConfirmedVia.SMS,
        confirmedBy: null,
        addressConfirmedBy: null,
        ...over,
      });
    const inbound2 = async (quantity: number, key: string) =>
      inventory.inbound({
        variantId: VARIANT2,
        warehouseId: await inventory.hqWarehouseId(),
        quantity,
        reason: 'Qabul (test)',
        actorId: '1',
        idempotencyKey: key,
      });

    it('TC10: ikkinchi tovar qoldig‘i 0 → buyurtma yo‘q, birinchisi ham band qilinmaydi, lid «qoldiq yo‘q» bilan', async () => {
      const before = await stockRow();
      await orders.onLeadConfirmed(site('7002'));
      expect(await orderOfLead('7002')).toBeUndefined();
      const [failed] = await outboxOf('order.create-failed', '7002');
      expect(failed.payload).toMatchObject({
        leadId: '7002',
        reason: 'OUT_OF_STOCK',
      });
      const after = await stockRow();
      expect(after.quantityReserved).toBe(before.quantityReserved);
    });

    it('TC9/TC6: savatda 2 tovar → bitta buyurtma, ikki qator (har biri o‘z optovigi), bitta posilka, og‘irliklar yig‘indisi; SMS bilan tasdiqlangan', async () => {
      await inbound2(5, 'in-site-1');
      await expect(orders.onLeadConfirmed(site('7001'))).resolves.toMatchObject(
        { accepted: true },
      );
      const order = await orderOfLead('7001');
      // 1 000 g + 2 × 2 000 g = 5 000 g → tarif 48 000 (TC5: 4,2 kg ham 48 000); bir dona (2 kg) tarifi 40 000 —
      // ko‘rinadigan 30 000 + (48 000 − 40 000)
      expect(order).toMatchObject({
        status: LeadOrderStatus.CONFIRMED,
        source: LeadSource.SITE,
        affiliateId: null,
        streamId: null,
        weightGrams: 5_000,
        deliveryCost: 48_000,
        deliveryShown: 38_000,
        totalAmount: 251_000 + 2 * 120_000 + 38_000,
      });
      const [meta] = (await checkoutDs.query(
        `SELECT confirmed_by AS "confirmedBy", confirmed_via AS "confirmedVia" FROM checkout.sales_order WHERE lead_id = 7001`,
      )) as Array<Record<string, unknown>>;
      expect(meta).toEqual({ confirmedBy: null, confirmedVia: 'SMS' });
      const items = (await checkoutDs.query(
        `SELECT i.product_id::text AS "productId", i.quantity, i.unit_price::int AS "unitPrice",
                i.wholesaler_id::text AS "wholesalerId", i.parcel_id::text AS parcel
           FROM checkout.sales_order_item i
           JOIN checkout.parcel p ON p.id = i.parcel_id
          WHERE p.sales_order_id = $1 ORDER BY i.id`,
        [order.id],
      )) as Array<Record<string, unknown>>;
      expect(items.map(({ parcel: _parcel, ...rest }) => rest)).toEqual([
        {
          productId: PRODUCT,
          quantity: 1,
          unitPrice: 251_000,
          wholesalerId: '15',
        },
        {
          productId: PRODUCT2,
          quantity: 2,
          unitPrice: 120_000,
          wholesalerId: '16',
        },
      ]);
      expect(new Set(items.map((item) => item.parcel)).size).toBe(1);
      const [task] = (await checkoutDs.query(
        `SELECT required_qty AS qty FROM checkout.fulfillment_task WHERE order_id = $1`,
        [order.id],
      )) as Array<{ qty: number }>;
      expect(task.qty).toBe(3);
      // moliya va Elchi: har tovar o‘z optovigi va og‘irligi bilan
      const [changed] = await outboxOf(
        'order.status.changed',
        String(order.id),
      );
      expect(
        (changed.payload as { items: Array<Record<string, unknown>> }).items,
      ).toEqual([
        expect.objectContaining({
          productId: PRODUCT,
          wholesalerId: '15',
          quantity: 1,
        }),
        expect.objectContaining({
          productId: PRODUCT2,
          wholesalerId: '16',
          quantity: 2,
        }),
      ]);
    });

    it('hodisa tekshiruvi: SMS faqat saytda, qatorlar takrorlanmaydi, birinchi qator lidga mos', async () => {
      for (const [leadId, over] of [
        [
          '7101',
          { source: LeadSource.LANDING, streamId: '301', affiliateId: '77' },
        ],
        [
          '7102',
          {
            items: [
              { productId: PRODUCT, quantity: 1, salePrice: 251_000 },
              { productId: PRODUCT, quantity: 1, salePrice: 251_000 },
            ],
          },
        ],
        ['7103', { quantity: 2 }],
      ] as Array<[string, Partial<LeadConfirmedEvent>]>) {
        await orders.onLeadConfirmed(site(leadId, over));
        expect(await orderOfLead(leadId)).toBeUndefined();
        const [failed] = await outboxOf('order.create-failed', leadId);
        expect(failed.payload).toMatchObject({ reason: 'INVALID_ORDER' });
      }
    });
  });

  describe('BE-45: operator qo‘shgan qo‘shimcha tovar (upsell)', () => {
    const upsold = (leadId: string, over: Partial<LeadConfirmedEvent> = {}) =>
      confirmed({
        leadId,
        items: [
          { productId: PRODUCT, quantity: 1, salePrice: 276_000 },
          {
            productId: PRODUCT2,
            quantity: 1,
            salePrice: 120_000,
            upsell: true,
          },
        ],
        ...over,
      });

    it('TC1: sotuvchi sahifasi lidi + qo‘shimcha tovar → bitta buyurtma, ikki qator, bitta posilka; qator belgilangan, haq platformada', async () => {
      await inventory.inbound({
        variantId: VARIANT2,
        warehouseId: await inventory.hqWarehouseId(),
        quantity: 3,
        reason: 'Qabul (test)',
        actorId: '1',
        idempotencyKey: 'in-upsell-1',
      });
      await expect(
        orders.onLeadConfirmed(upsold('7201')),
      ).resolves.toMatchObject({ accepted: true });
      const order = await orderOfLead('7201');
      expect(order).toMatchObject({
        status: LeadOrderStatus.CONFIRMED,
        source: LeadSource.LANDING,
        affiliateId: '77',
        streamId: '301',
        // 1 000 g + 2 000 g = 3 000 g — 3 kg gacha bitta tarif, ko‘rinadigan 30 000
        weightGrams: 3_000,
        totalAmount: 276_000 + 120_000 + 30_000,
      });
      const items = (await checkoutDs.query(
        `SELECT i.product_id::text AS "productId", i.unit_price::int AS "unitPrice", i.markup::int AS markup,
                i.affiliate_fee::int AS "affiliateFee", i.platform_service::int AS "platformService",
                i.is_upsell AS upsell, i.parcel_id::text AS parcel
           FROM checkout.sales_order_item i
           JOIN checkout.parcel p ON p.id = i.parcel_id
          WHERE p.sales_order_id = $1 ORDER BY i.id`,
        [order.id],
      )) as Array<Record<string, unknown>>;
      expect(items.map(({ parcel: _p, ...rest }) => rest)).toEqual([
        // lid tovari: sahifa narxi 276 000 = tasdiqlangan 251 000 + ustama 25 000, haq sotuvchiga
        {
          productId: PRODUCT,
          unitPrice: 276_000,
          markup: 25_000,
          affiliateFee: 65_000,
          platformService: 25_000,
          upsell: false,
        },
        // qo‘shimcha tovar: tasdiqlangan narx, ustama yo‘q; sotuvchi haqi (25 000) platformada [taklif]
        {
          productId: PRODUCT2,
          unitPrice: 120_000,
          markup: 0,
          affiliateFee: 0,
          platformService: 14_000 + 25_000,
          upsell: true,
        },
      ]);
      expect(new Set(items.map((item) => item.parcel)).size).toBe(1);
      // moliyaga: qo‘shimcha qatorda sotuvchi haqi 0, platforma ulushi oshgan (split.ts tekshiruvi bilan mos)
      const [changed] = await outboxOf(
        'order.status.changed',
        String(order.id),
      );
      const lines = (
        changed.payload as {
          items: Array<{
            productId: string;
            approvedPrice: number;
            basePrice: number;
            split: Record<string, number>;
          }>;
        }
      ).items;
      expect(lines[1]).toMatchObject({
        productId: PRODUCT2,
        split: {
          affiliateFee: 0,
          callCenterFee: 10_000,
          hiddenDelivery: 11_000,
          platformService: 39_000,
        },
      });
      const { approvedPrice, basePrice, split } = lines[1];
      expect(
        approvedPrice -
          basePrice -
          split.affiliateFee -
          split.callCenterFee -
          split.hiddenDelivery,
      ).toBe(split.platformService);
      // admin kartasida qator belgisi
      const card = await admin.adminGetOrder(String(order.id));
      expect(card.sellerOrders[0].items.map((i) => i.upsell)).toEqual([
        false,
        true,
      ]);
    });

    it('TC3: qo‘shimcha tovar narxi tasdiqlangan narxdan farq qilsa → buyurtma yo‘q (PRICE_CHANGED)', async () => {
      for (const [leadId, price] of [
        ['7202', 130_000],
        ['7203', 110_000],
      ] as Array<[string, number]>) {
        await orders.onLeadConfirmed(
          upsold(leadId, {
            items: [
              { productId: PRODUCT, quantity: 1, salePrice: 276_000 },
              {
                productId: PRODUCT2,
                quantity: 1,
                salePrice: price,
                upsell: true,
              },
            ],
          }),
        );
        expect(await orderOfLead(leadId)).toBeUndefined();
        const [failed] = await outboxOf('order.create-failed', leadId);
        expect(failed.payload).toMatchObject({ reason: 'PRICE_CHANGED' });
      }
    });

    it('hodisa tekshiruvi: sayt bo‘lmagan lidda belgisiz ikkinchi qator va belgili birinchi qator — rad', async () => {
      for (const [leadId, items] of [
        [
          '7211',
          [
            { productId: PRODUCT, quantity: 1, salePrice: 276_000 },
            { productId: PRODUCT2, quantity: 1, salePrice: 120_000 },
          ],
        ],
        [
          '7212',
          [
            {
              productId: PRODUCT,
              quantity: 1,
              salePrice: 276_000,
              upsell: true,
            },
            {
              productId: PRODUCT2,
              quantity: 1,
              salePrice: 120_000,
              upsell: true,
            },
          ],
        ],
      ] as Array<[string, LeadConfirmedEvent['items']]>) {
        await orders.onLeadConfirmed(upsold(leadId, { items }));
        expect(await orderOfLead(leadId)).toBeUndefined();
        const [failed] = await outboxOf('order.create-failed', leadId);
        expect(failed.payload).toMatchObject({ reason: 'INVALID_ORDER' });
      }
    });
  });

  describe('BE-44: yetkazilgandan keyin qaytarish so‘rovi', () => {
    const STAFF = { id: '41', role: 'ADMIN' };
    let windowDays = 10;
    const returns = () =>
      new LeadReturnService(
        checkoutDs,
        { get: () => windowDays } as never,
        status,
        new OutboxService(checkoutDs.getRepository(OutboxEvent)),
        new ReturnRequestQueryService(checkoutDs),
      );
    const deliveredOrder = async (leadId: string, quantity = 1) => {
      await inbound(2, `in-ret-${leadId}`);
      await orders.onLeadConfirmed(confirmed({ leadId, quantity }));
      const id = String((await orderOfLead(leadId)).id);
      for (const to of [
        LeadOrderStatus.PICKING,
        LeadOrderStatus.PACKED,
        LeadOrderStatus.HANDED_TO_ELCHI,
      ])
        await status.transition({ orderId: id, to, actor: ACTOR });
      const elchi = { type: LeadOrderActorType.ELCHI, id: null };
      for (const to of [LeadOrderStatus.IN_TRANSIT, LeadOrderStatus.DELIVERED])
        await status.transition({ orderId: id, to, actor: elchi });
      const [item] = (await checkoutDs.query(
        `SELECT i.id::text FROM checkout.sales_order_item i
           JOIN checkout.parcel p ON p.id = i.parcel_id WHERE p.sales_order_id = $1`,
        [id],
      )) as Array<{ id: string }>;
      return { id, itemId: item.id };
    };
    const request = (orderId: string, itemId: string, over: object = {}) =>
      returns().create({
        orderId,
        dto: {
          items: [{ orderItemId: itemId, quantity: 1 }],
          reason: 'DEFECTIVE',
          comment: 'Ekranda chiziq',
          ...over,
        } as never,
        actor: STAFF,
      });

    beforeEach(() => {
      windowDays = 10;
    });

    it('TC1/TC4/TC5: so‘rov → RETURN_REQUESTED, tarixda xodim; tasdiq → RETURNING va order.returned bir marta', async () => {
      const { id, itemId } = await deliveredOrder('8001');
      const created = await request(id, itemId);
      expect(created).toMatchObject({ status: 'SUBMITTED', orderId: id });
      expect((await orderOfLead('8001')).status).toBe('RETURN_REQUESTED');
      const [history] = (await checkoutDs.query(
        `SELECT actor_id::text AS actor, actor_role AS role FROM checkout.return_request_history
          WHERE return_request_id = $1`,
        [created.id],
      )) as Array<{ actor: string; role: string }>;
      expect(history).toEqual({ actor: '41', role: 'ADMIN' });

      // buyurtma endi RETURN_REQUESTED — ikkinchi so‘rov 400
      await expect(request(id, itemId)).rejects.toMatchObject({ status: 400 });

      const approved = await returns().decide({
        returnId: created.id,
        approve: true,
        actor: STAFF,
      });
      expect(approved.status).toBe('APPROVED');
      expect((await orderOfLead('8001')).status).toBe('RETURNING');
      // takror tasdiq — o‘sha natija, ikkinchi hodisa yo‘q (TC5: moliya eventId bo‘yicha ham takrorni tashlaydi)
      await returns().decide({
        returnId: created.id,
        approve: true,
        actor: STAFF,
      });
      const events = await outboxOf('order.returned', id);
      expect(events).toHaveLength(1);
      expect(events[0].payload).toMatchObject({
        eventId: `order.returned:${created.id}`,
        orderId: id,
        returnRequestId: created.id,
        items: [{ productId: PRODUCT, quantity: 1 }],
      });
      // qaror yakuniy
      await expect(
        returns().decide({
          returnId: created.id,
          approve: false,
          actor: STAFF,
          comment: 'xato',
        }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('BE-25 (FE-26): qator productId bilan ham; mijoz rasmlari — ochiq so‘rovga, 3 tagacha', async () => {
      const { id } = await deliveredOrder('8010');
      const photos = new ReturnPhotoService(checkoutDs);
      const file = (n: number) => ({
        objectKey: `private/returns/x/8010-${n}.jpg`,
        contentType: 'image/jpeg',
        size: 100 + n,
      });
      await expect(
        photos.check({ orderId: id, count: 1 }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        request(id, '1', { items: [{ productId: '999999', quantity: 1 }] }),
      ).rejects.toMatchObject({ status: 400 });
      const created = await request(id, '1', {
        items: [{ productId: PRODUCT, quantity: 1 }],
      });
      expect(created.photos).toEqual([]);
      const { returnId } = await photos.check({ orderId: id, count: 3 });
      expect(returnId).toBe(created.id);
      await expect(
        photos.check({ orderId: id, count: 4 }),
      ).rejects.toMatchObject({ status: 409 });
      const added = await photos.add({
        orderId: id,
        returnId,
        files: [file(1), file(2)],
        actorId: '41',
      });
      expect(added).toMatchObject({ returnId, count: 2 });
      expect(JSON.stringify(added)).not.toContain('private/');
      // bir vaqtda ikki yuklash — jami 3 dan oshmaydi
      const both = await Promise.allSettled([
        photos.add({ orderId: id, returnId, files: [file(3)], actorId: '41' }),
        photos.add({ orderId: id, returnId, files: [file(4)], actorId: '41' }),
      ]);
      expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const photoId = added.photos[0].id;
      await expect(photos.get({ photoId, returnId })).resolves.toMatchObject({
        objectKey: file(1).objectKey,
      });
      await expect(
        photos.get({ photoId, returnId: String(Number(returnId) + 1000) }),
      ).rejects.toMatchObject({ status: 404 });
      await returns().decide({
        returnId,
        approve: false,
        actor: STAFF,
        comment: 'Muddat',
      });
      await expect(
        photos.check({ orderId: id, count: 1 }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('TC2: sababsiz — 400; «Boshqa» izohsiz — 400; muddat o‘tgan — 400', async () => {
      const { id, itemId } = await deliveredOrder('8002');
      await expect(
        request(id, itemId, { reason: undefined }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        request(id, itemId, { reason: 'OTHER', comment: '  ' }),
      ).rejects.toMatchObject({ status: 400 });
      await checkoutDs.query(
        `UPDATE checkout.order_status_history SET created_at = now() - interval '11 days'
          WHERE order_id = $1 AND to_status = 'DELIVERED'`,
        [id],
      );
      await expect(request(id, itemId)).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({
          message: expect.stringContaining('muddati (10 kun)'),
        }),
      });
      expect((await orderOfLead('8002')).status).toBe('DELIVERED');
    });

    it('TC3: «Yo‘lda» buyurtmaga — 400; rad etilsa buyurtma DELIVERED ga qaytadi, hodisa yo‘q', async () => {
      await inbound(1, 'in-ret-8003');
      await orders.onLeadConfirmed(confirmed({ leadId: '8003' }));
      const transit = String((await orderOfLead('8003')).id);
      for (const to of [
        LeadOrderStatus.PICKING,
        LeadOrderStatus.PACKED,
        LeadOrderStatus.HANDED_TO_ELCHI,
      ])
        await status.transition({ orderId: transit, to, actor: ACTOR });
      await status.transition({
        orderId: transit,
        to: LeadOrderStatus.IN_TRANSIT,
        actor: { type: LeadOrderActorType.ELCHI, id: null },
      });
      const [item] = (await checkoutDs.query(
        `SELECT i.id::text FROM checkout.sales_order_item i
           JOIN checkout.parcel p ON p.id = i.parcel_id WHERE p.sales_order_id = $1`,
        [transit],
      )) as Array<{ id: string }>;
      await expect(request(transit, item.id)).rejects.toMatchObject({
        status: 400,
      });

      const { id, itemId } = await deliveredOrder('8004');
      const created = await request(id, itemId);
      await expect(
        returns().decide({
          returnId: created.id,
          approve: false,
          actor: STAFF,
        }),
      ).rejects.toMatchObject({ status: 400 }); // sababsiz rad
      await returns().decide({
        returnId: created.id,
        approve: false,
        actor: STAFF,
        comment: 'Tovar ishlatilgan',
      });
      expect((await orderOfLead('8004')).status).toBe('DELIVERED');
      expect(await outboxOf('order.returned', id)).toEqual([]);
    });

    it('QA-02: Elchi pulni o‘tkazgan («Pul o‘tkazildi») buyurtma ham qaytariladi; rad etilsa — yana «Pul o‘tkazildi»', async () => {
      const elchi = { type: LeadOrderActorType.ELCHI, id: null };
      const paid = await deliveredOrder('8011');
      await status.transition({
        orderId: paid.id,
        to: LeadOrderStatus.REMITTED,
        actor: elchi,
      });
      const created = await request(paid.id, paid.itemId);
      expect((await orderOfLead('8011')).status).toBe('RETURN_REQUESTED');
      await returns().decide({
        returnId: created.id,
        approve: true,
        actor: STAFF,
      });
      expect((await orderOfLead('8011')).status).toBe('RETURNING');
      expect(await outboxOf('order.returned', paid.id)).toHaveLength(1);

      // rad: to‘langan buyurtma yana «Pul o‘tkazildi» (DELIVERED emas)
      const other = await deliveredOrder('8012');
      await status.transition({
        orderId: other.id,
        to: LeadOrderStatus.REMITTED,
        actor: elchi,
      });
      const second = await request(other.id, other.itemId);
      await returns().decide({
        returnId: second.id,
        approve: false,
        actor: STAFF,
        comment: 'Tovar ishlatilgan',
      });
      expect((await orderOfLead('8012')).status).toBe('REMITTED');
      expect(await outboxOf('order.returned', other.id)).toEqual([]);
    });

    it('qisman qaytarish hozircha yo‘q — 400; rad etilgandan keyin muddat birinchi yetkazilishdan', async () => {
      const { id, itemId } = await deliveredOrder('8005', 2);
      await expect(request(id, itemId)).rejects.toMatchObject({ status: 400 }); // 2 dan 1
      const created = await request(id, itemId, {
        items: [{ orderItemId: itemId, quantity: 2 }],
      });
      await returns().decide({
        returnId: created.id,
        approve: false,
        actor: STAFF,
        comment: 'Tovar ishlatilgan',
      });
      // birinchi yetkazilish 11 kun oldin — rad etilgandan keyingi DELIVERED muddatni yangilamaydi
      await checkoutDs.query(
        `UPDATE checkout.order_status_history SET created_at = now() - interval '11 days'
          WHERE order_id = $1 AND to_status = 'DELIVERED' AND from_status = 'IN_TRANSIT'`,
        [id],
      );
      await expect(
        request(id, itemId, { items: [{ orderItemId: itemId, quantity: 2 }] }),
      ).rejects.toMatchObject({ status: 400 });
    });
  });
});
