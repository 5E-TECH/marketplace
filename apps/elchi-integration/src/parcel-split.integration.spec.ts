import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  LeadOrderStatus,
  OrderStatusChangedEvent,
  OutboxEvent,
  OutboxService,
  leadOrderIdFromElchiRef,
} from '@app/common';
import { INTEGRATION_DB } from './database';
import { ParcelService, fiscalProblem, splitPayloads } from './parcel.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const item = (quantity: number) => ({
  productId: '88',
  sku: 'G-6',
  name: 'Gantel 6 kg',
  quantity,
  weightGrams: 6_000,
  approvedPrice: 251_000,
  basePrice: 140_000,
  salePrice: 276_000,
  split: {
    affiliateFee: 65_000 * quantity,
    callCenterFee: 10_000 * quantity,
    hiddenDelivery: 0,
  },
  fiscal: {
    mxikCode: '12345678901234567',
    packageCode: '1234567',
    wholesalerTin: '123456789',
  },
});

/** BE-95: checkout bo‘lgan og‘ir buyurtma — 5 dona (3 + 2), yetkazish 1-posilkada. */
function confirmedSplit(
  overrides: Partial<OrderStatusChangedEvent> = {},
): OrderStatusChangedEvent {
  return {
    eventId: 'evt-split-1',
    orderId: '601',
    orderNumber: 'L-601',
    leadId: '9101',
    source: 'LANDING',
    streamId: '31',
    affiliateId: '12',
    wholesalerId: '4',
    status: LeadOrderStatus.CONFIRMED,
    previousStatus: null,
    recipient: {
      name: 'Dilnoza Karimova',
      phone: '+998901234567',
      regionSoato: '1726',
      districtSoato: '1726264',
      addressLine: 'Navoiy ko‘chasi 12-uy',
      whereDeliver: CheckoutDeliveryDestination.ADDRESS,
    },
    items: [item(5)],
    delivery: { mode: 'SEPARATE', cost: 25_000 },
    codAmount: 276_000 * 5 + 25_000,
    parcel: null,
    parcels: [
      {
        seq: 1,
        count: 2,
        items: [item(3)],
        codAmount: 276_000 * 3 + 25_000,
        deliveryCost: 25_000,
      },
      {
        seq: 2,
        count: 2,
        items: [item(2)],
        codAmount: 276_000 * 2,
        deliveryCost: 0,
      },
    ],
    occurredAt: '2026-12-22T10:00:00.000Z',
    ...overrides,
  };
}

describe('BE-95 bo‘lingan buyurtma hodisasi (unit)', () => {
  it('har posilka uchun o‘z tovarlari, COD va yetkazish summasi; chek jami mos', () => {
    const parts = splitPayloads(confirmedSplit());
    expect(parts.map((part) => part.seq)).toEqual([1, 2]);
    expect(parts[1].payload).toMatchObject({
      orderId: '601',
      items: [{ quantity: 2 }],
      codAmount: 276_000 * 2,
      delivery: { mode: 'SEPARATE', cost: 0 },
    });
    expect(parts[1].payload.parcels).toBeUndefined();
    for (const part of parts) expect(fiscalProblem(part.payload)).toBeNull();
  });

  it('bo‘linmagan buyurtma — bo‘sh ro‘yxat', () => {
    expect(splitPayloads(confirmedSplit({ parcels: undefined }))).toEqual([]);
  });

  it('Elchi kaliti: 2-posilka `mp-order:<id>-p2`, buyurtma raqami bitta', () => {
    expect(leadOrderIdFromElchiRef('mp-order:601-p2')).toBe('601');
    expect(leadOrderIdFromElchiRef('mp-order:601')).toBe('601');
    expect(leadOrderIdFromElchiRef('mp-order:601-p1')).toBeNull();
    expect(leadOrderIdFromElchiRef('601-p2')).toBeNull();
  });
});

describeWithPostgres('BE-95 Elchi: ikki posilka navbati (PostgreSQL)', () => {
  let ds: DataSource;
  let elchi: { createShipment: jest.Mock; cancelShipment: jest.Mock };
  let service: ParcelService;
  let shipments = 0;

  const rows = () =>
    ds.query(
      `SELECT parcel_seq AS seq, status, shipment_id AS "shipmentId"
         FROM integration.parcel_request WHERE order_id = '601' ORDER BY parcel_seq`,
    ) as Promise<
      Array<{ seq: number; status: string; shipmentId: string | null }>
    >;
  const outboxRows = async () =>
    (await ds.query(
      `SELECT event_type AS "type", payload FROM integration.outbox_event ORDER BY id`,
    )) as Array<{ type: string; payload: Record<string, unknown> }>;

  beforeAll(async () => {
    const url = new URL(testDatabaseUrl!);
    if (!url.pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    const admin = new Client({ connectionString: testDatabaseUrl });
    await admin.connect();
    await admin.query('DROP SCHEMA IF EXISTS integration CASCADE');
    await admin.query('CREATE SCHEMA integration');
    await admin.end();
    ds = await new DataSource({
      type: 'postgres',
      url: testDatabaseUrl,
      schema: 'integration',
      entities: [OutboxEvent],
      migrations: INTEGRATION_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
  });

  beforeEach(async () => {
    await ds.query(
      'TRUNCATE integration.parcel_request, integration.outbox_event, integration.processed_event, integration.geo_cache, integration.elchi_api_error',
    );
    await ds.query(`
      INSERT INTO integration.geo_cache (kind, elchi_id, name, elchi_region_id, sato_code) VALUES
        ('region', 14, 'Toshkent shahri', NULL, '1726'),
        ('district', 1401, 'Yunusobod', 14, '1726264')`);
    shipments = 0;
    elchi = {
      createShipment: jest.fn(async () => {
        shipments += 1;
        return {
          shipment_id: String(1_251_130 + shipments),
          qr_code_token: `qr-${shipments}`,
          to_be_paid: null,
        };
      }),
      cancelShipment: jest.fn(async () => undefined),
    };
    service = new ParcelService(
      ds,
      elchi as never,
      new OutboxService(ds.getRepository(OutboxEvent)),
      {
        get: (key: string) =>
          key === 'ELCHI_PLATFORM_MARKET_ID' ? '7001' : undefined,
      } as never,
      { syncGeoCache: jest.fn(async () => ({})) } as never,
    );
  });

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS integration CASCADE');
      await ds.destroy();
    }
  });

  it('TC3: ikki posilka; takroriy hodisa uchinchi posilka yaratmaydi', async () => {
    await service.onOrderStatusChanged(confirmedSplit());
    // takror: o‘sha eventId va yangi eventId — baribir ikki qator
    await service.onOrderStatusChanged(confirmedSplit());
    await service.onOrderStatusChanged(
      confirmedSplit({ eventId: 'evt-split-2' }),
    );
    await service.processDue();
    await service.processDue();

    expect(elchi.createShipment).toHaveBeenCalledTimes(2);
    const bodies = elchi.createShipment.mock.calls.map(
      ([body]) => body as Record<string, unknown>,
    );
    expect(bodies).toMatchObject([
      {
        external_order_id: 'mp-order:601',
        cod_amount: 276_000 * 3 + 25_000,
        items: [{ quantity: 3, weight_kg: 6 }],
      },
      {
        external_order_id: 'mp-order:601-p2',
        cod_amount: 276_000 * 2,
        items: [{ quantity: 2, weight_kg: 6 }],
      },
    ]);
    expect(await rows()).toEqual([
      { seq: 1, status: 'CREATED', shipmentId: '1251131' },
      { seq: 2, status: 'CREATED', shipmentId: '1251132' },
    ]);
    const events = await outboxRows();
    expect(events.map((row) => row.payload)).toMatchObject([
      { eventId: 'elchi.parcel.created:601', orderId: '601' },
      {
        eventId: 'elchi.parcel.created:601:p2',
        orderId: '601',
        parcelSeq: 2,
      },
    ]);
    expect(events[0].payload.parcelSeq).toBeUndefined();
  });

  it('«Bekor qilindi» ikkala posilkani bekor qiladi; kech kelgan «Tasdiqlandi» posilka ochmaydi', async () => {
    await service.onOrderStatusChanged(confirmedSplit());
    await service.processDue();
    await service.onOrderStatusChanged(
      confirmedSplit({
        eventId: 'evt-split-cancel',
        status: LeadOrderStatus.CANCELLED,
        previousStatus: LeadOrderStatus.CONFIRMED,
      }),
    );
    await service.processDue();
    expect(elchi.cancelShipment.mock.calls.map(([ref]) => ref)).toEqual([
      '1251131',
      '1251132',
    ]);
    expect((await rows()).map((row) => row.status)).toEqual([
      'CANCELLED',
      'CANCELLED',
    ]);
    expect(
      (await outboxRows())
        .filter((row) => row.type === 'elchi.parcel.cancelled')
        .map((row) => row.payload.parcelSeq ?? 1),
    ).toEqual([1, 2]);

    // boshqa buyurtma: «Bekor qilindi» «Tasdiqlandi» dan oldin
    await service.onOrderStatusChanged(
      confirmedSplit({
        eventId: 'evt-602-cancel',
        orderId: '602',
        status: LeadOrderStatus.CANCELLED,
      }),
    );
    await service.onOrderStatusChanged(
      confirmedSplit({ eventId: 'evt-602-confirm', orderId: '602' }),
    );
    const late = (await ds.query(
      `SELECT parcel_seq AS seq, status FROM integration.parcel_request
        WHERE order_id = '602' ORDER BY parcel_seq`,
    )) as Array<{ seq: number; status: string }>;
    expect(late).toEqual([{ seq: 1, status: 'CANCELLED' }]);
  });
});
