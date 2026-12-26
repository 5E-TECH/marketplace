import {
  HttpException,
  INestApplication,
  RequestMethod,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PATTERN_METADATA } from '@nestjs/microservices/constants';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { defer, from, lastValueFrom, Observable, of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AllExceptionsFilter,
  CatalogOfferSnapshot,
  CatalogOrderSnapshot,
  CheckoutDeliveryDestination,
  CustomerOrderDto,
  isPiiPhoneToken,
  JwtAuthGuard,
  LEAD_EVENTS,
  LeadConfirmedEvent,
  LeadRejectReason,
  LeadSource,
  LeadStatus,
  OutboxEvent,
  OutboxService,
  RmqClient,
  Role,
  RpcHttpExceptionFilter,
  signCustomerToken,
  SiteConfirmMode,
  SiteConfirmSmsEvent,
  TransformInterceptor,
} from '@app/common';
import { CustomerAuthController as GatewayAuth } from '../apps/api-gateway/src/customer/customer-auth.controller';
import { CustomerOrdersController as GatewayOrders } from '../apps/api-gateway/src/customer/customer-orders.controller';
import { CustomerOrdersController } from '../apps/checkout-service/src/customer-orders.controller';
import { CustomerOrdersService } from '../apps/checkout-service/src/customer-orders.service';
import { CHECKOUT_DB } from '../apps/checkout-service/src/database';
import { LeadOrderStatusService } from '../apps/checkout-service/src/lead-order-status.service';
import { LeadOrderService } from '../apps/checkout-service/src/lead-order.service';
import { OrderPiiMaskController } from '../apps/checkout-service/src/pii/order-pii-mask.controller';
import { OrderPiiMaskService } from '../apps/checkout-service/src/pii/order-pii-mask.service';
import { ORDER_SPLIT_WEIGHT_ENV } from '../apps/checkout-service/src/parcel-split';
import { OtpGuardService } from '../apps/identity-service/src/affiliate-auth/otp-guard.service';
import { CustomerAuthController } from '../apps/identity-service/src/customer-auth/customer-auth.controller';
import { CustomerAuthService } from '../apps/identity-service/src/customer-auth/customer-auth.service';
import { IDENTITY_DB } from '../apps/identity-service/src/database';
import { CatalogOfferClient } from '../apps/lead-service/src/catalog-offer.client';
import { CustomerOrderController } from '../apps/lead-service/src/customer-order.controller';
import { CustomerOrderService } from '../apps/lead-service/src/customer-order.service';
import { LEAD_DB } from '../apps/lead-service/src/database';
import { Lead, LeadItem, Stream } from '../apps/lead-service/src/entities';
import { LeadAddressService } from '../apps/lead-service/src/lead-address.service';
import { LeadIntakeService } from '../apps/lead-service/src/lead-intake.service';
import { LeadPiiMaskService } from '../apps/lead-service/src/pii/lead-pii-mask.service';
import { PiiRetentionController } from '../apps/lead-service/src/pii/pii-retention.controller';
import { PiiRetentionSettingService } from '../apps/lead-service/src/pii/pii-retention-setting.service';
import { SiteOrderService } from '../apps/lead-service/src/site-order.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** Sxema qulflari — har servis integratsion testlari bilan bir xil; o‘sish tartibida olinadi. */
const SCHEMAS = [
  ['lead', 2_304_002],
  ['identity', 2_304_003],
  ['checkout', 2_304_006],
] as const;

const JWT_SECRET = 'be107-test-secret-16';
const PHONE = '+998901234567';
const OTHER = '+998907654321';
/** Javobda bo‘lmasligi kerak bo‘lgan qiymatlar (TC4) — hammasi noyob sonlar. */
const SECRET = {
  affiliateId: '770077',
  streamId: '660066',
  wholesalerId: '550055',
  basePrice: 140_111,
  affiliateFee: 65_222,
  callCenterFee: 10_333,
  hiddenDelivery: 11_444,
  platformService: 23_890,
  elchiTariff: 41_555,
  approvedPrice: 251_000,
};
/** Sotuvchi ustamasi bilan sahifa narxi — mijoz to‘laydigan narx. */
const PAGE_PRICE = 276_000;
const DELIVERY = 30_000;

type Rpc = {
  send: (pattern: { cmd: string }, data: unknown) => Observable<unknown>;
};

/** Haqiqiy `@MessagePattern` handlerlariga yo‘naltirish; xato va javob RMQ dagidek JSON orqali o‘tadi. */
function router(...controllers: object[]): Rpc {
  const filter = new RpcHttpExceptionFilter();
  const handlers = new Map<string, (data: unknown) => unknown>();
  for (const controller of controllers) {
    const proto = Object.getPrototypeOf(controller) as Record<
      string,
      (data: unknown) => unknown
    >;
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor') continue;
      const patterns = Reflect.getMetadata(PATTERN_METADATA, proto[name]) as
        Array<{ cmd?: string }> | undefined;
      for (const { cmd } of patterns ?? [])
        if (cmd)
          handlers.set(cmd, (data) => proto[name].call(controller, data));
    }
  }
  const json = (value: unknown) =>
    value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  return {
    send: (pattern, data) =>
      defer(() =>
        from(
          (async () => {
            const handler = handlers.get(pattern.cmd);
            if (!handler) throw new Error(`kutilmagan so‘rov: ${pattern.cmd}`);
            try {
              return json(await handler(json(data)));
            } catch (error) {
              if (!(error instanceof HttpException)) throw error;
              return lastValueFrom(filter.catch(error, {} as never));
            }
          })(),
        ),
      ),
  };
}

/**
 * BE-107 (SAYT-3): gateway HTTP (guard, validatsiya, xato filtri) → identity, lead va checkout haqiqiy PostgreSQL da.
 * Katalog, ombor va geo — namuna; RMQ o‘rniga handlerlarga to‘g‘ridan-to‘g‘ri yo‘naltirish.
 */
describeWithPostgres('BE-107 mijoz kabineti (PostgreSQL)', () => {
  let lock: Client | undefined;
  let app: INestApplication;
  let base: string;
  let identityDs: DataSource;
  let leadDs: DataSource;
  let checkoutDs: DataSource;
  let siteOrders: SiteOrderService;
  let orders: LeadOrderService;
  const jwt = new JwtService({ secret: JWT_SECRET });
  const sent: Array<{ phone: string; code: string; purpose: string }> = [];
  let onSite: Set<string>;
  let catalogDown: boolean;
  let geoError: string | null;
  let previousSplit: string | undefined;

  const names: Record<string, string> = {
    '501': 'Simsiz quloqchin',
    '502': 'Termos 1 l',
  };
  const offer = (productId: string) =>
    ({
      productId,
      name: names[productId],
      cpaAvailable: true,
      withdrawn: !onSite.has(productId),
      approvedPrice: SECRET.approvedPrice,
      affiliateFee: SECRET.affiliateFee,
    }) as CatalogOfferSnapshot;
  const snapshot = (productId: string): CatalogOrderSnapshot => ({
    productId,
    productName: names[productId],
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

  const call = async (
    method: 'GET' | 'POST',
    path: string,
    options: { token?: string; body?: unknown } = {},
  ) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });

    const body = (await response.json()) as any;
    return { status: response.status, body, headers: response.headers };
  };
  const lastCode = (phone: string) =>
    [...sent].reverse().find((sms) => sms.phone === phone)!.code;
  const wrongCode = (phone: string) =>
    lastCode(phone) === '111111' ? '222222' : '111111';
  const sendCode = (phone: string) =>
    call('POST', '/customer/auth/otp', { body: { phone } });
  const verify = (phone: string, code: string) =>
    call('POST', '/customer/auth/verify', { body: { phone, code } });
  const login = async (phone: string): Promise<string> => {
    expect((await sendCode(phone)).status).toBe(200);
    const { status, body } = await verify(phone, lastCode(phone));
    expect(status).toBe(200);
    return body.data.accessToken;
  };
  /** Kod so‘ralgan vaqtni orqaga suradi — raqam bo‘yicha SMS oralig‘i testni kutdirmasin. */
  const age = (phone: string, seconds: number) =>
    identityDs.query(
      `UPDATE identity.verification_code SET created_at = created_at - make_interval(secs => $2) WHERE phone = $1`,
      [phone, seconds],
    );

  const landingLead = (extra: Partial<Lead> = {}) =>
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
  const siteLead = (
    phone: string,
    lines = [{ productId: '502', quantity: 2 }],
  ) =>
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
      },
      lines,
      ip: null,
      userAgent: null,
    });
  /** `lead.confirmed` → haqiqiy checkout buyurtmasi (narx nusxasi bilan). */
  const confirm = async (lead: Lead) => {
    const event: LeadConfirmedEvent = {
      eventId: randomUUID(),
      leadId: lead.id,
      source: lead.source,
      streamId: lead.source === LeadSource.SITE ? null : SECRET.streamId,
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
    const open = (config: {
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
    [identityDs, leadDs, checkoutDs] = await Promise.all([
      open(IDENTITY_DB),
      open(LEAD_DB),
      open(CHECKOUT_DB),
    ]);

    const config = new ConfigService({
      JWT_SECRET,
      LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,95,97,98,99',
      SITE_ORDER_CONFIRM_URL: 'https://elchimarket.uz/buyurtma/tasdiq',
    });
    const identity = router(
      new CustomerAuthController(
        new CustomerAuthService(
          new OtpGuardService(config),
          jwt,
          config,
          identityDs,
          {
            emit: (_: string, data: (typeof sent)[number]) => {
              sent.push(data);
              return of(undefined);
            },
          } as never,
        ),
      ),
    );

    const catalog = new CatalogOfferClient({
      send: (pattern: { cmd: string }, data: { productIds?: string[] }) => {
        if (catalogDown) return throwError(() => new Error('katalog yo‘q'));
        return of(
          pattern.cmd === 'catalog.order.snapshot-many'
            ? { items: [], delivery: snapshot('501').delivery }
            : (data.productIds ?? []).map(offer),
        );
      },
    } as never);
    const address = new LeadAddressService(leadDs, {
      send: () =>
        of(
          geoError
            ? { ok: false, error: geoError }
            : {
                ok: true,
                regionSoato: '1726',
                districtSoato: '1726266',
                districtName: 'Yunusobod tumani',
              },
        ),
    } as never);
    siteOrders = new SiteOrderService(
      leadDs,
      catalog,
      address,
      new LeadIntakeService(
        leadDs,
        leadDs.getRepository(Stream),
        catalog,
        address,
        config,
      ),
      config,
    );
    const lead = router(
      new CustomerOrderController(
        new CustomerOrderService(leadDs, catalog, siteOrders),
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
    const checkout = router(
      new CustomerOrdersController(new CustomerOrdersService(checkoutDs)),
    );

    const module = await Test.createTestingModule({
      controllers: [GatewayAuth, GatewayOrders],
      providers: [
        { provide: RmqClient.IDENTITY, useValue: identity },
        { provide: RmqClient.LEAD, useValue: lead },
        { provide: RmqClient.CHECKOUT, useValue: checkout },
        { provide: JwtService, useValue: jwt },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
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
    for (const ds of [checkoutDs, leadDs, identityDs])
      if (ds?.isInitialized) {
        await ds.query(
          `DROP SCHEMA IF EXISTS ${(ds.options as { schema: string }).schema} CASCADE`,
        );
        await ds.destroy();
      }
    await lock?.end();
  });

  beforeEach(async () => {
    onSite = new Set(['501', '502']);
    catalogDown = false;
    geoError = null;
    delete process.env[ORDER_SPLIT_WEIGHT_ENV];
    sent.length = 0;
    await identityDs.query(
      'TRUNCATE identity.verification_code, identity.otp_state, identity.outbox_event',
    );
    await leadDs.query(
      'TRUNCATE lead.lead_item, lead.lead_history, lead.outbox_event, lead.lead, lead.pii_retention_setting RESTART IDENTITY CASCADE',
    );
    await checkoutDs.query(
      'TRUNCATE checkout.sales_order, checkout.lead_order_request, checkout.outbox_event CASCADE',
    );
  });

  describe('kirish (SOT-1 qoidalari)', () => {
    it('TC1: to‘g‘ri kod → kirdi, shu telefonning 2 buyurtmasi (sotuvchi sahifasi va sayt); boshqa telefonniki yo‘q', async () => {
      const landing = await landingLead();
      const orderId = await confirm(landing);
      await checkoutDs.query(
        `UPDATE checkout.sales_order SET status = 'IN_TRANSIT' WHERE id = $1`,
        [orderId],
      );
      await checkoutDs.query(
        `UPDATE checkout.parcel SET elchi_shipment_id = 880145, tracking_url = 'https://elchi.uz/track/880145'
          WHERE sales_order_id = $1`,
        [orderId],
      );
      const site = await siteLead(PHONE);
      await siteLead(OTHER);

      const token = await login(PHONE);
      const { status, body, headers } = await call('GET', '/customer/orders', {
        token,
      });
      expect(status).toBe(200);
      expect(headers.get('cache-control')).toBe('private, no-store');
      expect(body.data).toMatchObject({
        total: 2,
        page: 1,
        limit: 20,
        totalPages: 1,
      });
      expect(body.data.items).toEqual([
        {
          id: site.leadId,
          orderNumber: null,
          createdAt: expect.any(String),
          status: 'PENDING',
          items: [
            {
              productId: '502',
              name: 'Termos 1 l',
              quantity: 2,
              unitPrice: 251_000,
              lineTotal: 502_000,
            },
          ],
          itemsAmount: 502_000,
          deliveryFee: null,
          totalAmount: null,
          parcels: [],
        },
        {
          id: landing.id,
          orderNumber: `L-${orderId}`,
          createdAt: expect.any(String),
          status: 'IN_TRANSIT',
          items: [
            {
              productId: '501',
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
        },
      ]);
      // mijoz identity foydalanuvchisi emas (T01:140): hech kim yaratilmadi
      await expect(
        identityDs.query('SELECT count(*)::int AS n FROM identity.users'),
      ).resolves.toEqual([{ n: 0 }]);
    });

    it('TC3: 3 xato → 423 va 15 daqiqa blok: to‘g‘ri kod ham, yangi kod ham o‘tmaydi; blok tugagach kiradi', async () => {
      await sendCode(PHONE);
      const good = lastCode(PHONE);
      const bad = wrongCode(PHONE);
      await expect(verify(PHONE, bad)).resolves.toMatchObject({
        status: 400,
        body: { errorCode: 'OTP_INVALID', attemptsLeft: 2 },
      });
      await expect(verify(PHONE, bad)).resolves.toMatchObject({
        status: 400,
        body: { attemptsLeft: 1 },
      });
      await expect(verify(PHONE, bad)).resolves.toMatchObject({
        status: 423,
        body: { errorCode: 'OTP_BLOCKED', retryAfterSeconds: 900 },
      });
      const blocked = await verify(PHONE, good);
      expect(blocked).toMatchObject({
        status: 423,
        body: { errorCode: 'OTP_BLOCKED' },
      });
      expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(890);
      await age(PHONE, 60);
      expect((await sendCode(PHONE)).status).toBe(423);
      expect(sent).toHaveLength(1);

      await identityDs.query(
        `UPDATE identity.otp_state SET blocked_until = now() - interval '1 second' WHERE phone = $1`,
        [PHONE],
      );
      // blokdan keyin eski kod bekor — yangisi kerak
      expect((await verify(PHONE, good)).status).toBe(410);
      await login(PHONE);
    });

    it('xato hisobi yangi kod bilan nolga tushmaydi (2 xato + yangi kod + 1 xato → blok)', async () => {
      await sendCode(PHONE);
      await verify(PHONE, wrongCode(PHONE));
      await verify(PHONE, wrongCode(PHONE));
      await age(PHONE, 60);
      await sendCode(PHONE);
      expect((await verify(PHONE, wrongCode(PHONE))).status).toBe(423);
    });

    it('parallel taxmin: 10 ta bir vaqtdagi xato kod ham 3 tadan ko‘p urinish bermaydi', async () => {
      await sendCode(PHONE);
      const bad = wrongCode(PHONE);
      const statuses = (
        await Promise.all(Array.from({ length: 10 }, () => verify(PHONE, bad)))
      ).map((result) => result.status);
      expect(statuses.filter((status) => status === 400)).toHaveLength(2);
      expect(statuses.filter((status) => status === 423)).toHaveLength(8);
    });

    it('5 daqiqa o‘tgan kod → 410; ishlatilgan kod ikkinchi marta → 410', async () => {
      await sendCode(PHONE);
      const [{ ttl }] = (await identityDs.query(
        `SELECT EXTRACT(EPOCH FROM expires_at - created_at)::int AS ttl FROM identity.verification_code WHERE phone = $1`,
        [PHONE],
      )) as Array<{ ttl: number }>;
      expect(ttl).toBe(300);
      await identityDs.query(
        `UPDATE identity.verification_code SET expires_at = now() WHERE phone = $1`,
        [PHONE],
      );
      expect((await verify(PHONE, lastCode(PHONE))).status).toBe(410);
      await age(PHONE, 60);
      await login(PHONE);
      expect((await verify(PHONE, lastCode(PHONE))).status).toBe(410);
    });

    it('raqam bo‘yicha SMS chegarasi: daqiqasiga 1 ta, sutkasiga 10 ta — 429 va qolgan vaqt; avvalgi kod ishlayveradi', async () => {
      await sendCode(PHONE);
      const soon = await sendCode(PHONE);
      expect(soon).toMatchObject({
        status: 429,
        body: { errorCode: 'RATE_LIMITED' },
      });
      expect(soon.body.retryAfterSeconds).toBeGreaterThan(50);
      expect(soon.body.retryAfterSeconds).toBeLessThanOrEqual(60);
      expect(sent).toHaveLength(1);
      expect((await verify(PHONE, lastCode(PHONE))).status).toBe(200);
      for (let i = 1; i < 10; i++) {
        await age(PHONE, 61);
        expect((await sendCode(PHONE)).status).toBe(200);
      }
      await age(PHONE, 61);
      const daily = await sendCode(PHONE);
      expect(daily.status).toBe(429);
      expect(daily.body.retryAfterSeconds).toBeGreaterThan(80_000);
      expect(sent).toHaveLength(10);
      // boshqa raqamga ta’sir qilmaydi
      expect((await sendCode(OTHER)).status).toBe(200);
    });

    it('parallel so‘rovlar ham bitta raqamga bitta SMS beradi', async () => {
      const statuses = (
        await Promise.all(Array.from({ length: 5 }, () => sendCode(PHONE)))
      ).map((result) => result.status);
      expect(statuses.sort()).toEqual([200, 429, 429, 429, 429]);
      expect(sent).toHaveLength(1);
    });

    it('enumeratsiya yo‘q: buyurtmasi bor va yo‘q raqam kod so‘rash, xato va to‘g‘ri kodda bir xil javob oladi', async () => {
      await landingLead();
      const answers: unknown[] = [];
      for (const phone of [PHONE, OTHER]) {
        const otp = await sendCode(phone);
        const bad = await verify(phone, wrongCode(phone));
        const good = await verify(phone, lastCode(phone));
        // token o‘zi har safar boshqa — qolgan hamma maydon va sarlavha bir xil bo‘lishi kerak
        const strip = ({ status, body, headers }: typeof otp) => ({
          status,
          body: JSON.stringify(body).replace(/ey[\w-]+\.[\w.-]+/, 'TOKEN'),
          headers: [...headers]
            .map(([name, value]) =>
              ['date', 'etag'].includes(name) ? name : `${name}: ${value}`,
            )
            .sort(),
        });
        answers.push([strip(otp), strip(bad), strip(good)]);
      }
      expect(sent.map((sms) => sms.phone)).toEqual([PHONE, OTHER]);
      expect(answers[0]).toEqual(answers[1]);
    });

    it('mijoz kodi sotuvchi kirishi kodi emas: maqsadi alohida; noto‘g‘ri raqam yoki kod shakli → 400', async () => {
      await sendCode(PHONE);
      expect(sent[0]).toMatchObject({
        phone: PHONE,
        purpose: 'CUSTOMER_LOGIN',
      });
      await expect(
        identityDs.query(
          'SELECT DISTINCT purpose FROM identity.verification_code',
        ),
      ).resolves.toEqual([{ purpose: 'CUSTOMER_LOGIN' }]);
      for (const phone of ['901234567', '*x8Kd_a91Lqz4567', '+998001234567'])
        expect((await sendCode(phone)).status).toBe(400);
      expect((await verify(PHONE, '12345')).status).toBe(400);
      expect(
        (
          await call('POST', '/customer/auth/otp', {
            body: { phone: PHONE, purpose: 'LOGIN' },
          })
        ).status,
      ).toBe(400);
    });
  });

  describe('sessiya', () => {
    it('tokensiz, buzilgan, muddati o‘tgan yoki boshqa rol tokeni → 401', async () => {
      const { id } = await landingLead();
      const customer = await login(PHONE);
      const staff = jwt.sign({ sub: '1', role: Role.SUPERADMIN });
      const secret = `${JWT_SECRET}:customer-cabinet`;
      const forged = [
        undefined,
        `${customer}x`,
        staff,
        // xodim kaliti bilan imzolangan, lekin mijoz shaklidagi token
        jwt.sign({ sub: PHONE }, { audience: 'customer-cabinet' }),
        // auditoriyasiz, muddati o‘tgan va telefonsiz
        jwt.sign({ sub: PHONE }, { secret, expiresIn: '1h' }),
        jwt.sign(
          { sub: PHONE },
          { secret, audience: 'customer-cabinet', expiresIn: -1 },
        ),
        jwt.sign(
          { sub: '1' },
          { secret, audience: 'customer-cabinet', expiresIn: '1h' },
        ),
      ];
      for (const token of forged) {
        expect((await call('GET', '/customer/orders', { token })).status).toBe(
          401,
        );
        expect(
          (await call('GET', `/customer/orders/${id}`, { token })).status,
        ).toBe(401);
        expect(
          (
            await call('POST', `/customer/orders/${id}/repeat`, {
              token,
              body: {},
            })
          ).status,
        ).toBe(401);
      }
      const { exp, iat } = jwt.decode<{ exp: number; iat: number }>(customer);
      expect(exp - iat).toBe(3_600);
    });

    it('mijoz tokeni platforma guardidan o‘tmaydi (xodim va sotuvchi yo‘llari — 401)', async () => {
      const token = await login(PHONE);
      const guard = new JwtAuthGuard(jwt, new Reflector());
      const context = {
        getHandler: () => () => undefined,
        getClass: () => class {},
        switchToHttp: () => ({
          getRequest: () => ({
            method: RequestMethod[RequestMethod.GET],
            headers: { authorization: `Bearer ${token}` },
          }),
        }),
      };
      expect(() => guard.canActivate(context as never)).toThrow(
        'Token yaroqsiz yoki muddati tugagan',
      );
    });

    it('eski token bilan ham kirish ochiq (kod so‘rash va tekshirish 401 bermaydi)', async () => {
      const { status } = await call('POST', '/customer/auth/otp', {
        token: 'eskirgan.token.x',
        body: { phone: PHONE },
      });
      expect(status).toBe(200);
    });
  });

  describe('buyurtmalar', () => {
    it('TC2: boshqa telefon buyurtmasi ID si → 404, yo‘q ID bilan bir xil javob; qayta buyurtma ham 404', async () => {
      const foreign = await landingLead({ phoneE164: OTHER });
      await confirm(foreign);
      const token = await login(PHONE);
      const answer = await call('GET', `/customer/orders/${foreign.id}`, {
        token,
      });
      const missing = await call('GET', '/customer/orders/999999', { token });
      expect(answer.status).toBe(404);
      expect(answer.body).toEqual(missing.body);
      expect(
        (
          await call('POST', `/customer/orders/${foreign.id}/repeat`, {
            token,
            body: { confirmMode: 'CALL', consentVersion: '1.0' },
          })
        ).status,
      ).toBe(404);
      await expect(leadDs.getRepository(Lead).count()).resolves.toBe(1);
      expect(
        (await call('GET', '/customer/orders', { token })).body.data,
      ).toMatchObject({ items: [], total: 0, totalPages: 0 });
      expect(
        (await call('GET', '/customer/orders/abc', { token })).status,
      ).toBe(400);
    });

    it('checkout ham telefonni tekshiradi: begona ariza ID si bilan buyurtma qaytmaydi', async () => {
      const foreign = await landingLead({ phoneE164: OTHER });
      await confirm(foreign);
      const service = new CustomerOrdersService(checkoutDs);
      const leadIds = [foreign.id];
      await expect(service.byLeads({ phone: PHONE, leadIds })).resolves.toEqual(
        [],
      );
      await expect(
        service.byLeads({ phone: OTHER, leadIds }),
      ).resolves.toHaveLength(1);
      await expect(
        service.byLeads({ phone: undefined as never, leadIds }),
      ).resolves.toEqual([]);
    });

    it('TC4: javobda sotuvchi, optovik, bazaviy va tasdiqlangan narx, haq, ism va manzil yo‘q', async () => {
      const lead = await landingLead({
        expectedCommission: '91919',
        platformIncome: '81818',
      });
      await confirm(lead);
      const token = await login(PHONE);
      const list = await call('GET', '/customer/orders', { token });
      const one = await call('GET', `/customer/orders/${lead.id}`, { token });
      expect(list.body.data.items).toEqual([one.body.data]);
      const order = one.body.data as CustomerOrderDto;
      expect(Object.keys(order).sort()).toEqual([
        'createdAt',
        'deliveryFee',
        'id',
        'items',
        'itemsAmount',
        'orderNumber',
        'parcels',
        'status',
        'totalAmount',
      ]);
      expect(Object.keys(order.items[0]).sort()).toEqual([
        'lineTotal',
        'name',
        'productId',
        'quantity',
        'unitPrice',
      ]);
      expect(Object.keys(order.parcels[0]).sort()).toEqual([
        'trackingNumber',
        'trackingUrl',
      ]);
      const text = JSON.stringify(list.body);
      for (const value of [
        ...Object.values(SECRET),
        PAGE_PRICE - SECRET.approvedPrice,
        91919,
        81818,
        'Aziza',
        'Turkiston',
        '1726266',
        PHONE,
      ])
        expect(text).not.toContain(String(value));
    });

    it('ichki holatlar mijoz holatiga o‘tadi: pul o‘tkazilgani va yopilgani — «yetkazildi»', async () => {
      const lead = await landingLead();
      const orderId = await confirm(lead);
      const token = await login(PHONE);
      for (const [status, shown] of [
        ['PACKED', 'PREPARING'],
        ['HANDED_TO_ELCHI', 'IN_TRANSIT'],
        ['REMITTED', 'DELIVERED'],
        ['SETTLED', 'DELIVERED'],
        ['RETURNED_GRADED', 'RETURNED'],
        ['CANCELLED', 'CANCELLED'],
      ]) {
        await checkoutDs.query(
          'UPDATE checkout.sales_order SET status = $2 WHERE id = $1',
          [orderId, status],
        );
        const { body } = await call('GET', `/customer/orders/${lead.id}`, {
          token,
        });
        expect(body.data.status).toBe(shown);
      }
    });

    it('BE-95: ikki posilkali buyurtma — tovar bitta qator, ikkita trek', async () => {
      process.env[ORDER_SPLIT_WEIGHT_ENV] = '20000';
      const lead = await landingLead({ quantity: 5 });
      const orderId = await confirm(lead);
      await checkoutDs.query(
        `UPDATE checkout.parcel SET elchi_shipment_id = 700 + parcel_seq WHERE sales_order_id = $1`,
        [orderId],
      );
      const token = await login(PHONE);
      const { body } = await call('GET', `/customer/orders/${lead.id}`, {
        token,
      });
      expect(body.data).toMatchObject({
        items: [{ quantity: 5, lineTotal: 5 * PAGE_PRICE }],
        totalAmount: 5 * PAGE_PRICE + DELIVERY,
        parcels: [{ trackingNumber: '701' }, { trackingNumber: '702' }],
      });
      expect(body.data.items).toHaveLength(1);
    });

    it('dublikat ariza ro‘yxatda yo‘q, uning raqami asosiy arizani ochadi; «Yaroqsiz» va o‘chirilgani ko‘rinmaydi', async () => {
      const root = await landingLead();
      const copy = await landingLead({
        status: LeadStatus.MERGED,
        mergedIntoId: root.id,
      });
      const invalid = await landingLead({ status: LeadStatus.INVALID });
      const deleted = await landingLead({ isDeleted: true });
      const foreignRoot = await landingLead({ phoneE164: OTHER });
      const intoForeign = await landingLead({
        status: LeadStatus.MERGED,
        mergedIntoId: foreignRoot.id,
      });
      const token = await login(PHONE);
      const { body } = await call('GET', '/customer/orders', { token });
      expect(body.data.items.map((item: { id: string }) => item.id)).toEqual([
        root.id,
      ]);
      expect(
        (await call('GET', `/customer/orders/${copy.id}`, { token })).body.data
          .id,
      ).toBe(root.id);
      for (const hidden of [invalid, deleted, intoForeign])
        expect(
          (await call('GET', `/customer/orders/${hidden.id}`, { token }))
            .status,
        ).toBe(404);
    });

    it('BE-127 niqoblash jarayoni: muddati o‘tgan buyurtma va ariza kabinetdan yo‘qoladi, yangisi qoladi; oraliq holatda ichki xato yo‘q', async () => {
      const settings = new PiiRetentionSettingService(leadDs);
      const secrets = new ConfigService({
        INTEGRATION_CREDENTIAL_SECRET: 'be107-pii-secret-16',
      });
      const leadRpc: Rpc = { send: (...args) => leadPii.send(...args) };
      const orderMask = new OrderPiiMaskService(
        checkoutDs,
        secrets,
        leadRpc as never,
      );
      const leadMask = new LeadPiiMaskService(
        leadDs,
        secrets,
        settings,
        router(new OrderPiiMaskController(orderMask)) as never,
      );
      const leadPii = router(new PiiRetentionController(settings, leadMask));

      const ordered = await landingLead();
      const orderId = await confirm(ordered);
      const rejected = await landingLead({
        status: LeadStatus.REJECTED,
        rejectReason: LeadRejectReason.NOT_NEEDED,
      });
      const old = `now() - interval '200 days'`;
      await checkoutDs.query(
        `UPDATE checkout.sales_order SET status = 'SETTLED', created_at = ${old}, updated_at = ${old} WHERE id = $1`,
        [orderId],
      );
      await checkoutDs.query(
        `UPDATE checkout.outbox_event SET status = 'PROCESSED'`,
      );
      await leadDs.query(
        `UPDATE lead.lead SET created_at = ${old}, updated_at = ${old},
                order_status = CASE WHEN order_id IS NOT NULL THEN 'SETTLED' END`,
      );
      const fresh = await landingLead({ productId: '502' });
      const token = await login(PHONE);
      const list = async () =>
        (await call('GET', '/customer/orders', { token })).body.data;
      expect((await list()).total).toBe(3);

      await settings.set({
        enabled: true,
        leadRetentionDays: 90,
        orderRetentionDays: 90,
        comment: 'BE-107 test',
        actorId: '1',
      });
      // 03:40 — buyurtma niqoblandi, arizasi (04:10) hali yo‘q: holat arizadan, buyurtma ma’lumoti yo‘q
      await expect(orderMask.runDaily()).resolves.toMatchObject({ orders: 1 });
      const between = await call('GET', `/customer/orders/${ordered.id}`, {
        token,
      });
      expect(between).toMatchObject({
        status: 200,
        body: {
          data: {
            status: 'DELIVERED',
            orderNumber: null,
            deliveryFee: null,
            totalAmount: null,
            itemsAmount: PAGE_PRICE,
            parcels: [],
          },
        },
      });
      expect(JSON.stringify(between.body)).not.toMatch(/\*/);

      await expect(leadMask.runDaily()).resolves.toMatchObject({ leads: 2 });
      const [{ phone }] = (await leadDs.query(
        `SELECT phone_e164 AS phone FROM lead.lead WHERE id = $1`,
        [ordered.id],
      )) as Array<{ phone: string }>;
      expect(isPiiPhoneToken(phone)).toBe(true);
      expect(phone.endsWith(PHONE.slice(-4))).toBe(true);
      expect(await list()).toMatchObject({
        total: 1,
        items: [{ id: fresh.id }],
      });
      for (const id of [ordered.id, rejected.id]) {
        expect(
          (await call('GET', `/customer/orders/${id}`, { token })).status,
        ).toBe(404);
        expect(
          (
            await call('POST', `/customer/orders/${id}/repeat`, {
              token,
              body: { confirmMode: 'CALL', consentVersion: '1.0' },
            })
          ).status,
        ).toBe(404);
      }
      // niqobning o‘zi bilan ham kirib ham, so‘rab ham bo‘lmaydi
      expect((await sendCode(phone)).status).toBe(400);
      const tokenConfig: ConfigService = new ConfigService({ JWT_SECRET });
      const stolen = signCustomerToken(jwt, tokenConfig, phone);
      expect(
        (await call('GET', '/customer/orders', { token: stolen })).status,
      ).toBe(401);
    });

    it('katalog javob bermasa ham ro‘yxat ochiladi — tasdiqlanmagan arizada tovar nomi null', async () => {
      await landingLead();
      const token = await login(PHONE);
      catalogDown = true;
      const { status, body } = await call('GET', '/customer/orders', { token });
      expect(status).toBe(200);
      expect(body.data.items[0].items).toEqual([
        {
          productId: '501',
          name: null,
          quantity: 1,
          unitPrice: PAGE_PRICE,
          lineTotal: PAGE_PRICE,
        },
      ]);
    });

    it('operator tasdiqdan oldin sonini o‘zgartirsa — ro‘yxat ham, qayta buyurtma ham yangi sondan', async () => {
      const { leadId } = await siteLead(PHONE);
      await leadDs.query(
        `UPDATE lead.lead SET quantity = 3, status = 'NO_CONTACT' WHERE id = $1`,
        [leadId],
      );
      const token = await login(PHONE);
      const { body } = await call('GET', `/customer/orders/${leadId}`, {
        token,
      });
      expect(body.data).toMatchObject({
        status: 'NO_CONTACT',
        items: [{ quantity: 3 }],
        itemsAmount: 3 * SECRET.approvedPrice,
      });
      // «Aloqa bo‘lmadi» arizasi qayta ochiladi va navbatga qaytadi
      const repeated = await call('POST', `/customer/orders/${leadId}/repeat`, {
        token,
        body: { confirmMode: 'CALL', consentVersion: '1.0' },
      });
      expect(repeated.body.data).toMatchObject({ id: leadId, merged: true });
      const [copy] = await leadDs
        .getRepository(Lead)
        .find({ where: { mergedIntoId: leadId } });
      expect(copy.quantity).toBe(3);
      expect(
        (await call('GET', `/customer/orders/${leadId}`, { token })).body.data
          .status,
      ).toBe('PENDING');
    });

    it('sahifalash: yangisi tepada, limit 50 dan oshmaydi', async () => {
      const ids: string[] = [];
      for (let i = 0; i < 3; i++)
        ids.push((await landingLead({ productId: String(601 + i) })).id);
      const token = await login(PHONE);
      const page = await call('GET', '/customer/orders?page=2&limit=2', {
        token,
      });
      expect(page.body.data).toMatchObject({
        total: 3,
        page: 2,
        limit: 2,
        totalPages: 2,
        items: [{ id: ids[0] }],
      });
      expect(
        (await call('GET', '/customer/orders?limit=51', { token })).status,
      ).toBe(400);
    });
  });

  describe('qayta buyurtma', () => {
    const finished = async () => {
      const lead = await landingLead();
      const orderId = await confirm(lead);
      await checkoutDs.query(
        `UPDATE checkout.sales_order SET status = 'DELIVERED' WHERE id = $1`,
        [orderId],
      );
      await leadDs.query(
        `UPDATE lead.lead SET order_status = 'DELIVERED' WHERE id = $1`,
        [lead.id],
      );
      return lead;
    };
    const contact = {
      name: 'Aziza Karimova',
      regionSoato: '1726',
      districtSoato: '1726266',
      addressLine: 'Navoiy ko‘chasi, 5-uy',
      whereDeliver: 'CENTER',
    };

    it('manzilsiz: o‘sha tovar, avvalgi manzil, sayt narxida yangi SITE lidi; SMS so‘ralsa ham operator tasdiqlaydi', async () => {
      const lead = await finished();
      const token = await login(PHONE);
      const { status, body } = await call(
        'POST',
        `/customer/orders/${lead.id}/repeat`,
        { token, body: { confirmMode: 'SMS', consentVersion: '2026-12-01' } },
      );
      expect(status).toBe(201);
      expect(body.data).toEqual({
        id: expect.any(String),
        confirmMode: 'CALL',
        merged: false,
      });
      const created = await leadDs
        .getRepository(Lead)
        .findOneByOrFail({ id: body.data.id });
      expect(created).toMatchObject({
        source: LeadSource.SITE,
        affiliateId: null,
        streamId: null,
        phoneE164: PHONE,
        name: 'Aziza',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: 'ADDRESS',
        productId: '501',
        quantity: 1,
        salePrice: String(SECRET.approvedPrice),
        consentVersion: '2026-12-01',
        status: LeadStatus.NEW,
      });
      expect(
        (await call('GET', `/customer/orders/${body.data.id}`, { token })).body
          .data,
      ).toMatchObject({ status: 'PENDING', itemsAmount: SECRET.approvedPrice });
    });

    it('manzil bilan: yangi manzil va tanlangan SMS tasdig‘i (BE-34 havolasi tokendagi raqamga)', async () => {
      const { leadId } = await siteLead(PHONE, [
        { productId: '501', quantity: 1 },
        { productId: '502', quantity: 3 },
      ]);
      await leadDs.query(
        `UPDATE lead.lead SET status = 'CONFIRMED', order_status = 'DELIVERED' WHERE id = $1`,
        [leadId],
      );
      const token = await login(PHONE);
      const { status, body } = await call(
        'POST',
        `/customer/orders/${leadId}/repeat`,
        {
          token,
          body: { confirmMode: 'SMS', consentVersion: '2026-12-01', contact },
        },
      );
      expect(status).toBe(201);
      expect(body.data).toMatchObject({ confirmMode: 'SMS', merged: false });
      const items = await leadDs.getRepository(LeadItem).find({
        where: { leadId: body.data.id },
        order: { position: 'ASC' },
      });
      expect(items.map((i) => [i.productId, i.quantity])).toEqual([
        ['501', 1],
        ['502', 3],
      ]);
      await expect(
        leadDs.getRepository(Lead).findOneByOrFail({ id: body.data.id }),
      ).resolves.toMatchObject({
        phoneE164: PHONE,
        name: contact.name,
        addressLine: contact.addressLine,
      });
      const [sms] = await leadDs.getRepository(OutboxEvent).find({
        where: { eventType: LEAD_EVENTS.SITE_CONFIRM_SMS },
      });
      expect((sms.payload as unknown as SiteConfirmSmsEvent).phone).toBe(PHONE);
    });

    it('ochiq buyurtmasi bor tovar (9-qoida, BE-141): sotuvchi sahifasidan bo‘lsa — bog‘langan yangi sayt lidi, takror bosish — `merged`; saytdan bo‘lsa — yangi lid yo‘q', async () => {
      const lead = await landingLead();
      const token = await login(PHONE);
      const repeat = async (id: string) =>
        (
          await call('POST', `/customer/orders/${id}/repeat`, {
            token,
            body: { confirmMode: 'CALL', consentVersion: '1.0' },
          })
        ).body.data;
      const first = await repeat(lead.id);
      expect(first).toMatchObject({ confirmMode: 'CALL', merged: false });
      expect(first.id).not.toBe(lead.id);
      await expect(
        leadDs.getRepository(Lead).findOneByOrFail({ id: first.id }),
      ).resolves.toMatchObject({ affiliateId: null, linkGroupId: lead.id });
      await expect(repeat(lead.id)).resolves.toEqual({
        ...first,
        merged: true,
      });
      // saytdan berilgan buyurtma ochiq — ariza o‘sha lidga qo‘shiladi
      await leadDs.query(
        `UPDATE lead.lead SET status = 'CONFIRMED', order_status = 'IN_TRANSIT' WHERE id = $1`,
        [first.id],
      );
      await expect(repeat(first.id)).resolves.toEqual({
        ...first,
        merged: true,
      });
      expect(
        (await call('GET', '/customer/orders', { token })).body.data.total,
      ).toBe(2);
    });

    it('ko‘p tovarli buyurtmani bir vaqtda 3 marta bosish → bitta lid; tarkibi boshqa savat yangi lid ochadi', async () => {
      const lines = [
        { productId: '501', quantity: 1 },
        { productId: '502', quantity: 3 },
      ];
      const { leadId } = await siteLead(PHONE, lines);
      await leadDs.query(
        `UPDATE lead.lead SET status = 'CONFIRMED', order_status = 'DELIVERED' WHERE id = $1`,
        [leadId],
      );
      const token = await login(PHONE);
      const repeat = () =>
        call('POST', `/customer/orders/${leadId}/repeat`, {
          token,
          body: { confirmMode: 'CALL', consentVersion: '1.0' },
        });
      const results = [
        ...(await Promise.all([repeat(), repeat(), repeat()])),
        await repeat(),
      ].map((result) => result.body.data);
      expect(new Set(results.map((result) => result.id)).size).toBe(1);
      expect(results.filter((result) => !result.merged)).toHaveLength(1);
      await expect(leadDs.getRepository(Lead).count()).resolves.toBe(2);
      // saytdan oddiy buyurtma (BE-34) o‘zgarmagan; boshqa sonli savat — boshqa lid
      const other = await siteLead(PHONE, [
        lines[0],
        { productId: '502', quantity: 1 },
      ]);
      const same = await siteLead(PHONE, lines);
      expect(new Set([results[0].id, other.leadId, same.leadId]).size).toBe(3);
    });

    it('rad etilgan ariza (10-qoida, BE-141) → darhol yangi lid; 24 soatda 3 marta rad etilgan bo‘lsa — 409 ORDER_RECENTLY_REJECTED, «qabul qilindi» emas', async () => {
      const lead = await landingLead({
        status: LeadStatus.REJECTED,
        rejectReason: LeadRejectReason.TOO_EXPENSIVE,
      });
      const token = await login(PHONE);
      const repeat = () =>
        call('POST', `/customer/orders/${lead.id}/repeat`, {
          token,
          body: { confirmMode: 'CALL', consentVersion: '1.0' },
        });
      const ids = new Set([lead.id]);
      for (let i = 0; i < 3; i++) {
        const fresh = await repeat();
        expect(fresh).toMatchObject({
          status: 201,
          body: { data: { merged: false } },
        });
        ids.add(fresh.body.data.id);
        await leadDs.query(
          `UPDATE lead.lead SET status = 'REJECTED', reject_reason = 'NOT_NEEDED' WHERE id = $1`,
          [fresh.body.data.id],
        );
      }
      expect(ids.size).toBe(4);
      await expect(repeat()).resolves.toMatchObject({
        status: 409,
        body: { errorCode: 'ORDER_RECENTLY_REJECTED' },
      });
      expect(
        (await call('GET', '/customer/orders', { token })).body.data.total,
      ).toBe(4);
      await leadDs.query(
        `UPDATE lead.lead SET created_at = created_at - interval '25 hours'`,
      );
      await expect(repeat()).resolves.toMatchObject({
        status: 201,
        body: { data: { merged: false } },
      });
    });

    it('eski manzil kodi geo ro‘yxatidan chiqqan: manzilsiz — 400 `contact`, yuborilgan manzilda — o‘z maydoni', async () => {
      const lead = await finished();
      const token = await login(PHONE);
      geoError = 'districtSoato tanlangan viloyatga tegishli emas';
      const body = { confirmMode: 'CALL', consentVersion: '1.0' };
      for (const [payload, field] of [
        [body, 'contact'],
        [{ ...body, contact }, 'districtSoato'],
      ])
        await expect(
          call('POST', `/customer/orders/${lead.id}/repeat`, {
            token,
            body: payload,
          }),
        ).resolves.toMatchObject({
          status: 400,
          body: { details: [{ field }] },
        });
    });

    it('sotuvda yo‘q tovar → 409; manzili yo‘q API lidi → 400 `contact`; begona telefon yoki ortiqcha maydon → 400', async () => {
      const lead = await finished();
      const bare = await landingLead({
        productId: '502',
        regionSoato: null,
        districtSoato: null,
        addressLine: null,
        whereDeliver: null,
      });
      const token = await login(PHONE);
      const body = { confirmMode: 'CALL', consentVersion: '1.0' };
      const repeat = (id: string, payload: unknown) =>
        call('POST', `/customer/orders/${id}/repeat`, { token, body: payload });
      onSite.delete('501');
      await expect(repeat(lead.id, body)).resolves.toMatchObject({
        status: 409,
        body: { errorCode: 'SITE_PRODUCT_UNAVAILABLE' },
      });
      await expect(repeat(bare.id, body)).resolves.toMatchObject({
        status: 400,
        body: { details: [{ field: 'contact' }] },
      });
      for (const bad of [
        { ...body, phone: OTHER },
        { ...body, contact: { ...contact, phone: OTHER } },
        { ...body, contact: [] },
        { ...body, contact: { ...contact, addressLine: '  ' } },
        { confirmMode: 'CALL' },
      ])
        expect((await repeat(lead.id, bad)).status).toBe(400);
      await expect(leadDs.getRepository(Lead).count()).resolves.toBe(2);
    });
  });
});
