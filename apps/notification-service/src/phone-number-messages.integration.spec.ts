import { ServiceUnavailableException } from '@nestjs/common';
import { PATTERN_METADATA } from '@nestjs/microservices/constants';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  PHONE_NUMBER_ALERT_EVENT,
  PhoneNumberAlertEvent,
  PhoneNumberAlertKind,
  RpcHttpExceptionFilter,
} from '@app/common';
import { NOTIFICATION_DB } from './database';
import { NotificationModule } from './notification.module';
import { NotificationDelivery } from './entities/notification-delivery.entity';
import { Notification } from './entities/notification.entity';
import { NotificationService } from './notification.service';
import { PhoneNumberMessagesController } from './phone-number-messages.controller';

const url = process.env.TEST_DATABASE_URL;
/** notification sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = url ? describe : describe.skip;

describe('BE-93 raqam xabari ulangan', () => {
  it('controller modulda va `telephony.number.alert` ni tinglaydi', () => {
    expect(Reflect.getMetadata('controllers', NotificationModule)).toContain(
      PhoneNumberMessagesController,
    );
    expect(
      Reflect.getMetadata(
        PATTERN_METADATA,
        PhoneNumberMessagesController.prototype.onAlert,
      ),
    ).toEqual([PHONE_NUMBER_ALERT_EVENT]);
  });
});

/** BE-93 (TEL-15): raqam spam, almashtirildi, almashtirilmadi — har admin va superadminga bitta panel xabari. */
describeWithPostgres('BE-93 raqam xabarlari (PostgreSQL)', () => {
  let ds: DataSource;
  let lock: Client;
  let controller: PhoneNumberMessagesController;
  let identityDown = false;
  let users: Record<string, Array<{ id: string }>>;
  const identity = {
    send: (_: unknown, { role }: { role: string }) =>
      identityDown
        ? new RpcHttpExceptionFilter().catch(
            new ServiceUnavailableException(),
            {} as never,
          )
        : of(users[role]),
  };

  const event = (
    over: Partial<PhoneNumberAlertEvent> = {},
  ): PhoneNumberAlertEvent => ({
    eventId: 'e-1',
    kind: PhoneNumberAlertKind.SPAM,
    phoneNumberId: '12',
    number: '+998712000001',
    newNumber: null,
    reason: 'Javob foizi 20% (chegara 30%), oxirgi 7 kunda 60 qo‘ng‘iroq',
    error: null,
    usable: 2,
    at: '2027-01-14T23:40:00.000Z',
    ...over,
  });
  const rows = () =>
    ds.query(
      `SELECT user_id::text AS "userId", type, title, body, data FROM notification.notification ORDER BY id`,
    ) as Promise<
      Array<{
        userId: string;
        type: string;
        title: string;
        body: string;
        data: object;
      }>
    >;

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
      entities: NOTIFICATION_DB.entities as never,
      migrations: NOTIFICATION_DB.migrations as never,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    controller = new PhoneNumberMessagesController(
      new NotificationService(
        ds.getRepository(Notification),
        ds.getRepository(NotificationDelivery),
        [],
      ),
      identity as never,
    );
  }, 300_000);

  beforeEach(async () => {
    identityDown = false;
    // 73 — ikki rolda (bitta xabar), 75 — faqat superadmin
    users = {
      ADMIN: [{ id: '71' }, { id: '73' }],
      SUPERADMIN: [{ id: '73' }, { id: '75' }],
    };
    await ds.query(
      `TRUNCATE notification.notification_delivery, notification.notification, notification.processed_event CASCADE`,
    );
  });

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS notification CASCADE');
      await ds.destroy();
    }
    await lock?.end();
  });

  it('TC6: spam — har adminga bitta; takror hodisa ikkinchi xabar yaratmaydi', async () => {
    await controller.onAlert(event());
    await controller.onAlert(event());
    const saved = await rows();
    expect(saved.map((row) => row.userId)).toEqual(['71', '73', '75']);
    expect(saved[0]).toMatchObject({
      type: 'phone_number_alert',
      title: 'Raqam spam deb belgilandi: +998712000001',
      body: '+998712000001 yangi qo‘ng‘iroqlarda ishlatilmaydi. Javob foizi 20% (chegara 30%), oxirgi 7 kunda 60 qo‘ng‘iroq. Ishlatiladigan raqamlar: 2 ta.',
      data: { kind: 'SPAM', phoneNumberId: '12', newNumber: null },
    });
  });

  it('TC2, TC3: almashtirildi — yangi raqam; provayder xatosi — sababi va raqam qolmagani haqida ogohlantirish', async () => {
    await controller.onAlert(
      event({
        kind: PhoneNumberAlertKind.REPLACED,
        newNumber: '+998712000009',
      }),
    );
    await controller.onAlert(
      event({
        eventId: 'e-2',
        kind: PhoneNumberAlertKind.REPLACE_FAILED,
        error: 'provayder HTTP 503',
        reason: null,
        usable: 0,
      }),
    );
    const saved = await rows();
    expect(saved[0].title).toBe('Raqam almashtirildi: +998712000001');
    expect(saved[0].body).toContain('Yangi raqam — +998712000009');
    expect(saved[3].title).toBe('Raqam almashtirilmadi: +998712000001');
    expect(saved[3].body).toContain('Provayder xatosi: provayder HTTP 503.');
    expect(saved[3].body).toContain('To‘plamdagi raqam o‘zgarmadi');
    expect(saved[3].body).toContain('Ishlatiladigan raqam qolmadi');
    // provayder raqam bergan, bizda saqlanmagan: «o‘zgarmadi» deyilmaydi, yangi raqam ko‘rinadi
    await controller.onAlert(
      event({
        eventId: 'e-3',
        kind: PhoneNumberAlertKind.REPLACE_FAILED,
        newNumber: '+998712000009',
        error: 'baza xatosi',
      }),
    );
    const [last] = (await rows()).slice(-1);
    expect(last.body).toContain(
      'Provayder yangi raqam berdi — +998712000009, lekin u saqlanmadi: baza xatosi.',
    );
    expect(last.body).not.toContain('o‘zgarmadi');
  });

  it('noto‘g‘ri hodisa tashlanadi; identity javob bermasa — istisno (hodisa qayta keladi)', async () => {
    for (const bad of [
      event({ eventId: '' }),
      event({ kind: 'X' as never }),
      event({ number: 'x' }),
      event({ kind: PhoneNumberAlertKind.REPLACED }),
      null as never,
    ])
      await controller.onAlert(bad);
    users = { ADMIN: [], SUPERADMIN: [] };
    await controller.onAlert(event());
    expect(await rows()).toEqual([]);
    identityDown = true;
    await expect(controller.onAlert(event())).rejects.toBeDefined();
  });
});
