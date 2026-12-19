import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import { RpcHttpExceptionFilter, StaleLotsWeeklyEvent } from '@app/common';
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
import { StaleLotsMessagesController } from './stale-lots-messages.controller';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** notification sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const OWNER_A = '501';
const OWNER_B = '502';

/**
 * BE-98 (TZ 6.6 OMB-8): 90 kun sotilmagan partiyalar — optovik kabinetiga haftalik ro‘yxat, haqiqiy PostgreSQL.
 * Faqat partiyalar egasi optovikka; haftasiga bitta xabar (takror hodisa — ikkinchi xabar yo‘q).
 */
describeWithPostgres(
  'BE-98 sotilmagan tovar — optovik kabineti xabari (PostgreSQL)',
  () => {
    let ds: DataSource;
    let schemaLock: Client;
    let sms: {
      channel: NotificationChannel;
      isConfigured: () => boolean;
      send: jest.Mock;
    };
    let notifications: NotificationService;
    let templates: NotificationTemplateService;
    let catalogError: Error | null;
    let controller: StaleLotsMessagesController;
    const shops: Record<string, Record<string, unknown>> = {
      '15': { id: '15', name: 'Gadget Trade', ownerUserId: OWNER_A },
      '17': { id: '17', name: 'Vita Savdo', ownerUserId: OWNER_B },
      '16': { id: '16', name: 'Termos Savdo', ownerUserId: null },
    };
    const catalog = {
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
    };

    const lot = (
      n: number,
      over: Partial<StaleLotsWeeklyEvent['lots'][number]> = {},
    ): StaleLotsWeeklyEvent['lots'][number] => ({
      lotId: String(340 + n),
      lotNumber: `PS-0001${String(n).padStart(2, '0')}`,
      productId: String(500 + n),
      productName: `Termos ${n} l`,
      sku: `TRM-${n}`,
      batch: null,
      onHand: 10 * n,
      receivedOn: '2026-08-20',
      lastSaleOn: null,
      daysWithoutSale: 130 - n,
      ...over,
    });
    const weekly = (
      over: Partial<StaleLotsWeeklyEvent> = {},
    ): StaleLotsWeeklyEvent => ({
      eventId: 'stale-lots:15:2026-12-14',
      wholesalerId: '15',
      weekStart: '2026-12-14',
      staleDays: 90,
      lotCount: 2,
      quantity: 30,
      lots: [lot(1), lot(2, { lastSaleOn: '2026-09-10' })],
      ...over,
    });

    const rowsOf = (userId: string) =>
      ds.query(
        `SELECT type, title, body, data, dedupe_key AS "dedupeKey"
           FROM notification.notification WHERE user_id = $1 ORDER BY id`,
        [userId],
      ) as Promise<
        Array<{
          type: string;
          title: string;
          body: string;
          data: Record<string, unknown>;
          dedupeKey: string;
        }>
      >;
    const total = async () =>
      Number(
        (
          (await ds.query(
            'SELECT count(*)::int AS n FROM notification.notification',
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
      catalogError = null;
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
      templates = new NotificationTemplateService(
        ds.getRepository(NotificationTemplate),
      );
      controller = new StaleLotsMessagesController(
        notifications,
        templates,
        catalog as never,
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

    it('haftalik ro‘yxat — faqat partiyalar egasi optovikka: son, partiyalar, «Qaytarib olishni so‘rash» havolasi; SMS yo‘q', async () => {
      await controller.onStaleLotsWeekly(weekly());

      expect(await rowsOf(OWNER_A)).toEqual([
        {
          type: 'lot_stale_weekly',
          title: 'Sotilmayotgan tovar: 2 ta partiya',
          body: '90 kundan beri sotilmagan 2 ta partiya, jami 30 dona: «Termos 1 l» (PS-000101, 10 dona, 129 kun); «Termos 2 l» (PS-000102, 20 dona, 128 kun). Qaytarib olishni so‘rashingiz mumkin — Qoldiq → Sotilmayotgan tovar.',
          data: {
            weekStart: '2026-12-14',
            staleDays: 90,
            lotCount: 2,
            quantity: 30,
            listPath: '/wholesaler/stock/stale-lots',
            lots: [
              {
                lotId: '341',
                lotNumber: 'PS-000101',
                productId: '501',
                onHand: 10,
                daysWithoutSale: 129,
                lastSaleOn: null,
                returnRequest: {
                  label: 'Qaytarib olishni so‘rash',
                  method: 'POST',
                  path: '/wholesaler/stock/lots/341/return-request',
                },
              },
              {
                lotId: '342',
                lotNumber: 'PS-000102',
                productId: '502',
                onHand: 20,
                daysWithoutSale: 128,
                lastSaleOn: '2026-09-10',
                returnRequest: {
                  label: 'Qaytarib olishni so‘rash',
                  method: 'POST',
                  path: '/wholesaler/stock/lots/342/return-request',
                },
              },
            ],
          },
          dedupeKey: `stale-lots:15:2026-12-14:user:${OWNER_A}`,
        },
      ]);
      // boshqa optovik kabinetida yo‘q
      expect(await rowsOf(OWNER_B)).toEqual([]);
      expect(sms.send).not.toHaveBeenCalled();
    });

    it('takror hodisa (relay qayta yubordi) — ikkinchi xabar yo‘q; keyingi hafta — yangi xabar; B optovikniki — faqat B ga', async () => {
      await controller.onStaleLotsWeekly(weekly());
      await controller.onStaleLotsWeekly(weekly());
      expect(await rowsOf(OWNER_A)).toHaveLength(1);

      await controller.onStaleLotsWeekly(
        weekly({
          eventId: 'stale-lots:15:2026-12-21',
          weekStart: '2026-12-21',
        }),
      );
      expect((await rowsOf(OWNER_A)).map((row) => row.data.weekStart)).toEqual([
        '2026-12-14',
        '2026-12-21',
      ]);

      await controller.onStaleLotsWeekly(
        weekly({
          eventId: 'stale-lots:17:2026-12-14',
          wholesalerId: '17',
          lotCount: 1,
          quantity: 5,
          lots: [lot(7, { onHand: 5 })],
        }),
      );
      expect(await rowsOf(OWNER_A)).toHaveLength(2);
      expect(await rowsOf(OWNER_B)).toEqual([
        expect.objectContaining({
          title: 'Sotilmayotgan tovar: 1 ta partiya',
          data: expect.objectContaining({
            lots: [expect.objectContaining({ lotId: '347' })],
          }),
        }),
      ]);
    });

    it('ko‘p partiya — matnda 5 tasi va «va yana N ta» (son hodisadagi jami bo‘yicha); admin shablonni tahrirlasa — yangi matn', async () => {
      const lots = [1, 2, 3, 4, 5, 6, 7].map((n) => lot(n));
      await controller.onStaleLotsWeekly(
        weekly({ lotCount: 60, quantity: 900, lots }),
      );
      const [row] = await rowsOf(OWNER_A);
      expect(row.title).toBe('Sotilmayotgan tovar: 60 ta partiya');
      expect(row.body).toContain(
        '«Termos 5 l» (PS-000105, 50 dona, 125 kun) va yana 55 ta.',
      );
      expect(row.body).not.toContain('Termos 6 l');
      expect((row.data.lots as unknown[]).length).toBe(7);

      await templates.update('lot_stale_weekly', {
        title: '{weekStart}: {lotCount} ta',
        body: '{list}',
      });
      await controller.onStaleLotsWeekly(
        weekly({
          eventId: 'stale-lots:15:2026-12-21',
          weekStart: '2026-12-21',
          lotCount: 1,
          lots: [lot(3)],
        }),
      );
      expect((await rowsOf(OWNER_A))[1]).toMatchObject({
        title: '21.12.2026: 1 ta',
        body: '«Termos 3 l» (PS-000103, 30 dona, 127 kun)',
      });
    });

    it('egasi yo‘q, optovik topilmadi yoki buzilgan hodisa — jim; katalog ishlamasa — xato (qayta urinish), belgi qo‘yilmaydi', async () => {
      await controller.onStaleLotsWeekly(
        weekly({ wholesalerId: '16', eventId: 'stale-lots:16:2026-12-14' }),
      );
      await controller.onStaleLotsWeekly(
        weekly({ wholesalerId: '99', eventId: 'stale-lots:99:2026-12-14' }),
      );
      await controller.onStaleLotsWeekly(weekly({ lots: [] }));
      await controller.onStaleLotsWeekly(weekly({ weekStart: 'x' }));
      await controller.onStaleLotsWeekly(null as never);
      expect(await total()).toBe(0);

      catalogError = new ServiceUnavailableException('katalog');
      await expect(
        controller.onStaleLotsWeekly(weekly()),
      ).rejects.toMatchObject({ status: 503 });
      expect(await total()).toBe(0);
      catalogError = null;
      await controller.onStaleLotsWeekly(weekly());
      expect(await rowsOf(OWNER_A)).toHaveLength(1);
    });
  },
);
