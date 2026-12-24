import { INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'node:net';
import { Client } from 'pg';
import { from, of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  LeadOrderStatus,
  OrderStatusChangedEvent,
  RmqClient,
  SMS_DELIVERY_STATUS_EVENT,
  SmsDeliveryStatusEvent,
} from '@app/common';
import { EskizSmsWebhookController } from '../apps/api-gateway/src/webhooks/eskiz-sms-webhook.controller';
import { SmsAdapter } from '../apps/notification-service/src/adapters/sms.adapter';
import { NOTIFICATION_DB } from '../apps/notification-service/src/database';
import { NotificationDelivery } from '../apps/notification-service/src/entities/notification-delivery.entity';
import { Notification } from '../apps/notification-service/src/entities/notification.entity';
import { NotificationService } from '../apps/notification-service/src/notification.service';
import { OrderSmsController } from '../apps/notification-service/src/order-sms.controller';
import { OrderSmsJournalService } from '../apps/notification-service/src/order-sms-journal.service';
import { OtpSmsController } from '../apps/notification-service/src/otp-sms.controller';
import { SmsDeliveryController } from '../apps/notification-service/src/sms/sms-delivery.controller';
import { SmsJournalService } from '../apps/notification-service/src/sms/sms-journal.service';
import { EskizMock } from './eskiz-mock';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const SECRET = 'eskiz_callback_secret_0123456789_ab';
const PHONE = '+998901234567';
const DOWN = { status: 503, body: { message: 'Service unavailable' } };

/**
 * BE-71: hodisadan Eskizgacha va callback’dan jurnalgacha — haqiqiy HTTP (soxta Eskiz serveri, gateway webhooki) va
 * PostgreSQL. RabbitMQ o‘rnida gateway `emit` i to‘g‘ridan-to‘g‘ri qabul qiluvchiga uzatiladi.
 */
describeWithPostgres('BE-71 Eskiz SMS (PostgreSQL, HTTP)', () => {
  let ds: DataSource;
  let schemaLock: Client;
  let eskiz: EskizMock;
  let gateway: INestApplication;
  let callbackBase: string;
  let notifications: NotificationService;
  let orders: OrderSmsController;
  let otp: OtpSmsController;
  let delivery: SmsDeliveryController;
  let logs: string[];

  const event = (over: Partial<OrderStatusChangedEvent> = {}) =>
    ({
      eventId: 'e-1',
      orderId: '1284',
      orderNumber: 'L-1284',
      status: LeadOrderStatus.CONFIRMED,
      recipient: { phone: PHONE, whereDeliver: 'CENTER' },
      items: [{ name: 'Simsiz quloqchinlar', quantity: 1, salePrice: 262000 }],
      delivery: { mode: 'PARTIAL', cost: 30000 },
      codAmount: 292000,
      parcel: null,
      ...over,
    }) as unknown as OrderStatusChangedEvent;
  const code = (over: Record<string, string> = {}) => ({
    phone: PHONE,
    code: '305918',
    purpose: 'LOGIN',
    ...over,
  });
  const deliveries = () =>
    ds.query<
      Array<{
        status: string;
        attempts: number;
        wait: number | null;
        error: string | null;
      }>
    >(
      `SELECT status, attempts, last_error AS error,
              round(extract(epoch FROM next_retry_at - now()))::int AS wait
         FROM notification.notification_delivery ORDER BY id`,
    );
  const messages = () =>
    ds.query<Array<Record<string, string | null>>>(
      `SELECT provider, provider_message_id AS id, kind, phone_masked AS phone, status,
              provider_status AS provider_status, delivery_id IS NOT NULL AS linked
         FROM notification.sms_message ORDER BY id`,
    );
  /** Vaqt yetdi: qayta urinish ishi (cron) qatorni oladi. */
  const retry = async () => {
    await ds.query(
      `UPDATE notification.notification_delivery SET next_retry_at = now() WHERE status = 'RETRY'`,
    );
    await notifications.retryDue();
  };
  /** Eskiz yuborgan manzilga (SMS bilan ketgan `callback_url`) holat keladi. */
  const callback = async (sms: Record<string, string>, status: string) => {
    const response = await fetch(sms.callback_url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        request_id: sms.id,
        message_id: '4385062',
        phone_number: sms.mobile_phone,
        sms_count: '1',
        status,
        status_date: '2026-12-22 15:00:00',
      }),
    });
    expect(response.status).toBe(200);
  };

  beforeAll(async () => {
    if (!new URL(testDatabaseUrl!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    schemaLock = new Client({ connectionString: testDatabaseUrl });
    await schemaLock.connect();
    await schemaLock.query('SELECT pg_advisory_lock($1)', [
      NOTIFICATION_SCHEMA_TEST_LOCK,
    ]);
    await schemaLock.query('DROP SCHEMA IF EXISTS notification CASCADE');
    await schemaLock.query('CREATE SCHEMA notification');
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

    const module = await Test.createTestingModule({
      controllers: [EskizSmsWebhookController],
      providers: [
        {
          provide: RmqClient.NOTIFICATION,
          useValue: {
            emit: (pattern: string, payload: SmsDeliveryStatusEvent) => {
              expect(pattern).toBe(SMS_DELIVERY_STATUS_EVENT);
              return from(delivery.onStatus(payload));
            },
          },
        },
        {
          provide: ConfigService,
          useValue: new ConfigService({ ESKIZ_CALLBACK_SECRET: SECRET }),
        },
      ],
    }).compile();
    gateway = module.createNestApplication({ logger: false });
    await gateway.listen(0, '127.0.0.1');
    callbackBase = `http://127.0.0.1:${(gateway.getHttpServer().address() as AddressInfo).port}/webhooks/sms/eskiz`;
  }, 120_000);

  beforeEach(async () => {
    await ds.query(
      'TRUNCATE notification.sms_message, notification.notification_delivery, notification.notification CASCADE',
    );
    logs = [];
    for (const level of ['log', 'warn', 'error'] as const)
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((line: unknown) => void logs.push(String(line)));
    eskiz = await new EskizMock().start();
    const config = new ConfigService(
      eskiz.env({
        ESKIZ_FROM: 'ElchiMarket',
        ESKIZ_CALLBACK_URL: callbackBase,
        ESKIZ_CALLBACK_SECRET: SECRET,
      }),
    );
    const sms = new SmsAdapter(config);
    const journal = new SmsJournalService(ds);
    delivery = new SmsDeliveryController(journal);
    notifications = new NotificationService(
      ds.getRepository(Notification),
      ds.getRepository(NotificationDelivery),
      [sms],
      undefined,
      journal,
    );
    orders = new OrderSmsController(
      notifications,
      new OrderSmsJournalService(ds.getRepository(Notification), notifications),
      { send: () => of({ ok: true, districtName: 'Qo‘qon shahri' }) } as never,
      { send: () => of({ id: '42', phone: '+998907776655' }) } as never,
    );
    otp = new OtpSmsController(sms, config, notifications, journal);
  });
  afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    await eskiz?.stop();
  });
  afterAll(async () => {
    await gateway?.close();
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS notification CASCADE');
      await ds.destroy();
    }
    await schemaLock.query('SELECT pg_advisory_unlock($1)', [
      NOTIFICATION_SCHEMA_TEST_LOCK,
    ]);
    await schemaLock.end();
  });

  it('TC1: OTP Eskizga yuboruvchi nomi bilan ketadi; jurnalda kod va to‘liq raqam yo‘q', async () => {
    await otp.onCode(code());
    expect(eskiz.sent).toHaveLength(1);
    expect(eskiz.sent[0]).toMatchObject({
      mobile_phone: '998901234567',
      from: 'ElchiMarket',
      message:
        '305918 - kabinetga kirish kodi. 5 daqiqa amal qiladi. Kodni hech kimga aytmang.',
    });
    expect(await messages()).toEqual([
      {
        provider: 'eskiz',
        id: eskiz.sent[0].id,
        kind: 'otp:LOGIN',
        phone: '****4567',
        status: 'SENT',
        provider_status: null,
        linked: false,
      },
    ]);
    const [{ dump }] = await ds.query<Array<{ dump: string }>>(
      `SELECT coalesce(json_agg(m)::text, '') AS dump FROM notification.sms_message m`,
    );
    expect(dump).not.toMatch(/305918|901234567/);
  });

  it('TC2: token muddati tugagan — adapter yangilaydi, OTP va buyurtma SMS i ketadi', async () => {
    await otp.onCode(code());
    eskiz.expireToken();
    await otp.onCode(code({ phone: '+998935554433', code: '481516' }));
    eskiz.expireToken();
    await orders.onOrderStatus(event());
    expect(eskiz.logins).toHaveLength(3);
    expect(eskiz.sent.map((sms) => sms.mobile_phone)).toEqual([
      '998901234567',
      '998935554433',
      '998901234567',
    ]);
    expect(await deliveries()).toEqual([
      { status: 'SENT', attempts: 1, wait: null, error: null },
    ]);
  });

  it('TC3: Eskiz 5xx — OTP 15 s va 60 s dan keyin qayta yuboriladi', async () => {
    const real = global.setTimeout;
    const waits: number[] = [];
    let sentAgain: Promise<unknown> = Promise.resolve();
    jest.spyOn(global, 'setTimeout').mockImplementation(((
      run: () => unknown,
      ms?: number,
      ...rest: unknown[]
    ) => {
      if (ms !== 15_000 && ms !== 60_000)
        return real(run as () => void, ms, ...(rest as []));
      // qayta urinish oralig‘i yoziladi, kutilmaydi
      waits.push(ms);
      sentAgain = sentAgain.then(run);
      return { unref: () => undefined };
    }) as never);
    eskiz.failNext(DOWN, DOWN);
    await otp.onCode(code());
    for (let i = 0; i < 200 && eskiz.sent.length === 0; i += 1)
      await new Promise((resolve) => real(resolve, 10));
    expect(waits).toEqual([15_000, 60_000]);
    expect(eskiz.requests).toBe(3);
    expect(eskiz.sent).toHaveLength(1);
    expect(eskiz.sent[0].message).toContain('305918');
  });

  it('TC3: Eskiz 5xx — buyurtma SMS i navbatda: 15 s, 60 s, keyin ketadi; xabar yo‘qolmaydi va ikkilanmaydi', async () => {
    eskiz.failNext(DOWN, DOWN);
    await orders.onOrderStatus(event());
    let [row] = await deliveries();
    expect(row).toMatchObject({ status: 'RETRY', attempts: 1 });
    expect(row.error).toContain('eskiz HTTP 503');
    expect(row.wait).toBeGreaterThanOrEqual(13);
    expect(row.wait).toBeLessThanOrEqual(15);
    await retry();
    [row] = await deliveries();
    expect(row).toMatchObject({ status: 'RETRY', attempts: 2 });
    expect(row.wait).toBeGreaterThanOrEqual(58);
    expect(row.wait).toBeLessThanOrEqual(60);
    await retry();
    expect(await deliveries()).toEqual([
      { status: 'SENT', attempts: 3, wait: null, error: null },
    ]);
    await retry();
    expect(eskiz.sent).toHaveLength(1);
  });

  it('qabul mezoni 2: uzilish cho‘zilsa — FAILED jurnalda qoladi, admin qayta yuboradi', async () => {
    eskiz.failNext(DOWN, DOWN, DOWN, DOWN, DOWN);
    await orders.onOrderStatus(event());
    for (let i = 0; i < 6; i += 1) await retry();
    expect(eskiz.requests).toBe(5);
    expect(await orders.list({ orderId: '1284' })).toMatchObject([
      { state: 'FAILED', detail: 'yuborilmadi' },
    ]);
    await orders.resend({
      orderId: '1284',
      template: 'order_confirmed',
      actorId: '7',
    });
    for (let i = 0; i < 200 && eskiz.sent.length === 0; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(eskiz.sent).toHaveLength(1);
  });

  it('Eskiz matn yoki raqamni rad etdi (400) — darhol FAILED, sababi bilan; qayta urinilmaydi', async () => {
    eskiz.failNext({
      status: 400,
      body: { status: 'error', message: 'Matn moderatsiyadan o‘tmagan' },
    });
    await orders.onOrderStatus(event());
    await retry();
    expect(eskiz.requests).toBe(1);
    expect(await deliveries()).toEqual([
      {
        status: 'FAILED',
        attempts: 1,
        wait: null,
        error: 'eskiz HTTP 400: Matn moderatsiyadan o‘tmagan',
      },
    ]);
  });

  it('TC4: yetkazilmagan SMS — callback jurnalga yozadi, buyurtma kartasida ko‘rinadi, qayta yuborsa bo‘ladi', async () => {
    await orders.onOrderStatus(event());
    const [sms] = eskiz.sent;
    await callback(sms, 'ACCEPTED');
    expect(await orders.list({ orderId: '1284' })).toMatchObject([
      { state: 'SENT', detail: null },
    ]);
    await callback(sms, 'UNDELIV');
    expect(await messages()).toEqual([
      expect.objectContaining({
        id: sms.id,
        kind: 'order_confirmed',
        phone: '****4567',
        status: 'UNDELIVERED',
        provider_status: 'UNDELIV',
        linked: true,
      }),
    ]);
    expect(await orders.list({ orderId: '1284' })).toMatchObject([
      { state: 'FAILED', detail: 'mijozga yetkazilmadi (UNDELIV)' },
    ]);
    const line = logs.find((item) => item.startsWith('SMS yetkazilmadi'));
    expect(line).toBe(
      'SMS yetkazilmadi (order_confirmed, ****4567): eskiz UNDELIV',
    );

    // admin qayta yubordi — yangi qator o‘z holati bilan
    await orders.resend({
      orderId: '1284',
      template: 'order_confirmed',
      actorId: '7',
    });
    for (let i = 0; i < 200 && (await messages()).length < 2; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    await callback(eskiz.sent[1], 'DELIVRD');
    expect(await orders.list({ orderId: '1284' })).toMatchObject([
      { state: 'FAILED', detail: 'mijozga yetkazilmadi (UNDELIV)' },
      { state: 'SENT', detail: 'mijozga yetkazildi' },
    ]);
  });

  it('TC4: kirish kodi yetkazilmagani ham jurnalda; takror va kechikkan callback holatni buzmaydi', async () => {
    await otp.onCode(code());
    const [sms] = eskiz.sent;
    const status = async () => (await messages()).map((row) => row.status);
    await callback(sms, 'DELIVRD');
    await callback(sms, 'DELIVRD');
    await callback(sms, 'STORED'); // kechikkan oraliq holat
    expect(await status()).toEqual(['DELIVERED']);
    // ko‘p bo‘lakli SMS ning boshqa bo‘lagi yetmadi
    await callback(sms, 'EXPIRED');
    await callback(sms, 'DELIVRD');
    expect(await status()).toEqual(['UNDELIVERED']);
    expect(logs.filter((line) => line.startsWith('SMS yetkazilmadi'))).toEqual([
      'SMS yetkazilmadi (otp:LOGIN, ****4567): eskiz EXPIRED',
    ]);
  });

  it('callback jurnal qatoridan oldin kelsa ham holat yo‘qolmaydi', async () => {
    const journal = new SmsJournalService(ds);
    const receipt = { provider: 'eskiz', messageId: 'erta-1' };
    await journal.status({
      ...receipt,
      status: 'DELIVRD',
      receivedAt: new Date().toISOString(),
    });
    await journal.sent(receipt, { kind: 'otp:LOGIN', phone: PHONE });
    expect(await messages()).toEqual([
      expect.objectContaining({
        id: 'erta-1',
        kind: 'otp:LOGIN',
        status: 'DELIVERED',
      }),
    ]);
  });

  it('jurnalga yozib bo‘lmasa ham SMS ikkinchi marta ketmaydi', async () => {
    const broken = new SmsJournalService({
      query: () => Promise.reject(new Error('baza band')),
    } as never);
    const sms = new SmsAdapter(new ConfigService(eskiz.env()));
    await new OrderSmsController(
      new NotificationService(
        ds.getRepository(Notification),
        ds.getRepository(NotificationDelivery),
        [sms],
        undefined,
        broken,
      ),
      {} as never,
      { send: () => of({ ok: false }) } as never,
      {} as never,
    ).onOrderStatus(event());
    await retry();
    expect(eskiz.sent).toHaveLength(1);
    expect(await deliveries()).toMatchObject([{ status: 'SENT' }]);
  });

  it('TC5: «Tasdiqlandi» SMS i 1 daqiqada — bitta 5xx bo‘lsa ham (15 s + cron 30 s)', async () => {
    const started = Date.now();
    await orders.onOrderStatus(event());
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(eskiz.sent[0].message).toBe(
      "Buyurtmangiz tasdiqlandi: Simsiz quloqchinlar, jami 292 000 so'm (tovar 262 000 + yetkazish 30 000). Markazgacha yetkaziladi. To'lov tovarni olganingizda. Buyurtma L-1284.",
    );
    eskiz.failNext(DOWN);
    await orders.onOrderStatus(event({ orderId: '1285' }));
    expect(eskiz.sent).toHaveLength(1);
    // cron har 30 s: 14 s da hali erta, eng yomon holatda 15 + 30 = 45 s da ketadi
    const failedAt = Date.now();
    const cronAt = (seconds: number) => {
      // faqat soat suriladi, taymerlar haqiqiy (HTTP va PostgreSQL ishlayveradi)
      jest.useFakeTimers({
        now: failedAt + seconds * 1000,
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
      return notifications.retryDue();
    };
    await cronAt(14);
    expect(eskiz.sent).toHaveLength(1);
    await cronAt(45);
    expect(eskiz.sent).toHaveLength(2);
    expect((await deliveries())[1]).toMatchObject({
      status: 'SENT',
      attempts: 2,
    });
  });

  it('qabul mezoni 2: qayta urinish o‘rtasida servis to‘xtadi (PROCESSING) — 10 daqiqadan keyin SMS ketadi', async () => {
    eskiz.failNext(DOWN);
    await orders.onOrderStatus(event());
    const interrupted = (age: string) =>
      ds.query(
        `UPDATE notification.notification_delivery SET status = 'PROCESSING', updated_at = now() - $1::interval`,
        [age],
      );
    await interrupted('2 minutes'); // hali yuborilayotgan bo‘lishi mumkin
    await notifications.retryDue();
    expect(eskiz.sent).toHaveLength(0);
    await interrupted('11 minutes');
    await notifications.retryDue();
    expect(eskiz.sent).toHaveLength(1);
    expect(await deliveries()).toMatchObject([{ status: 'SENT', attempts: 2 }]);

    // bir kundan eskisi endi yuborilmaydi
    await interrupted('25 hours');
    await ds.query(
      `UPDATE notification.notification_delivery SET created_at = now() - interval '25 hours'`,
    );
    await notifications.retryDue();
    expect(eskiz.sent).toHaveLength(1);
    expect(await deliveries()).toMatchObject([{ status: 'FAILED' }]);
  });

  it('Eskiz osilib qolsa navbat bitta-bittalab kutmaydi: 20 ta SMS parallel yuboriladi', async () => {
    eskiz.failNext(...Array.from({ length: 20 }, () => DOWN));
    for (let i = 0; i < 20; i += 1)
      await orders.onOrderStatus(event({ orderId: String(2000 + i) }));
    eskiz.delayMs = 200;
    const started = Date.now();
    await retry();
    expect(eskiz.sent).toHaveLength(20);
    // ketma-ket bo‘lsa — kamida 4 s
    expect(Date.now() - started).toBeLessThan(2_500);
    expect(new Set(eskiz.sent.map((sms) => sms.id)).size).toBe(20);
  });

  it('noto‘g‘ri holat hodisasi tashlanadi', async () => {
    for (const bad of [
      null,
      { provider: 'eskiz', messageId: 'a', status: 'DELIVRD' },
      { provider: 'eskiz', messageId: "a'", status: 'X', receivedAt: 'yo‘q' },
    ])
      await delivery.onStatus(bad as never);
    expect(await messages()).toEqual([]);
  });
});
