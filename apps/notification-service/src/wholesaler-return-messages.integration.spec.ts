import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  LotReturnRejectedEvent,
  LotReturnScheduledEvent,
  RpcHttpExceptionFilter,
  WholesalerReturnActCancelledEvent,
  WholesalerReturnActHandedEvent,
  WholesalerReturnActReadyEvent,
} from '@app/common';
import { Broadcast } from './entities/broadcast.entity';
import {
  NotificationChannel,
  NotificationDelivery,
} from './entities/notification-delivery.entity';
import { NotificationTemplate } from './entities/notification-template.entity';
import { Notification } from './entities/notification.entity';
import { NOTIFICATION_DB } from './database';
import { NotificationService } from './notification.service';
import {
  dmyOf,
  WholesalerReturnMessagesController,
} from './wholesaler-return-messages.controller';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** cabinet-messages.integration.spec bilan bir xil — notification sxemasini DROP/CREATE qiladi. */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/** BE-57 (OMB-6): optovikka topshirish xabarlari — optovik kabineti egasiga, faqat kabinet (haqiqiy PostgreSQL). */
describeWithPostgres(
  'BE-57 optovikka topshirish xabarlari (PostgreSQL)',
  () => {
    let ds: DataSource;
    let schemaLock: Client;
    let sms: {
      channel: NotificationChannel;
      isConfigured: () => boolean;
      send: jest.Mock;
    };
    let catalogError: Error | null;
    let controller: WholesalerReturnMessagesController;
    const shops: Record<string, Record<string, unknown>> = {
      '15': {
        id: '15',
        name: 'Gadget Trade',
        phone: '+998901110015',
        ownerUserId: '501',
      },
      '16': {
        id: '16',
        name: 'Termos Savdo',
        phone: '+998901110016',
        ownerUserId: null,
      },
    };

    const scheduled = (
      over: Partial<LotReturnScheduledEvent> = {},
    ): LotReturnScheduledEvent => ({
      requestId: '7',
      number: 'RR-000007',
      lotId: '348',
      lotNumber: 'PS-000098',
      wholesalerId: '15',
      productName: 'Vitamin D3',
      sku: 'VIT-D3-60',
      quantity: 5,
      pickupDate: '2026-12-20',
      rescheduled: false,
      scheduledAt: '2026-12-18T09:00:00.000Z',
      ...over,
    });
    const rejected = (
      over: Partial<LotReturnRejectedEvent> = {},
    ): LotReturnRejectedEvent => ({
      ...scheduled(),
      reason: 'Partiya hujjati yo‘q',
      rejectedAt: '2026-12-18T09:00:00.000Z',
      ...over,
    });
    const totals = {
      totalQuantity: 8,
      defectQuantity: 3,
      lotReturnQuantity: 5,
    };
    const ready = (
      over: Partial<WholesalerReturnActReadyEvent> = {},
    ): WholesalerReturnActReadyEvent => ({
      actId: '1',
      number: 'OT-000001',
      wholesalerId: '15',
      ...totals,
      pickupDate: '2026-12-20',
      createdAt: '2026-12-18T09:15:00.000Z',
      ...over,
    });
    const handed: WholesalerReturnActHandedEvent = {
      actId: '1',
      number: 'OT-000001',
      wholesalerId: '15',
      ...totals,
      requestIds: ['7'],
      handedAt: '2026-12-20T07:30:00.000Z',
    };
    const cancelled: WholesalerReturnActCancelledEvent = {
      actId: '2',
      number: 'OT-000002',
      wholesalerId: '15',
      cancelledAt: '2026-12-18T10:00:00.000Z',
    };

    const rows = () =>
      ds.query(
        `SELECT user_id::text AS "userId", type, title, body, dedupe_key AS "dedupeKey"
         FROM notification.notification ORDER BY id`,
      ) as Promise<
        Array<{
          userId: string;
          type: string;
          title: string;
          body: string;
          dedupeKey: string;
        }>
      >;
    const deliveries = () =>
      ds.query(
        'SELECT channel FROM notification.notification_delivery',
      ) as Promise<unknown[]>;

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
        'TRUNCATE notification.notification_delivery, notification.notification CASCADE',
      );
      catalogError = null;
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
      controller = new WholesalerReturnMessagesController(notifications, {
        send: (pattern: { cmd: string }, data: { shopId: string }) => {
          if (pattern.cmd !== 'catalog.shop.get-by-id')
            throw new Error(pattern.cmd);
          if (catalogError)
            return new RpcHttpExceptionFilter().catch(
              catalogError as never,
              {} as never,
            );
          const shop = shops[String(data.shopId)];
          return shop
            ? of(shop)
            : new RpcHttpExceptionFilter().catch(
                new NotFoundException('Do‘kon topilmadi'),
                {} as never,
              );
        },
      } as never);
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

    it('beshta hodisa — egasiga bittadan kabinet xabari, SMS yo‘q; TC1 sonlari (8 = brak 3 + qaytarib olish 5)', async () => {
      await controller.onLotReturnScheduled(scheduled());
      await controller.onActReady(ready());
      await controller.onActHanded(handed);
      await controller.onActCancelled(cancelled);
      await controller.onLotReturnRejected(
        rejected({ requestId: '8', number: 'RR-000008' }),
      );
      const list = await rows();
      expect(list.map((row) => [row.userId, row.type, row.title])).toEqual([
        ['501', 'lot_return_scheduled', 'Olib ketish kuni belgilandi'],
        ['501', 'wholesaler_return_ready', 'Topshirish akti tayyor'],
        ['501', 'wholesaler_return_handed', 'Tovar optovikka topshirildi'],
        ['501', 'wholesaler_return_cancelled', 'Topshirish akti bekor qilindi'],
        ['501', 'lot_return_rejected', 'Qaytarib olish so‘rovi rad etildi'],
      ]);
      expect(list[0].body).toBe(
        'Vitamin D3 (VIT-D3-60), partiya PS-000098, 5 dona — olib ketish kuni 20.12.2026 (RR-000007). Vakilingiz ishonchnoma bilan omborga kelsin.',
      );
      expect(list[1].body).toContain(
        'OT-000001: 8 dona (brak 3, qaytarib olish 5)',
      );
      expect(list[1].body).toContain('olib ketish kuni 20.12.2026');
      expect(list[2].body).toContain(
        'OT-000001: 8 dona (brak 3, qaytarib olish 5) vakilingizga topshirildi',
      );
      for (const row of list) {
        expect(row.dedupeKey.length).toBeLessThanOrEqual(120);
        expect(row.type.length).toBeLessThanOrEqual(50);
      }
      expect(await deliveries()).toEqual([]);
      expect(sms.send).not.toHaveBeenCalled();
    });

    it('TC4: rad etish — sabab xabarda (boshqaruv belgilari tozalangan)', async () => {
      await controller.onLotReturnRejected(
        rejected({ reason: 'Hujjat\u0085 yo‘q‮' }),
      );
      const [row] = await rows();
      expect(row.body).toBe(
        'Vitamin D3 (VIT-D3-60), partiya PS-000098, 5 dona — so‘rov RR-000007 rad etildi, partiya sotuvda qoladi. Sabab: Hujjat yo‘q',
      );
    });

    it('takror hodisa — bitta xabar; kun o‘zgarsa — yangi xabar «o‘zgardi»', async () => {
      await controller.onActReady(ready());
      await controller.onActReady(ready());
      await controller.onLotReturnScheduled(scheduled());
      await controller.onLotReturnScheduled(scheduled());
      await controller.onLotReturnScheduled(
        scheduled({ pickupDate: '2026-12-22', rescheduled: true }),
      );
      expect((await rows()).map((row) => row.title)).toEqual([
        'Topshirish akti tayyor',
        'Olib ketish kuni belgilandi',
        'Olib ketish kuni o‘zgardi',
      ]);
    });

    it('egasi yo‘q yoki optovik topilmadi (404) — jim, xabar yo‘q; buzilgan hodisa — tashlanadi', async () => {
      await controller.onActReady(ready({ wholesalerId: '16' }));
      await controller.onActHanded({ ...handed, wholesalerId: '99' });
      await controller.onLotReturnScheduled(
        scheduled({ pickupDate: '20.12.2026' }),
      );
      await controller.onActCancelled({ ...cancelled, actId: '' });
      expect(await rows()).toEqual([]);
    });

    it('katalog ishlamasa (503) — xato qaytadi (DLQ), hech narsa yozilmaydi', async () => {
      catalogError = new ServiceUnavailableException('katalog');
      await expect(controller.onActHanded(handed)).rejects.toMatchObject({
        status: 503,
      });
      expect(await rows()).toEqual([]);
    });

    it('akt tayyor: olib ketish kuni yo‘q (faqat brak) — kun yozilmaydi; brak bo‘lmasa qavsda faqat qaytarib olish', async () => {
      await controller.onActReady(
        ready({
          pickupDate: null,
          totalQuantity: 3,
          defectQuantity: 3,
          lotReturnQuantity: 0,
        }),
      );
      await controller.onActReady(
        ready({
          actId: '3',
          number: 'OT-000003',
          totalQuantity: 5,
          defectQuantity: 0,
          lotReturnQuantity: 5,
        }),
      );
      const [onlyDefect, onlyLot] = await rows();
      expect(onlyDefect.body).toBe(
        'OT-000001: 3 dona (brak 3) topshirishga tayyor. Vakilingiz ishonchnoma bilan omborga kelsin — akt kabinetda (Qoldiq → Brak).',
      );
      expect(onlyLot.body).toContain('OT-000003: 5 dona (qaytarib olish 5)');
      expect(dmyOf('2026-02-30x')).toBeNull();
    });
  },
);
