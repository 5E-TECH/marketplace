import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { OutboxEvent } from '@app/common';
import { INTEGRATION_DB } from './database';
import {
  ParcelQueueService,
  QUEUE_ERROR_MAX,
  queueErrorCode,
} from './parcel-queue.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

describe('BE-142 navbat xatosi kodi (unit)', () => {
  it('Elchi HTTP holati, vaqt tugashi va noma’lum xato', () => {
    expect(
      queueErrorCode(
        'Elchi API POST /partner/orders → 503: Service Unavailable',
      ),
    ).toBe('503');
    expect(
      queueErrorCode('Elchi API POST /partner/orders → 400: bad district'),
    ).toBe('400');
    expect(queueErrorCode('The operation was aborted due to timeout')).toBe(
      'TIMEOUT',
    );
    expect(queueErrorCode('ELCHI_PLATFORM_MARKET_ID sozlanmagan')).toBeNull();
    expect(queueErrorCode(null)).toBeNull();
  });

  it('noto‘g‘ri kirish 400, 100 tadan ortig‘i 400, bo‘sh — so‘rovsiz', async () => {
    const query = jest.fn();
    const service = new ParcelQueueService({ query } as unknown as DataSource);
    await expect(service.state({ parcels: 'x' })).rejects.toThrow('massiv');
    await expect(
      service.state({ parcels: [{ orderId: '1; DROP', parcelSeq: 1 }] }),
    ).rejects.toThrow('noto‘g‘ri');
    await expect(
      service.state({
        parcels: Array.from({ length: 101 }, (_, i) => ({
          orderId: String(i + 1),
          parcelSeq: 1,
        })),
      }),
    ).rejects.toThrow('100');
    await expect(service.state({ parcels: [] })).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});

describeWithPostgres('BE-142 posilka navbati holati (PostgreSQL)', () => {
  let ds: DataSource;
  let service: ParcelQueueService;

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
    service = new ParcelQueueService(ds);
    const long = 'x'.repeat(QUEUE_ERROR_MAX + 50);
    await ds.query(
      `INSERT INTO integration.parcel_request
         (order_id, parcel_seq, payload, status, attempts, last_error, next_attempt_at, updated_at) VALUES
         ('701', 1, '{}', 'PENDING', 4, 'Elchi API POST /partner/orders → 503: Service Unavailable',
          '2026-12-28T10:05:00Z', '2026-12-28T10:00:00Z'),
         ('702', 1, '{}', 'CREATED', 1, NULL, '2026-12-28T09:00:00Z', '2026-12-28T09:01:00Z'),
         ('702', 2, '{}', 'FAILED', 1, $1, '2026-12-28T09:00:00Z', '2026-12-28T09:02:00Z'),
         ('703', 1, '{}', 'PENDING', 0, NULL, '2026-12-28T11:00:00Z', '2026-12-28T11:00:00Z')`,
      [long],
    );
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
  });

  it('har posilka o‘z qatori bilan: xato, kod, urinishlar va vaqtlar (TC1)', async () => {
    const rows = await service.state({
      parcels: [
        { orderId: '701', parcelSeq: 1 },
        { orderId: '702', parcelSeq: 1 },
        { orderId: '702', parcelSeq: 2 },
        { orderId: '703', parcelSeq: 1 },
        { orderId: '701', parcelSeq: 1 },
        { orderId: '999', parcelSeq: 1 },
      ],
    });
    const byKey = new Map(rows.map((r) => [`${r.orderId}:${r.parcelSeq}`, r]));
    expect(rows).toHaveLength(4);
    expect(byKey.get('701:1')).toEqual({
      orderId: '701',
      parcelSeq: 1,
      status: 'PENDING',
      attempts: 4,
      lastError: 'Elchi API POST /partner/orders → 503: Service Unavailable',
      lastErrorCode: '503',
      lastAttemptAt: '2026-12-28T10:00:00.000Z',
      nextAttemptAt: '2026-12-28T10:05:00.000Z',
    });
    // yaratilgan posilka: keyingi urinish yo‘q
    expect(byKey.get('702:1')).toMatchObject({
      status: 'CREATED',
      lastError: null,
      nextAttemptAt: null,
    });
    // uzun xato qisqartiriladi
    expect(byKey.get('702:2')!.lastError).toHaveLength(QUEUE_ERROR_MAX);
    expect(byKey.get('702:2')!.nextAttemptAt).toBeNull();
    // hali urinilmagan: oxirgi urinish yo‘q, keyingisi bor
    expect(byKey.get('703:1')).toMatchObject({
      attempts: 0,
      lastAttemptAt: null,
      nextAttemptAt: '2026-12-28T11:00:00.000Z',
    });
  });
});
