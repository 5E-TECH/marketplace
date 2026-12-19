import { ServiceUnavailableException } from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import { ProblemOrdersDailyEvent, RpcHttpExceptionFilter } from '@app/common';
import { Broadcast } from './entities/broadcast.entity';
import {
  NotificationChannel,
  NotificationDelivery,
} from './entities/notification-delivery.entity';
import { NotificationTemplate } from './entities/notification-template.entity';
import { Notification } from './entities/notification.entity';
import { NOTIFICATION_DB } from './database';
import {
  PROBLEM_ORDERS_PATH,
  ProblemOrdersMessagesController,
} from './problem-orders-messages.controller';
import { NotificationTemplateService } from './notification-template.service';
import { NotificationService } from './notification.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** notification sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/**
 * BE-96 (TZ 6.5 BUY-7): muammoli buyurtmalarning kunlik xabari — har faol nazoratchiga panel xabari (BE-47 kanali), SMS
 * yo‘q; bir kunga bir marta (`processOnce` + `dedupeKey`). Haqiqiy PostgreSQL.
 */
describeWithPostgres(
  'BE-96 muammoli buyurtmalar — nazoratchiga kunlik panel xabari (PostgreSQL)',
  () => {
    let ds: DataSource;
    let schemaLock: Client;
    let sms: {
      channel: NotificationChannel;
      isConfigured: () => boolean;
      send: jest.Mock;
    };
    let controller: ProblemOrdersMessagesController;
    let supervisors: Array<{ id: string }>;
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
        return of(data.role === 'SUPERVISOR' ? supervisors : []);
      }),
    };

    const event = (
      over: Partial<ProblemOrdersDailyEvent> = {},
    ): ProblemOrdersDailyEvent => ({
      eventId: 'problem-orders:2027-01-10',
      date: '2027-01-10',
      total: 6,
      counts: { STALE_STATUS: 3, ADDRESS_INVALID: 1, CUSTOMER_REASKED: 2 },
      occurredAt: '2027-01-10T03:00:00.000Z',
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
      supervisors = [{ id: '71' }, { id: '72' }];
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
      controller = new ProblemOrdersMessagesController(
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

    it('har faol nazoratchiga bitta panel xabari (sabablar soni, ro‘yxat yo‘li); SMS va yetkazish yozuvi yo‘q', async () => {
      await controller.onDaily(event());

      const body =
        '10.01.2027: 3 kundan ortiq bir holatda — 3, manzil noto‘g‘ri — 1, mijoz qayta so‘ragan — 2. ' +
        'Ro‘yxat: Nazoratchi → Muammoli buyurtmalar.';
      const data = {
        date: '2027-01-10',
        total: 6,
        counts: { STALE_STATUS: 3, ADDRESS_INVALID: 1, CUSTOMER_REASKED: 2 },
        path: PROBLEM_ORDERS_PATH,
      };
      expect(await rows()).toEqual(
        ['71', '72'].map((userId) => ({
          userId,
          type: 'problem_orders_daily',
          title: 'Muammoli buyurtmalar: 6 ta',
          body,
          data,
          dedupeKey: `problem-orders:2027-01-10:user:${userId}`,
        })),
      );
      expect(identity.send).toHaveBeenCalledWith(
        { cmd: 'identity.user.active-by-role' },
        { role: 'SUPERVISOR' },
      );
      expect(await count('notification_delivery')).toBe(0);
      expect(sms.send).not.toHaveBeenCalled();
    });

    it('kunlik xabar bir marta: shu hodisa qayta kelsa (RMQ qayta yetkazishi, parallel) — yangi xabar yo‘q', async () => {
      await Promise.all([
        controller.onDaily(event()),
        controller.onDaily(event()),
      ]);
      await controller.onDaily(event());
      expect(await count('notification')).toBe(2);
      expect(
        await ds.query(
          `SELECT consumer FROM notification.processed_event WHERE event_id = 'problem-orders:2027-01-10'`,
        ),
      ).toEqual([{ consumer: 'notification.problem-orders-daily' }]);

      // keyingi kun — yangi xabar
      await controller.onDaily(
        event({ eventId: 'problem-orders:2027-01-11', date: '2027-01-11' }),
      );
      expect(await count('notification')).toBe(4);
    });

    it('faol nazoratchi yo‘q — xabar yo‘q; buzilgan hodisa (kun yo‘q, soni 0) — tashlanadi', async () => {
      supervisors = [];
      await controller.onDaily(event());
      expect(await count('notification')).toBe(0);

      supervisors = [{ id: '71' }];
      await controller.onDaily(event({ date: '10.01.2027' }));
      await controller.onDaily(event({ total: 0 }));
      expect(await count('notification')).toBe(0);
      expect(await count('processed_event')).toBe(0);
    });

    it('identity javob bermasa — xato (RMQ qayta urinadi), qayd yozilmaydi; keyin xabar boradi', async () => {
      identityError = new ServiceUnavailableException('identity ishlamayapti');
      await expect(controller.onDaily(event())).rejects.toBeDefined();
      expect(await count('processed_event')).toBe(0);

      identityError = null;
      await controller.onDaily(event());
      expect(await count('notification')).toBe(2);
    });
  },
);
