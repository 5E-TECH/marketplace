import { ServiceUnavailableException } from '@nestjs/common';
import { Client } from 'pg';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CallReviewQuotaShortfallEvent,
  IDENTITY_USER_NAMES,
  RpcHttpExceptionFilter,
} from '@app/common';
import { Broadcast } from './entities/broadcast.entity';
import {
  NotificationChannel,
  NotificationDelivery,
} from './entities/notification-delivery.entity';
import { NotificationTemplate } from './entities/notification-template.entity';
import { Notification } from './entities/notification.entity';
import { NOTIFICATION_DB } from './database';
import {
  CALL_REVIEW_QUOTA_CONSUMER,
  CALL_REVIEW_QUOTA_PATH,
  CallReviewMessagesController,
} from './call-review-messages.controller';
import { NotificationTemplateService } from './notification-template.service';
import { NotificationService } from './notification.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** notification sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/**
 * BE-89 (TZ TEL-12, TC2): hafta tugadi, baho kvotasi bajarilmagan — har faol nazoratchi va adminga panel xabari; SMS yo‘q;
 * haftasiga bir marta (`processOnce` + `dedupeKey`). Haqiqiy PostgreSQL.
 */
describeWithPostgres(
  'BE-89 baho kvotasi — nazoratchi va adminga haftalik ogohlantirish (PostgreSQL)',
  () => {
    let ds: DataSource;
    let schemaLock: Client;
    let sms: {
      channel: NotificationChannel;
      isConfigured: () => boolean;
      send: jest.Mock;
    };
    let controller: CallReviewMessagesController;
    let users: Record<string, Array<{ id: string }>>;
    let identityError: Error | null;
    let namesDown: boolean;
    const identity = {
      send: jest.fn(
        (pattern: { cmd: string }, data: { role?: string; ids?: string[] }) => {
          if (pattern.cmd === IDENTITY_USER_NAMES)
            return namesDown
              ? throwError(() => new Error('identity band'))
              : of(
                  (data.ids ?? [])
                    .filter((id) => id === '42')
                    .map((id) => ({
                      id,
                      name: 'Dilnoza',
                      role: 'OPERATOR_LEAD',
                    })),
                );
          if (pattern.cmd !== 'identity.user.active-by-role')
            throw new Error(pattern.cmd);
          if (identityError)
            return new RpcHttpExceptionFilter().catch(
              identityError as never,
              {} as never,
            );
          return of(users[data.role!] ?? []);
        },
      ),
    };

    const event = (
      over: Partial<CallReviewQuotaShortfallEvent> = {},
    ): CallReviewQuotaShortfallEvent => ({
      eventId: 'call-review-quota:2026-12-21',
      weekStart: '2026-12-21',
      weekEnd: '2026-12-27',
      required: 5,
      operators: [
        { operatorId: '42', reviews: 4 },
        { operatorId: '43', reviews: 0 },
      ],
      at: '2026-12-27T19:15:00.000Z',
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
        SUPERVISOR: [{ id: '71' }],
        ADMIN: [{ id: '3' }, { id: '71' }],
      };
      identityError = null;
      namesDown = false;
      identity.send.mockClear();
      sms = {
        channel: NotificationChannel.SMS,
        isConfigured: () => true,
        send: jest.fn(async () => undefined),
      };
      controller = new CallReviewMessagesController(
        new NotificationService(
          ds.getRepository(Notification),
          ds.getRepository(NotificationDelivery),
          [sms as never],
        ),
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

    it('TC2: har faol nazoratchi va adminga bitta panel xabari (operator ismi yoki #ID, n/5); SMS yo‘q', async () => {
      await controller.onShortfall(event());
      const body =
        '21.12.2026–27.12.2026 haftasida 2 operatorga 5 tadan kam baho yozildi: Dilnoza (4/5), #43 (0/5). ' +
        'Kvota: Nazoratchi → Qo‘ng‘iroq baholari.';
      const data = {
        weekStart: '2026-12-21',
        weekEnd: '2026-12-27',
        required: 5,
        operators: [
          { operatorId: '42', reviews: 4 },
          { operatorId: '43', reviews: 0 },
        ],
        path: CALL_REVIEW_QUOTA_PATH,
      };
      // nazoratchi ham admin bo‘lsa — bitta xabar
      expect(await rows()).toEqual(
        ['3', '71'].map((userId) => ({
          userId,
          type: 'call_review_quota_weekly',
          title: 'Baholash kvotasi bajarilmadi: 2 operator',
          body,
          data,
          dedupeKey: `call-review-quota:2026-12-21:user:${userId}`,
        })),
      );
      expect(await count('notification_delivery')).toBe(0);
      expect(sms.send).not.toHaveBeenCalled();
    });

    it('bir marta: qayta kelgan va parallel hodisa — yangi xabar yo‘q; keyingi hafta — yangi', async () => {
      await Promise.all([
        controller.onShortfall(event()),
        controller.onShortfall(event()),
      ]);
      await controller.onShortfall(event());
      expect(await count('notification')).toBe(2);
      expect(
        await ds.query(
          `SELECT consumer FROM notification.processed_event WHERE event_id = 'call-review-quota:2026-12-21'`,
        ),
      ).toEqual([{ consumer: CALL_REVIEW_QUOTA_CONSUMER }]);
      await controller.onShortfall(
        event({
          eventId: 'call-review-quota:2026-12-28',
          weekStart: '2026-12-28',
          weekEnd: '2027-01-03',
        }),
      );
      expect(await count('notification')).toBe(4);
    });

    it('ismlar olinmasa — #ID bilan; buzilgan hodisa va qabul qiluvchisiz — xabar yo‘q', async () => {
      namesDown = true;
      await controller.onShortfall(event());
      expect(((await rows())[0].body as string).includes('#42 (4/5)')).toBe(
        true,
      );

      await ds.query(
        `TRUNCATE notification.notification, notification.processed_event CASCADE`,
      );
      await controller.onShortfall(event({ weekStart: '21.12.2026' }));
      await controller.onShortfall(event({ operators: [] }));
      await controller.onShortfall(event({ required: 0 }));
      users = {};
      await controller.onShortfall(event());
      expect(await count('notification')).toBe(0);
      expect(await count('processed_event')).toBe(0);
    });

    it('identity (rol ro‘yxati) javob bermasa — xato (qayta urinish), qayd yozilmaydi; keyin xabar boradi', async () => {
      identityError = new ServiceUnavailableException('identity ishlamayapti');
      await expect(controller.onShortfall(event())).rejects.toBeDefined();
      expect(await count('processed_event')).toBe(0);
      identityError = null;
      await controller.onShortfall(event());
      expect(await count('notification')).toBe(2);
    });
  },
);
