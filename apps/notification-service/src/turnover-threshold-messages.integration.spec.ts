import { ServiceUnavailableException } from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import { RpcHttpExceptionFilter, TurnoverThresholdEvent } from '@app/common';
import { Broadcast } from './entities/broadcast.entity';
import {
  NotificationChannel,
  NotificationDelivery,
} from './entities/notification-delivery.entity';
import { NotificationTemplate } from './entities/notification-template.entity';
import { Notification } from './entities/notification.entity';
import { NOTIFICATION_DB } from './database';
import { NotificationTemplateService } from './notification-template.service';
import { NotificationService } from './notification.service';
import { TurnoverThresholdMessagesController } from './turnover-threshold-messages.controller';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** notification sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/**
 * BE-104 (TZ 6.8 MOL-8, TC2): yillik tushum QQS chegarasiga yaqin — har faol moliya xodimi va superadminga (ikki rolda
 * bitta odam — bir marta); yiliga bir marta (`processOnce` + `dedupeKey`). Haqiqiy PostgreSQL.
 */
describeWithPostgres(
  'BE-104 yillik tushum ogohlantirishi — moliya va superadminga (PostgreSQL)',
  () => {
    let ds: DataSource;
    let schemaLock: Client;
    let sms: {
      channel: NotificationChannel;
      isConfigured: () => boolean;
      send: jest.Mock;
    };
    let controller: TurnoverThresholdMessagesController;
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
      over: Partial<TurnoverThresholdEvent> = {},
    ): TurnoverThresholdEvent => ({
      eventId: 'turnover-threshold:2026',
      year: '2026',
      revenue: 4_100_000_000,
      limit: 5_000_000_000,
      warningPercent: 80,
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
        FINANCE: [
          { id: '71', phone: '+998901110071', email: null },
          { id: '73', phone: '+998901110073', email: 'a@x.uz' },
        ],
        SUPERADMIN: [
          { id: '73', phone: '+998901110073', email: 'a@x.uz' },
          { id: '75', phone: '+998901110075', email: null },
        ],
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
      controller = new TurnoverThresholdMessagesController(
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

    it('har faol moliya xodimi va superadminga bitta xabar (ikki rolli — bir marta): yil, tushum, foiz, chegara', async () => {
      await controller.onThreshold(event());
      expect(await rows()).toEqual(
        ['71', '73', '75'].map((userId) => ({
          userId,
          type: 'turnover_threshold',
          title: '2026-yil tushumi: QQS chegarasining 82% i',
          body:
            '2026-yil boshidan platforma ulushi 4 100 000 000 so‘m, QQS chegarasi — 5 000 000 000 so‘m (82%). ' +
            'Chegaradan oshganda QQS kerak: buxgalter bilan kelishing. Moliya → Soliq hisoboti.',
          data: { year: '2026', revenue: 4_100_000_000, limit: 5_000_000_000 },
          dedupeKey: `turnover-threshold:2026:user:${userId}`,
        })),
      );
      expect(identity.send.mock.calls.map((c) => c[1])).toEqual([
        { role: 'FINANCE' },
        { role: 'SUPERADMIN' },
      ]);
    });

    it('bitta yilda bir marta: hodisa qayta kelsa (RMQ qayta yetkazishi, parallel) — yangi xabar yo‘q; keyingi yil — yangi', async () => {
      await Promise.all([
        controller.onThreshold(event()),
        controller.onThreshold(event()),
      ]);
      await controller.onThreshold(event({ revenue: 4_900_000_000 }));
      expect(await count('notification')).toBe(3);
      await controller.onThreshold(
        event({ eventId: 'turnover-threshold:2027', year: '2027' }),
      );
      expect(await count('notification')).toBe(6);
    });

    it('faol xodim yo‘q yoki buzilgan hodisa — xabar yo‘q; identity xatosi — qayta urinish uchun xato', async () => {
      users = {};
      await controller.onThreshold(event());
      expect(await count('notification')).toBe(0);

      users = { FINANCE: [{ id: '71', phone: '+998901110071', email: null }] };
      await controller.onThreshold(event({ year: '26' }));
      await controller.onThreshold(event({ eventId: '' }));
      await controller.onThreshold(event({ limit: 0 }));
      expect(await count('notification')).toBe(0);

      identityError = new ServiceUnavailableException('identity');
      await expect(controller.onThreshold(event())).rejects.toBeDefined();
      expect(await count('notification')).toBe(0);
    });
  },
);
