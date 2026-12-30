import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { NOTIFICATION_DB } from './database';
import { AdminSmsDeliveriesService } from './admin-sms-deliveries.service';

const url = process.env.TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** order-sms.integration.spec bilan bir xil: notification sxemasi testlari ketma-ket. */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;

/** BE-142 (FE-37 §4.2): admin yuborishlar jurnalining SMS qismi haqiqiy Postgres da. */
describePostgres('BE-142 yuborishlar jurnali: SMS (PostgreSQL)', () => {
  let ds: DataSource;
  let lock: Client | undefined;
  let service: AdminSmsDeliveriesService;

  const sms = async (
    orderId: string,
    type: string,
    status: string,
    at: string,
    extra: { error?: string; next?: string; provider?: string } = {},
  ) => {
    const [n] = (await ds.query(
      `INSERT INTO notification.notification (user_id, type, title, body, data, is_read, dedupe_key, created_at)
       VALUES (NULL, $1, 't', 'Kod: 4321', $2::jsonb, FALSE, $3, $4) RETURNING id`,
      [type, JSON.stringify({ orderId }), `k:${orderId}:${type}:${at}`, at],
    )) as Array<{ id: string }>;
    const [d] = (await ds.query(
      `INSERT INTO notification.notification_delivery
         (notification_id, channel, recipient, status, attempts, next_retry_at, last_error, created_at, updated_at)
       VALUES ($1, 'sms', '+998901234567', $2, $3, $4, $5, $6, $6) RETURNING id`,
      [
        n.id,
        status,
        status === 'SKIPPED' ? 0 : 1,
        extra.next ?? null,
        extra.error ?? null,
        at,
      ],
    )) as Array<{ id: string }>;
    if (extra.provider)
      await ds.query(
        `INSERT INTO notification.sms_message (provider, provider_message_id, delivery_id, status, provider_status)
         VALUES ('eskiz', $1, $2, $3, 'EXPIRED')`,
        [`m${d.id}`, d.id, extra.provider],
      );
  };

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    lock = new Client({ connectionString: url });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [
      NOTIFICATION_SCHEMA_TEST_LOCK,
    ]);
    await lock.query('DROP SCHEMA IF EXISTS notification CASCADE');
    await lock.query('CREATE SCHEMA notification');
    ds = await new DataSource({
      type: 'postgres',
      url,
      schema: 'notification',
      migrations: NOTIFICATION_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    service = new AdminSmsDeliveriesService(ds);
    await sms('1071', 'order_confirmed', 'SENT', '2026-12-28T10:00:00Z');
    await sms('1071', 'order_delivered', 'SENT', '2026-12-28T11:00:00Z', {
      provider: 'UNDELIVERED',
    });
    await sms('1072', 'order_confirmed', 'RETRY', '2026-12-28T12:00:00Z', {
      error: 'eskiz HTTP 502',
      next: '2026-12-28T12:05:00Z',
    });
    await sms('1073', 'order_confirmed', 'SKIPPED', '2026-12-28T09:00:00Z');
  }, 120_000);

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
    await lock?.end();
  });

  it('holatlar, tartib, sirsiz qabul qiluvchi; matn chiqmaydi', async () => {
    const r = await service.list({ take: 20 });
    expect(r.items.map((i) => [i.orderId, i.event, i.status])).toEqual([
      ['1072', 'order_confirmed', 'PENDING'],
      ['1071', 'order_delivered', 'FAILED'],
      ['1071', 'order_confirmed', 'SENT'],
      ['1073', 'order_confirmed', 'SKIPPED'],
    ]);
    expect(r.counts).toEqual({ PENDING: 1, FAILED: 1, SKIPPED: 1, SENT: 1 });
    expect(r.items[0]).toMatchObject({
      channel: 'SMS',
      recipient: '****4567',
      responseCode: null,
      error: 'eskiz HTTP 502',
      nextAttemptAt: '2026-12-28T12:05:00.000Z',
      maxAttempts: 5,
    });
    expect(r.items[1].error).toBe('mijozga yetkazilmadi (EXPIRED)');
    expect(JSON.stringify(r)).not.toContain('901234567');
    expect(JSON.stringify(r)).not.toContain('4321');
  });

  it('filtrlar: kanal, holat, buyurtma, hodisa, kun', async () => {
    expect(
      (await service.list({ channel: 'POSTBACK', take: 20 })).items,
    ).toEqual([]);
    const failed = await service.list({ status: 'FAILED', take: 20 });
    expect(failed.items).toHaveLength(1);
    expect(failed.counts.SENT).toBe(1);
    expect((await service.list({ ref: '1071', take: 20 })).items).toHaveLength(
      2,
    );
    expect(
      (await service.list({ event: 'order_delivered', take: 20 })).items,
    ).toHaveLength(1);
    expect(
      (await service.list({ from: '2026-12-29', take: 20 })).items,
    ).toHaveLength(0);
    await expect(service.list({ take: 5000 })).rejects.toThrow('take');
  });
});
