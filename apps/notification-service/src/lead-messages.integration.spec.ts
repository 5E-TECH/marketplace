import { ConfigService } from '@nestjs/config';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import { FraudActionType, FraudMeasureEvent } from '@app/common';
import { Broadcast } from './entities/broadcast.entity';
import {
  NotificationChannel,
  NotificationDelivery,
} from './entities/notification-delivery.entity';
import { NotificationTemplate } from './entities/notification-template.entity';
import { Notification } from './entities/notification.entity';
import { NOTIFICATION_DB } from './database';
import { LeadMessagesController } from './lead-messages.controller';
import { NotificationService } from './notification.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** order-sms va cabinet-messages integratsion spec’lari bilan bir xil — notification sxemasini DROP/CREATE qiladi. */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/** BE-66: fraud.measure.applied va lead.callback.reminder — haqiqiy PostgreSQL, processOnce bilan bir marta. */
describeWithPostgres('BE-66 lid-sotuv xabarlari (PostgreSQL)', () => {
  let ds: DataSource;
  let schemaLock: Client;
  let sms: {
    channel: NotificationChannel;
    isConfigured: () => boolean;
    send: jest.Mock;
  };
  const identity = {
    send: jest.fn(() => of({ phone: '+998901234567' })),
  };
  const controller = (flag?: string) =>
    new LeadMessagesController(
      new NotificationService(
        ds.getRepository(Notification),
        ds.getRepository(NotificationDelivery),
        [sms as never],
      ),
      new ConfigService(flag ? { FRAUD_MEASURE_SMS: flag } : {}),
      identity as never,
    );
  const measure = (over: Partial<FraudMeasureEvent> = {}) =>
    ({
      eventId: '3f0c1d0e-6a0b-4c4f-9a57-1f2d3c4b5a69',
      incidentId: '12',
      affiliateId: '42',
      streamId: '9',
      streamCode: 'k7Qm2x',
      action: FraudActionType.WARN,
      reason: '51 lid, yaroqli 58%',
      at: '2026-12-18T09:00:00.000Z',
      ...over,
    }) as FraudMeasureEvent;
  const rows = () =>
    ds.query(
      `SELECT user_id::text AS "userId", type, title, body, data FROM notification.notification ORDER BY id`,
    ) as Promise<
      Array<{
        userId: string | null;
        type: string;
        title: string;
        body: string;
        data: Record<string, unknown>;
      }>
    >;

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
      entities: [
        Notification,
        NotificationDelivery,
        NotificationTemplate,
        Broadcast,
      ],
      migrations: NOTIFICATION_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
  }, 120_000);

  beforeEach(async () => {
    await ds.query(
      'TRUNCATE notification.notification_delivery, notification.notification, notification.processed_event CASCADE',
    );
    sms = {
      channel: NotificationChannel.SMS,
      isConfigured: () => true,
      send: jest.fn(async () => undefined),
    };
    identity.send.mockClear();
  });

  afterAll(async () => {
    await ds?.destroy();
    await schemaLock?.end();
  });

  it('TC1, TC2, TC7: chora — sotuvchi kabinetida bitta xabar; ikki marta kelgan hodisa ikkinchisini yaratmaydi', async () => {
    const c = controller();
    await c.onFraudMeasure(measure());
    await c.onFraudMeasure(measure());
    // bir vaqtda kelgan ikki nusxa ham — bitta
    await Promise.all([
      c.onFraudMeasure(measure({ eventId: 'e-2' })),
      c.onFraudMeasure(measure({ eventId: 'e-2' })),
    ]);
    const all = await rows();
    expect(all).toHaveLength(2);
    expect(all[0]).toEqual({
      userId: '42',
      type: 'fraud_measure',
      title: 'Ogohlantirish',
      body: 'Sahifa k7Qm2x bo‘yicha sizga ogohlantirish berildi. Sabab: 51 lid, yaroqli 58%. Takrorlansa sahifa to‘xtatilishi mumkin.',
      data: { action: 'WARN', streamId: '9', streamCode: 'k7Qm2x' },
    });
    expect(
      await ds.query(
        `SELECT consumer, event_id FROM notification.processed_event ORDER BY event_id`,
      ),
    ).toEqual([
      {
        consumer: 'notification.fraud-measure',
        event_id: '3f0c1d0e-6a0b-4c4f-9a57-1f2d3c4b5a69',
      },
      { consumer: 'notification.fraud-measure', event_id: 'e-2' },
    ]);
    expect(
      await ds.query(
        `SELECT count(*)::int AS n FROM notification.notification_delivery`,
      ),
    ).toEqual([{ n: 0 }]);
    expect(sms.send).not.toHaveBeenCalled();
  });

  it('TC4: FRAUD_MEASURE_SMS=on, bloklash — bitta SMS (takrorda ham), kabinetda bitta xabar', async () => {
    const c = controller('on');
    const blocked = measure({
      eventId: 'b-1',
      action: FraudActionType.BLOCK_AFFILIATE,
      streamId: null,
      streamCode: null,
    });
    await c.onFraudMeasure(blocked);
    await c.onFraudMeasure(blocked);
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect(sms.send).toHaveBeenCalledWith(
      expect.objectContaining({ recipient: '+998901234567' }),
    );
    const all = await rows();
    expect(all.map((r) => [r.userId, r.type])).toEqual([
      ['42', 'fraud_measure'],
      [null, 'fraud_measure_sms'],
    ]);
    // kabinet ro‘yxatida (user_id bo‘yicha) — bitta
    expect(
      await ds.query(
        `SELECT count(*)::int AS n FROM notification.notification WHERE user_id = 42`,
      ),
    ).toEqual([{ n: 1 }]);
    expect(
      await ds.query(
        `SELECT channel, status FROM notification.notification_delivery`,
      ),
    ).toEqual([{ channel: NotificationChannel.SMS, status: 'SENT' }]);
  });

  it('TC3: qayta qo‘ng‘iroq eslatmasi — operator panelida bitta xabar', async () => {
    const c = controller();
    const event = {
      eventId: 'r-1',
      leadId: '1277',
      operatorId: '41',
      callbackAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    };
    await c.onCallbackReminder(event);
    await c.onCallbackReminder(event);
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      userId: '41',
      type: 'lead_callback_reminder',
      title: 'Qayta qo‘ng‘iroq vaqti yaqin',
      data: { leadId: '1277', callbackAt: event.callbackAt },
    });
    expect(all[0].body).toMatch(
      // yarim tunga yaqin yurganda vaqt ertangi kunga o‘tadi — unda sana ham bor («20.12 00:02»)
      /^Lid #1277: (\d{2}\.\d{2} )?\d{2}:\d{2} da mijozga qayta qo‘ng‘iroq qilish kerak\.$/,
    );
    // operator xabarni umumiy ro‘yxatdan ko‘radi (GET /notifications)
    const list = await new NotificationService(
      ds.getRepository(Notification),
      ds.getRepository(NotificationDelivery),
      [],
    ).findAll('41', {});
    expect(list).toMatchObject({ total: 1, unreadCount: 1 });
  });

  it('migratsiya qaytariladi va qayta qo‘llanadi (processed_event)', async () => {
    // BE-87: processed_event endi oxirgi migratsiya emas — undan keyingilari bilan birga qaytariladi
    const exists = async () =>
      (
        (await ds.query(
          `SELECT to_regclass('notification.processed_event') AS t`,
        )) as Array<{ t: string | null }>
      )[0].t !== null;
    for (let i = 0; i < 5 && (await exists()); i++)
      await ds.undoLastMigration();
    expect(
      await ds.query(`SELECT to_regclass('notification.processed_event') AS t`),
    ).toEqual([{ t: null }]);
    await ds.runMigrations();
    expect(
      await ds.query(
        `SELECT to_regclass('notification.processed_event')::text AS t`,
      ),
    ).toEqual([{ t: 'notification.processed_event' }]);
  });
});
