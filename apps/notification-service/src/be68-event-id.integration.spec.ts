import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import { Broadcast } from './entities/broadcast.entity';
import {
  NotificationChannel,
  NotificationDelivery,
} from './entities/notification-delivery.entity';
import { NotificationTemplate } from './entities/notification-template.entity';
import { Notification } from './entities/notification.entity';
import { NOTIFICATION_DB } from './database';
import { NotificationEventsController } from './notification-events.controller';
import { NotificationTemplateService } from './notification-template.service';
import { NotificationService } from './notification.service';
import { OrderSmsController } from './order-sms.controller';
import { OrderSmsJournalService } from './order-sms-journal.service';
import { OtpSmsController } from './otp-sms.controller';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** notification sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const SELLER_PHONE = '+998907776655';

/**
 * BE-68: outbox «kamida bir marta» yuboradi — bir hodisa ikki marta kelsa ham xabar bir marta (`eventId`,
 * `notification.processed_event`). Haqiqiy PostgreSQL.
 */
describeWithPostgres(
  'BE-68 hodisa eventId bo‘yicha bir marta (PostgreSQL)',
  () => {
    let ds: DataSource;
    let schemaLock: Client;
    let sms: {
      channel: NotificationChannel;
      isConfigured: () => boolean;
      send: jest.Mock;
    };
    let notifications: NotificationService;
    let orderSms: OrderSmsController;
    let events: NotificationEventsController;
    /** identity: sotuvchi (`identity.user.by-id`) va rol bo‘yicha faol xodimlar. */
    const staff = [
      { id: '5', phone: '+998900000005', email: null },
      { id: '6', phone: '+998900000006', email: null },
    ];
    const identity = {
      send: jest.fn((pattern: { cmd: string }) =>
        pattern.cmd === 'identity.user.active-by-role'
          ? of(staff)
          : of({ id: '42', phone: SELLER_PHONE }),
      ),
    };
    const count = async (sql: string, params: unknown[] = []) =>
      Number(
        ((await ds.query(sql, params)) as Array<{ n: number }>)[0]?.n ?? 0,
      );
    const notificationsOf = (type: string) =>
      count(
        `SELECT count(*)::int AS n FROM notification.notification WHERE type = $1`,
        [type],
      );
    const smsTo = (phone: string) =>
      sms.send.mock.calls.filter(([m]) => m.recipient === phone).length;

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
      notifications = new NotificationService(
        ds.getRepository(Notification),
        ds.getRepository(NotificationDelivery),
        [sms as never],
      );
      orderSms = new OrderSmsController(
        notifications,
        new OrderSmsJournalService(
          ds.getRepository(Notification),
          notifications,
        ),
        { send: () => of({ ok: false }) } as never,
        identity as never,
      );
      events = new NotificationEventsController(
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

    it('TC1: RabbitMQ qaytgach kelgan «Pul o‘tkazildi» — sotuvchiga bitta SMS (relay qayta yuborsa ham)', async () => {
      const paid = {
        eventId: '0b7d5f7e-6f1d-4c55-9a43-1f0e2c3d4b5a',
        withdrawalId: '15',
        affiliateId: '42',
        amount: 1_000_000,
        tax: 10_000,
        net: 990_000,
      };
      await orderSms.onWithdrawalPaid(paid);
      await orderSms.onWithdrawalPaid(paid);
      expect(smsTo(SELLER_PHONE)).toBe(1);
      expect(sms.send.mock.calls[0][0]).toMatchObject({
        body: 'Pul kartangizga o‘tkazildi: 990 000 so‘m. So‘rov 1 000 000 so‘m, 1% soliq 10 000 so‘m.',
      });
      expect(await notificationsOf('withdrawal_paid')).toBe(1);
      await expect(
        count(
          `SELECT count(*)::int AS n FROM notification.processed_event WHERE consumer = $1 AND event_id = $2`,
          ['notification.withdrawal-paid', paid.eventId],
        ),
      ).resolves.toBe(1);
    });

    it('TC3: bitta `finance.withdrawal.failed` ikki marta — sotuvchiga bitta SMS, moliyachilarga bittadan xabar', async () => {
      const failed = {
        eventId: '7c1e2a8b-1111-4b6a-8c3d-2e4f5a6b7c8d',
        withdrawalId: '16',
        affiliateId: '42',
        amount: 1_000_000,
        net: 990_000,
        cardMask: '8600 **** **** 1234',
        reason: 'Karta bloklangan',
      };
      for (let i = 0; i < 2; i++) {
        await orderSms.onWithdrawalFailed(failed);
        await events.withdrawalPayoutFailed(failed);
      }
      expect(smsTo(SELLER_PHONE)).toBe(1);
      expect(await notificationsOf('withdrawal_failed')).toBe(1);
      expect(await notificationsOf('withdrawal_payout_failed')).toBe(
        staff.length,
      );
      // ikki qabul qiluvchi — har biri o‘z nomi bilan bir marta
      expect(
        await ds.query(
          `SELECT consumer FROM notification.processed_event WHERE event_id = $1 ORDER BY consumer`,
          [failed.eventId],
        ),
      ).toEqual([
        { consumer: 'notification.withdrawal-failed.finance' },
        { consumer: 'notification.withdrawal-failed.seller' },
      ]);
    });

    it('TC4: to‘q sariq narx hodisasi qayta kelsa — har superadminga bitta xabar (ilgari `dedupeKey` siz edi)', async () => {
      const orange = {
        eventId: 'price-decision:91',
        productId: '30',
        productName: 'Simsiz quloqchin',
        price: 245_000,
        recommended: 262_000,
        reason: 'Raqobatchi narxi past',
        decidedBy: '7',
      };
      await events.priceOrange(orange);
      await events.priceOrange(orange);
      expect(await notificationsOf('price_orange')).toBe(staff.length);
      expect(identity.send).toHaveBeenCalledWith(
        { cmd: 'identity.user.active-by-role' },
        { role: 'SUPERADMIN' },
      );
      // boshqa qaror — yangi hodisa, yangi xabar
      await events.priceOrange({ ...orange, eventId: 'price-decision:92' });
      expect(await notificationsOf('price_orange')).toBe(staff.length * 2);
    });

    it('xabar yaratishda xato — belgi ham qaytariladi (bitta tranzaksiya), qayta kelgan hodisa ishlanadi', async () => {
      const lot = {
        eventId: '9a8b7c6d-2222-4e5f-8a9b-0c1d2e3f4a5b',
        lots: [
          {
            lotId: '3',
            sku: 'CH-1',
            productName: 'Choynak',
            batch: null,
            expiryDate: '2027-02-01',
            sellableUntil: '2026-12-03',
            quantity: 12,
          },
        ],
      };
      // xabar yozilishi baza darajasida rad etiladi — `processed_event` belgisi bilan bir tranzaksiyada
      await ds.query(
        `ALTER TABLE notification.notification ADD CONSTRAINT be68_no_lot CHECK (type <> 'lot_blocked') NOT VALID`,
      );
      try {
        await expect(events.lotBlocked(lot)).rejects.toThrow();
      } finally {
        await ds.query(
          'ALTER TABLE notification.notification DROP CONSTRAINT be68_no_lot',
        );
      }
      expect(
        await count(
          `SELECT count(*)::int AS n FROM notification.processed_event WHERE event_id = $1`,
          [lot.eventId],
        ),
      ).toBe(0);
      await events.lotBlocked(lot);
      await events.lotBlocked(lot);
      expect(await notificationsOf('lot_blocked')).toBe(staff.length);
    });

    it('TC5: SMS kod hodisasi ikki marta kelsa — bitta SMS; eventId siz (eski) — har safar', async () => {
      const otpSms = new OtpSmsController(
        sms as never,
        { get: () => undefined } as never,
        notifications,
      );
      const code = {
        eventId: '5e6f7a8b-3333-4c2d-9e1f-a0b1c2d3e4f5',
        phone: '+998901110001',
        code: '305918',
        purpose: 'REGISTER',
      };
      await otpSms.onCode(code);
      await otpSms.onCode(code);
      expect(smsTo(code.phone)).toBe(1);
      // kod bazaga yozilmaydi — faqat belgi
      expect(
        await count(
          `SELECT count(*)::int AS n FROM notification.notification WHERE body LIKE '%305918%'`,
        ),
      ).toBe(0);
      const legacy = {
        phone: '+998901110002',
        code: '111222',
        purpose: 'LOGIN',
      };
      await otpSms.onCode(legacy);
      await otpSms.onCode(legacy);
      expect(smsTo(legacy.phone)).toBe(2);
    });
  },
);
