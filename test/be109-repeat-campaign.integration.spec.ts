import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { mergeMap, of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AllExceptionsFilter,
  CatalogOfferSnapshot,
  CatalogOrderSnapshot,
  CheckoutDeliveryDestination,
  CUSTOMER_MARKETING_RPC,
  JwtAuthGuard,
  LeadConfirmedEvent,
  LeadOrderStatus,
  LeadSource,
  LeadStatus,
  MarketingConsentSource,
  OutboxEvent,
  OutboxService,
  RmqClient,
  Role,
  RolesGuard,
  SELLER_SEGMENT_RPC,
  SiteConfirmMode,
  tashkentDate,
  TransformInterceptor,
} from '@app/common';
import { AdminRepeatCampaignsController } from '../apps/api-gateway/src/leads/admin-repeat-campaigns.controller';
import { RepeatOfferController } from '../apps/api-gateway/src/storefront/repeat-offer.controller';
import { CHECKOUT_DB } from '../apps/checkout-service/src/database';
import { LeadOrderStatusService } from '../apps/checkout-service/src/lead-order-status.service';
import { LeadOrderService } from '../apps/checkout-service/src/lead-order.service';
import { CatalogOfferClient } from '../apps/lead-service/src/catalog-offer.client';
import { LEAD_DB } from '../apps/lead-service/src/database';
import { Lead, LeadHistory, Stream } from '../apps/lead-service/src/entities';
import { LeadAddressService } from '../apps/lead-service/src/lead-address.service';
import { LeadIntakeService } from '../apps/lead-service/src/lead-intake.service';
import {
  grantMarketingConsent,
  revokeMarketingConsent,
} from '../apps/lead-service/src/marketing-consent';
import { MarketingConsentController } from '../apps/lead-service/src/marketing-consent.controller';
import { MarketingConsentService } from '../apps/lead-service/src/marketing-consent.service';
import { RepeatCampaignController } from '../apps/lead-service/src/repeat-campaign/repeat-campaign.controller';
import { RepeatCampaignSender } from '../apps/lead-service/src/repeat-campaign/repeat-campaign.sender';
import { RepeatCampaignService } from '../apps/lead-service/src/repeat-campaign/repeat-campaign.service';
import { RepeatOfferService } from '../apps/lead-service/src/repeat-campaign/repeat-offer.service';
import { SiteOrderService } from '../apps/lead-service/src/site-order.service';
import { CustomerMarketingController } from '../apps/notification-service/src/customer-marketing.controller';
import { NOTIFICATION_DB } from '../apps/notification-service/src/database';
import {
  NotificationChannel,
  NotificationDelivery,
} from '../apps/notification-service/src/entities/notification-delivery.entity';
import { Notification } from '../apps/notification-service/src/entities/notification.entity';
import { LeadMarketingConsentGate } from '../apps/notification-service/src/marketing-consent.gate';
import { NotificationService } from '../apps/notification-service/src/notification.service';
import { SmsProviderError } from '../apps/notification-service/src/sms/sms-provider';
import { RpcRouter } from './rpc-router';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** Sxema qulflari — har servis integratsion testlari bilan bir xil; o‘sish tartibida olinadi. */
const SCHEMAS = [
  ['lead', 2_304_002],
  ['checkout', 2_304_006],
  ['notification', 2_304_024],
] as const;

const JWT_SECRET = 'be109-test-secret-16';
const OFFER_URL = 'https://elchimarket.uz/taklif';
const UNSUBSCRIBE_URL = 'https://elchimarket.uz/obuna/chiqish';
const MARKETING_ENV = {
  CUSTOMER_MARKETING_SMS_ENABLED: 'on',
  REPEAT_OFFER_URL: OFFER_URL,
  MARKETING_UNSUBSCRIBE_URL: UNSUBSCRIBE_URL,
  MARKETING_UNSUBSCRIBE_SECRET: 'be109-test-secret-0123456789abcdef0123',
};
const DAY = 24 * 60 * 60_000;
const FULL_PHONE = /\+?998\d{9}/;
/** Shaxsiy (22 belgi) yoki obunadan chiqish (32 belgi) havolasi tokeni. */
const TOKEN = /\d+\.[A-Za-z0-9_-]{22}/;
const phoneOf = (n: number) => `+99890${String(1_000_000 + n)}`;

/** O‘zgaruvchan sozlama: bayroqni test o‘rtasida almashtirish uchun. */
class Env extends ConfigService {
  constructor(readonly values: Record<string, string>) {
    super();
  }
  override get(key: string) {
    return this.values[key] as never;
  }
}

/**
 * BE-109 (SAYT-4): gateway HTTP → lead-service, notification-service va checkout — haqiqiy servislar va PostgreSQL. RMQ
 * o‘rniga handlerlarga to‘g‘ridan-to‘g‘ri yo‘naltirish; katalog, geo va SMS provayderi — namuna (haqiqiy SMS ketmaydi).
 */
describeWithPostgres('BE-109: takroriy xarid kampaniyasi (PostgreSQL)', () => {
  let lock: Client | undefined;
  let app: INestApplication;
  let base: string;
  let leadDs: DataSource;
  let checkoutDs: DataSource;
  let notificationDs: DataSource;
  let lead: RpcRouter;
  let notification: RpcRouter;
  let siteOrders: SiteOrderService;
  let checkoutOrders: LeadOrderService;
  let sender: RepeatCampaignSender;
  let notifications: NotificationService;
  let newSender: () => RepeatCampaignSender;
  let newNotifications: () => NotificationService;
  const jwt = new JwtService({ secret: JWT_SECRET });
  const leadEnv = new Env({
    ...MARKETING_ENV,
    LEAD_PHONE_OPERATOR_CODES: '90,91',
  });
  const notificationEnv = new Env({ ...MARKETING_ENV });
  const audit: unknown[] = [];
  const logs: string[] = [];
  /** Provayderga ketgan SMS lar. */
  const sms: Array<{ recipient: string; body: string }> = [];
  let provider: (message: { recipient: string; body: string }) => unknown;
  /** Toshkent vaqti: bugun (haqiqiy kun) + `days`, soat — `time`. */
  let now: Date;
  const at = (time: string, days = 0) =>
    new Date(
      Date.parse(`${tashkentDate(new Date())}T${time}:00+05:00`) + days * DAY,
    );

  const http = async (
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    role: Role | null = Role.ADMIN,
  ) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(role
          ? {
              authorization: `Bearer ${await jwt.signAsync({ sub: '9', role })}`,
            }
          : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    // telefon hech bir javobda to‘liq chiqmaydi
    expect(text).not.toMatch(FULL_PHONE);
    const json = JSON.parse(text);
    return { status: response.status, data: json.data, body: json };
  };
  const createCampaign = async (extra: Record<string, unknown> = {}) => {
    const created = await http('POST', '/admin/repeat-campaigns', {
      name: 'Qish',
      text: 'Elchi Market: siz uchun taklif!',
      ...extra,
    });
    expect(created.status).toBe(201);
    return String(created.data.id);
  };
  const start = async (extra: Record<string, unknown> = {}) => {
    const id = await createCampaign(extra);
    const started = await http('POST', `/admin/repeat-campaigns/${id}/start`);
    expect(started.status).toBe(200);
    return id;
  };
  const results = async (id: string) =>
    (await http('GET', `/admin/repeat-campaigns/${id}`)).data.results;
  const linkToken = (body: string) =>
    new RegExp(`${OFFER_URL}/(\\S+)`).exec(body)![1];
  const open = (token: string) =>
    http('POST', `/storefront/repeat-offers/${token}/open`, undefined, null);

  /** Yetkazilgan xarid (lead bazasida); `consent` — reklama roziligi. */
  const customer = async (
    phone: string,
    options: {
      consent?: boolean;
      productId?: string;
      deliveredAt?: Date;
      orderStatus?: LeadOrderStatus;
    } = {},
  ) => {
    await leadDs.getRepository(Lead).insert({
      source: LeadSource.API,
      affiliateId: '77',
      productId: options.productId ?? '501',
      name: 'Aziza',
      phoneE164: phone,
      quantity: 1,
      salePrice: '276000',
      status: LeadStatus.CONFIRMED,
      orderStatus: options.orderStatus ?? LeadOrderStatus.DELIVERED,
      deliveredAt: options.deliveredAt ?? at('12:00', -20),
    });
    if (options.consent !== false)
      await grantMarketingConsent(leadDs.manager, {
        phone,
        source: MarketingConsentSource.SITE,
        textVersion: 'marketing-2026-12-22-taklif',
        now: at('12:00', -20),
      });
  };
  const siteOrder = (phone: string, extra: Record<string, unknown> = {}) =>
    siteOrders.create({
      order: {
        name: 'Aziza',
        phone,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.ADDRESS,
        confirmMode: SiteConfirmMode.CALL,
        consentVersion: '2026-12-01',
        ...extra,
      },
      lines: [{ productId: '501', quantity: 1 }],
      ip: null,
      userAgent: null,
    });
  /** Notification-service da navbatda turgan SMS larning vaqtini keltiradi va qayta urinish ishini yuritadi. */
  const retryNotifications = async (service = notifications) => {
    await notificationDs.query(
      `UPDATE notification.notification_delivery SET next_retry_at = now() - interval '1 second'
        WHERE status IN ('PENDING', 'RETRY')`,
    );
    await service.retryDue();
  };
  /** FAILED yakuniy bo‘lishi uchun 2 daqiqa o‘tkaziladi. */
  const settleFailed = () =>
    notificationDs.query(
      `UPDATE notification.notification_delivery SET updated_at = now() - interval '3 minutes' WHERE status = 'FAILED'`,
    );

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    lock = new Client({ connectionString: url });
    await lock.connect();
    for (const [schema, key] of SCHEMAS) {
      await lock.query('SELECT pg_advisory_lock($1)', [key]);
      await lock.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await lock.query(`CREATE SCHEMA ${schema}`);
    }
    const openDb = (config: {
      schema: string;
      entities: unknown;
      migrations: unknown;
    }) =>
      new DataSource({
        type: 'postgres',
        url,
        schema: config.schema,
        entities: config.entities as never,
        migrations: config.migrations as never,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
    [leadDs, checkoutDs, notificationDs] = await Promise.all([
      openDb(LEAD_DB),
      openDb(CHECKOUT_DB),
      openDb(NOTIFICATION_DB),
    ]);

    // 501 — kategoriya 12 da, 502 — boshqa kategoriyada
    const catalog = new RpcRouter()
      .on(
        SELLER_SEGMENT_RPC.CATEGORY_PRODUCTS,
        ({ categoryId }: { categoryId: string }) => ({
          productIds: categoryId === '12' ? ['501'] : [],
        }),
      )
      .on('catalog.offer.list', ({ productIds }: { productIds: string[] }) =>
        productIds.map(
          (productId) =>
            ({
              productId,
              name: 'Simsiz quloqchin',
              cpaAvailable: true,
              withdrawn: false,
              approvedPrice: 251_000,
              affiliateFee: 65_000,
            }) as CatalogOfferSnapshot,
        ),
      )
      .on(
        'catalog.order.snapshot',
        ({
          productId,
          repeat,
        }: {
          productId: string;
          repeat?: boolean;
        }): CatalogOrderSnapshot => ({
          productId,
          productName: 'Simsiz quloqchin',
          variantId: '901',
          sku: 'Q-1',
          barcode: null,
          wholesalerId: '55',
          weightGrams: 1_000,
          cpaAvailable: true,
          withdrawn: false,
          basePrice: 140_000,
          recommendedPrice: 251_000,
          approvedPrice: 251_000,
          affiliateFee: 65_000,
          callCenterFee: 10_000,
          hiddenDelivery: 11_000,
          platformService: 25_000,
          delivery: { mode: 'PARTIAL', shown: 30_000, elchiTariff: 40_000 },
          // BE-110: ulush 3% (REPEAT_PURCHASE_SHARE_PERCENT=3)
          ...(repeat
            ? {
                repeat: {
                  price: 200_000,
                  normalPrice: 251_000,
                  share: 6_000,
                  sharePercent: 3,
                  platformService: 33_000,
                },
              }
            : {}),
        }),
      );
    lead = new RpcRouter();
    notification = new RpcRouter();

    newNotifications = () => {
      const service = new NotificationService(
        notificationDs.getRepository(Notification),
        notificationDs.getRepository(NotificationDelivery),
        [
          {
            channel: NotificationChannel.SMS,
            isConfigured: () => true,
            send: async (message: { recipient: string; body: string }) => {
              sms.push(message);
              await provider(message);
            },
          } as never,
        ],
        new LeadMarketingConsentGate(lead as never, notificationEnv),
      );
      service.clock = () => now;
      return service;
    };
    notifications = newNotifications();
    notification.add(
      new CustomerMarketingController(
        notifications,
        notificationDs,
        notificationEnv,
      ),
    );

    const consents = new MarketingConsentService(leadDs, leadEnv);
    const campaigns = new RepeatCampaignService(
      leadDs,
      consents,
      leadEnv,
      catalog as never,
    );
    campaigns.clock = () => now;
    newSender = () => {
      const instance = new RepeatCampaignSender(
        leadDs,
        campaigns,
        consents,
        leadEnv,
        notification as never,
      );
      instance.clock = () => now;
      return instance;
    };
    sender = newSender();
    const offers = new RepeatOfferService(leadDs, leadEnv);
    const openOffer = offers.open.bind(offers);
    offers.open = (input) => openOffer(input, now);
    lead.add(
      new MarketingConsentController(consents),
      new RepeatCampaignController(campaigns, offers),
    );

    const offerClient = new CatalogOfferClient(catalog as never);
    const address = new LeadAddressService(leadDs, {
      send: () =>
        of({
          ok: true,
          regionSoato: '1726',
          districtSoato: '1726266',
          districtName: 'Yunusobod tumani',
        }),
    } as never);
    siteOrders = new SiteOrderService(
      leadDs,
      offerClient,
      address,
      new LeadIntakeService(
        leadDs,
        leadDs.getRepository(Stream),
        offerClient,
        address,
        leadEnv,
      ),
      leadEnv,
    );
    const outbox = new OutboxService(checkoutDs.getRepository(OutboxEvent));
    const inventory = { send: () => of({}) } as never;
    checkoutOrders = new LeadOrderService(
      checkoutDs,
      outbox,
      new LeadOrderStatusService(checkoutDs, outbox, inventory),
      catalog as never,
      inventory,
    );

    const module = await Test.createTestingModule({
      controllers: [AdminRepeatCampaignsController, RepeatOfferController],
      providers: [
        { provide: RmqClient.LEAD, useValue: lead },
        {
          provide: RmqClient.IDENTITY,
          useValue: {
            send: (_: unknown, data: unknown) => {
              audit.push(data);
              return of(null);
            },
          },
        },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    const reflector = new Reflector();
    app.useGlobalGuards(
      new JwtAuthGuard(jwt, reflector),
      new RolesGuard(reflector),
    );
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/api/v1`;
    for (const level of ['log', 'warn', 'error', 'debug'] as const)
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => {
          logs.push(args.map(String).join(' '));
        });
  }, 300_000);

  afterAll(async () => {
    jest.restoreAllMocks();
    await app?.close();
    for (const ds of [notificationDs, checkoutDs, leadDs])
      if (ds?.isInitialized) {
        await ds.query(
          `DROP SCHEMA IF EXISTS ${(ds.options as { schema: string }).schema} CASCADE`,
        );
        await ds.destroy();
      }
    await lock?.end();
  });

  beforeEach(async () => {
    now = at('11:00');
    sms.length = 0;
    audit.length = 0;
    logs.length = 0;
    provider = () => undefined;
    Object.assign(leadEnv.values, MARKETING_ENV);
    Object.assign(notificationEnv.values, MARKETING_ENV);
    notification.add(
      new CustomerMarketingController(
        notifications,
        notificationDs,
        notificationEnv,
      ),
    );
    await leadDs.query(
      `TRUNCATE lead.lead, lead.marketing_consent, lead.marketing_consent_event, lead.repeat_campaign, lead.outbox_event
        RESTART IDENTITY CASCADE`,
    );
    await notificationDs.query(
      `TRUNCATE notification.notification_delivery, notification.notification, notification.processed_event CASCADE`,
    );
    await checkoutDs.query(
      'TRUNCATE checkout.sales_order, checkout.lead_order_request, checkout.outbox_event CASCADE',
    );
  });

  afterEach(() => {
    // logda va auditda ham to‘liq raqam (BE-127) va havola tokeni yo‘q
    for (const text of [logs.join('\n'), JSON.stringify(audit)]) {
      expect(text).not.toMatch(FULL_PHONE);
      expect(text).not.toMatch(TOKEN);
    }
  });

  it('TC1, TC4, mezon 1–2: 100 rozilikli mijoz → 100 SMS, roziliksiz 20 → 0; natija sonlarda', async () => {
    for (let n = 1; n <= 120; n++)
      await customer(phoneOf(n), { consent: n <= 100 });
    const preview = await http('POST', '/admin/repeat-campaigns/preview', {});
    expect(preview.data).toEqual({
      customers: 120,
      noConsent: 20,
      limitReached: 0,
      willReceive: 100,
      sendingEnabled: true,
      deferredUntil: null,
    });
    const id = await start();
    expect(await results(id)).toMatchObject({ customers: 120, pending: 100 });
    await sender.run();

    expect(sms).toHaveLength(100);
    const phones = new Set(sms.map((message) => message.recipient));
    expect(phones).toEqual(
      new Set(Array.from({ length: 100 }, (_, i) => phoneOf(i + 1))),
    );
    // har SMS da shaxsiy va obunadan chiqish havolasi; havolada raqam yo‘q
    expect(new Set(sms.map(({ body }) => linkToken(body))).size).toBe(100);
    for (const { body } of sms) {
      expect(body).toContain('Elchi Market: siz uchun taklif!');
      expect(body).toContain(`${UNSUBSCRIBE_URL}/`);
      expect(body).not.toMatch(FULL_PHONE);
    }
    const done = await http('GET', `/admin/repeat-campaigns/${id}`);
    expect(done.data).toMatchObject({
      status: 'DONE',
      results: {
        customers: 120,
        noConsent: 20,
        limitReached: 0,
        pending: 0,
        sent: 100,
        failed: 0,
        cancelled: 0,
        opened: 0,
        orders: 0,
      },
    });
    // keyingi daqiqalarda hech narsa takrorlanmaydi
    await sender.run();
    await retryNotifications();
    expect(sms).toHaveLength(100);
    expect(audit).toHaveLength(2);
    // telefon kampaniya jadvallarida saqlanmaydi
    const [{ row }] = await leadDs.query(
      `SELECT json_agg(r)::text AS row FROM lead.repeat_campaign_recipient r`,
    );
    expect(row).not.toMatch(FULL_PHONE);
  }, 60_000);

  it('TC2: havola ochildi va undan buyurtma — natijada 1 va 1; manba «takroriy», asl sotuvchiga 3% (BE-110)', async () => {
    const phone = phoneOf(1);
    await customer(phone);
    // birinchi xarid checkout da ham yetkazilgan (sotuvchi 77)
    await checkoutOrders.onLeadConfirmed(
      confirmedEvent('1', phone, { source: LeadSource.API, affiliateId: '77' }),
    );
    await checkoutDs.query(
      `INSERT INTO checkout.order_status_history (order_id, from_status, to_status, accepted, actor_type)
       SELECT id, 'IN_TRANSIT', 'DELIVERED', TRUE, 'ELCHI' FROM checkout.sales_order WHERE lead_id = 1`,
    );
    const id = await start({ segment: { categoryId: '12' } });
    await sender.run();
    const token = linkToken(sms[0].body);

    const opened = await open(token);
    expect(opened.status).toBe(200);
    expect(opened.data).toEqual({
      expiresAt: new Date(now.getTime() + 14 * DAY).toISOString(),
      categoryId: '12',
    });
    await open(token);
    expect(await results(id)).toMatchObject({ sent: 1, opened: 1, orders: 0 });

    const { leadId } = await siteOrder(phone, { repeatOfferToken: token });
    // shu mijozning takror yuborgan arizasi dublikatga qo‘shiladi — buyurtma bitta
    await siteOrder(phone, { repeatOfferToken: token });
    expect(await results(id)).toMatchObject({ sent: 1, opened: 1, orders: 1 });
    const lead = await leadDs
      .getRepository(Lead)
      .findOneByOrFail({ id: leadId });
    expect(lead).toMatchObject({ source: LeadSource.SITE, affiliateId: null });
    const history = await leadDs
      .getRepository(LeadHistory)
      .findOneByOrFail({ leadId, field: 'source' });
    expect(history).toMatchObject({
      newValue: { source: 'REPEAT_CAMPAIGN', campaignId: id },
      note: 'Manba: takroriy — «Qish» kampaniyasi SMS havolasidan',
    });

    await checkoutOrders.onLeadConfirmed(
      confirmedEvent(leadId, phone, {
        source: LeadSource.SITE,
        affiliateId: null,
      }),
    );
    const repeat = await checkoutDs.query(
      `SELECT r.affiliate_id::text AS seller, r.share_percent::float8 AS percent
         FROM checkout.order_repeat_purchase r JOIN checkout.sales_order o ON o.id = r.order_id WHERE o.lead_id = $1`,
      [leadId],
    );
    expect(repeat).toEqual([{ seller: '77', percent: 3 }]);
  });

  it('TC3: muddati o‘tgan havola → 410 «muddati o‘tgan», sanalmaydi; buyurtma esa yo‘qolmaydi', async () => {
    const phone = phoneOf(1);
    await customer(phone);
    const id = await start({ linkTtlDays: 3 });
    await sender.run();
    const token = linkToken(sms[0].body);
    now = at('11:00', 3);
    const expired = await open(token);
    expect(expired.status).toBe(410);
    expect(expired.body).toMatchObject({
      message: 'Havola muddati o‘tgan',
      errorCode: 'REPEAT_OFFER_EXPIRED',
    });
    await leadDs.query(
      `UPDATE lead.repeat_campaign_recipient SET link_expires_at = now() - interval '1 minute'`,
    );
    const { leadId } = await siteOrder(phone, { repeatOfferToken: token });
    expect(leadId).toBeTruthy();
    expect(await results(id)).toMatchObject({ opened: 0, orders: 0 });
    // begona yoki o‘zgartirilgan token — 404
    const [recipient, signature] = token.split('.');
    const forged = `${recipient}.${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`;
    for (const bad of [
      forged,
      `${Number(recipient) + 1}.${signature}`,
      recipient,
    ])
      expect((await open(bad)).status).toBe(404);
    await siteOrder(phoneOf(2), { repeatOfferToken: forged });
    expect(await results(id)).toMatchObject({ orders: 0 });
  });

  it('TC4: boshlangandan keyin obunadan chiqqan mijozga ham yuborilmaydi', async () => {
    await customer(phoneOf(1));
    await customer(phoneOf(2));
    await customer(phoneOf(3), { consent: false });
    const id = await start();
    await revokeMarketingConsent(leadDs.manager, {
      phone: phoneOf(1),
      source: MarketingConsentSource.SMS_STOP,
      now,
    });
    await sender.run();
    expect(sms.map((message) => message.recipient)).toEqual([phoneOf(2)]);
    expect(await results(id)).toMatchObject({
      customers: 3,
      noConsent: 2,
      sent: 1,
    });
  });

  it('TC5: 18:30 da boshlangan kampaniya SMS i ertasi 09:00 dan keyin ketadi', async () => {
    await customer(phoneOf(1));
    now = at('18:30');
    const preview = await http('POST', '/admin/repeat-campaigns/preview', {});
    expect(preview.data.deferredUntil).toBe(at('09:00', 1).toISOString());
    const id = await start();
    for (const time of [at('18:30'), at('23:59'), at('08:59', 1)]) {
      now = time;
      await sender.run();
      expect(sms).toHaveLength(0);
    }
    expect(await results(id)).toMatchObject({ pending: 1, sent: 0 });
    now = at('09:00', 1);
    await sender.run();
    expect(sms).toHaveLength(1);
    expect(await results(id)).toMatchObject({ pending: 0, sent: 1 });
  });

  it('17:59 da olingan SMS 18:00 da yetib kelsa notification-service uni 09:00 ga suradi — ikki marta ketmaydi', async () => {
    await customer(phoneOf(1));
    const id = await start();
    const send = notification.send.bind(notification);
    now = at('17:59');
    jest.spyOn(notification, 'send').mockImplementation((pattern, data) => {
      if (pattern.cmd === CUSTOMER_MARKETING_RPC.SEND)
        now = new Date(at('18:00').getTime() - 1);
      return send(pattern, data);
    });
    const clock = notifications.clock;
    let calls = 0;
    // muddat tekshiruvi 17:59:59 da, yuborish 18:00 da
    notifications.clock = () => (calls++ ? at('18:00') : now);
    await sender.run();
    notifications.clock = clock;
    jest.mocked(notification.send).mockRestore();
    expect(sms).toHaveLength(0);
    expect(await results(id)).toMatchObject({ pending: 1 });
    now = at('09:01', 1);
    await retryNotifications();
    await sender.run();
    expect(sms).toHaveLength(1);
    expect(await results(id)).toMatchObject({ pending: 0, sent: 1 });
  });

  describe('o‘chiq bayroq (sukut)', () => {
    it('kampaniya yaratiladi va segment soni ko‘rinadi, boshlash 409, birorta SMS yo‘q', async () => {
      await customer(phoneOf(1));
      for (const env of [leadEnv, notificationEnv])
        delete env.values.CUSTOMER_MARKETING_SMS_ENABLED;
      const preview = await http('POST', '/admin/repeat-campaigns/preview', {});
      expect(preview.data).toMatchObject({
        customers: 1,
        willReceive: 1,
        sendingEnabled: false,
      });
      const id = await createCampaign();
      const denied = await http('POST', `/admin/repeat-campaigns/${id}/start`);
      expect(denied.status).toBe(409);
      expect(denied.body.errorCode).toBe('REPEAT_CAMPAIGN_SENDING_DISABLED');
      await sender.run();
      expect(sms).toHaveLength(0);
      const list = await http('GET', '/admin/repeat-campaigns');
      expect(list.data).toMatchObject({
        total: 1,
        sendingEnabled: false,
        items: [{ id, status: 'DRAFT', results: null }],
      });
      // havolalar sozlanmagan bo‘lsa ham boshlanmaydi
      leadEnv.values.CUSTOMER_MARKETING_SMS_ENABLED = 'on';
      leadEnv.values.MARKETING_UNSUBSCRIBE_URL = '';
      expect(
        (await http('POST', `/admin/repeat-campaigns/${id}/start`)).status,
      ).toBe(409);
    });

    it('boshlangandan keyin o‘chirilsa — har qaysi servisda o‘chirilgani yetarli; yoqilsa davom etadi', async () => {
      await customer(phoneOf(1));
      const id = await start();
      leadEnv.values.CUSTOMER_MARKETING_SMS_ENABLED = 'off';
      await sender.run();
      expect(sms).toHaveLength(0);
      leadEnv.values.CUSTOMER_MARKETING_SMS_ENABLED = 'on';
      notificationEnv.values.CUSTOMER_MARKETING_SMS_ENABLED = 'off';
      await sender.run();
      await retryNotifications();
      expect(sms).toHaveLength(0);
      expect(await results(id)).toMatchObject({ pending: 1, sent: 0 });
      notificationEnv.values.CUSTOMER_MARKETING_SMS_ENABLED = 'on';
      now = new Date(now.getTime() + 4 * 60_000);
      await sender.run();
      expect(sms).toHaveLength(1);
      expect(await results(id)).toMatchObject({ pending: 0, sent: 1 });
    });
  });

  it('oylik chegara: bir mijoz to‘rt kampaniyada, SMS lar bir vaqtda band qilinadi — aniq 2 SMS (qulf)', async () => {
    for (let round = 1; round <= 5; round++) {
      await leadDs.query('TRUNCATE lead.repeat_campaign CASCADE');
      sms.length = 0;
      // to‘rttala qator bitta partiyada (5 ta parallel) ishlanadi
      await customer(phoneOf(round));
      const ids: string[] = [];
      for (let n = 0; n < 4; n++)
        ids.push(await start({ segment: { categoryId: '12' } }));
      await leadDs.query(
        `UPDATE lead.repeat_campaign_recipient SET status = 'SKIPPED', skip_reason = 'CANCELLED'
          WHERE consent_id <> (SELECT max(id) FROM lead.marketing_consent)`,
      );
      await sender.run();
      expect(sms.map((message) => message.recipient)).toEqual([
        phoneOf(round),
        phoneOf(round),
      ]);
      const totals = await Promise.all(ids.map(results));
      expect(totals.reduce((sum, r) => sum + r.limitReached, 0)).toBe(2);
    }
  });

  it('oylik chegara: 3 kampaniya, ikki nusxa bir vaqtda — bir mijozga aniq 2 SMS; 31 kundan keyin yana mumkin', async () => {
    for (let n = 1; n <= 10; n++) await customer(phoneOf(n));
    const ids = [await start(), await start(), await start()];
    // ikki nusxa bir vaqtda (yetakchi qulfisiz ham) va parallel partiyalar
    await Promise.all([sender.run(), newSender().run()]);
    await sender.run();
    const perPhone = new Map<string, number>();
    for (const { recipient } of sms)
      perPhone.set(recipient, (perPhone.get(recipient) ?? 0) + 1);
    expect([...perPhone.values()]).toEqual(Array(10).fill(2));
    const totals = await Promise.all(ids.map(results));
    expect(totals.reduce((sum, r) => sum + r.sent, 0)).toBe(20);
    expect(totals.reduce((sum, r) => sum + r.limitReached, 0)).toBe(10);
    expect(
      (await http('POST', '/admin/repeat-campaigns/preview', {})).data,
    ).toMatchObject({ limitReached: 10, willReceive: 0 });

    // 31 kun to‘lmagan — yo‘q, to‘lgach — bor
    const shift = (days: number) =>
      leadDs.query(
        `UPDATE lead.repeat_campaign_recipient SET sent_at = $1::timestamptz, queued_at = $1::timestamptz WHERE status = 'SENT'`,
        [new Date(now.getTime() - days * DAY + 1_000)],
      );
    await shift(31);
    await start();
    await sender.run();
    expect(sms).toHaveLength(20);
    await shift(32);
    await start();
    await sender.run();
    expect(sms).toHaveLength(30);
  }, 60_000);

  it('provayder raqamni rad etdi — qolganlari ketadi, chegarada sanalmaydi; hammasini rad etsa — daqiqada bitta partiya', async () => {
    for (let n = 1; n <= 12; n++) await customer(phoneOf(n));
    provider = ({ recipient }) => {
      if (recipient === phoneOf(2))
        throw new SmsProviderError('eskiz HTTP 400', false);
    };
    const id = await start();
    await sender.run();
    expect(sms).toHaveLength(12);
    expect(await results(id)).toMatchObject({ sent: 11, failed: 1 });

    // matn Eskizda tasdiqlanmagan: hammasi rad etiladi
    provider = () => {
      throw new SmsProviderError('eskiz HTTP 400', false);
    };
    const rejected = await start();
    await sender.run();
    expect(sms).toHaveLength(17);
    expect(await results(rejected)).toMatchObject({ failed: 5, pending: 7 });
    await http('POST', `/admin/repeat-campaigns/${rejected}/cancel`);
    // mijozga hech narsa bormagan — oylik chegarada joy egallamaydi: 1-kampaniyadan keyin yana bittadan mumkin
    provider = () => undefined;
    const next = await start();
    await sender.run();
    expect(await results(next)).toMatchObject({ sent: 12, limitReached: 0 });
    const full = await http('POST', '/admin/repeat-campaigns/preview', {});
    expect(full.data).toMatchObject({ limitReached: 11, willReceive: 1 });
  });

  describe('ikki marta yuborilmaydi', () => {
    it('javob yo‘qoldi (RPC timeout), lead-service qayta ishga tushdi — bitta SMS, natija keyin olinadi', async () => {
      await customer(phoneOf(1));
      const id = await start();
      const send = notification.send.bind(notification);
      // SMS yaratildi va ketdi, lekin javob lead-service ga yetmadi
      const spy = jest
        .spyOn(notification, 'send')
        .mockImplementation((pattern, data) =>
          pattern.cmd === CUSTOMER_MARKETING_RPC.SEND
            ? send(pattern, data).pipe(
                mergeMap(() => throwError(() => new Error('timeout'))),
              )
            : send(pattern, data),
        );
      await expect(sender.run()).rejects.toThrow();
      spy.mockRestore();
      expect(sms).toHaveLength(1);
      expect(await results(id)).toMatchObject({ pending: 1, sent: 0 });
      now = new Date(now.getTime() + 10 * 60_000);
      await newSender().run();
      expect(sms).toHaveLength(1);
      expect(await results(id)).toMatchObject({ pending: 0, sent: 1 });
    });

    it('SMS berilmay qolgan (notification-service o‘chiq edi) — 3 daqiqadan keyin qayta, bitta SMS', async () => {
      await customer(phoneOf(1));
      const id = await start();
      const spy = jest
        .spyOn(notification, 'send')
        .mockImplementation(() => throwError(() => new Error('RMQ yo‘q')));
      await expect(sender.run()).rejects.toThrow();
      spy.mockRestore();
      await sender.run(); // hali 3 daqiqa o‘tmagan — aniq emas
      expect(sms).toHaveLength(0);
      now = new Date(now.getTime() + 4 * 60_000);
      await sender.run();
      await sender.run();
      expect(sms).toHaveLength(1);
      expect(await results(id)).toMatchObject({ pending: 0, sent: 1 });
    });

    it('navbatda qolib ketgan eski so‘rov kech kelsa — SMS yaratilmaydi; takror so‘rov — bitta SMS', async () => {
      await customer(phoneOf(1));
      const input = {
        key: 'repeat-campaign:1',
        phone: phoneOf(1),
        text: 'Taklif',
        sendBefore: new Date(now.getTime() + 60_000).toISOString(),
      };
      const controller = new CustomerMarketingController(
        notifications,
        notificationDs,
        notificationEnv,
      );
      now = new Date(now.getTime() + 61_000);
      expect(await controller.send(input)).toBeNull();
      expect(sms).toHaveLength(0);
      now = at('11:00');
      const [first, second] = await Promise.all([
        controller.send(input),
        controller.send(input),
      ]);
      expect([first?.key, second?.key]).toEqual([input.key, input.key]);
      expect(await controller.send(input)).toMatchObject({ status: 'SENT' });
      expect(sms).toHaveLength(1);
    });

    it('SMS provayderga ketayotganda notification-service to‘xtadi — qayta yuborilmaydi, chegarada sanaladi', async () => {
      await customer(phoneOf(1));
      const id = await start();
      // provayder qabul qildi, lekin jarayon natijani yozmasdan o‘ldi
      let sent!: () => void;
      let release!: () => void;
      const reached = new Promise<void>((resolve) => (sent = resolve));
      provider = () => {
        sent();
        return new Promise<void>((resolve) => (release = resolve));
      };
      const dead = sender.run().catch(() => undefined);
      await reached;
      provider = () => undefined;
      const restarted = newNotifications();
      await retryNotifications(restarted);
      now = new Date(now.getTime() + 10 * 60_000);
      await settleFailed();
      notification.add(
        new CustomerMarketingController(
          restarted,
          notificationDs,
          notificationEnv,
        ),
      );
      await newSender().run();
      await retryNotifications(restarted);
      expect(sms).toHaveLength(1);
      expect(await results(id)).toMatchObject({ failed: 1, pending: 0 });
      // SMS ketgan bo‘lishi mumkin — oylik chegarada joyi saqlanadi
      await start();
      await newSender().run();
      expect(sms).toHaveLength(2);
      await start();
      await newSender().run();
      expect(sms).toHaveLength(2);
      release();
      await dead;
    });

    it('ikki marta «Boshlash» — ikkinchisi 409, bitta SMS', async () => {
      await customer(phoneOf(1));
      const id = await createCampaign();
      const responses = await Promise.all(
        [1, 2].map(() => http('POST', `/admin/repeat-campaigns/${id}/start`)),
      );
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      await sender.run();
      expect(sms).toHaveLength(1);
    });
  });

  it('segment: oxirgi xarid kategoriyasi va kuni; qaytarilgan xarid hisobga olinmaydi', async () => {
    // eskisi 501 (kategoriya 12), oxirgisi 502 — kategoriya 12 ga kirmaydi
    await customer(phoneOf(1), { deliveredAt: at('12:00', -40) });
    await customer(phoneOf(1), {
      productId: '502',
      deliveredAt: at('12:00', -5),
    });
    await customer(phoneOf(2), { deliveredAt: at('00:00', -10) });
    await customer(phoneOf(3), { deliveredAt: at('23:59', -11) });
    // oxirgisi qaytarilgan — undan oldingisi hisoblanadi
    await customer(phoneOf(4), { deliveredAt: at('12:00', -30) });
    await customer(phoneOf(4), {
      productId: '502',
      deliveredAt: at('12:00', -3),
      orderStatus: LeadOrderStatus.RETURNED_GRADED,
    });
    const count = async (segment: Record<string, string>) =>
      (await http('POST', '/admin/repeat-campaigns/preview', { segment })).data
        ?.customers;
    const day = (days: number) => tashkentDate(at('12:00', days));
    expect(await count({})).toBe(4);
    expect(await count({ categoryId: '12' })).toBe(3);
    expect(await count({ purchasedFrom: day(-10) })).toBe(2);
    expect(
      await count({ purchasedFrom: day(-11), purchasedTo: day(-11) }),
    ).toBe(1);
    expect(await count({ categoryId: '12', purchasedTo: day(-20) })).toBe(1);
    for (const segment of [
      { purchasedFrom: '2026-02-30' },
      { purchasedFrom: '2026-02-10', purchasedTo: '2026-02-09' },
      { categoryId: '-1' },
    ])
      expect(
        (await http('POST', '/admin/repeat-campaigns/preview', { segment }))
          .status,
      ).toBe(400);
  });

  it('to‘xtatish: navbatdagilarga ketmaydi; boshqa rol — 403; Telegram kanali — 400', async () => {
    await customer(phoneOf(1));
    const id = await start();
    const stopped = await http('POST', `/admin/repeat-campaigns/${id}/cancel`);
    expect(stopped.data).toMatchObject({
      status: 'CANCELLED',
      results: { cancelled: 1, pending: 0 },
    });
    await sender.run();
    expect(sms).toHaveLength(0);
    expect(
      (await http('POST', `/admin/repeat-campaigns/${id}/start`)).status,
    ).toBe(409);
    // berilayotganda aloqa uzilgan SMS: to‘xtatilgan kampaniyada navbatga qaytmaydi
    const lost = await start();
    const spy = jest
      .spyOn(notification, 'send')
      .mockImplementation(() => throwError(() => new Error('RMQ yo‘q')));
    await expect(sender.run()).rejects.toThrow();
    spy.mockRestore();
    await http('POST', `/admin/repeat-campaigns/${lost}/cancel`);
    now = new Date(now.getTime() + 4 * 60_000);
    await sender.run();
    expect(sms).toHaveLength(0);
    expect(await results(lost)).toMatchObject({ cancelled: 1, pending: 0 });
    for (const role of [Role.AFFILIATE, Role.OPERATOR_LEAD])
      expect(
        (await http('GET', '/admin/repeat-campaigns', undefined, role)).status,
      ).toBe(403);
    expect(
      (
        await http('POST', '/admin/repeat-campaigns', {
          name: 'T',
          text: 'T',
          channel: 'TELEGRAM',
        })
      ).status,
    ).toBe(400);
  });

  const confirmedEvent = (
    leadId: string,
    phone: string,
    extra: Pick<LeadConfirmedEvent, 'source' | 'affiliateId'>,
  ): LeadConfirmedEvent => ({
    eventId: randomUUID(),
    leadId,
    streamId: null,
    productId: '501',
    quantity: 1,
    salePrice: 251_000,
    customerName: 'Aziza',
    customerPhone: phone,
    regionSoato: '1726',
    districtSoato: '1726266',
    addressLine: 'Turkiston ko‘chasi, 27-uy',
    whereDeliver: CheckoutDeliveryDestination.CENTER,
    confirmedBy: '41',
    addressConfirmedBy: '41',
    confirmedAt: new Date().toISOString(),
    ...extra,
  });
});
