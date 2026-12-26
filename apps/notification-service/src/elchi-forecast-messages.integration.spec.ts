import { ServiceUnavailableException } from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import { ElchiForecastFailedEvent, RpcHttpExceptionFilter } from '@app/common';
import { Broadcast } from './entities/broadcast.entity';
import {
  NotificationChannel,
  NotificationDelivery,
} from './entities/notification-delivery.entity';
import { NotificationTemplate } from './entities/notification-template.entity';
import { Notification } from './entities/notification.entity';
import { NOTIFICATION_DB } from './database';
import {
  ELCHI_FORECAST_PATH,
  ElchiForecastMessagesController,
} from './elchi-forecast-messages.controller';
import { NotificationTemplateService } from './notification-template.service';
import { NotificationService } from './notification.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** notification sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/**
 * BE-101 (TZ 6.7 ELC-7): Elchi prognozi yuborilmadi — har faol admin va superadminga xabar (ikki rolda bitta odam — bir
 * marta); bir kunga bir marta (`processOnce` + `dedupeKey`). Haqiqiy PostgreSQL.
 */
describeWithPostgres(
  'BE-101 Elchi prognozi yuborilmadi — adminga xabar (PostgreSQL)',
  () => {
    let ds: DataSource;
    let schemaLock: Client;
    let sms: {
      channel: NotificationChannel;
      isConfigured: () => boolean;
      send: jest.Mock;
    };
    let controller: ElchiForecastMessagesController;
    let users: Record<
      string,
      Array<{ id: string; phone: string; email: string | null }>
    >;
    let identityError: Error | null;
    const identity = {
      send: jest.fn((pattern: { cmd: string }, data: { role: string }) => {
        if (pattern.cmd !== 'identity.user.active-by-role')
          throw new Error(pattern.cmd);
        if (identityError)
          return new RpcHttpExceptionFilter().catch(
            identityError as never,
            {} as never,
          );
        return of(users[data.role] ?? []);
      }),
    };

    const event = (
      over: Partial<ElchiForecastFailedEvent> = {},
    ): ElchiForecastFailedEvent => ({
      eventId: 'elchi-forecast-failed:2027-01-12',
      date: '2027-01-12',
      channel: 'stub',
      attempts: 4,
      error: 'Elchi kanali javob bermadi (503)',
      occurredAt: '2027-01-12T13:45:00.000Z',
      ...over,
    });
    const rows = () =>
      ds.query(
        `SELECT user_id AS "userId", type, title, body, data, dedupe_key AS "dedupeKey"
           FROM notification.notification ORDER BY user_id, id`,
      ) as Promise<Array<Record<string, unknown>>>;
    const count = async (table: string) =>
      Number(
        (
          (await ds.query(
            `SELECT count(*)::int AS n FROM notification.${table}`,
          )) as Array<{ n: number }>
        )[0].n,
      );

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
        `TRUNCATE notification.notification_delivery, notification.notification, notification.processed_event,
                  notification.notification_template CASCADE`,
      );
      users = {
        ADMIN: [
          { id: '71', phone: '+998901110071', email: null },
          { id: '73', phone: '+998901110073', email: 'a@x.uz' },
        ],
        SUPERADMIN: [{ id: '73', phone: '+998901110073', email: 'a@x.uz' }],
      };
      identityError = null;
      identity.send.mockClear();
      sms = {
        channel: NotificationChannel.SMS,
        isConfigured: () => true,
        send: jest.fn(async () => undefined),
      };
      const notifications = new NotificationService(
        ds.getRepository(Notification),
        ds.getRepository(NotificationDelivery),
        [sms as never],
      );
      controller = new ElchiForecastMessagesController(
        notifications,
        new NotificationTemplateService(ds.getRepository(NotificationTemplate)),
        identity as never,
      );
    });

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

    it('har faol admin va superadminga bitta xabar (ikki rolli — bir marta): kun, kanal, urinishlar, xato', async () => {
      await controller.onFailed(event());
      const body =
        '12.01.2027: Elchi’ga quvvat prognozi yuborilmadi (stub, 4 urinish). Xato: Elchi kanali javob bermadi (503). ' +
        'Tarix: Admin → Elchi prognozi.';
      expect(await rows()).toEqual(
        ['71', '73'].map((userId) => ({
          userId,
          type: 'elchi_forecast_failed',
          title: 'Elchi prognozi yuborilmadi',
          body,
          data: {
            date: '2027-01-12',
            channel: 'stub',
            path: ELCHI_FORECAST_PATH,
          },
          dedupeKey: `elchi-forecast-failed:2027-01-12:user:${userId}`,
        })),
      );
      expect(identity.send.mock.calls.map((c) => c[1])).toEqual([
        { role: 'ADMIN' },
        { role: 'SUPERADMIN' },
      ]);
    });

    it('bir kunga bir marta: hodisa qayta kelsa (RMQ qayta yetkazishi, parallel) — yangi xabar yo‘q', async () => {
      await Promise.all([
        controller.onFailed(event()),
        controller.onFailed(event()),
      ]);
      await controller.onFailed(event());
      expect(await count('notification')).toBe(2);
      expect(
        await ds.query(
          `SELECT consumer FROM notification.processed_event WHERE event_id = 'elchi-forecast-failed:2027-01-12'`,
        ),
      ).toEqual([{ consumer: 'notification.elchi-forecast-failed' }]);
      await controller.onFailed(
        event({
          eventId: 'elchi-forecast-failed:2027-01-13',
          date: '2027-01-13',
        }),
      );
      expect(await count('notification')).toBe(4);
    });

    it('faol admin yo‘q — xabar yo‘q; buzilgan hodisa — tashlanadi; identity xatosi — qayta urinish uchun xato', async () => {
      users = {};
      await controller.onFailed(event());
      expect(await count('notification')).toBe(0);

      users = { ADMIN: [{ id: '71', phone: '+998901110071', email: null }] };
      await controller.onFailed(event({ date: '12.01.2027' }));
      await controller.onFailed(event({ eventId: '' }));
      expect(await count('notification')).toBe(0);

      identityError = new ServiceUnavailableException('identity');
      await expect(controller.onFailed(event())).rejects.toBeDefined();
      expect(await count('notification')).toBe(0);
    });
  },
);
