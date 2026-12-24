import { ConfigService } from '@nestjs/config';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { LeadNoAnswerSmsEvent } from '@app/common';
import {
  DeliveryStatus,
  NotificationChannel,
  NotificationDelivery,
} from './entities/notification-delivery.entity';
import { Notification } from './entities/notification.entity';
import { NOTIFICATION_DB } from './database';
import { NoAnswerSmsController } from './no-answer-sms.controller';
import { NotificationService } from './notification.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** notification sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const PHONE = '+998901234567';
/** Toshkent vaqti (UTC+5) → Date. */
const tashkent = (iso: string) => new Date(`${iso}+05:00`);

/**
 * BE-49 (13-qoida) — notification-service tomoni, haqiqiy PostgreSQL: `lead.no-answer.sms` → mijozga bitta SMS
 * (BE-24 yetkazish va qayta urinish yo‘li), 21:00–09:00 da kutadi (TC3), takror hodisa ikkinchi SMS bermaydi (TC4),
 * provayder xatosida qayta urinadi (TC5).
 */
describeWithPostgres('BE-49 13-qoida SMS — notification (PostgreSQL)', () => {
  let ds: DataSource;
  let schemaLock: Client;
  let sms: {
    channel: NotificationChannel;
    isConfigured: () => boolean;
    send: jest.Mock;
  };
  let notifications: NotificationService;
  let controller: NoAnswerSmsController;
  let now: Date;

  const event = (extra: Partial<LeadNoAnswerSmsEvent> = {}) => ({
    eventId: 'a1b2c3d4-0000-4000-8000-000000000001',
    leadId: '77',
    phone: PHONE,
    at: now.toISOString(),
    ...extra,
  });
  const deliveries = () =>
    ds.getRepository(NotificationDelivery).find({ order: { id: 'ASC' } });
  /**
   * Qayta urinish ishi (cron) `at` paytida: shu paytgacha vaqti kelgan yetkazishlar (jadvaldagi vaqt sinov soatida,
   * `retryDue` esa haqiqiy soat bilan tanlaydi — shuning uchun vaqti kelganlari hozirga suriladi).
   */
  const runRetry = async (at: Date, clock: Date = at) => {
    now = clock;
    await ds.query(
      `UPDATE notification.notification_delivery SET next_retry_at = now() - interval '1 second'
        WHERE status IN ('PENDING', 'RETRY') AND next_retry_at <= $1`,
      [at],
    );
    return notifications.retryDue();
  };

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
    notifications = new NotificationService(
      ds.getRepository(Notification),
      ds.getRepository(NotificationDelivery),
      [sms as never],
    );
    now = tashkent('2026-12-22T14:00:00');
    notifications.clock = () => now;
    controller = new NoAnswerSmsController(
      notifications,
      new ConfigService({ CUSTOMER_SUPPORT_PHONE: '+998712000000' }),
    );
  });

  it('TC1 / qabul 2: kunduzi hodisa — darhol bitta SMS, matn TZ 13-qoidadagi gap bilan', async () => {
    await controller.onNoAnswer(event());
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect(sms.send).toHaveBeenCalledWith({
      recipient: PHONE,
      title: 'Buyurtmangiz bo‘yicha qo‘ng‘iroq qildik',
      body: 'Elchi Market: Buyurtmangiz bo‘yicha qo‘ng‘iroq qildik, lekin bog‘lana olmadik. Tez orada yana qo‘ng‘iroq qilamiz. Aloqa: +998 71 200 00 00',
    });
    expect((await deliveries())[0]).toMatchObject({
      status: DeliveryStatus.SENT,
      recipient: PHONE,
    });
  });

  it('TC3: 21:30 da tushdi — SMS ketmaydi, ertasi 09:00 ga suriladi va o‘shanda ketadi', async () => {
    now = tashkent('2026-12-22T21:30:00');
    await controller.onNoAnswer(event());
    expect(sms.send).not.toHaveBeenCalled();
    const [queued] = await deliveries();
    expect(queued).toMatchObject({
      status: DeliveryStatus.PENDING,
      attempts: 0,
    });
    expect(queued.nextRetryAt?.toISOString()).toBe(
      tashkent('2026-12-23T09:00:00').toISOString(),
    );
    // 08:59 da hali tinch oyna — yana suriladi
    await runRetry(tashkent('2026-12-23T08:59:00'));
    expect(sms.send).not.toHaveBeenCalled();
    await runRetry(tashkent('2026-12-23T09:00:00'));
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect((await deliveries())[0].status).toBe(DeliveryStatus.SENT);
  });

  it('20:59 da — darhol ketadi (oyna 09:00–21:00)', async () => {
    now = tashkent('2026-12-22T20:59:00');
    await controller.onNoAnswer(event());
    expect(sms.send).toHaveBeenCalledTimes(1);
  });

  it('TC4 / qabul 3, 4: hodisa ikki marta (va boshqa eventId bilan) keldi — bitta SMS', async () => {
    await controller.onNoAnswer(event());
    await controller.onNoAnswer(event());
    await controller.onNoAnswer(
      event({ eventId: 'a1b2c3d4-0000-4000-8000-000000000002' }),
    );
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect(
      await ds.query(
        `SELECT count(*)::int AS n FROM notification.notification WHERE type = 'lead_no_answer'`,
      ),
    ).toEqual([{ n: 1 }]);
    // boshqa lid — o‘z SMS i
    await controller.onNoAnswer(
      event({ eventId: 'a1b2c3d4-0000-4000-8000-000000000003', leadId: '78' }),
    );
    expect(sms.send).toHaveBeenCalledTimes(2);
  });

  it('TC5: provayder xatosi — RETRY, keyingi urinishda yuboriladi; takror hodisa yangi yetkazish ochmaydi', async () => {
    sms.send.mockRejectedValueOnce(new Error('SMS provayder 503'));
    await controller.onNoAnswer(event());
    let [d] = await deliveries();
    expect(d).toMatchObject({
      status: DeliveryStatus.RETRY,
      attempts: 1,
      lastError: 'SMS provayder 503',
    });
    await controller.onNoAnswer(event());
    expect(await deliveries()).toHaveLength(1);
    // qayta urinish vaqti haqiqiy soatdan (+1 daqiqa); tinch oyna sinov soatidan (kunduz)
    await runRetry(
      new Date(Date.now() + 5 * 60_000),
      tashkent('2026-12-22T14:05:00'),
    );
    [d] = await deliveries();
    expect(d).toMatchObject({ status: DeliveryStatus.SENT, attempts: 2 });
    expect(sms.send).toHaveBeenCalledTimes(2);
  });

  it('noto‘g‘ri hodisa (telefon yoki lid ID) — tashlanadi, SMS yo‘q', async () => {
    await controller.onNoAnswer(event({ phone: '901234567' }));
    await controller.onNoAnswer(event({ leadId: 'abc' }));
    await controller.onNoAnswer(undefined as never);
    expect(sms.send).not.toHaveBeenCalled();
    expect(await deliveries()).toEqual([]);
  });
});
