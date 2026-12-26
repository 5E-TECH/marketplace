import {
  Global,
  INestApplication,
  Module,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerGuard } from '@nestjs/throttler';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AllExceptionsFilter,
  AffiliateStreamStatus,
  CatalogOfferSnapshot,
  CatalogOrderSnapshot,
  CheckoutDeliveryDestination,
  ComplaintDto,
  ComplaintMeasure,
  JwtAuthGuard,
  LeadConfirmedEvent,
  LeadOrderStatus,
  LeadSource,
  LeadStatus,
  ORDER_EVENTS,
  ORDER_STATUS_LINK_DAYS,
  OrderStatusChangedEvent,
  orderStatusToken,
  OutboxEvent,
  OutboxService,
  RmqClient,
  Role,
  SITE_COMPLAINT_LIMIT,
  TransformInterceptor,
} from '@app/common';
import { AdminComplaintsController } from '../apps/api-gateway/src/leads/admin-complaints.controller';
import { gatewayThrottlerModule } from '../apps/api-gateway/src/rate-limit/gateway-throttler.module';
import { OrderSupportController } from '../apps/api-gateway/src/storefront/order-support.controller';
import { configureTrustProxy } from '../apps/api-gateway/src/trust-proxy';
import { CustomerOrdersController } from '../apps/checkout-service/src/customer-orders.controller';
import { CustomerOrdersService } from '../apps/checkout-service/src/customer-orders.service';
import { CHECKOUT_DB } from '../apps/checkout-service/src/database';
import { LeadOrderStatusService } from '../apps/checkout-service/src/lead-order-status.service';
import { LeadOrderService } from '../apps/checkout-service/src/lead-order.service';
import { ORDER_SPLIT_WEIGHT_ENV } from '../apps/checkout-service/src/parcel-split';
import { CaptchaGateService } from '../apps/lead-service/src/captcha/captcha-gate.service';
import { CaptchaResult } from '../apps/lead-service/src/captcha/captcha-verifier';
import { CatalogOfferClient } from '../apps/lead-service/src/catalog-offer.client';
import { ComplaintController } from '../apps/lead-service/src/complaint.controller';
import { ComplaintService } from '../apps/lead-service/src/complaint.service';
import { CustomerOrderService } from '../apps/lead-service/src/customer-order.service';
import { LEAD_DB } from '../apps/lead-service/src/database';
import { Lead, Stream } from '../apps/lead-service/src/entities';
import { Be137SiteComplaint1800000137000 } from '../apps/lead-service/src/migrations/1800000137000-be137-site-complaint';
import { FraudService } from '../apps/lead-service/src/fraud.service';
import { OrderStatusService } from '../apps/lead-service/src/order-status.service';
import { LeadPiiMaskService } from '../apps/lead-service/src/pii/lead-pii-mask.service';
import { PiiRetentionSettingService } from '../apps/lead-service/src/pii/pii-retention-setting.service';
import { SiteComplaintService } from '../apps/lead-service/src/site-complaint.service';
import { SiteSupportController } from '../apps/lead-service/src/site-support.controller';
import { OrderStatusLinkService } from '../apps/notification-service/src/order-status-link.service';
import { customerSmsText } from '../apps/notification-service/src/order-sms';
import { RpcRouter } from './rpc-router';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** Sxema qulflari — har servis integratsion testlari bilan bir xil; o‘sish tartibida olinadi. */
const SCHEMAS = [
  ['lead', 2_304_002],
  ['checkout', 2_304_006],
] as const;

const JWT_SECRET = 'be137-test-secret-16';
const PAGE = 'https://elchimarket.uz/buyurtma/holat';
const PHONE = '+998901234567';
const OTHER = '+998907654321';
/** Javobda bo‘lmasligi kerak bo‘lgan qiymatlar — hammasi noyob. */
const SECRET = {
  affiliateId: '770077',
  wholesalerId: '550055',
  basePrice: 140_111,
  affiliateFee: 65_222,
  callCenterFee: 10_333,
  hiddenDelivery: 11_444,
  platformService: 23_890,
  elchiTariff: 41_555,
  approvedPrice: 251_000,
};
const PAGE_PRICE = 276_000;
const DELIVERY = 30_000;
const TEXT = 'Mahsulot reklamadagidan kichik keldi';

/**
 * BE-137: gateway HTTP (validatsiya, rate limit, xato filtri) → lead va checkout haqiqiy PostgreSQL da. Katalog, ombor va
 * identity — namuna. SMS havolasi checkout yozgan haqiqiy hodisadan, notification-service kodi bilan yasaladi.
 */
describeWithPostgres('BE-137 buyurtma holati va shikoyat (PostgreSQL)', () => {
  let lock: Client | undefined;
  let app: INestApplication;
  let base: string;
  let leadDs: DataSource;
  let checkoutDs: DataSource;
  let orders: LeadOrderService;
  let previousSplit: string | undefined;
  let captcha: { verify: jest.Mock } | null;
  let ip = 0;
  const jwt = new JwtService({ secret: JWT_SECRET });
  const settings: Record<string, string> = {
    JWT_SECRET,
    INTEGRATION_CREDENTIAL_SECRET: 'be137-pii-secret-16',
    ORDER_STATUS_URL: PAGE,
    ORDER_STATUS_SECRET: 'be137-sinov-kaliti-0123456789-abcdef',
  };
  const config = new ConfigService(settings);
  const tokenOf = (leadId: string) => orderStatusToken(config, leadId)!;

  const snapshot = (productId: string): CatalogOrderSnapshot => ({
    productId,
    productName: 'Simsiz quloqchin',
    variantId: '901',
    sku: `SKU-${productId}`,
    barcode: null,
    wholesalerId: SECRET.wholesalerId,
    weightGrams: 6_000,
    cpaAvailable: true,
    withdrawn: false,
    basePrice: SECRET.basePrice,
    recommendedPrice: SECRET.approvedPrice,
    approvedPrice: SECRET.approvedPrice,
    affiliateFee: SECRET.affiliateFee,
    callCenterFee: SECRET.callCenterFee,
    hiddenDelivery: SECRET.hiddenDelivery,
    platformService: SECRET.platformService,
    delivery: {
      mode: 'PARTIAL',
      shown: DELIVERY,
      elchiTariff: SECRET.elchiTariff,
    },
  });

  /** Har so‘rov yangi tarmoqdan (limit testidan tashqari). */
  const call = async (
    method: 'GET' | 'POST',
    path: string,
    options: { body?: unknown; ip?: string; staff?: boolean } = {},
  ) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': options.ip ?? `2001:db8:0:${(++ip).toString(16)}::1`,
        ...(options.staff
          ? {
              authorization: `Bearer ${jwt.sign({ sub: '7', role: Role.ADMIN })}`,
            }
          : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });
    const body = (await response.json()) as any;
    return { status: response.status, body, headers: response.headers };
  };
  const status = (token: string) =>
    call('GET', `/storefront/order-status/${encodeURIComponent(token)}`);
  const complain = (body: Record<string, unknown>, from?: string) =>
    call('POST', '/storefront/complaints', { body, ip: from });
  const adminList = async (query = ''): Promise<ComplaintDto[]> => {
    const { status: code, body } = await call(
      'GET',
      `/admin/complaints${query}`,
      { staff: true },
    );
    expect(code).toBe(200);
    return body.data.items;
  };

  const addLead = (extra: Partial<Lead> = {}) =>
    leadDs.getRepository(Lead).save(
      leadDs.getRepository(Lead).create({
        source: LeadSource.API,
        affiliateId: SECRET.affiliateId,
        productId: '501',
        name: 'Aziza',
        phoneE164: PHONE,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.ADDRESS,
        quantity: 1,
        salePrice: String(PAGE_PRICE),
        status: LeadStatus.NEW,
        ...extra,
      }),
    );
  /** `lead.confirmed` → haqiqiy checkout buyurtmasi. */
  const confirm = async (lead: Lead) => {
    const event: LeadConfirmedEvent = {
      eventId: randomUUID(),
      leadId: lead.id,
      source: lead.source,
      streamId: null,
      affiliateId: lead.affiliateId,
      productId: lead.productId,
      quantity: lead.quantity,
      salePrice: Number(lead.salePrice),
      customerName: lead.name,
      customerPhone: lead.phoneE164,
      regionSoato: lead.regionSoato!,
      districtSoato: lead.districtSoato!,
      addressLine: lead.addressLine!,
      whereDeliver: lead.whereDeliver!,
      confirmedBy: '41',
      addressConfirmedBy: '41',
      confirmedAt: new Date().toISOString(),
    };
    await expect(orders.onLeadConfirmed(event)).resolves.toMatchObject({
      accepted: true,
    });
    const [order] = (await checkoutDs.query(
      `SELECT id::text AS id FROM checkout.sales_order WHERE lead_id = $1`,
      [lead.id],
    )) as Array<{ id: string }>;
    await leadDs.query(
      `UPDATE lead.lead SET status = 'CONFIRMED', order_id = $2, order_status = 'CONFIRMED' WHERE id = $1`,
      [lead.id, order.id],
    );
    return order.id;
  };
  const setOrder = (orderId: string, to: LeadOrderStatus) =>
    checkoutDs.query(
      'UPDATE checkout.sales_order SET status = $2 WHERE id = $1',
      [orderId, to],
    );

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    previousSplit = process.env[ORDER_SPLIT_WEIGHT_ENV];
    lock = new Client({ connectionString: url });
    await lock.connect();
    for (const [schema, key] of SCHEMAS) {
      await lock.query('SELECT pg_advisory_lock($1)', [key]);
      await lock.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await lock.query(`CREATE SCHEMA ${schema}`);
    }
    [leadDs, checkoutDs] = await Promise.all(
      [LEAD_DB, CHECKOUT_DB].map((definition) =>
        new DataSource({
          type: 'postgres',
          url,
          schema: definition.schema,
          entities: definition.entities as never,
          migrations: definition.migrations as never,
          migrationsRun: true,
          synchronize: false,
          logging: false,
        }).initialize(),
      ),
    );

    const offers = new CatalogOfferClient({
      send: (_: unknown, data: { productIds?: string[] }) =>
        of(
          (data.productIds ?? []).map(
            (productId) =>
              ({ productId, name: 'Simsiz quloqchin' }) as CatalogOfferSnapshot,
          ),
        ),
    } as never);
    const complaints = new ComplaintService(
      leadDs,
      new FraudService(leadDs),
      { send: () => of([]) } as never,
      offers,
    );
    const orderStatus = new OrderStatusService(
      leadDs,
      config,
      new CustomerOrderService(leadDs, offers, {} as never),
    );
    const lead = new RpcRouter().add(
      new ComplaintController(complaints),
      new SiteSupportController(
        orderStatus,
        new SiteComplaintService(
          leadDs,
          orderStatus,
          {
            required: (token?: string) =>
              new CaptchaGateService({} as never, captcha as never).required(
                token,
              ),
          } as CaptchaGateService,
          complaints,
        ),
      ),
    );
    const outbox = new OutboxService(checkoutDs.getRepository(OutboxEvent));
    const inventory = { send: () => of({}) } as never;
    orders = new LeadOrderService(
      checkoutDs,
      outbox,
      new LeadOrderStatusService(checkoutDs, outbox, inventory),
      {
        send: (_: unknown, data: { productId: string }) =>
          of(snapshot(data.productId)),
      } as never,
      inventory,
    );
    const checkout = new RpcRouter().add(
      new CustomerOrdersController(new CustomerOrdersService(checkoutDs)),
    );

    @Global()
    @Module({
      providers: [{ provide: ConfigService, useValue: config }],
      exports: [ConfigService],
    })
    class TestConfigModule {}
    const module = await Test.createTestingModule({
      imports: [TestConfigModule, gatewayThrottlerModule()],
      controllers: [OrderSupportController, AdminComplaintsController],
      providers: [
        { provide: RmqClient.LEAD, useValue: lead },
        { provide: RmqClient.CHECKOUT, useValue: checkout },
        { provide: RmqClient.IDENTITY, useValue: { send: () => of({}) } },
        { provide: RmqClient.CATALOG, useValue: {} },
        { provide: RmqClient.FILE, useValue: {} },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
      ],
    }).compile();
    const server = module.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    app = server;
    configureTrustProxy(server);
    app.setGlobalPrefix('api/v1');
    app.useGlobalGuards(new JwtAuthGuard(jwt, new Reflector()));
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
  }, 300_000);

  afterAll(async () => {
    if (previousSplit === undefined) delete process.env[ORDER_SPLIT_WEIGHT_ENV];
    else process.env[ORDER_SPLIT_WEIGHT_ENV] = previousSplit;
    await app?.close();
    for (const ds of [checkoutDs, leadDs])
      if (ds?.isInitialized) {
        await ds.query(
          `DROP SCHEMA IF EXISTS ${(ds.options as { schema: string }).schema} CASCADE`,
        );
        await ds.destroy();
      }
    await lock?.end();
  });

  beforeEach(async () => {
    delete process.env[ORDER_SPLIT_WEIGHT_ENV];
    captcha = null;
    await leadDs.query(
      `TRUNCATE lead.lead_item, lead.lead_history, lead.outbox_event, lead.complaint, lead.fraud_incident, lead.stream,
                lead.lead, lead.pii_retention_setting RESTART IDENTITY CASCADE`,
    );
    await checkoutDs.query(
      'TRUNCATE checkout.sales_order, checkout.lead_order_request, checkout.outbox_event CASCADE',
    );
  });

  describe('SF-18: tokenli buyurtma holati', () => {
    it('SMS dagi havola o‘z buyurtmasini ochadi: holat matni, tovar, summa, trek va niqoblangan raqam', async () => {
      const lead = await addLead();
      const orderId = await confirm(lead);
      // checkout yozgan haqiqiy hodisa → notification-service SMS matni
      const [{ payload }] = (await checkoutDs.query(
        `SELECT payload FROM checkout.outbox_event WHERE event_type = $1`,
        [ORDER_EVENTS.STATUS_CHANGED],
      )) as Array<{ payload: OrderStatusChangedEvent }>;
      const sms = new OrderStatusLinkService(config).append(
        customerSmsText(payload, null)!.body,
        payload,
      );
      const link = /(https:\/\/\S+)$/.exec(sms)![1];
      expect(link.startsWith(`${PAGE}/`)).toBe(true);

      await setOrder(orderId, LeadOrderStatus.IN_TRANSIT);
      await checkoutDs.query(
        `UPDATE checkout.parcel SET elchi_shipment_id = 880145, tracking_url = 'https://elchi.uz/track/880145'
          WHERE sales_order_id = $1`,
        [orderId],
      );
      const answer = await status(link.slice(PAGE.length + 1));
      expect(answer.status).toBe(200);
      expect(answer.headers.get('cache-control')).toBe('private, no-store');
      expect(answer.body.data).toEqual({
        orderNumber: `L-${orderId}`,
        createdAt: expect.any(String),
        status: 'IN_TRANSIT',
        statusText: 'Yo‘lda',
        phoneMasked: '****4567',
        items: [
          {
            name: 'Simsiz quloqchin',
            quantity: 1,
            unitPrice: PAGE_PRICE,
            lineTotal: PAGE_PRICE,
          },
        ],
        itemsAmount: PAGE_PRICE,
        deliveryFee: DELIVERY,
        totalAmount: PAGE_PRICE + DELIVERY,
        parcels: [
          {
            trackingNumber: '880145',
            trackingUrl: 'https://elchi.uz/track/880145',
          },
        ],
      });
      const text = JSON.stringify(answer.body);
      for (const value of [
        ...Object.values(SECRET),
        PAGE_PRICE - SECRET.approvedPrice,
        'Aziza',
        'Turkiston',
        '1726266',
        '90123',
      ])
        expect(text).not.toContain(String(value));
    });

    it('TC1: begona, boshqa buyurtmaga ko‘chirilgan, buzilgan va yo‘q arizaning tokeni — bir xil 404', async () => {
      const mine = await addLead();
      const foreign = await addLead({ phoneE164: OTHER });
      await confirm(foreign);
      const token = tokenOf(mine.id);
      const signature = token.split('.')[1];
      const otherSecret = new ConfigService({
        ORDER_STATUS_SECRET: 'boshqa-kalit-0123456789-0123456789-ab',
      });
      const bodies = new Set<string>();
      for (const bad of [
        `${foreign.id}.${signature}`,
        orderStatusToken(otherSecret, foreign.id)!,
        `${token}x`,
        token.slice(0, -1),
        foreign.id,
        'abc',
        tokenOf('999999'),
      ]) {
        const answer = await status(bad);
        expect([bad, answer.status]).toEqual([bad, 404]);
        bodies.add(
          JSON.stringify({
            ...answer.body,
            path: undefined,
            timestamp: undefined,
          }),
        );
      }
      expect(bodies.size).toBe(1);
      // o‘ziniki ochiladi va begona buyurtma ma’lumoti unda yo‘q
      const own = await status(token);
      expect(own.status).toBe(200);
      expect(own.body.data.orderNumber).toBeNull();
    });

    it('kalit sozlanmagan — hamma token 404 (shikoyat formasi ishlayveradi)', async () => {
      const lead = await addLead();
      const token = tokenOf(lead.id);
      const secret = settings.ORDER_STATUS_SECRET;
      const get = jest
        .spyOn(config, 'get')
        .mockImplementation((key: string) =>
          key === 'ORDER_STATUS_SECRET' ? undefined : settings[key],
        );
      try {
        expect((await status(token)).status).toBe(404);
        expect((await complain({ text: TEXT, phone: PHONE })).status).toBe(201);
      } finally {
        get.mockRestore();
      }
      expect(config.get('ORDER_STATUS_SECRET')).toBe(secret);
    });

    it('buyurtma hali yaratilmagan lid: «qabul qilindi», raqam, yetkazish va trek yo‘q', async () => {
      const lead = await addLead();
      const { status: code, body } = await status(tokenOf(lead.id));
      expect(code).toBe(200);
      expect(body.data).toMatchObject({
        orderNumber: null,
        status: 'PENDING',
        statusText: 'Qabul qilindi, tasdiqlanmoqda',
        items: [{ name: 'Simsiz quloqchin', quantity: 1 }],
        itemsAmount: PAGE_PRICE,
        deliveryFee: null,
        totalAmount: null,
        parcels: [],
      });
    });

    it('bekor qilingan, qaytarilgan va pul holatlari — mijoz tilida', async () => {
      const lead = await addLead();
      const orderId = await confirm(lead);
      for (const [internal, shown, label] of [
        [LeadOrderStatus.CANCELLED, 'CANCELLED', 'Bekor qilindi'],
        [LeadOrderStatus.REFUSED, 'RETURNED', 'Qaytarildi'],
        [LeadOrderStatus.RETURNED_GRADED, 'RETURNED', 'Qaytarildi'],
        [
          LeadOrderStatus.RETURN_REQUESTED,
          'RETURN_REQUESTED',
          'Qaytarish so‘rovi ko‘rilmoqda',
        ],
        [LeadOrderStatus.SETTLED, 'DELIVERED', 'Yetkazildi'],
      ] as const) {
        await setOrder(orderId, internal);
        const { body } = await status(tokenOf(lead.id));
        expect(body.data).toMatchObject({ status: shown, statusText: label });
        expect(JSON.stringify(body)).not.toMatch(/SETTLED|GRADED|REFUSED/);
      }
    });

    it('BE-95: bo‘lingan buyurtma — tovar bitta qator, ikki posilka treki', async () => {
      process.env[ORDER_SPLIT_WEIGHT_ENV] = '20000';
      const lead = await addLead({ quantity: 5 });
      const orderId = await confirm(lead);
      await checkoutDs.query(
        `UPDATE checkout.parcel SET elchi_shipment_id = 700 + parcel_seq WHERE sales_order_id = $1`,
        [orderId],
      );
      const { body } = await status(tokenOf(lead.id));
      expect(body.data.items).toEqual([
        expect.objectContaining({ quantity: 5 }),
      ]);
      expect(body.data.parcels).toEqual([
        { trackingNumber: '701', trackingUrl: null },
        { trackingNumber: '702', trackingUrl: null },
      ]);
    });

    it('muddati o‘tgan havola, o‘chirilgan, yaroqsiz, niqoblangan va dublikat ariza — 404 (asosiysiga o‘tilmaydi)', async () => {
      const root = await addLead();
      const hidden = [
        await addLead({ isDeleted: true }),
        await addLead({ status: LeadStatus.INVALID }),
        await addLead({ status: LeadStatus.MERGED, mergedIntoId: root.id }),
      ];
      const old = await addLead();
      await leadDs.query(
        `UPDATE lead.lead SET created_at = now() - make_interval(days => $2) WHERE id = $1`,
        [old.id, ORDER_STATUS_LINK_DAYS],
      );
      const masked = await addLead();
      await leadDs.query(
        `UPDATE lead.lead SET pii_masked_at = now(), name = '***', address_line = NULL, phone_e164 = '*x8Kd_a91Lqz4567'
          WHERE id = $1`,
        [masked.id],
      );
      for (const lead of [...hidden, old, masked]) {
        expect((await status(tokenOf(lead.id))).status).toBe(404);
        expect(
          (await complain({ text: TEXT, orderToken: tokenOf(lead.id) })).status,
        ).toBe(404);
      }
      expect(await adminList()).toEqual([]);
    });
  });

  describe('SF-19: saytdan shikoyat', () => {
    it('TC3: havola tokeni bilan → admin ro‘yxatida, buyurtma va sotuvchiga bog‘langan, raqam niqoblangan', async () => {
      const lead = await addLead();
      const orderId = await confirm(lead);
      const sent = await complain({ text: TEXT, orderToken: tokenOf(lead.id) });
      expect(sent.status).toBe(201);
      expect(sent.body.data).toEqual({ accepted: true });
      const items = await adminList('?status=NEW');
      expect(items).toEqual([
        expect.objectContaining({
          source: 'SITE_FORM',
          status: 'NEW',
          text: TEXT,
          leadId: lead.id,
          orderId,
          affiliateId: SECRET.affiliateId,
          productId: '501',
          verified: true,
          claimedOrderNumber: null,
          customerName: 'Aziza',
          customerPhone: '****4567',
          createdBy: null,
          createdByName: null,
        }),
      ]);
      expect(JSON.stringify(items)).not.toContain(PHONE);
    });

    it('TC3: limitdan oshganda 429 (bitta IP), boshqa IP va holat sahifasi ishlayveradi', async () => {
      const from = '203.0.113.9';
      for (let i = 0; i < SITE_COMPLAINT_LIMIT.limit; i++)
        expect(
          (await complain({ text: `${TEXT} ${i}`, phone: PHONE }, from)).status,
        ).toBe(201);
      const over = await complain({ text: TEXT, phone: PHONE }, from);
      expect(over.status).toBe(429);
      expect(over.body.errorCode).toBe('RATE_LIMITED');
      const retryAfter = Number(over.headers.get('retry-after'));
      expect(retryAfter).toBeGreaterThan(500);
      expect(retryAfter).toBeLessThanOrEqual(600);
      expect(await adminList()).toHaveLength(SITE_COMPLAINT_LIMIT.limit);
      expect((await complain({ text: TEXT, phone: PHONE })).status).toBe(201);
      // IPv6: bitta /64 ichida manzilni almashtirish limitni chetlab o‘tmaydi
      const codes: number[] = [];
      for (let i = 1; i <= SITE_COMPLAINT_LIMIT.limit + 1; i++)
        codes.push(
          (
            await complain(
              { text: `${TEXT} v6 ${i}`, phone: PHONE },
              `2001:db8:ffff:1::${i}`,
            )
          ).status,
        );
      expect(codes).toEqual([201, 201, 201, 201, 201, 429]);
      const lead = await addLead();
      expect(
        (
          await call('GET', `/storefront/order-status/${tokenOf(lead.id)}`, {
            ip: from,
          })
        ).status,
      ).toBe(200);
    });

    it('sotuvchisiz buyurtma (asosiy sayt) ham qabul qilinadi; izoh bilan yopiladi, sotuvchi choralari — 400', async () => {
      const lead = await addLead({
        source: LeadSource.SITE,
        affiliateId: null,
      });
      expect(
        (await complain({ text: TEXT, orderToken: tokenOf(lead.id) })).status,
      ).toBe(201);
      const [complaint] = await adminList();
      expect(complaint).toMatchObject({
        leadId: lead.id,
        affiliateId: null,
        affiliateName: null,
        stream: null,
      });
      const close = (measures: ComplaintMeasure[]) =>
        call('POST', `/admin/complaints/${complaint.id}/close`, {
          staff: true,
          body: { comment: 'Mijozga javob berildi', measures },
        });
      for (const measure of Object.values(ComplaintMeasure))
        expect(await close([measure])).toMatchObject({
          status: 400,
          body: { errorCode: 'COMPLAINT_MEASURE_NOT_APPLICABLE' },
        });
      expect(await close([])).toMatchObject({
        status: 200,
        body: { data: { status: 'CLOSED', fraudIncidentId: null } },
      });
    });

    it('tokensiz: raqam va buyurtma mavjudligi javobdan bilinmaydi; topilmagani lidsiz yoziladi', async () => {
      const lead = await addLead();
      const orderId = await confirm(lead);
      const answers = [
        await complain({
          text: TEXT,
          phone: PHONE,
          orderNumber: `l${orderId}`,
        }),
        await complain({ text: TEXT, phone: OTHER, name: 'Karim' }),
        await complain({ text: TEXT, phone: OTHER, orderNumber: 'L-999999' }),
        // bot: yashirin maydon — yozilmaydi, javob o‘sha
        await complain({ text: TEXT, phone: PHONE, website: 'http://x' }),
      ].map(({ status: code, body, headers }) => ({
        code,
        body,
        headers: [...headers]
          .filter(([name]) => name !== 'date')
          .map(([name, value]) => `${name}: ${value}`),
      }));
      for (const answer of answers) expect(answer).toEqual(answers[0]);
      expect(answers[0]).toMatchObject({
        code: 201,
        body: { data: { accepted: true } },
      });
      const items = await adminList();
      expect(items).toHaveLength(2); // uchinchisi — o‘sha raqamdan aynan shu matn, takror
      expect(items[0]).toMatchObject({
        leadId: null,
        orderId: null,
        affiliateId: null,
        productId: null,
        productName: null,
        verified: false,
        customerName: 'Karim',
        customerPhone: '****4321',
      });
      expect(items[1]).toMatchObject({
        leadId: lead.id,
        orderId,
        affiliateId: SECRET.affiliateId,
        verified: false,
        claimedOrderNumber: `L-${orderId}`,
        customerName: 'Aziza',
      });
    });

    it('tokensiz: bir nechta arizada raqamsiz taxmin qilinmaydi; begona raqamning buyurtmasi bog‘lanmaydi', async () => {
      const first = await addLead();
      const second = await addLead({ productId: '502', affiliateId: '42' });
      const foreign = await addLead({ phoneE164: OTHER, affiliateId: '43' });
      const foreignOrder = await confirm(foreign);
      const links = async (body: Record<string, unknown>) => {
        await complain({ text: `${TEXT} ${randomUUID()}`, ...body });
        const [item] = await adminList();
        return [item.leadId, item.claimedOrderNumber];
      };
      expect(await links({ phone: PHONE })).toEqual([null, null]);
      expect(
        await links({ phone: PHONE, orderNumber: `L-${foreignOrder}` }),
      ).toEqual([null, `L-${foreignOrder}`]);
      // yagona arizasi bor raqam, lekin yozilgan buyurtma boshqa — begona sotuvchiga bog‘lanmaydi
      expect(await links({ phone: OTHER, orderNumber: 'L-999999' })).toEqual([
        null,
        'L-999999',
      ]);
      // ariza raqami ham «L-…» ko‘rinishida beriladi
      expect(await links({ phone: PHONE, orderNumber: second.id })).toEqual([
        second.id,
        `L-${second.id}`,
      ]);
      expect(
        await links({ phone: PHONE, orderNumber: `L-${first.id}` }),
      ).toEqual([first.id, `L-${first.id}`]);
      expect(await adminList('?affiliateId=43')).toEqual([]);
      // yagona, lekin muddati o‘tgan ariza — raqam egasi almashgan bo‘lishi mumkin
      await leadDs.query(
        `UPDATE lead.lead SET created_at = now() - make_interval(days => $2) WHERE id = $1`,
        [foreign.id, ORDER_STATUS_LINK_DAYS],
      );
      expect(await links({ phone: OTHER })).toEqual([null, null]);
    });

    it('ikki marta bosish bitta qator beradi; boshqa matn — yangi qator', async () => {
      const lead = await addLead();
      const orderToken = tokenOf(lead.id);
      await Promise.all(
        Array.from({ length: 4 }, () => complain({ text: TEXT, orderToken })),
      );
      expect(await adminList()).toHaveLength(1);
      await complain({ text: `${TEXT}. Rangi ham boshqa`, orderToken });
      expect(await adminList()).toHaveLength(2);
    });

    it('admin filtri: `verified` — ochiq forma toshqini xodim va havola shikoyatlarini ko‘mib yubormaydi', async () => {
      const lead = await addLead();
      await complain({ text: 'havola', orderToken: tokenOf(lead.id) });
      const staff = await call('POST', '/admin/complaints', {
        staff: true,
        body: { leadId: lead.id, text: 'xodim' },
      });
      expect(staff.status).toBe(201);
      await complain({ text: 'tokensiz', phone: PHONE });
      const texts = async (query: string) =>
        (await adminList(query)).map((item) => item.text);
      expect(await texts('')).toHaveLength(3);
      expect(await texts('?verified=true')).toEqual(['xodim', 'havola']);
      expect(await texts('?verified=false')).toEqual(['tokensiz']);
      expect(
        (await call('GET', '/admin/complaints?verified=ha', { staff: true }))
          .status,
      ).toBe(400);
    });

    it('firibgarlik signali: bitta mijoz — bir marta, tokensizi umuman sanalmaydi; uch xil mijoz — signal', async () => {
      const stream = await leadDs.getRepository(Stream).save(
        leadDs.getRepository(Stream).create({
          code: 'k7Qm2x',
          affiliateId: SECRET.affiliateId,
          productId: '501',
          salePrice: String(PAGE_PRICE),
          status: AffiliateStreamStatus.ACTIVE,
        } as Partial<Stream>),
      );
      const leads: Lead[] = [];
      for (let i = 0; i < 3; i++)
        leads.push(
          await addLead({
            phoneE164: `+99890111220${i}`,
            streamId: stream.id,
          }),
        );
      const incidents = async () =>
        (
          (await leadDs.query(
            `SELECT evidence FROM lead.fraud_incident WHERE subject_key LIKE 'complaints:affiliate:%'`,
          )) as Array<{ evidence: { complaints: number } }>
        ).map((row) => row.evidence.complaints);
      for (let i = 0; i < 4; i++)
        await complain({
          text: `${TEXT} ${i}`,
          orderToken: tokenOf(leads[0].id),
        });
      for (const lead of leads)
        await complain({ text: TEXT, phone: lead.phoneE164 });
      // o‘sha mijozning boshqa ikki buyurtmasi ham yangi «ovoz» bermaydi
      for (const productId of ['502', '503']) {
        const more = await addLead({
          phoneE164: leads[0].phoneE164,
          productId,
          streamId: stream.id,
        });
        await complain({ text: TEXT, orderToken: tokenOf(more.id) });
      }
      expect(await adminList()).toHaveLength(9);
      expect(await incidents()).toEqual([]);
      for (const lead of leads.slice(1))
        await complain({ text: TEXT, orderToken: tokenOf(lead.id) });
      expect(await incidents()).toEqual([3]);
      expect((await adminList())[0].stream).toEqual({
        id: stream.id,
        code: 'k7Qm2x',
      });
    });

    it('maydonlar: matnsiz, raqamsiz yoki noto‘g‘ri raqam — 400 va hech narsa yozilmaydi', async () => {
      for (const body of [
        { phone: PHONE },
        { text: '   ', phone: PHONE },
        { text: 'x'.repeat(2_001), phone: PHONE },
        { text: TEXT },
        { text: TEXT, orderToken: '  ' },
        { text: TEXT, phone: '901234567' },
        { text: TEXT, phone: PHONE, orderNumber: 'bilmayman' },
        { text: TEXT, phone: PHONE, leadId: '1' },
        { text: `a\u0000b`, phone: PHONE },
      ])
        expect((await complain(body)).status).toBe(400);
      expect(await adminList()).toEqual([]);
    });

    it('captcha yoqilgan: tokensiz forma 428 / 400 / 201, provayder javob bermasa ham 201; havola bilan so‘ralmaydi', async () => {
      const lead = await addLead();
      captcha = {
        verify: jest.fn(async (token: string) =>
          token === 'soxta'
            ? CaptchaResult.INVALID
            : token === 'uzilgan'
              ? CaptchaResult.UNAVAILABLE
              : CaptchaResult.VALID,
        ),
      };
      const body = { text: TEXT, phone: PHONE };
      expect(await complain(body)).toMatchObject({
        status: 428,
        body: { errorCode: 'CAPTCHA_REQUIRED' },
      });
      expect(await complain({ ...body, captchaToken: 'soxta' })).toMatchObject({
        status: 400,
        body: { errorCode: 'CAPTCHA_INVALID' },
      });
      expect(await adminList()).toEqual([]);
      expect((await complain({ ...body, captchaToken: 'togri' })).status).toBe(
        201,
      );
      expect(
        (
          await complain({
            text: `${TEXT} 2`,
            phone: PHONE,
            captchaToken: 'uzilgan',
          })
        ).status,
      ).toBe(201);
      captcha.verify.mockClear();
      expect(
        (await complain({ text: TEXT, orderToken: tokenOf(lead.id) })).status,
      ).toBe(201);
      expect(captcha.verify).not.toHaveBeenCalled();
      expect(await adminList()).toHaveLength(3);
    });

    it('BE-127: tokensiz shikoyat begona lidni niqoblashdan bitta muddatdan ortiq ushlab turolmaydi; havola bilan kelgani — ushlaydi', async () => {
      const mask = new LeadPiiMaskService(
        leadDs,
        config,
        new PiiRetentionSettingService(leadDs),
        { send: () => of([]) } as never,
      );
      const held = (leadId: string) =>
        mask.heldLeads({
          leadIds: [leadId],
          cutoff: new Date(Date.now() - 90 * 86_400_000).toISOString(),
          now: new Date().toISOString(),
        });
      const lead = await addLead();
      const age = () =>
        leadDs.query(
          `UPDATE lead.complaint SET created_at = now() - interval '91 days'`,
        );
      await complain({ text: TEXT, phone: PHONE });
      expect(await held(lead.id)).toEqual([lead.id]);
      await age();
      expect(await held(lead.id)).toEqual([]);
      await complain({ text: TEXT, orderToken: tokenOf(lead.id) });
      await age();
      expect(await held(lead.id)).toEqual([lead.id]);
    });

    it('BE-127: lidsiz shikoyatdagi ism va raqam muddat o‘tgach niqoblanadi (qaralmagani ham), yangisi tegilmaydi', async () => {
      const open = 'Hali yangi';
      const ignored = 'Qaralmagan';
      await complain({
        text: `${TEXT}, tel ${OTHER}`,
        phone: OTHER,
        name: 'Karim',
      });
      await complain({ text: open, phone: OTHER, name: 'Karim' });
      await complain({ text: ignored, phone: OTHER });
      await leadDs.query(
        `UPDATE lead.complaint SET status = 'CLOSED', closed_by = 7, close_comment = 'Hal bo‘ldi',
                closed_at = now() - interval '200 days' WHERE text NOT IN ($1, $2)`,
        [open, ignored],
      );
      await leadDs.query(
        `UPDATE lead.complaint SET created_at = now() - interval '200 days' WHERE text = $1`,
        [ignored],
      );
      const retention = new PiiRetentionSettingService(leadDs);
      await retention.set({
        enabled: true,
        leadRetentionDays: 90,
        orderRetentionDays: 90,
        comment: 'BE-137 test',
        actorId: '1',
      });
      await new LeadPiiMaskService(leadDs, config, retention, {
        send: () => of([]),
      } as never).runDaily();
      const rows = await leadDs.query(
        `SELECT contact_name AS name, contact_phone AS phone, text FROM lead.complaint ORDER BY id`,
      );
      expect(rows).toEqual([
        { name: '***', phone: '****4321', text: `${TEXT}, tel ***` },
        { name: 'Karim', phone: OTHER, text: open },
        { name: null, phone: '****4321', text: ignored },
      ]);
      for (const item of await adminList())
        expect(item.customerPhone).toBe('****4321');
    });

    it('baza: xodim yozgan shikoyatda lid va sotuvchi avvalgidek majburiy; formadan kelgani bor bo‘lsa migratsiya qaytmaydi', async () => {
      const insert = (columns: string, values: string) =>
        leadDs.query(
          `INSERT INTO lead.complaint (source, text, ${columns}) VALUES ('SITE_FORM', 'x', ${values})`,
        );
      await expect(
        insert('created_by, contact_phone, verified', `7, '${PHONE}', false`),
      ).rejects.toThrow(/chk_lead_complaint_author/);
      await expect(insert('created_by', '7')).rejects.toThrow(
        /chk_lead_complaint/,
      );
      await expect(insert('verified', 'false')).rejects.toThrow(
        /chk_lead_complaint_lead/,
      );
      await complain({ text: TEXT, phone: PHONE });
      const migration = new Be137SiteComplaint1800000137000();
      const runner = leadDs.createQueryRunner();
      try {
        await expect(migration.down(runner)).rejects.toThrow(
          /migratsiya qaytarilmaydi/,
        );
        await runner.query('TRUNCATE lead.complaint');
        await migration.down(runner);
        await migration.up(runner);
      } finally {
        await runner.release();
      }
    });
  });
});
