import { Client } from 'pg';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import { BasePriceRequestStatus, BasePriceReviewedEvent } from '@app/common';
import { BasePriceMessagesController } from './base-price-messages.controller';
import { NOTIFICATION_DB } from './database';
import {
  NotificationChannel,
  NotificationDelivery,
} from './entities/notification-delivery.entity';
import { Notification } from './entities/notification.entity';
import { NotificationService } from './notification.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** notification sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const OWNER = '7001';
const SELLER_A = '801';
const SELLER_B = '802';

/**
 * BE-100 (OPT-6, TZ 6.12): bazaviy narx so‘rovi qarori — haqiqiy PostgreSQL. Optovikka tasdiq yoki rad (sabab bilan);
 * tasdiqda mijoz narxi o‘zgargan bo‘lsa shu mahsulotda sahifasi bor sotuvchilarga «Offer narxi o‘zgardi». Takror hodisa
 * — xabar takrorlanmaydi (BE-68 `eventId`); lead-service javob bermasa — qayta urinishda faqat sotuvchilarga.
 */
describeWithPostgres(
  'BE-100 bazaviy narx qarori xabarlari (PostgreSQL)',
  () => {
    let ds: DataSource;
    let schemaLock: Client;
    let notifications: NotificationService;
    let controller: BasePriceMessagesController;
    let leadDown: boolean;
    const lead = {
      send: jest.fn((pattern: { cmd: string }, data: { productId: string }) => {
        if (pattern.cmd !== 'lead.offer.affiliates')
          throw new Error(pattern.cmd);
        if (leadDown)
          return throwError(() => ({
            statusCode: 503,
            message: 'lead-service ishlamayapti',
          }));
        return of(
          data.productId === '42' ? [SELLER_A, SELLER_B, SELLER_A] : [],
        );
      }),
    };

    const event = (
      over: Partial<BasePriceReviewedEvent> = {},
    ): BasePriceReviewedEvent => ({
      eventId: 'base-price-request:12',
      requestId: '12',
      productId: '42',
      productName: 'Simsiz quloqchin',
      wholesalerId: '15',
      ownerUserId: OWNER,
      decision: BasePriceRequestStatus.APPROVED,
      currentBasePrice: 140_000,
      newBasePrice: 170_000,
      note: 'Raqobatchi narxi past',
      previousApprovedPrice: 262_000,
      approvedPrice: 270_000,
      at: '2026-12-25T11:30:00.000Z',
      ...over,
    });

    const rows = () =>
      ds.query(
        `SELECT user_id::text AS "userId", type, title, body, data, dedupe_key AS "dedupeKey"
         FROM notification.notification ORDER BY id`,
      ) as Promise<
        Array<{
          userId: string;
          type: string;
          title: string;
          body: string;
          data: Record<string, unknown>;
          dedupeKey: string;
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
      await schemaLock.query('DROP SCHEMA IF EXISTS notification CASCADE');
      await schemaLock.query('CREATE SCHEMA notification');
      ds = await new DataSource({
        type: 'postgres',
        url: testDatabaseUrl,
        schema: 'notification',
        entities: NOTIFICATION_DB.entities as never,
        migrations: NOTIFICATION_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
    }, 120_000);

    beforeEach(async () => {
      await ds.query(
        `TRUNCATE notification.notification_delivery, notification.notification, notification.processed_event CASCADE`,
      );
      leadDown = false;
      lead.send.mockClear();
      notifications = new NotificationService(
        ds.getRepository(Notification),
        ds.getRepository(NotificationDelivery),
        [
          {
            channel: NotificationChannel.SMS,
            isConfigured: () => true,
            send: jest.fn(async () => undefined),
          } as never,
        ],
      );
      controller = new BasePriceMessagesController(
        notifications,
        lead as never,
      );
    });

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS notification CASCADE');
        await ds.destroy();
      }
      await schemaLock?.end();
    });

    it('tasdiq, mijoz narxi o‘zgardi: optovikka va har sotuvchiga bitta kabinet xabari (SMS yo‘q); takror hodisa — yangi xabar yo‘q', async () => {
      await controller.onReviewed(event());
      await controller.onReviewed(event());
      const list = await rows();
      expect(list).toEqual([
        {
          userId: OWNER,
          type: 'base_price_approved',
          title: 'Bazaviy narx o‘zgardi',
          body: '«Simsiz quloqchin»: bazaviy narx 140 000 → 170 000 so‘m. Yangi narx yangi buyurtmalarga qo‘llanadi, avvalgi buyurtmalar eski narxda qoladi.',
          data: { requestId: '12', productId: '42', decision: 'APPROVED' },
          dedupeKey: `base-price-request:12:user:${OWNER}`,
        },
        ...[SELLER_A, SELLER_B].map((userId) => ({
          userId,
          type: 'offer_price_changed',
          title: 'Offer narxi o‘zgardi',
          body: '«Simsiz quloqchin»: mijoz narxi 262 000 → 270 000 so‘m (yangi buyurtmalarga). Sahifangizdagi narx yangi narxdan past bo‘lsa, sahifa endi 270 000 so‘mdan ko‘rsatadi — narxingizni tekshiring.',
          data: { productId: '42', previousPrice: 262_000, price: 270_000 },
          dedupeKey: `base-price-request:12:seller:${userId}`,
        })),
      ]);
      // kabinet xabari — SMS yetkazish qatori yo‘q
      const deliveries = (await ds.query(
        'SELECT count(*)::int AS n FROM notification.notification_delivery',
      )) as Array<{ n: number }>;
      expect(deliveries[0].n).toBe(0);
      // takror hodisa ham `eventId` bo‘yicha belgilangan — har iste’molchiga bitta
      const processed = (await ds.query(
        `SELECT consumer FROM notification.processed_event WHERE event_id = 'base-price-request:12' ORDER BY consumer`,
      )) as Array<{ consumer: string }>;
      expect(processed.map((p) => p.consumer)).toEqual([
        'notification.base-price-reviewed.sellers',
        'notification.base-price-reviewed.wholesaler',
      ]);
    });

    it('tasdiq, mijoz narxi o‘zgarmadi: faqat optovikka (sotuvchilar so‘ralmaydi)', async () => {
      await controller.onReviewed(
        event({ previousApprovedPrice: 262_000, approvedPrice: 262_000 }),
      );
      expect((await rows()).map((r) => [r.userId, r.type])).toEqual([
        [OWNER, 'base_price_approved'],
      ]);
      expect(lead.send).not.toHaveBeenCalled();
    });

    it('TC3: rad — optovikka sabab bilan, eski narx amal qiladi; sotuvchilarga hech narsa', async () => {
      await controller.onReviewed(
        event({
          decision: BasePriceRequestStatus.REJECTED,
          note: 'Narx oshishi hujjat bilan tasdiqlanmagan',
          approvedPrice: 262_000,
        }),
      );
      expect(await rows()).toEqual([
        expect.objectContaining({
          userId: OWNER,
          type: 'base_price_rejected',
          title: 'Bazaviy narx so‘rovi rad etildi',
          body: '«Simsiz quloqchin»: bazaviy narxni 170 000 so‘mga o‘zgartirish so‘rovi rad etildi — 140 000 so‘m amal qiladi. Sabab: Narx oshishi hujjat bilan tasdiqlanmagan',
        }),
      ]);
      expect(lead.send).not.toHaveBeenCalled();
    });

    it('lead-service javob bermasa — xato (qayta urinish); qayta urinishda optovik xabari takrorlanmaydi, sotuvchilarga yetadi', async () => {
      leadDown = true;
      await expect(controller.onReviewed(event())).rejects.toBeDefined();
      expect((await rows()).map((r) => r.userId)).toEqual([OWNER]);
      leadDown = false;
      await controller.onReviewed(event());
      expect((await rows()).map((r) => r.userId)).toEqual([
        OWNER,
        SELLER_A,
        SELLER_B,
      ]);
    });

    it('kabinet egasi yo‘q — optovikka xabar yo‘q, sotuvchilarga bor; buzilgan hodisa — hech narsa', async () => {
      await controller.onReviewed(event({ ownerUserId: null }));
      expect((await rows()).map((r) => r.userId)).toEqual([SELLER_A, SELLER_B]);
      await ds.query(
        'TRUNCATE notification.notification, notification.processed_event CASCADE',
      );
      for (const broken of [
        event({ requestId: 'abc' }),
        event({ productId: '' }),
        event({ decision: 'MAYBE' as never }),
        event({ newBasePrice: -1 }),
      ])
        await controller.onReviewed(broken);
      expect(await rows()).toEqual([]);
    });
  },
);
