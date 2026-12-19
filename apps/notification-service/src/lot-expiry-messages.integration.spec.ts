import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  LotBlockedEvent,
  LotExpiryWarningEvent,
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
import { LotExpiryMessagesController } from './lot-expiry-messages.controller';
import { NotificationEventsController } from './notification-events.controller';
import { NotificationTemplateService } from './notification-template.service';
import { NotificationService } from './notification.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** notification sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const OWNER_A = '501';
const OWNER_B = '502';
const ADMIN = '5';

/**
 * BE-58 (TZ 6.6 OMB-3, 6.12): partiya muddati haqida optovik kabinetiga xabar — haqiqiy PostgreSQL. Blok xabari va
 * 14 kunlik ogohlantirish faqat partiya egasi optovikka; bir partiyaga bitta xabar.
 */
describeWithPostgres(
  'BE-58 partiya muddati — optovik kabineti xabarlari (PostgreSQL)',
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
    let lots: LotExpiryMessagesController;
    let events: NotificationEventsController;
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
    const identity = {
      send: jest.fn(() => of([{ id: ADMIN, phone: null, email: null }])),
    };

    type BlockedLot = LotBlockedEvent['lots'][number];
    const blockedLot = (over: Partial<BlockedLot> = {}): BlockedLot => ({
      lotId: '31',
      sku: 'VIT-D3-60',
      productName: 'Vitamin D3',
      batch: 'VD-2026',
      expiryDate: '2027-02-10',
      sellableUntil: '2026-12-12',
      quantity: 40,
      wholesalerId: '15',
      wholesalerLotId: '348',
      lotNumber: 'PS-000098',
      productId: '42',
      ...over,
    });
    const warning = (
      over: Partial<LotExpiryWarningEvent> = {},
    ): LotExpiryWarningEvent => ({
      eventId: 'lot-expiry-warning:32',
      wholesalerId: '15',
      lotId: '349',
      stockLotId: '32',
      lotNumber: 'PS-000099',
      productId: '43',
      productName: 'Omega-3',
      sku: 'OMG-90',
      batch: null,
      expiryDate: '2027-03-04',
      sellableUntil: '2027-01-02',
      daysLeft: 14,
      quantity: 25,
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
      lots = new LotExpiryMessagesController(
        notifications,
        templates,
        catalog as never,
      );
      events = new NotificationEventsController(
        notifications,
        templates,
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

    it('TC1: partiya sotuvdan chiqdi — admin va shu optovikka xabar (tovar, partiya, muddat, son, «Qaytarib olishni so‘rash»); SMS yo‘q', async () => {
      const event: LotBlockedEvent = {
        eventId: '6f1e2d3c-5858-4a1b-9c8d-7e6f5a4b3c2d',
        lots: [blockedLot()],
      };
      // ikkala handler (RMQ bir hodisani ikkalasiga beradi)
      await events.lotBlocked(event);
      await lots.onLotBlocked(event);

      expect(await rowsOf(ADMIN)).toEqual([
        expect.objectContaining({ type: 'lot_blocked' }),
      ]);
      expect(await rowsOf(OWNER_A)).toEqual([
        {
          type: 'lot_blocked_wholesaler',
          title: 'Partiya sotuvdan chiqdi',
          body: '«Vitamin D3» (VIT-D3-60), partiya PS-000098, seriya VD-2026: yaroqlilik muddati 10.02.2027 — 60 kundan kam qoldi, 40 dona sotuvdan chiqarildi. Qaytarib olishni so‘rang — Qoldiq → Partiyalar.',
          data: {
            lotId: '348',
            stockLotId: '31',
            lotNumber: 'PS-000098',
            productId: '42',
            expiryDate: '2027-02-10',
            sellableUntil: '2026-12-12',
            quantity: 40,
            returnRequest: {
              label: 'Qaytarib olishni so‘rash',
              method: 'POST',
              path: '/wholesaler/stock/lots/348/return-request',
            },
          },
          dedupeKey: `lot:31:blocked:user:${OWNER_A}`,
        },
      ]);
      // optovikka faqat kabinet xabari — SMS ham, boshqa kanal ham yo‘q
      expect(
        await ds.query(
          `SELECT d.channel FROM notification.notification_delivery d
             JOIN notification.notification n ON n.id = d.notification_id
            WHERE n.user_id = $1`,
          [OWNER_A],
        ),
      ).toEqual([]);
    });

    it('TC3: aralash hodisa — har optovik faqat o‘z partiyalarini oladi; B optovik A ning xabarini ko‘rmaydi', async () => {
      await lots.onLotBlocked({
        eventId: '1a2b3c4d-5858-4e5f-8a9b-0c1d2e3f4a5b',
        lots: [
          blockedLot({ lotId: '31', wholesalerLotId: '348' }),
          blockedLot({
            lotId: '33',
            wholesalerId: '17',
            wholesalerLotId: '351',
            productName: 'Kollagen',
            sku: 'KOL-30',
            batch: null,
            lotNumber: 'PS-000101',
          }),
          blockedLot({ lotId: '34', wholesalerLotId: '352', quantity: 3 }),
          // kabinet egasi yo‘q va katalogda yo‘q optovik — xabar yo‘q
          blockedLot({ lotId: '35', wholesalerId: '16' }),
          blockedLot({ lotId: '36', wholesalerId: '99' }),
          // BE-58 gacha yuborilgan (optoviksiz) partiya — faqat admin xabari
          blockedLot({
            lotId: '37',
            wholesalerId: undefined,
            wholesalerLotId: undefined,
          }),
        ],
      });
      const a = await rowsOf(OWNER_A);
      const b = await rowsOf(OWNER_B);
      expect(a.map((row) => row.data.lotId)).toEqual(['348', '352']);
      expect(b.map((row) => row.data.lotId)).toEqual(['351']);
      expect(b[0].body).toBe(
        '«Kollagen» (KOL-30), partiya PS-000101: yaroqlilik muddati 10.02.2027 — 60 kundan kam qoldi, 40 dona sotuvdan chiqarildi. Qaytarib olishni so‘rang — Qoldiq → Partiyalar.',
      );
      expect(await total()).toBe(3);

      // kabinet ro‘yxati (`GET /notifications`) — foydalanuvchi bo‘yicha: B da A ning partiyasi yo‘q
      const listB = await notifications.findAll(OWNER_B, {});
      expect(listB.items.map((item) => item.data.lotId)).toEqual(['351']);
      const listA = await notifications.findAll(OWNER_A, {});
      expect(listA.items.map((item) => item.data.lotId).sort()).toEqual([
        '348',
        '352',
      ]);
    });

    it('takror hodisa — ikkinchi xabar yo‘q; o‘sha partiya yangi eventId bilan qayta kelsa ham (kunlik qayta yuborish) — yo‘q', async () => {
      const event: LotBlockedEvent = {
        eventId: '2b3c4d5e-5858-4f60-9bac-1d2e3f4a5b6c',
        lots: [blockedLot()],
      };
      await lots.onLotBlocked(event);
      await lots.onLotBlocked(event);
      await lots.onLotBlocked({
        eventId: '3c4d5e6f-5858-4071-8cbd-2e3f4a5b6c7d',
        lots: [blockedLot()],
      });
      // eventId siz (eski yo‘l) — `dedupeKey` ushlaydi
      await lots.onLotBlocked({ lots: [blockedLot()] });
      expect(await rowsOf(OWNER_A)).toHaveLength(1);
    });

    it('TC2: sotuvdan chiqishiga 14 kun qoldi — optovikka ogohlantirish bir marta; takror hodisa ikkinchi xabar bermaydi', async () => {
      await lots.onLotExpiryWarning(warning());
      await lots.onLotExpiryWarning(warning());
      // relay qayta yuborsa ham (o‘sha barqaror eventId) — bitta; boshqa optovikka yo‘q
      expect(await rowsOf(OWNER_A)).toEqual([
        {
          type: 'lot_expiry_warning',
          title: 'Partiya sotuvdan chiqishiga 14 kun qoldi',
          body: '«Omega-3» (OMG-90), partiya PS-000099, 25 dona: 02.01.2027 dan keyin sotuvdan chiqadi (yaroqlilik muddati 04.03.2027). Sotilmasa, qaytarib olishni so‘rang — Qoldiq → Partiyalar.',
          data: {
            lotId: '349',
            stockLotId: '32',
            lotNumber: 'PS-000099',
            productId: '43',
            expiryDate: '2027-03-04',
            sellableUntil: '2027-01-02',
            quantity: 25,
            daysLeft: 14,
            returnRequest: {
              label: 'Qaytarib olishni so‘rash',
              method: 'POST',
              path: '/wholesaler/stock/lots/349/return-request',
            },
          },
          dedupeKey: `lot:32:expiry-warning:user:${OWNER_A}`,
        },
      ]);
      expect(await rowsOf(OWNER_B)).toEqual([]);
      expect(sms.send).not.toHaveBeenCalled();

      // boshqa partiya — yangi xabar; B optovikniki — faqat B ga
      await lots.onLotExpiryWarning(
        warning({
          eventId: 'lot-expiry-warning:40',
          stockLotId: '40',
          lotId: '360',
          wholesalerId: '17',
        }),
      );
      expect(await rowsOf(OWNER_A)).toHaveLength(1);
      expect((await rowsOf(OWNER_B)).map((row) => row.data.lotId)).toEqual([
        '360',
      ]);
    });

    it('admin matnni tahrirlasa — ogohlantirish yangi shablon bilan', async () => {
      await templates.update('lot_expiry_warning', {
        title: '{daysLeft} kun qoldi: {productName}',
        body: '{lotNumber}{batch} — {sellableUntil} gacha. {quantity} dona.',
      });
      await lots.onLotExpiryWarning(warning({ batch: 'X-1', daysLeft: 3 }));
      expect(await rowsOf(OWNER_A)).toEqual([
        expect.objectContaining({
          title: '3 kun qoldi: Omega-3',
          body: 'PS-000099, seriya X-1 — 02.01.2027 gacha. 25 dona.',
        }),
      ]);
    });

    it('egasi yo‘q, optovik topilmadi yoki buzilgan hodisa — jim, xabar yo‘q; katalog ishlamasa — xato (qayta urinish), hech narsa yozilmaydi', async () => {
      await lots.onLotExpiryWarning(warning({ wholesalerId: '16' }));
      await lots.onLotExpiryWarning(warning({ wholesalerId: '99' }));
      await lots.onLotExpiryWarning(warning({ lotId: '' }));
      await lots.onLotExpiryWarning(null as never);
      await lots.onLotBlocked({ lots: null } as never);
      expect(await total()).toBe(0);

      catalogError = new ServiceUnavailableException('katalog');
      await expect(lots.onLotExpiryWarning(warning())).rejects.toMatchObject({
        status: 503,
      });
      await expect(
        lots.onLotBlocked({ eventId: 'e-1', lots: [blockedLot()] }),
      ).rejects.toMatchObject({ status: 503 });
      expect(await total()).toBe(0);
      // katalog qaytgach qayta kelgan hodisa ishlanadi (belgi qo‘yilmagan edi)
      catalogError = null;
      await lots.onLotExpiryWarning(warning());
      expect(await rowsOf(OWNER_A)).toHaveLength(1);
    });
  },
);
