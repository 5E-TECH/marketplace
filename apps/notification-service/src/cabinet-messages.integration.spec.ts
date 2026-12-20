import { Client } from 'pg';
import { Observable, of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  InboundShipmentStatus,
  LeadOrderStatus,
  OrderStatusChangedEvent,
  WholesalerChangeDecision,
  WholesalerChangeKind,
  StockCountDiscrepancyEvent,
  StockCountKind,
} from '@app/common';
import { NotificationChannel } from './entities/notification-delivery.entity';
import { NotificationDelivery } from './entities/notification-delivery.entity';
import { NotificationTemplate } from './entities/notification-template.entity';
import { Notification } from './entities/notification.entity';
import { Broadcast } from './entities/broadcast.entity';
import { NOTIFICATION_DB } from './database';
import { NotificationService } from './notification.service';
import { OrderSmsController } from './order-sms.controller';
import { CabinetMessagesController } from './cabinet-messages.controller';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** order-sms.integration.spec bilan bir xil — notification sxemasini DROP/CREATE qiladi. */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/** BE-47 (TZ 6.12): kabinet xabarlari ro‘yxati — haqiqiy PostgreSQL. */
describeWithPostgres('BE-47 kabinet xabarlari (PostgreSQL)', () => {
  let ds: DataSource;
  let schemaLock: Client;
  let notifications: NotificationService;
  let sms: {
    channel: NotificationChannel;
    isConfigured: () => boolean;
    send: jest.Mock;
  };
  let orders: OrderSmsController;
  let cabinet: CabinetMessagesController;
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

  const orderEvent = (
    status: LeadOrderStatus,
    over: Partial<OrderStatusChangedEvent> = {},
  ) =>
    ({
      eventId: `e-${status}`,
      orderId: '1284',
      orderNumber: 'L-1284',
      source: 'LANDING',
      affiliateId: '77',
      status,
      recipient: {
        name: 'Dilnoza',
        phone: '+998901234567',
        addressLine: 'Chilonzor 5-mavze, 12-uy',
        whereDeliver: 'CENTER',
        regionSoato: '1730',
        districtSoato: '1730401',
      },
      items: [
        {
          name: 'Simsiz quloqchin',
          quantity: 1,
          salePrice: 262000,
          split: {
            affiliateFee: 65000,
            callCenterFee: 10000,
            hiddenDelivery: 11000,
          },
        },
      ],
      delivery: { mode: 'PARTIAL', cost: 30000 },
      codAmount: 292000,
      parcel: null,
      ...over,
    }) as unknown as OrderStatusChangedEvent;
  const rowsOf = (userId: string) =>
    ds.query(
      `SELECT type, title, body FROM notification.notification WHERE user_id = $1 ORDER BY id`,
      [userId],
    ) as Promise<Array<{ type: string; title: string; body: string }>>;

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
    orders = new OrderSmsController(
      notifications,
      {} as never,
      { send: () => of({ ok: true, districtName: 'Qo‘qon shahri' }) } as never,
      { send: () => of({ id: '42', phone: '+998907776655' }) } as never,
    );
    cabinet = new CabinetMessagesController(
      notifications,
      {
        send: (pattern: { cmd: string }, data: Record<string, unknown>) =>
          pattern.cmd === 'catalog.shop.get-by-id'
            ? of(shops[String(data.shopId)])
            : of([
                {
                  productId: '42',
                  productName: 'Simsiz quloqchin',
                  variantId: '901',
                  sku: 'Q-1',
                  barcode: null,
                  wholesalerId: '15',
                  isBad: false,
                },
              ]),
      } as never,
      {
        send: (_p: unknown, data: { role: string }) =>
          of(data.role === 'ADMIN' ? [{ id: '1' }] : [{ id: '2' }]),
      } as never,
      { send: () => of(['77', '78']) } as never,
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

  it('TC1/TC6: sotuvchi A ning buyurtmasi — yangi sotuv va yetkazildi A da, B da yo‘q; mijoz raqami va manzili yo‘q; takror hodisa — bitta xabar', async () => {
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.CONFIRMED));
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.CONFIRMED)); // takror
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.PICKING)); // xabar yo‘q
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.DELIVERED));
    await orders.onOrderStatus(
      orderEvent(LeadOrderStatus.REFUSED, {
        orderId: '1285',
        orderNumber: 'L-1285',
      }),
    );
    const mine = await rowsOf('77');
    expect(mine.map((row) => row.title)).toEqual([
      'Yangi sotuv',
      'Yetkazildi',
      'Rad etildi',
    ]);
    expect(mine[0].body).toBe(
      'L-1284 · Simsiz quloqchin ×1. Sotuvchi haqi: 65 000 so‘m',
    );
    // rad etilganda haq yo‘q
    expect(mine[2].body).toBe('L-1285 · Simsiz quloqchin ×1');
    for (const row of mine)
      expect(row.body).not.toMatch(/\+998|Chilonzor|Dilnoza/);
    expect(await rowsOf('78')).toEqual([]);
    // B o‘z ro‘yxatida A ning xabarini ko‘rmaydi
    await expect(
      notifications.findAll('78', {} as never),
    ).resolves.toMatchObject({
      total: 0,
    });
    // saytdan buyurtma — sotuvchi yo‘q, kabinet xabari ham yo‘q
    await orders.onOrderStatus(
      orderEvent(LeadOrderStatus.CONFIRMED, {
        orderId: '1290',
        affiliateId: null,
        source: 'SITE',
      }),
    );
    const [{ count }] = (await ds.query(
      `SELECT count(*)::int AS count FROM notification.notification WHERE data->>'orderId' = '1290' AND user_id IS NOT NULL`,
    )) as Array<{ count: number }>;
    expect(count).toBe(0);
  });

  it('TC2: postavka qabul qilindi, 2 dona brak — optovik kabinetida; kabineti yo‘q optovikka — yo‘q', async () => {
    const received = {
      shipmentId: '7',
      number: 'PS-000007',
      wholesalerId: '15',
      status: InboundShipmentStatus.DISCREPANCY,
      declaredQty: 10,
      receivedQty: 10,
      defectiveQty: 2,
    };
    await cabinet.onInboundReceived(received);
    await cabinet.onInboundReceived(received); // takror
    expect(await rowsOf('501')).toEqual([
      {
        type: 'inbound_defect',
        title: 'Postavka qabul qilindi, brak topildi',
        // «qabul» — yaroqlisi (10 keldi − 2 brak), qabul akti bilan bir xil
        body: 'Postavka PS-000007: 8 dona qabul qilindi, brak 2 dona.',
      },
    ]);
    await cabinet.onInboundReceived({
      ...received,
      shipmentId: '8',
      wholesalerId: '16',
    });
    const [{ count }] = (await ds.query(
      `SELECT count(*)::int AS count FROM notification.notification WHERE data->>'shipmentId' = '8'`,
    )) as Array<{ count: number }>;
    expect(count).toBe(0);
    // bir mahsulot ortiq, boshqasi kam (jami teng, brak yo‘q) — farq akti, e’lon qilingan soni ham
    await cabinet.onInboundReceived({
      ...received,
      shipmentId: '9',
      number: 'PS-000009',
      declaredQty: 20,
      receivedQty: 20,
      defectiveQty: 0,
    });
    const [{ body }] = (await ds.query(
      `SELECT body FROM notification.notification WHERE data->>'shipmentId' = '9'`,
    )) as Array<{ body: string }>;
    expect(body).toBe(
      'Postavka PS-000009: 20 dona qabul qilindi, e’lon qilingan 20 dona.',
    );
  });

  it('TC3: optovikka haftalik o‘tkazma to‘landi — SMS va kabinet xabari; kabineti yo‘q — faqat SMS; takror — bitta', async () => {
    const paid = {
      settlementId: '12',
      number: 'OPT-2026-48',
      wholesalerId: '15',
      amount: 1_250_000,
      periodStart: '2026-11-16',
      periodEnd: '2026-11-22',
    };
    await cabinet.onSettlementPaid(paid);
    await cabinet.onSettlementPaid(paid);
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect(sms.send.mock.calls[0][0]).toMatchObject({
      recipient: '+998901110015',
      body: expect.stringContaining('1 250 000 so‘m o‘tkazildi'),
    });
    expect((await rowsOf('501')).map((row) => row.title)).toEqual([
      'Pul o‘tkazildi',
    ]);
    await cabinet.onSettlementPaid({
      ...paid,
      settlementId: '13',
      wholesalerId: '16',
    });
    expect(sms.send).toHaveBeenCalledTimes(2);
    expect(sms.send.mock.calls[1][0].recipient).toBe('+998901110016');
  });

  it('TC4: offer qoldig‘i 0 — admin, superadmin va sahifasi bor sotuvchilarga; shu kuni takror — yo‘q', async () => {
    const depleted = { variantIds: ['901'], at: '2026-12-01T09:00:00.000Z' };
    await cabinet.onStockDepleted(depleted);
    await cabinet.onStockDepleted(depleted);
    const rows = (await ds.query(
      `SELECT user_id::text AS "userId" FROM notification.notification WHERE type = 'offer_out_of_stock' ORDER BY user_id`,
    )) as Array<{ userId: string }>;
    expect(rows.map((row) => row.userId)).toEqual(['1', '2', '77', '78']);
    expect((await rowsOf('77'))[0].body).toContain('Simsiz quloqchin');
  });

  it('BE-25 (FE-23 §9): partiyani qaytarib olish so‘rovi — admin va superadminga kabinet xabari (SMS yo‘q), takror — bitta; katalog javob bermasa ID bilan', async () => {
    const requested = {
      requestId: '7',
      number: 'RR-000007',
      lotId: '348',
      lotNumber: 'PS-000120',
      wholesalerId: '15',
      productId: '511',
      productName: 'Vitamin kompleksi',
      sku: 'VIT-60',
      quantity: 60,
      createdAt: '2026-12-07T09:15:00.000Z',
    };
    await cabinet.onLotReturnRequested(requested);
    await cabinet.onLotReturnRequested(requested);
    const rows = (await ds.query(
      `SELECT user_id::text AS "userId", title, body, data FROM notification.notification
        WHERE type = 'lot_return_requested' ORDER BY user_id`,
    )) as Array<{
      userId: string;
      title: string;
      body: string;
      data: Record<string, unknown>;
    }>;
    expect(rows.map((row) => row.userId)).toEqual(['1', '2']);
    expect(rows[0]).toMatchObject({
      title: 'Partiyani qaytarib olish so‘rovi',
      body: 'Gadget Trade: «Vitamin kompleksi» (VIT-60), partiya PS-000120 — 60 dona qaytarib olishni so‘radi (RR-000007). Ombor → Qaytarib olish so‘rovlari.',
      data: {
        requestId: '7',
        number: 'RR-000007',
        lotId: '348',
        wholesalerId: '15',
      },
    });
    expect(sms.send).not.toHaveBeenCalled();
    // optovik kabinetiga xabar yo‘q (o‘zi yubordi)
    expect(await rowsOf('501')).toEqual([]);

    // katalog javob bermasa — xabar baribir, optovik ID bilan
    const offline = new CabinetMessagesController(
      notifications,
      { send: () => throwError(() => new Error('katalog yo‘q')) } as never,
      { send: () => of([{ id: '3' }]) } as never,
      { send: () => of([]) } as never,
    );
    await offline.onLotReturnRequested({
      ...requested,
      requestId: '8',
      number: 'RR-000008',
    });
    expect((await rowsOf('3'))[0].body).toMatch(/^Optovik #15: /);
    // bo‘sh hodisa — jim
    await cabinet.onLotReturnRequested({} as never);
  });

  it('BE-97: inventarizatsiya farqi — admin va superadminga bitta kabinet xabari, takror hodisa ikkinchisini bermaydi', async () => {
    const event: StockCountDiscrepancyEvent = {
      eventId: 'stock-count:4:discrepancy',
      countId: '4',
      number: 'INV-000004',
      kind: StockCountKind.FULL,
      linesOverLimit: 2,
      diffQuantity: 12,
      diffPercent: 0.86,
    };
    await cabinet.onStockCountDiscrepancy(event);
    await cabinet.onStockCountDiscrepancy(event);
    const rows = (await ds.query(
      `SELECT user_id::text AS "userId", title, body, data FROM notification.notification
        WHERE type = 'stock_count_discrepancy' ORDER BY user_id`,
    )) as Array<{ userId: string; title: string; body: string; data: unknown }>;
    expect(rows).toEqual(
      ['1', '2'].map((userId) => ({
        userId,
        title: 'Inventarizatsiyada farq',
        body: 'INV-000004: 2 ta SKU da farq 0,5% dan oshdi, jami farq 12 dona (0,86%). Ombor → Inventarizatsiya: farqni tekshirib tasdiqlang.',
        data: { countId: '4', number: 'INV-000004' },
      })),
    );
    expect(sms.send).not.toHaveBeenCalled();
    // bo‘sh hodisa — jim
    await cabinet.onStockCountDiscrepancy({} as never);
  });

  it('TC5: boshqa foydalanuvchi xabarini «o‘qildi» qilish — 404; o‘zinikini o‘qigach o‘qilmaganlar soni kamaydi', async () => {
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.CONFIRMED));
    const [row] = (await ds.query(
      `SELECT id::text FROM notification.notification WHERE user_id = 77`,
    )) as Array<{ id: string }>;
    await expect(notifications.markRead('78', row.id)).rejects.toMatchObject({
      status: 404,
    });
    expect((await notifications.findAll('77', {} as never)).unreadCount).toBe(
      1,
    );
    await notifications.markRead('77', row.id);
    expect((await notifications.findAll('77', {} as never)).unreadCount).toBe(
      0,
    );
  });

  describe('BE-25 13-tur (FE-23 §10): rekvizit/bank so‘rovi va kirish raqami xabarlari', () => {
    const LOGIN = '+998935554433';
    /** ADMIN — ikki kishi (1, 3), SUPERADMIN — 2; kabinet egasining kirish raqami — `LOGIN`. */
    const identityMock = (
      over: Record<string, (data: any) => Observable<unknown>> = {},
    ) => ({
      send: jest.fn((pattern: { cmd: string }, data: any) => {
        if (over[pattern.cmd]) return over[pattern.cmd](data);
        if (pattern.cmd === 'identity.user.active-by-role')
          return of(
            data.role === 'ADMIN' ? [{ id: '1' }, { id: '3' }] : [{ id: '2' }],
          );
        if (pattern.cmd === 'identity.user.admin-get')
          return of({ id: String(data.userId), phone: LOGIN });
        return throwError(() => new Error(`kutilmagan ${pattern.cmd}`));
      }),
    });
    /** Bu xabarlar katalogga murojaat qilmaydi (nom hodisada, telefon identity dan). */
    const catalogUnused = () => ({
      send: jest.fn(() => throwError(() => new Error('katalog kerak emas'))),
    });
    const make = (identity = identityMock(), catalog = catalogUnused()) => ({
      controller: new CabinetMessagesController(
        notifications,
        catalog as never,
        identity as never,
        { send: () => of([]) } as never,
      ),
      identity,
      catalog,
    });
    const rowsOfType = (type: string) =>
      ds.query(
        `SELECT user_id::text AS "userId", title, body, data, dedupe_key AS "dedupeKey"
           FROM notification.notification WHERE type = $1 ORDER BY user_id, id`,
        [type],
      ) as Promise<
        Array<{
          userId: string;
          title: string;
          body: string;
          data: Record<string, unknown>;
          dedupeKey: string;
        }>
      >;

    it('so‘rov — har faol admin va superadminga alohida kabinet xabari (ikki admin ikkalasi oladi), SMS yo‘q; takror — bitta', async () => {
      const { controller, catalog } = make();
      const requested = {
        requestId: '13',
        wholesalerId: '15',
        wholesalerName: 'Gadget Trade MChJ',
        kind: WholesalerChangeKind.BANK,
        requestedAt: '2026-12-07T09:20:00.000Z',
      };
      await controller.onWholesalerChangeRequested(requested);
      await controller.onWholesalerChangeRequested(requested); // takror
      const rows = await rowsOfType('wholesaler_change_requested');
      expect(rows.map((row) => row.userId)).toEqual(['1', '2', '3']);
      expect(rows[0]).toEqual({
        userId: '1',
        title: 'Bank hisobini o‘zgartirish so‘rovi',
        body: 'Gadget Trade MChJ bank hisobini o‘zgartirishni so‘radi. Optovik kartasida ko‘rib chiqing — tasdiqlanguncha to‘lovlar eski hisobga.',
        data: { wholesalerId: '15', requestId: '13', kind: 'BANK' },
        dedupeKey: 'wholesaler-change:13:requested:user:1',
      });
      expect(rows.map((row) => row.dedupeKey)).toEqual([
        'wholesaler-change:13:requested:user:1',
        'wholesaler-change:13:requested:user:2',
        'wholesaler-change:13:requested:user:3',
      ]);
      expect(sms.send).not.toHaveBeenCalled();
      expect(catalog.send).not.toHaveBeenCalled();
      // optovikka (o‘zi so‘radi) xabar yo‘q
      expect(await rowsOf('501')).toEqual([]);

      // rekvizit; nom yo‘q — ID bilan
      await controller.onWholesalerChangeRequested({
        ...requested,
        requestId: '14',
        wholesalerName: '  ',
        kind: WholesalerChangeKind.REQUISITES,
      });
      const requisites = (await rowsOfType('wholesaler_change_requested'))
        .filter((row) => row.data.requestId === '14')
        .map((row) => [row.userId, row.title, row.body]);
      expect(requisites).toEqual(
        ['1', '2', '3'].map((userId) => [
          userId,
          'Rekvizitlarni o‘zgartirish so‘rovi',
          'Optovik #15 rekvizitlarini o‘zgartirishni so‘radi. Optovik kartasida ko‘rib chiqing — tasdiqlanguncha eski rekvizitlar amal qiladi.',
        ]),
      );

      // noma’lum tur yoki bo‘sh hodisa — jim; faol admin yo‘q — xabar yo‘q
      await controller.onWholesalerChangeRequested({
        ...requested,
        requestId: '15',
        kind: 'PHONE' as never,
      });
      await controller.onWholesalerChangeRequested({} as never);
      const nobody = make(
        identityMock({ 'identity.user.active-by-role': () => of([]) }),
      );
      await nobody.controller.onWholesalerChangeRequested({
        ...requested,
        requestId: '16',
      });
      expect(
        (await rowsOfType('wholesaler_change_requested')).filter((row) =>
          ['15', '16'].includes(String(row.data.requestId)),
        ),
      ).toEqual([]);
    });

    it('bank tasdig‘i — optovikka kabinet xabari va SMS KIRISH raqamiga (aloqa raqamiga emas), oxirgi 4 raqam; takror — bitta SMS', async () => {
      const { controller, identity } = make();
      const approved = {
        requestId: '13',
        wholesalerId: '15',
        ownerUserId: '501',
        kind: WholesalerChangeKind.BANK,
        decision: WholesalerChangeDecision.APPROVE,
        note: null,
        bankAccountLast4: '9001',
        decidedAt: '2026-12-08T10:00:00.000Z',
      };
      await controller.onWholesalerChangeReviewed(approved);
      await controller.onWholesalerChangeReviewed(approved); // takror
      const body =
        'Elchi: bank hisobingiz …9001 ga almashtirildi. Siz so‘ramagan bo‘lsangiz, qo‘llab-quvvatlashga yozing.';
      expect(await rowsOf('501')).toEqual([
        {
          type: 'wholesaler_change_reviewed',
          title: 'Bank hisobi almashtirildi',
          body,
        },
      ]);
      const [row] = await rowsOfType('wholesaler_change_reviewed');
      expect(row).toMatchObject({
        data: {
          wholesalerId: '15',
          requestId: '13',
          kind: 'BANK',
          decision: 'APPROVE',
        },
        dedupeKey: 'wholesaler-change:13:APPROVE:user:501',
      });
      expect(sms.send).toHaveBeenCalledTimes(1);
      expect(sms.send.mock.calls[0][0]).toMatchObject({
        recipient: LOGIN,
        body,
      });
      // optovik yozuvidagi aloqa raqami (+998901110015) emas
      expect(JSON.stringify(sms.send.mock.calls)).not.toContain(
        '+998901110015',
      );
      expect(identity.send).toHaveBeenCalledWith(
        { cmd: 'identity.user.admin-get' },
        { userId: '501' },
      );
    });

    it('rad etish (izoh bilan) va rekvizit qarori — faqat kabinet xabari, SMS yo‘q; egasi yo‘q — xabar yo‘q', async () => {
      const { controller, identity } = make();
      const base = {
        wholesalerId: '15',
        ownerUserId: '501',
        note: null,
        bankAccountLast4: null,
        decidedAt: '2026-12-08T10:00:00.000Z',
      };
      await controller.onWholesalerChangeReviewed({
        ...base,
        requestId: '21',
        kind: WholesalerChangeKind.BANK,
        decision: WholesalerChangeDecision.REJECT,
        note: 'Bank xatida muhr yo‘q',
      });
      await controller.onWholesalerChangeReviewed({
        ...base,
        requestId: '22',
        kind: WholesalerChangeKind.REQUISITES,
        decision: WholesalerChangeDecision.APPROVE,
      });
      await controller.onWholesalerChangeReviewed({
        ...base,
        requestId: '23',
        kind: WholesalerChangeKind.REQUISITES,
        decision: WholesalerChangeDecision.REJECT,
      });
      expect(await rowsOf('501')).toEqual([
        {
          type: 'wholesaler_change_reviewed',
          title: 'Bank hisobi so‘rovi rad etildi',
          body: 'Bank hisobini o‘zgartirish so‘rovingiz rad etildi — to‘lovlar avvalgi hisobga o‘tkaziladi. Izoh: Bank xatida muhr yo‘q',
        },
        {
          type: 'wholesaler_change_reviewed',
          title: 'Rekvizitlar yangilandi',
          body: 'Rekvizitlarni o‘zgartirish so‘rovingiz tasdiqlandi — profilda yangi rekvizitlar.',
        },
        {
          type: 'wholesaler_change_reviewed',
          title: 'Rekvizit so‘rovi rad etildi',
          body: 'Rekvizitlarni o‘zgartirish so‘rovingiz rad etildi — avvalgi rekvizitlar amal qiladi.',
        },
      ]);
      expect(sms.send).not.toHaveBeenCalled();
      // telefon faqat bank tasdig‘ida so‘raladi
      expect(identity.send).not.toHaveBeenCalled();

      await controller.onWholesalerChangeReviewed({
        ...base,
        requestId: '24',
        ownerUserId: null,
        kind: WholesalerChangeKind.BANK,
        decision: WholesalerChangeDecision.APPROVE,
        bankAccountLast4: '9001',
      });
      await controller.onWholesalerChangeReviewed({
        ...base,
        requestId: '25',
        kind: WholesalerChangeKind.BANK,
        decision: 'MAYBE' as never,
      });
      expect(
        (await rowsOfType('wholesaler_change_reviewed')).filter((row) =>
          ['24', '25'].includes(String(row.data.requestId)),
        ),
      ).toEqual([]);
      expect(sms.send).not.toHaveBeenCalled();
    });

    it('bank tasdig‘i: kabinet egasi identity da yo‘q (4xx) — faqat kabinet xabari; identity ishlamasa — xato (DLQ), hech narsa yozilmaydi', async () => {
      const event = {
        requestId: '31',
        wholesalerId: '15',
        ownerUserId: '501',
        kind: WholesalerChangeKind.BANK,
        decision: WholesalerChangeDecision.APPROVE,
        note: null,
        bankAccountLast4: '9001',
        decidedAt: '2026-12-08T10:00:00.000Z',
      };
      const gone = make(
        identityMock({
          'identity.user.admin-get': () =>
            throwError(() => ({
              statusCode: 409,
              message: 'Foydalanuvchi topilmadi',
              errorCode: 'CONFLICT',
            })),
        }),
      );
      await gone.controller.onWholesalerChangeReviewed(event);
      expect((await rowsOf('501')).map((row) => row.title)).toEqual([
        'Bank hisobi almashtirildi',
      ]);
      expect(sms.send).not.toHaveBeenCalled();

      const down = make(
        identityMock({
          'identity.user.admin-get': () =>
            throwError(() => new Error('identity yo‘q')),
        }),
      );
      await expect(
        down.controller.onWholesalerChangeReviewed({
          ...event,
          requestId: '32',
        }),
      ).rejects.toBeDefined();
      expect(
        (await rowsOfType('wholesaler_change_reviewed')).filter(
          (row) => row.data.requestId === '32',
        ),
      ).toEqual([]);
    });

    it('kirish raqami almashdi — ESKI raqamga SMS va kabinet xabari (yangisining oxirgi 2 raqami); takror — bitta', async () => {
      const { controller } = make();
      const changed = {
        requestId: '7',
        userId: '501',
        oldPhone: '+998901110015',
        newPhoneTail: '33',
        changedAt: '2026-12-08T10:00:00.000Z',
      };
      await controller.onAccountPhoneChanged(changed);
      await controller.onAccountPhoneChanged(changed); // takror
      const body =
        'Elchi: kirish raqamingiz …33 ga almashtirildi. Siz bo‘lmasangiz, darhol qo‘llab-quvvatlashga yozing.';
      const rows = await rowsOfType('account_phone_changed');
      expect(rows).toEqual([
        {
          userId: '501',
          title: 'Kirish raqami almashtirildi',
          body,
          data: { requestId: '7', kind: 'PHONE' },
          dedupeKey: 'phone-change:7:user:501',
        },
      ]);
      expect(sms.send).toHaveBeenCalledTimes(1);
      expect(sms.send.mock.calls[0][0]).toMatchObject({
        recipient: '+998901110015',
        body,
      });
      // eski raqam noto‘g‘ri — faqat kabinet xabari; bo‘sh hodisa — jim
      await controller.onAccountPhoneChanged({
        ...changed,
        requestId: '8',
        oldPhone: 'yo‘q',
      });
      await controller.onAccountPhoneChanged({} as never);
      expect((await rowsOfType('account_phone_changed')).length).toBe(2);
      expect(sms.send).toHaveBeenCalledTimes(1);
    });
  });

  describe('BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz xabarlari', () => {
    /** ADMIN — 1, 3; SUPERADMIN — 2; WAREHOUSE — 4 va 3 (bir foydalanuvchi ikki ro‘yxatda — bitta xabar). */
    const staffByRole: Record<string, Array<{ id: string }>> = {
      ADMIN: [{ id: '1' }, { id: '3' }],
      SUPERADMIN: [{ id: '2' }],
      WAREHOUSE: [{ id: '4' }, { id: '3' }],
    };
    const make = (
      options: {
        staff?: Record<string, Array<{ id: string }>>;
        catalog?: (data: Record<string, unknown>) => Observable<unknown>;
      } = {},
    ) => {
      const identity = {
        send: jest.fn((pattern: { cmd: string }, data: { role: string }) =>
          pattern.cmd === 'identity.user.active-by-role'
            ? of((options.staff ?? staffByRole)[data.role] ?? [])
            : throwError(() => new Error(`kutilmagan ${pattern.cmd}`)),
        ),
      };
      const catalog = {
        send: jest.fn(
          (pattern: { cmd: string }, data: Record<string, unknown>) =>
            pattern.cmd === 'catalog.shop.get-by-id'
              ? options.catalog
                ? options.catalog(data)
                : of(shops[String(data.shopId)])
              : throwError(() => new Error(`kutilmagan ${pattern.cmd}`)),
        ),
      };
      return {
        controller: new CabinetMessagesController(
          notifications,
          catalog as never,
          identity as never,
          { send: () => of([]) } as never,
        ),
        identity,
        catalog,
      };
    };
    const rowsOfType = (type: string) =>
      ds.query(
        `SELECT user_id::text AS "userId", title, body, data, dedupe_key AS "dedupeKey"
           FROM notification.notification WHERE type = $1 ORDER BY user_id, id`,
        [type],
      ) as Promise<
        Array<{
          userId: string;
          title: string;
          body: string;
          data: Record<string, unknown>;
          dedupeKey: string;
        }>
      >;
    const opened = {
      disputeId: '12',
      number: 'E-000012',
      shipmentId: '14',
      shipmentNumber: 'PS-000014',
      wholesalerId: '15',
      files: 2,
      createdAt: '2027-01-15T06:20:00.000Z',
    };
    const answered = {
      disputeId: '12',
      number: 'E-000012',
      shipmentId: '14',
      shipmentNumber: 'PS-000014',
      wholesalerId: '15',
      answeredAt: '2027-01-16T09:30:00.000Z',
    };

    it('e’tiroz — har faol admin, superadmin va omborchiga alohida (rollar birlashmasi, takrorsiz), SMS yo‘q; takror hodisa — yangi xabar yo‘q', async () => {
      const { controller, identity } = make();
      await controller.onInboundDisputeOpened(opened);
      await controller.onInboundDisputeOpened(opened); // takror
      const rows = await rowsOfType('inbound_dispute_opened');
      expect(rows.map((row) => row.userId)).toEqual(['1', '2', '3', '4']);
      expect(rows[0]).toEqual({
        userId: '1',
        title: 'Qabul aktiga e’tiroz',
        body: 'Gadget Trade: PS-000014 qabul aktiga e’tiroz bildirdi (E-000012), 2 ta ilova. Ombor → Postavkalar → PS-000014.',
        data: {
          disputeId: '12',
          number: 'E-000012',
          shipmentId: '14',
          wholesalerId: '15',
        },
        dedupeKey: 'inbound-dispute:12:opened:user:1',
      });
      expect(rows.map((row) => row.dedupeKey)).toEqual(
        ['1', '2', '3', '4'].map(
          (userId) => `inbound-dispute:12:opened:user:${userId}`,
        ),
      );
      expect(
        identity.send.mock.calls.map(
          ([, data]) => (data as { role: string }).role,
        ),
      ).toEqual(expect.arrayContaining(['ADMIN', 'SUPERADMIN', 'WAREHOUSE']));
      expect(sms.send).not.toHaveBeenCalled();
      // optovikka (o‘zi yubordi) xabar yo‘q
      expect(await rowsOf('501')).toEqual([]);
    });

    it('ilovasiz — «ilova» qismi yo‘q; katalog javob bermasa — «Optovik #id»; faol xodim yo‘q yoki bo‘sh hodisa — jim', async () => {
      await make().controller.onInboundDisputeOpened({
        ...opened,
        disputeId: '13',
        number: 'E-000013',
        files: 0,
      });
      const offline = make({
        catalog: () => throwError(() => new Error('katalog yo‘q')),
      });
      await offline.controller.onInboundDisputeOpened({
        ...opened,
        disputeId: '14',
        number: 'E-000014',
      });
      const bodies = (await rowsOfType('inbound_dispute_opened'))
        .filter((row) => row.userId === '1')
        .map((row) => row.body);
      expect(bodies).toEqual([
        'Gadget Trade: PS-000014 qabul aktiga e’tiroz bildirdi (E-000013). Ombor → Postavkalar → PS-000014.',
        'Optovik #15: PS-000014 qabul aktiga e’tiroz bildirdi (E-000014), 2 ta ilova. Ombor → Postavkalar → PS-000014.',
      ]);
      const nobody = make({ staff: {} });
      await nobody.controller.onInboundDisputeOpened({
        ...opened,
        disputeId: '15',
      });
      await nobody.controller.onInboundDisputeOpened({} as never);
      expect(nobody.catalog.send).not.toHaveBeenCalled();
      expect(
        (await rowsOfType('inbound_dispute_opened')).filter(
          (row) => row.data.disputeId === '15',
        ),
      ).toEqual([]);
    });

    it('javob — faqat optovik kabineti egasiga, SMS yo‘q, xodim ismi va javob matni yo‘q; takror — bitta; egasi yo‘q — xabar yo‘q', async () => {
      const { controller, identity } = make();
      await controller.onInboundDisputeAnswered(answered);
      await controller.onInboundDisputeAnswered(answered); // takror
      expect(await rowsOfType('inbound_dispute_answered')).toEqual([
        {
          userId: '501',
          title: 'E’tirozingizga javob keldi',
          body: 'Postavka PS-000014: qabul aktiga e’tirozingizga (E-000012) javob berildi — postavka kartasida.',
          data: { disputeId: '12', number: 'E-000012', shipmentId: '14' },
          dedupeKey: 'inbound-dispute:12:answered:user:501',
        },
      ]);
      expect(identity.send).not.toHaveBeenCalled();
      expect(sms.send).not.toHaveBeenCalled();
      // kabinet egasi yo‘q (16) — xabar yo‘q; bo‘sh hodisa — jim
      await controller.onInboundDisputeAnswered({
        ...answered,
        disputeId: '20',
        wholesalerId: '16',
      });
      await controller.onInboundDisputeAnswered({} as never);
      expect(
        (await rowsOfType('inbound_dispute_answered')).map(
          (row) => row.data.disputeId,
        ),
      ).toEqual(['12']);
    });

    it('javob: optovik topilmasa (4xx) — jim; katalog ishlamasa — xato (DLQ), hech narsa yozilmaydi', async () => {
      const missing = make({
        catalog: () => throwError(() => ({ status: 404, message: 'yo‘q' })),
      });
      await expect(
        missing.controller.onInboundDisputeAnswered(answered),
      ).resolves.toBeUndefined();
      const down = make({
        catalog: () =>
          throwError(() => ({ status: 503, message: 'ishlamaydi' })),
      });
      await expect(
        down.controller.onInboundDisputeAnswered(answered),
      ).rejects.toBeDefined();
      expect(await rowsOfType('inbound_dispute_answered')).toEqual([]);
    });
  });
});
