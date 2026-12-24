import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { CUSTOMER_MARKETING_NOTIFICATION_TYPE } from '@app/common';
import {
  DeliveryStatus,
  NotificationChannel,
  NotificationDelivery,
} from './entities/notification-delivery.entity';
import { Notification } from './entities/notification.entity';
import { NOTIFICATION_DB } from './database';
import { NotificationService } from './notification.service';
import { SmsProviderError } from './sms/sms-provider';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** notification sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const PHONE = '+998901234567';
const DAY = 24 * 60 * 60_000;
/** Toshkent vaqti (UTC+5) → Date. */
const tashkent = (iso: string) => new Date(`${iso}+05:00`);

/**
 * BE-108 (SAYT-4, 8-bo‘lim) — notification-service tomoni, haqiqiy PostgreSQL: mijozga reklama SMS i
 * (`customer_marketing`) 09:00–18:00 (Toshkent) dan tashqarida ketmaydi — keyingi 09:00 ga suriladi (TC3).
 * Tranzaksion SMS (boshqa tur) kechasi ham ketadi.
 */
describeWithPostgres('BE-108 reklama SMS yuborish oynasi (PostgreSQL)', () => {
  let ds: DataSource;
  let schemaLock: Client;
  let sms: {
    channel: NotificationChannel;
    isConfigured: () => boolean;
    send: jest.Mock;
  };
  let notifications: NotificationService;
  let now: Date;
  /** BE-108: lead-service rozilik filtri o‘rnida — raqam rozimi (sukutda ha). */
  let consent: { allows: jest.Mock; enabled: () => boolean };

  const deliveries = () =>
    ds.getRepository(NotificationDelivery).find({ order: { id: 'ASC' } });
  /** `at` gacha vaqti kelgan yetkazishlar; `clock` — sinov soati (sukutda `at`). */
  const runRetry = async (at: Date, clock: Date = at) => {
    now = clock;
    await ds.query(
      `UPDATE notification.notification_delivery SET next_retry_at = now() - interval '1 second'
        WHERE status IN ('PENDING', 'RETRY') AND next_retry_at <= $1`,
      [at],
    );
    return notifications.retryDue();
  };
  const send = (type = CUSTOMER_MARKETING_NOTIFICATION_TYPE) =>
    notifications.create({
      recipient: {
        userId: null,
        phone: PHONE,
        channels: [NotificationChannel.SMS],
      },
      type,
      title: 'Aksiya',
      body: 'Elchi Market: chegirma! Obunadan chiqish: https://elchi.example/u/1.x',
    });

  beforeAll(async () => {
    if (!new URL(testDatabaseUrl!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    schemaLock = new Client({ connectionString: testDatabaseUrl });
    await schemaLock.connect();
    await schemaLock.query('SELECT pg_advisory_lock($1)', [
      NOTIFICATION_SCHEMA_TEST_LOCK,
    ]);
    const admin = new Client({ connectionString: testDatabaseUrl });
    await admin.connect();
    await admin.query('DROP SCHEMA IF EXISTS notification CASCADE');
    await admin.query('CREATE SCHEMA notification');
    await admin.end();
    ds = await new DataSource({
      type: 'postgres',
      url: testDatabaseUrl,
      schema: 'notification',
      entities: NOTIFICATION_DB.entities,
      migrations: NOTIFICATION_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
  }, 120_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS notification CASCADE');
      await ds.destroy();
    }
    await schemaLock.query('SELECT pg_advisory_unlock($1)', [
      NOTIFICATION_SCHEMA_TEST_LOCK,
    ]);
    await schemaLock.end();
  });

  beforeEach(async () => {
    await ds.query(
      'TRUNCATE notification.notification_delivery, notification.notification, notification.processed_event CASCADE',
    );
    sms = {
      channel: NotificationChannel.SMS,
      isConfigured: () => true,
      send: jest.fn(async () => undefined),
    };
    consent = { allows: jest.fn(async () => true), enabled: () => true };
    notifications = new NotificationService(
      ds.getRepository(Notification),
      ds.getRepository(NotificationDelivery),
      [sms as never],
      consent,
    );
    notifications.clock = () => now;
  });

  it('TC3: 18:30 da yuborildi — SMS ketmaydi, ertasi 09:00 ga suriladi va o‘shanda ketadi', async () => {
    now = tashkent('2026-12-22T18:30:00');
    await send();
    expect(sms.send).not.toHaveBeenCalled();
    const [queued] = await deliveries();
    expect(queued).toMatchObject({
      status: DeliveryStatus.PENDING,
      attempts: 0,
    });
    expect(queued.nextRetryAt?.toISOString()).toBe(
      tashkent('2026-12-23T09:00:00').toISOString(),
    );
    await runRetry(tashkent('2026-12-23T08:59:00'));
    expect(sms.send).not.toHaveBeenCalled();
    await runRetry(tashkent('2026-12-23T09:00:00'));
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect((await deliveries())[0].status).toBe(DeliveryStatus.SENT);
  });

  it('17:59 da — darhol ketadi; 18:00 ning o‘zi — tinch oyna', async () => {
    now = tashkent('2026-12-22T17:59:00');
    await send();
    expect(sms.send).toHaveBeenCalledTimes(1);
    now = tashkent('2026-12-22T18:00:00');
    await send();
    expect(sms.send).toHaveBeenCalledTimes(1);
  });

  it('tranzaksion SMS (boshqa tur) 18:30 da ham darhol ketadi', async () => {
    now = tashkent('2026-12-22T18:30:00');
    await send('order_status');
    expect(sms.send).toHaveBeenCalledTimes(1);
  });

  it('TC2: 18:30 da navbatga tushdi, 20:00 da obunadan chiqdi — 09:00 da reklama ketmaydi (SKIPPED)', async () => {
    now = tashkent('2026-12-22T18:30:00');
    await send();
    expect(consent.allows).not.toHaveBeenCalled(); // tinch oynada rozilik so‘ralmaydi
    consent.allows.mockResolvedValue(false); // mijoz obunadan chiqdi
    await runRetry(tashkent('2026-12-23T09:00:00'));
    expect(consent.allows).toHaveBeenCalledWith(PHONE);
    expect(sms.send).not.toHaveBeenCalled();
    expect((await deliveries())[0]).toMatchObject({
      status: DeliveryStatus.SKIPPED,
      lastError: 'Reklama roziligi yo‘q yoki bekor qilingan',
    });
  });

  it('TC1 / qabul mezoni: roziligi yo‘q raqamga kunduzi ham reklama ketmaydi', async () => {
    now = tashkent('2026-12-22T11:00:00');
    consent.allows.mockResolvedValue(false);
    await send();
    expect(sms.send).not.toHaveBeenCalled();
    expect((await deliveries())[0].status).toBe(DeliveryStatus.SKIPPED);
    // tranzaksion SMS rozilikka bog‘liq emas
    await send('order_status');
    expect(sms.send).toHaveBeenCalledTimes(1);
  });

  it('lead-service javob bermadi — yuborilmaydi, keyin qayta tekshiriladi; tekshiruvchisiz — SKIPPED', async () => {
    now = tashkent('2026-12-22T11:00:00');
    consent.allows.mockRejectedValueOnce(new Error('RPC timeout'));
    await send();
    expect(sms.send).not.toHaveBeenCalled();
    expect((await deliveries())[0]).toMatchObject({
      status: DeliveryStatus.RETRY,
      attempts: 1,
    });
    await runRetry(new Date(Date.now() + 10 * 60_000), now);
    expect(sms.send).toHaveBeenCalledTimes(1);

    const ungated = new NotificationService(
      ds.getRepository(Notification),
      ds.getRepository(NotificationDelivery),
      [sms as never],
    );
    ungated.clock = () => now;
    await ungated.create({
      recipient: {
        userId: null,
        phone: PHONE,
        channels: [NotificationChannel.SMS],
      },
      type: CUSTOMER_MARKETING_NOTIFICATION_TYPE,
      title: 'Aksiya',
      body: 'Elchi Market: chegirma!',
    });
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect((await deliveries())[1]).toMatchObject({
      status: DeliveryStatus.SKIPPED,
      lastError: 'Reklama roziligi tekshiruvi sozlanmagan',
    });
  });

  it('BE-109: yuborish o‘chirildi — navbatda turgan reklama SMS i ham ketmaydi (SKIPPED); xizmat SMS i ketadi', async () => {
    now = tashkent('2026-12-22T18:30:00');
    await send();
    let on = false;
    consent.enabled = () => on;
    await runRetry(new Date(Date.now() + DAY), tashkent('2026-12-23T09:00:00'));
    expect(sms.send).not.toHaveBeenCalled();
    expect(consent.allows).not.toHaveBeenCalled();
    expect((await deliveries())[0]).toMatchObject({
      status: DeliveryStatus.SKIPPED,
      lastError: 'Reklama SMS o‘chiq (CUSTOMER_MARKETING_SMS_ENABLED)',
    });
    await send('order_status');
    expect(sms.send).toHaveBeenCalledTimes(1);
    on = true;
    await send();
    expect(sms.send).toHaveBeenCalledTimes(2);
  });

  it('BE-109: provayder javobsiz qoldi — ikkinchi marta yuborilmaydi; aniq rad etdi (429) — qayta uriniladi', async () => {
    now = tashkent('2026-12-22T11:00:00');
    for (const [error, status] of [
      [new Error('The operation was aborted due to timeout'), 'FAILED'],
      [new SmsProviderError('eskiz HTTP 502', true, true), 'FAILED'],
      [new SmsProviderError('eskiz HTTP 429', true), 'RETRY'],
    ] as const) {
      sms.send.mockReset().mockRejectedValueOnce(error);
      await send();
      const [last] = (await deliveries()).slice(-1);
      expect(last).toMatchObject({ status, attempts: 1 });
      await runRetry(new Date(Date.now() + 10 * 60_000), now);
      expect(sms.send).toHaveBeenCalledTimes(status === 'RETRY' ? 2 : 1);
    }
    expect((await deliveries()).slice(-1)[0]).toMatchObject({
      status: DeliveryStatus.SENT,
      attempts: 2,
    });
    // provayder raqamni yoki matnni rad etdi (400): mijozga ketmagani aniq — SKIPPED, qayta urinilmaydi
    sms.send
      .mockReset()
      .mockRejectedValueOnce(new SmsProviderError('eskiz HTTP 400', false));
    await send();
    await runRetry(new Date(Date.now() + 10 * 60_000), now);
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect((await deliveries()).slice(-1)[0]).toMatchObject({
      status: DeliveryStatus.SKIPPED,
      lastError: 'eskiz HTTP 400',
    });
    // xizmat SMS i avvalgidek: javobsiz qolsa ham qayta uriniladi
    sms.send.mockReset().mockRejectedValueOnce(new Error('timeout'));
    await send('order_status');
    await runRetry(new Date(Date.now() + 10 * 60_000), now);
    expect(sms.send).toHaveBeenCalledTimes(2);
  });
});
