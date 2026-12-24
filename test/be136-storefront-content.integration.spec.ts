import {
  HttpException,
  INestApplication,
  Logger,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PATTERN_METADATA } from '@nestjs/microservices/constants';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import { defer, from, lastValueFrom, Observable, of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AllExceptionsFilter,
  BACK_IN_STOCK_CONFIRMED_EVENT,
  BACK_IN_STOCK_ENABLED_ENV,
  JwtAuthGuard,
  MAX_COLLECTIONS,
  OutboxEvent,
  OutboxService,
  RmqClient,
  Role,
  RolesGuard,
  RpcHttpExceptionFilter,
  STOCK_RESTOCKED_EVENT,
  STOREFRONT_COLLECTION_PRODUCTS,
  TransformInterceptor,
} from '@app/common';
import { AdminCollectionsController } from '../apps/api-gateway/src/admin/admin-collections.controller';
import { BackInStockController as GatewayBackInStock } from '../apps/api-gateway/src/storefront/back-in-stock.controller';
import { StorefrontCollectionsController } from '../apps/api-gateway/src/storefront/storefront-collections.controller';
import { StorefrontController as GatewayStorefront } from '../apps/api-gateway/src/storefront/storefront.controller';
import { CatalogOfferService } from '../apps/catalog-service/src/catalog-offer.service';
import { CollectionController } from '../apps/catalog-service/src/collection.controller';
import {
  COLLECTIONS_CACHE_MS,
  CollectionService,
} from '../apps/catalog-service/src/collection.service';
import { CreativeService } from '../apps/catalog-service/src/creative.service';
import { CATALOG_DB } from '../apps/catalog-service/src/database';
import { Category } from '../apps/catalog-service/src/entities/category.entity';
import { Collection } from '../apps/catalog-service/src/entities/collection.entity';
import { Creative } from '../apps/catalog-service/src/entities/creative.entity';
import {
  BannedItem,
  ModerationCheckItem,
} from '../apps/catalog-service/src/entities/moderation-rules.entity';
import {
  ElchiTariffEntity,
  PriceDecision,
  PricePolicy,
} from '../apps/catalog-service/src/entities/pricing.entity';
import { ProductVariant } from '../apps/catalog-service/src/entities/product-variant.entity';
import { Product } from '../apps/catalog-service/src/entities/product.entity';
import { Shop } from '../apps/catalog-service/src/entities/shop.entity';
import { ModerationRulesService } from '../apps/catalog-service/src/moderation-rules.service';
import { PricingService } from '../apps/catalog-service/src/pricing.service';
import { ProductVariantController } from '../apps/catalog-service/src/product-variant.controller';
import { ProductVariantService } from '../apps/catalog-service/src/product-variant.service';
import { ProductService } from '../apps/catalog-service/src/product.service';
import { StorefrontController } from '../apps/catalog-service/src/storefront.controller';
import { StorefrontService } from '../apps/catalog-service/src/storefront.service';
import { WholesalerService } from '../apps/catalog-service/src/wholesaler.service';
import { OtpGuardService } from '../apps/identity-service/src/affiliate-auth/otp-guard.service';
import { BackInStockOtpController } from '../apps/identity-service/src/back-in-stock/back-in-stock-otp.controller';
import { BackInStockOtpService } from '../apps/identity-service/src/back-in-stock/back-in-stock-otp.service';
import { IDENTITY_DB } from '../apps/identity-service/src/database';
import { IdentityOutboxRelayService } from '../apps/identity-service/src/identity-outbox-relay.service';
import { INVENTORY_DB } from '../apps/inventory-service/src/database';
import { InboundService } from '../apps/inventory-service/src/inbound.service';
import { InventoryOutboxRelayService } from '../apps/inventory-service/src/inventory-outbox-relay.service';
import { InventoryService } from '../apps/inventory-service/src/inventory.service';
import { BackInStockController } from '../apps/notification-service/src/back-in-stock.controller';
import { BackInStockService } from '../apps/notification-service/src/back-in-stock.service';
import { NOTIFICATION_DB } from '../apps/notification-service/src/database';
import {
  NotificationChannel,
  NotificationDelivery,
} from '../apps/notification-service/src/entities/notification-delivery.entity';
import { Notification } from '../apps/notification-service/src/entities/notification.entity';
import { NotificationService } from '../apps/notification-service/src/notification.service';
import { OtpSmsController } from '../apps/notification-service/src/otp-sms.controller';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** Sxema qulflari — har servis integratsion testlari bilan bir xil; o‘sish tartibida olinadi. */
const SCHEMAS = [
  ['identity', 2_304_003],
  ['catalog', 2_304_004],
  ['inventory', 2_304_005],
  ['notification', 2_304_024],
] as const;

const JWT_SECRET = 'be136-test-secret-16';
const PHONE = '+998901234567';
const OTHER = '+998907654321';
/** 12:00 va 20:00 (Toshkent). */
const NOON = new Date('2026-12-24T07:00:00.000Z');
const EVENING = new Date('2026-12-24T15:00:00.000Z');

/** Haqiqiy handlerlar bo‘yicha yo‘naltirish; javob, xato va hodisa RMQ dagidek JSON orqali o‘tadi. */
function router(...controllers: object[]) {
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
        Array<{ cmd?: string } | string> | undefined;
      for (const pattern of patterns ?? [])
        handlers.set(
          typeof pattern === 'string' ? pattern : String(pattern.cmd),
          (data) => proto[name].call(controller, data),
        );
    }
  }
  const json = (value: unknown) =>
    value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const run = (key: string, data: unknown): Observable<unknown> =>
    defer(() =>
      from(
        (async () => {
          const handler = handlers.get(key);
          if (!handler) throw new Error(`kutilmagan so‘rov: ${key}`);
          try {
            return json(await handler(json(data)));
          } catch (error) {
            if (!(error instanceof HttpException)) throw error;
            return lastValueFrom(filter.catch(error, {} as never));
          }
        })(),
      ),
    );
  return {
    send: (pattern: { cmd: string }, data: unknown) => run(pattern.cmd, data),
    emit: (pattern: string, data: unknown) => run(pattern, data),
  };
}

/**
 * BE-136: gateway HTTP → identity, catalog, inventory va notification — hammasi haqiqiy servislar va PostgreSQL. RMQ
 * o‘rniga handlerlarga to‘g‘ridan-to‘g‘ri yo‘naltirish; SMS provayderi — yozib oluvchi namuna.
 */
describeWithPostgres('BE-136: to‘plamlar va «Qaytganda xabar bering»', () => {
  let lock: Client | undefined;
  let app: INestApplication;
  let base: string;
  const sources: Record<string, DataSource> = {};
  let collections: CollectionService;
  let inventory: InventoryService;
  let inbound: InboundService;
  let inventoryRelay: InventoryOutboxRelayService;
  let identityRelay: IdentityOutboxRelayService;
  let notifications: NotificationService;
  let subscriptions: BackInStockService;
  let notificationBus: ReturnType<typeof router>;
  let hqId: string;
  let wholesalerId: string;
  let makeProduct: (name: string, approved?: boolean) => Promise<string>;
  const jwt = new JwtService({ secret: JWT_SECRET });
  const audits: Array<{ action: string; entityType: string; meta: object }> =
    [];
  const env: Record<string, string> = {
    JWT_SECRET,
    LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,95,97,98,99',
  };
  const config = {
    get: (key: string) => env[key],
    getOrThrow: (key: string) => env[key],
  } as unknown as ConfigService;
  /** Provayderga ketgan SMS lar. */
  const sent: Array<{ recipient: string; body: string }> = [];
  let smsConfigured = true;
  let smsFails = 0;
  /** SMS yuborilayotgan paytda bo‘ladigan voqea. */
  let onSms: (() => void | Promise<void>) | undefined;
  let notificationDown = false;
  let logs: string[] = [];
  let seq = 0;

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    role?: Role,
  ) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(role
          ? { authorization: `Bearer ${jwt.sign({ sub: '17', role })}` }
          : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, any>,
    };
  };
  const admin = (method: string, path: string, body?: unknown) =>
    call(method, `/admin/content/collections${path}`, body, Role.ADMIN);
  const shown = async () =>
    (await call('GET', '/storefront/collections')).body.data as Array<{
      id: string;
      title: string;
      total: number;
      products: Array<{ id: string; inStock: boolean | null }>;
    }>;

  const variantOf = async (productId: string) =>
    String(
      (
        await sources.catalog
          .getRepository(ProductVariant)
          .findOneByOrFail({ productId })
      ).id,
    );
  /** Postavka: e’lon → qabul (haqiqiy yo‘l), keyin outbox relayi. */
  const receive = async (
    productId: string,
    quantity = 5,
    expiryDate?: string,
  ) => {
    const shipment = await inbound.declare({
      wholesalerId,
      expectedAt: new Date().toISOString().slice(0, 10),
      items: [{ productId, quantity }],
      actorId: '61',
    });
    await inbound.receive({
      id: shipment.id,
      items: [
        {
          itemId: shipment.items[0].id,
          receivedQty: quantity,
          defectiveQty: 0,
          cell: 'B-02-1',
          ...(expiryDate ? { expiryDate } : {}),
        },
      ],
      actorId: '61',
    });
  };
  const adjust = async (productId: string, quantityDelta: number) =>
    inventory.adjust({
      variantId: await variantOf(productId),
      warehouseId: hqId,
      quantityDelta,
      reason: 'Tuzatish (test)',
      actorId: '61',
      idempotencyKey: `be136-${++seq}`,
      ...(quantityDelta < 0 ? { goodStock: true } : {}),
    } as never);
  const restockEvents = async () =>
    (
      (await sources.inventory.query(
        `SELECT payload FROM inventory.outbox_event WHERE event_type = $1 ORDER BY id`,
        [STOCK_RESTOCKED_EVENT],
      )) as Array<{ payload: { variantIds: string[] } }>
    ).map((row) => row.payload.variantIds);
  /** Outboxdagi hodisalar tugaguncha (bitta agregat hodisalari ketma-ket ketadi). */
  const relay = async () => {
    while (await inventoryRelay.relayPending());
  };

  const back = '/storefront/back-in-stock';
  const codeSms = () => sent.filter((sms) => /^\d{6} — /.test(sms.body));
  const stockSms = () =>
    sent.filter((sms) => sms.body.includes('yana sotuvda'));
  const lastCode = (phone: string) =>
    codeSms()
      .reverse()
      .find((sms) => sms.recipient === phone)!
      .body.slice(0, 6);
  /** Raqam bo‘yicha «daqiqasiga 1 ta» testni kutdirmasin. */
  const ageCodes = () =>
    sources.identity.query(
      `UPDATE identity.verification_code SET created_at = created_at - interval '2 minutes'`,
    );
  const subscribe = async (
    productId: string,
    phone = PHONE,
  ): Promise<string> => {
    await ageCodes();
    expect(
      (await call('POST', `${back}/code`, { phone, productId })).status,
    ).toBe(200);
    const { status, body } = await call('POST', back, {
      phone,
      productId,
      code: lastCode(phone),
    });
    expect(status).toBe(200);
    expect(body.data).toEqual({
      subscribed: true,
      unsubscribeToken: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    return body.data.unsubscribeToken;
  };
  const rows = () =>
    sources.notification.query(
      `SELECT product_id::text AS "productId", phone, status
         FROM notification.back_in_stock_subscription ORDER BY id`,
    ) as Promise<
      Array<{ productId: string; phone: string | null; status: string }>
    >;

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
    await Promise.all(
      [IDENTITY_DB, CATALOG_DB, INVENTORY_DB, NOTIFICATION_DB].map(
        async (db) => {
          sources[db.schema] = await new DataSource({
            type: 'postgres',
            url,
            schema: db.schema,
            entities: db.entities as never,
            migrations: db.migrations as never,
            migrationsRun: true,
            synchronize: false,
            logging: false,
          }).initialize();
        },
      ),
    );

    // ─── inventory ───
    inventory = new InventoryService(sources.inventory);
    hqId = await inventory.hqWarehouseId();

    // ─── catalog ───
    const db = sources.catalog;
    const pricing = new PricingService(
      db.getRepository(Product),
      db.getRepository(PricePolicy),
      db.getRepository(ElchiTariffEntity),
      db.getRepository(PriceDecision),
    );
    const offers = new CatalogOfferService(
      db.getRepository(Product),
      pricing,
      db.getRepository(ProductVariant),
      {
        send: (_: unknown, data: { variantIds: string[] }) =>
          from(inventory.available(data.variantIds)),
      } as never,
      new CreativeService(
        db.getRepository(Creative),
        db.getRepository(Product),
      ),
    );
    collections = new CollectionService(db.getRepository(Collection), offers);
    const catalog = router(
      new CollectionController(collections),
      new StorefrontController(
        new StorefrontService(offers, db.getRepository(ProductVariant)),
        collections,
      ),
      new ProductVariantController(
        new ProductVariantService(
          db.getRepository(Product),
          db.getRepository(ProductVariant),
        ),
      ),
    );
    const products = new ProductService(
      db.getRepository(Product),
      db.getRepository(Shop),
      db.getRepository(Category),
      db.getRepository(ProductVariant),
      {
        emit: () => ({
          subscribe: (o: { complete?: () => void }) => o.complete?.(),
        }),
      } as never,
      new ModerationRulesService(
        db.getRepository(BannedItem),
        db.getRepository(ModerationCheckItem),
        db.getRepository(Category),
      ),
    );
    wholesalerId = String(
      (
        await new WholesalerService(db.getRepository(Shop)).create({
          name: 'Gadget Trade MChJ',
          legalType: 'LEGAL_ENTITY' as never,
          tin: '305123456',
          bankName: 'Kapitalbank',
          bankAccount: '20208000900123456001',
          bankMfo: '01158',
          contractNumber: 'K-2026/014',
          contractDate: '2026-11-20',
        })
      ).id,
    );
    makeProduct = async (name, approved = true) => {
      const created = await products.adminCreate(wholesalerId, {
        wholesalerId,
        name,
        imageUrl: 'https://cdn.example.com/p.jpg',
        basePrice: 140_000,
        affiliateFee: 65_000,
        weightGrams: 450,
        lengthMm: 200,
        widthMm: 120,
        heightMm: 80,
        mxikCode: '08517001001000000',
        packageCode: '1500012',
      });
      const id = String(created.id);
      await products.adminApprove(id, undefined, []);
      if (approved) {
        const view = await pricing.calculate(id);
        await pricing.decide(id, '8', { price: view.calculation.recommended });
      }
      return id;
    };
    inbound = new InboundService(sources.inventory, catalog as never);

    // ─── notification ───
    const sms = {
      channel: NotificationChannel.SMS,
      isConfigured: () => smsConfigured,
      send: async (message: { recipient: string; body: string }) => {
        if (smsFails > 0) {
          smsFails -= 1;
          throw new Error('provayder javob bermadi');
        }
        await onSms?.();
        sent.push({ recipient: message.recipient, body: message.body });
      },
    };
    notifications = new NotificationService(
      sources.notification.getRepository(Notification),
      sources.notification.getRepository(NotificationDelivery),
      [sms],
    );
    subscriptions = new BackInStockService(
      sources.notification,
      notifications,
      config,
      catalog as never,
    );
    notificationBus = router(
      new BackInStockController(subscriptions),
      new OtpSmsController(sms as never, config, notifications),
    );
    const bus = {
      send: notificationBus.send,
      emit: (pattern: string, data: unknown) =>
        notificationDown
          ? defer(() => Promise.reject(new Error('navbat yo‘q')))
          : notificationBus.emit(pattern, data),
    };
    inventoryRelay = new InventoryOutboxRelayService(
      new OutboxService(sources.inventory.getRepository(OutboxEvent)),
      { emit: () => of(undefined) } as never,
      {
        // boshqa ombor xabarlari (postavka, «qoldiq tugadi») bu testga kerak emas
        emit: (pattern: string, data: unknown) =>
          pattern === STOCK_RESTOCKED_EVENT
            ? bus.emit(pattern, data)
            : of(undefined),
      } as never,
    );

    // ─── identity ───
    const otp = new OtpGuardService(config);
    identityRelay = new IdentityOutboxRelayService(
      new OutboxService(sources.identity.getRepository(OutboxEvent)),
      bus as never,
      otp,
    );
    const identity = router(
      new BackInStockOtpController(
        new BackInStockOtpService(otp, config, sources.identity, bus as never),
      ),
    );

    const module = await Test.createTestingModule({
      controllers: [
        AdminCollectionsController,
        StorefrontCollectionsController,
        GatewayStorefront,
        GatewayBackInStock,
      ],
      providers: [
        { provide: RmqClient.CATALOG, useValue: catalog },
        {
          provide: RmqClient.IDENTITY,
          useValue: {
            send: (pattern: { cmd: string }, data: never) => {
              if (pattern.cmd !== 'identity.audit.log')
                return identity.send(pattern, data);
              audits.push(data);
              return of({ id: '1' });
            },
          },
        },
        { provide: RmqClient.NOTIFICATION, useValue: bus },
        { provide: RmqClient.CHECKOUT, useValue: {} },
        { provide: RmqClient.LEAD, useValue: {} },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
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
    base = await app.getUrl();
  }, 300_000);

  afterAll(async () => {
    await app?.close();
    for (const [schema] of [...SCHEMAS].reverse())
      if (sources[schema]?.isInitialized) {
        await sources[schema].query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await sources[schema].destroy();
      }
    await lock?.end();
  });

  describe('to‘plamlar (SF-11, FE-55)', () => {
    let phone: string;
    let thermos: string;
    let unpriced: string;

    beforeAll(async () => {
      phone = await makeProduct('Simsiz quloqchin');
      thermos = await makeProduct('Termos 1 l');
      unpriced = await makeProduct('Narxi tasdiqlanmagan', false);
      await receive(phone);
    });
    beforeEach(async () => {
      audits.length = 0;
      await sources.catalog.query('TRUNCATE catalog.collection CASCADE');
      (collections as unknown as { cached: unknown }).cached = undefined;
    });

    it('TC1: admin to‘plam yaratdi → ochiq yo‘lda ko‘rindi; sotuvdan chiqqan mahsulot ko‘rinmaydi', async () => {
      expect(await shown()).toEqual([]);
      const created = await admin('POST', '', {
        title: '  Qish   uchun ',
        productIds: [thermos, unpriced, phone],
      });
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({
        title: 'Qish uchun',
        isActive: true,
        isVisible: true,
        products: [
          { id: thermos, name: 'Termos 1 l', onSite: true },
          { id: unpriced, onSite: false },
          { id: phone, onSite: true },
        ],
      });
      expect(audits).toEqual([
        expect.objectContaining({
          action: 'collection.create',
          entityType: 'Collection',
          entityId: created.body.data.id,
        }),
      ]);

      // tartib — admin kiritgani; tugagani (`inStock: false`) qoladi — «Qaytganda xabar bering» shu yerda chiqadi
      const [block] = await shown();
      expect(block).toMatchObject({ title: 'Qish uchun', total: 2 });
      expect(block.products.map(({ id, inStock }) => [id, inStock])).toEqual([
        [thermos, false],
        [phone, true],
      ]);
      expect(JSON.stringify(block)).not.toMatch(
        /basePrice|affiliateFee|approvedPrice|maxSalePrice|wholesaler|stock"/,
      );

      // sotuvdan olindi — kesh muddati o‘tgach ko‘rinmaydi
      await sources.catalog.query(
        `UPDATE catalog.product SET is_blocked = TRUE WHERE id = $1`,
        [phone],
      );
      try {
        expect((await shown())[0].total).toBe(2); // hali keshdan
        const now = Date.now();
        const clock = jest
          .spyOn(Date, 'now')
          .mockReturnValue(now + COLLECTIONS_CACHE_MS + 1);
        const [fresh] = await shown();
        clock.mockRestore();
        expect(fresh).toMatchObject({ total: 1, products: [{ id: thermos }] });
        // admin ro‘yxatida turibdi, belgisi bilan
        const [view] = (await admin('GET', '')).body.data;
        expect(view.products[2]).toMatchObject({ id: phone, onSite: false });
      } finally {
        await sources.catalog.query(
          `UPDATE catalog.product SET is_blocked = FALSE WHERE id = $1`,
          [phone],
        );
      }
    });

    it('bo‘sh, nofaol va hamma mahsuloti sotuvdan chiqqan to‘plam saytda chiqmaydi; o‘zgarish darhol ko‘rinadi', async () => {
      await admin('POST', '', { title: 'Bo‘sh' });
      await admin('POST', '', { title: 'Yopiq', productIds: [unpriced] });
      const { body } = await admin('POST', '', {
        title: 'Ochiq',
        productIds: [phone],
      });
      expect((await shown()).map((c) => c.title)).toEqual(['Ochiq']);
      const id = body.data.id;
      await admin('PATCH', `/${id}`, { isActive: false });
      expect(await shown()).toEqual([]);
      await admin('PATCH', `/${id}`, {
        isActive: true,
        title: 'Yangi nom',
        productIds: [thermos],
      });
      expect(await shown()).toMatchObject([
        { title: 'Yangi nom', products: [{ id: thermos }] },
      ]);
      expect((await admin('DELETE', `/${id}`)).body.data).toEqual({
        id,
        deleted: true,
      });
      expect(await shown()).toEqual([]);
      expect(audits.map((a) => a.action)).toContain('collection.delete');
    });

    it('tartib: to‘liq yoki hech biri; blokda 12 tagacha, qolgani — katalog filtri (`collectionId`)', async () => {
      const many = await Promise.all(
        Array.from({ length: STOREFRONT_COLLECTION_PRODUCTS }, (_, i) =>
          makeProduct(`Tovar ${i}`),
        ),
      );
      const a = (await admin('POST', '', { title: 'A', productIds: [phone] }))
        .body.data.id;
      const b = (
        await admin('POST', '', {
          title: 'B',
          productIds: [...many, phone],
        })
      ).body.data.id;
      expect((await shown()).map((c) => c.title)).toEqual(['A', 'B']);
      expect(
        (
          await admin('PATCH', '/order', {
            items: [
              { id: b, sortOrder: 0 },
              { id: '999999', sortOrder: 1 },
            ],
          })
        ).status,
      ).toBe(404);
      const reordered = await admin('PATCH', '/order', {
        items: [
          { id: b, sortOrder: 0 },
          { id: a, sortOrder: 1 },
        ],
      });
      expect(reordered.status).toBe(200);
      const [first, second] = await shown();
      expect([first.title, second.title]).toEqual(['B', 'A']);
      expect(first.total).toBe(STOREFRONT_COLLECTION_PRODUCTS + 1);
      expect(first.products.map((p) => p.id)).toEqual(many);

      const page = (query: string) =>
        call('GET', `/storefront/products?${query}`);
      expect((await page(`collectionId=${b}&limit=5`)).body.data).toMatchObject(
        { total: STOREFRONT_COLLECTION_PRODUCTS + 1, limit: 5 },
      );
      const filtered = await page(`collectionId=${b}&inStock=true`);
      expect(filtered.body.data.items.map((p: { id: string }) => p.id)).toEqual(
        [phone],
      );
      await admin('PATCH', `/${b}`, { isActive: false });
      expect((await page(`collectionId=${b}`)).body.data.total).toBe(0);
      expect((await page('collectionId=abc')).status).toBe(400);
    });

    it('noto‘g‘ri so‘rov: 400 va hech narsa saqlanmaydi; yo‘q to‘plam — 404; chegara', async () => {
      const { body } = await admin('POST', '', {
        title: 'A',
        productIds: [phone],
      });
      const id = body.data.id;
      for (const dto of [
        { title: '   ' },
        { title: null },
        { isActive: null },
        { sortOrder: -1 },
        { productIds: null },
        { productIds: [phone, phone] },
        { productIds: ['0'] },
        { productIds: ['99999999999999999999'] },
        { title: 'B', productIds: [thermos, '999999'] },
      ])
        expect([dto, (await admin('PATCH', `/${id}`, dto)).status]).toEqual([
          dto,
          400,
        ]);
      expect((await admin('GET', '')).body.data).toMatchObject([
        { title: 'A', products: [{ id: phone }] },
      ]);
      expect((await admin('PATCH', '/999999', { title: 'B' })).status).toBe(
        404,
      );
      expect((await admin('DELETE', '/abc')).status).toBe(400);
      await sources.catalog.query(
        `INSERT INTO catalog.collection (title) SELECT 'T' || g FROM generate_series(2, ${MAX_COLLECTIONS}) g`,
      );
      expect((await admin('POST', '', { title: 'Ortiqcha' })).status).toBe(400);
    });

    it('admin yo‘li yopiq, sayt yo‘li ochiq', async () => {
      const path = '/admin/content/collections';
      expect((await call('GET', path)).status).toBe(401);
      expect((await call('GET', path, undefined, Role.WAREHOUSE)).status).toBe(
        403,
      );
      expect((await call('GET', '/storefront/collections')).status).toBe(200);
    });
  });

  describe('«Qaytganda xabar bering» (SF-05)', () => {
    let productId: string;

    beforeEach(async () => {
      env[BACK_IN_STOCK_ENABLED_ENV] = 'on';
      notifications.clock = () => NOON;
      smsConfigured = true;
      smsFails = 0;
      onSms = undefined;
      notificationDown = false;
      sent.length = 0;
      logs = [];
      for (const level of ['log', 'warn', 'error', 'debug'] as const)
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((line: unknown) => void logs.push(String(line)));
      await sources.identity.query(
        'TRUNCATE identity.verification_code, identity.otp_state, identity.outbox_event',
      );
      await sources.notification.query(
        `TRUNCATE notification.back_in_stock_subscription, notification.processed_event,
                  notification.notification_delivery, notification.notification CASCADE`,
      );
      await sources.inventory.query('TRUNCATE inventory.outbox_event');
      productId = await makeProduct(`Tugagan tovar ${++seq}`);
    });
    afterEach(() => jest.restoreAllMocks());

    it('sukutda o‘chiq: holat ochiq API da, yo‘llar 503 `BACK_IN_STOCK_DISABLED`, SMS ham, yozuv ham yo‘q', async () => {
      for (const value of [undefined, '', 'off', 'false']) {
        if (value === undefined) delete env[BACK_IN_STOCK_ENABLED_ENV];
        else env[BACK_IN_STOCK_ENABLED_ENV] = value;
        expect((await call('GET', back)).body.data).toEqual({ enabled: false });
        for (const [path, body] of [
          [`${back}/code`, { phone: PHONE, productId }],
          [back, { phone: PHONE, productId, code: '123456' }],
        ] as const) {
          const response = await call('POST', path, body);
          expect(response).toMatchObject({
            status: 503,
            body: { errorCode: 'BACK_IN_STOCK_DISABLED' },
          });
        }
      }
      expect(sent).toEqual([]);
      expect(await rows()).toEqual([]);
      env[BACK_IN_STOCK_ENABLED_ENV] = 'on';
      expect((await call('GET', back)).body.data).toEqual({ enabled: true });
    });

    it('TC2: tugagan mahsulotga obuna → postavka qabul qilindi → bitta SMS; raqam bazadan va logdan yo‘q', async () => {
      await subscribe(productId);
      expect(codeSms()).toHaveLength(1);
      expect(await rows()).toEqual([
        { productId, phone: PHONE, status: 'ACTIVE' },
      ]);
      await subscriptions.sweep(); // hali tugagan
      expect(stockSms()).toEqual([]);

      await receive(productId);
      expect(await restockEvents()).toEqual([[await variantOf(productId)]]);
      await relay();
      expect(stockSms()).toEqual([
        {
          recipient: PHONE,
          body: expect.stringContaining(`«Tugagan tovar ${seq}» yana sotuvda`),
        },
      ]);
      expect(await rows()).toEqual([
        { productId, phone: null, status: 'NOTIFIED' },
      ]);
      await subscriptions.sweep();
      expect(stockSms()).toHaveLength(1);
      expect(logs.join('\n')).not.toContain(PHONE.slice(1));
    });

    it('takror va parallel hodisa, qoldiqning tez tugab-qaytishi — baribir bitta SMS', async () => {
      await subscribe(productId);
      await subscribe(productId, OTHER);
      await receive(productId, 1);
      const variantIds = [await variantOf(productId)];
      const event = () =>
        lastValueFrom(
          notificationBus.emit(STOCK_RESTOCKED_EVENT, { variantIds }),
        );
      await Promise.all([
        event(),
        event(),
        event(),
        event(),
        subscriptions.sweep(),
        relay(),
      ]);
      await event();
      // tugadi → qaytdi → tugadi → qaytdi
      for (const delta of [-1, 1, -1, 1]) await adjust(productId, delta);
      expect(await restockEvents()).toHaveLength(3);
      await relay();
      await subscriptions.sweep();
      expect(
        stockSms()
          .map((sms) => sms.recipient)
          .sort(),
      ).toEqual([PHONE, OTHER].sort());
      const [{ n }] = await sources.notification.query(
        `SELECT count(*)::int AS n FROM notification.notification WHERE type = 'back_in_stock'`,
      );
      expect(n).toBe(2);
    });

    it('obuna yopilishi va xabar bitta tranzaksiyada: xabar yozilmasa obuna qoladi, keyin bitta SMS', async () => {
      await subscribe(productId);
      await receive(productId);
      const db = sources.notification;
      await db.query(
        `ALTER TABLE notification.notification_delivery ADD CONSTRAINT be136_fail CHECK (attempts < 0) NOT VALID`,
      );
      try {
        await relay();
        expect(await rows()).toMatchObject([
          { status: 'ACTIVE', phone: PHONE },
        ]);
      } finally {
        await db.query(
          `ALTER TABLE notification.notification_delivery DROP CONSTRAINT be136_fail`,
        );
      }
      expect(stockSms()).toEqual([]);
      await subscriptions.sweep();
      await subscriptions.sweep();
      expect(stockSms()).toHaveLength(1);
      expect(await rows()).toMatchObject([{ status: 'NOTIFIED', phone: null }]);
    });

    /** Navbatdagi boshqa obunalar (raqami ataylab har xil) — partiya 10 tadan yuboriladi. */
    const crowd = (count: number) =>
      sources.notification.query(
        `INSERT INTO notification.back_in_stock_subscription (product_id, phone, token_hash, expires_at)
         SELECT $1, '+99890' || lpad(g::text, 7, '0'), md5(g::text) || md5(g::text), now() + interval '1 day'
           FROM generate_series(1, $2::int) g`,
        [productId, count],
      );

    it('yuborish davomida bekor qilgan mijozga SMS ketmaydi', async () => {
      // ID lar 95…105: navbat son bo‘yicha (matn bo‘yicha «100» «95» dan oldin turardi) — oxirgi obuna 2-partiyada
      await sources.notification.query(
        `SELECT setval(pg_get_serial_sequence('notification.back_in_stock_subscription', 'id'), 94)`,
      );
      await crowd(10);
      const token = await subscribe(productId);
      await receive(productId);
      onSms = async () => {
        onSms = undefined;
        await call('POST', `${back}/unsubscribe`, { token });
      };
      await relay();
      expect(stockSms()).toHaveLength(10);
      expect(stockSms().map((sms) => sms.recipient)).not.toContain(PHONE);
      expect((await rows()).at(-1)).toMatchObject({ status: 'CANCELLED' });
    });

    it('yuborish davomida 18:00 bo‘lsa yoki provayder ishlamay qolsa — qolgan obunalar sarflanmaydi', async () => {
      const active = async () =>
        (await rows()).filter((row) => row.status === 'ACTIVE').length;
      await crowd(25);
      await receive(productId);
      let count = 0;
      onSms = () => {
        if (++count === 10) notifications.clock = () => EVENING;
      };
      await relay();
      expect([stockSms().length, await active()]).toEqual([10, 15]);

      onSms = undefined;
      notifications.clock = () => NOON;
      smsFails = Infinity;
      await subscriptions.sweep();
      await subscriptions.sweep(); // hali qayta urinishda — yangi obuna olinmaydi
      expect([stockSms().length, await active()]).toEqual([10, 5]);

      smsFails = 0;
      await subscriptions.sweep();
      expect(await active()).toBe(5);
      await sources.notification.query(
        `UPDATE notification.notification_delivery SET next_retry_at = now() WHERE status = 'RETRY'`,
      );
      await notifications.retryDue();
      await subscriptions.sweep();
      expect(await active()).toBe(0);
      const recipients = stockSms().map((sms) => sms.recipient);
      expect(recipients).toHaveLength(25);
      expect(new Set(recipients).size).toBe(25);
    });

    it('SMS ketgandan keyin takror kelgan tasdiq hodisasi yangi obuna ochmaydi; yangi kod bilan qayta obuna — yana bitta SMS', async () => {
      await subscribe(productId);
      const [{ payload }] = await sources.identity.query(
        `SELECT payload FROM identity.outbox_event WHERE event_type = $1`,
        [BACK_IN_STOCK_CONFIRMED_EVENT],
      );
      await receive(productId, 1);
      await relay();
      await lastValueFrom(
        notificationBus.emit(BACK_IN_STOCK_CONFIRMED_EVENT, payload),
      );
      expect(await rows()).toHaveLength(1);

      await adjust(productId, -1);
      await subscribe(productId);
      await adjust(productId, 1);
      await relay();
      expect(stockSms()).toHaveLength(2);
      expect((await rows()).map((row) => row.status)).toEqual([
        'NOTIFIED',
        'NOTIFIED',
      ]);
    });

    it('faqat to‘g‘ri kod bilan: xato, begona maqsaddagi va ishlatilgan kod obuna ochmaydi', async () => {
      const post = (code: string) =>
        call('POST', back, { phone: PHONE, productId, code });
      expect(await post('123456')).toMatchObject({
        status: 410,
        body: { errorCode: 'OTP_EXPIRED' },
      });
      // kirish kodi (boshqa maqsad) bu yerda ishlamaydi
      const loginCode = await sources.identity.transaction((m) =>
        new OtpGuardService(config).issue(m, PHONE, 'CUSTOMER_LOGIN'),
      );
      expect((await post(loginCode)).status).toBe(410);

      await call('POST', `${back}/code`, { phone: PHONE, productId });
      const right = lastCode(PHONE);
      const wrong = right === '111111' ? '222222' : '111111';
      expect(await post(wrong)).toMatchObject({
        status: 400,
        body: { errorCode: 'OTP_INVALID', attemptsLeft: 2 },
      });
      expect(await rows()).toEqual([]);
      expect((await post(right)).status).toBe(200);
      expect((await post(right)).status).toBe(410);
      expect(await rows()).toHaveLength(1);
      // 3 xato — blok
      await ageCodes();
      await call('POST', `${back}/code`, { phone: PHONE, productId });
      const next = lastCode(PHONE) === '111111' ? '222222' : '111111';
      await post(next);
      await post(next);
      expect(await post(next)).toMatchObject({
        status: 423,
        body: { errorCode: 'OTP_BLOCKED' },
      });
    });

    it('obunasi bor va yo‘q raqamga javob bir xil; raqamga daqiqasiga bitta kod', async () => {
      const token = await subscribe(productId);
      await ageCodes();
      const known = await call('POST', `${back}/code`, {
        phone: PHONE,
        productId,
      });
      const unknown = await call('POST', `${back}/code`, {
        phone: OTHER,
        productId,
      });
      expect(known.body.data).toEqual(unknown.body.data);
      expect(known.status).toBe(unknown.status);
      expect(
        await call('POST', `${back}/code`, { phone: PHONE, productId }),
      ).toMatchObject({ status: 429, body: { errorCode: 'RATE_LIMITED' } });

      // qayta obuna: qator bitta, token o‘sha
      expect(
        (
          await call('POST', back, {
            phone: PHONE,
            productId,
            code: lastCode(PHONE),
          })
        ).body.data.unsubscribeToken,
      ).toBe(token);
      expect(await rows()).toHaveLength(1);
    });

    it('bekor qilish: SMS ketmaydi, raqam o‘chadi; noma’lum token — o‘sha javob; sozlama o‘chiq bo‘lsa ham ishlaydi', async () => {
      const token = await subscribe(productId);
      await subscribe(productId, OTHER);
      delete env[BACK_IN_STOCK_ENABLED_ENV];
      for (const value of [token, token, 'f'.repeat(64)])
        expect(
          await call('POST', `${back}/unsubscribe`, { token: value }),
        ).toMatchObject({ status: 200, body: { data: { subscribed: false } } });
      expect(
        (await call('POST', `${back}/unsubscribe`, { token: 'x' })).status,
      ).toBe(400);
      expect(await rows()).toEqual([
        { productId, phone: null, status: 'CANCELLED' },
        { productId, phone: OTHER, status: 'ACTIVE' },
      ]);
      env[BACK_IN_STOCK_ENABLED_ENV] = 'on';
      await receive(productId);
      await relay();
      expect(stockSms().map((sms) => sms.recipient)).toEqual([OTHER]);
    });

    it('kechqurun qaytdi — SMS yo‘q; 09:00 gacha sotilib ketsa ham yo‘q, omborda bo‘lsa — bitta', async () => {
      await subscribe(productId);
      notifications.clock = () => EVENING;
      await receive(productId, 1);
      await relay();
      await subscriptions.sweep();
      expect(stockSms()).toEqual([]);
      await adjust(productId, -1);
      notifications.clock = () => NOON;
      await subscriptions.sweep();
      expect(stockSms()).toEqual([]);
      expect(await rows()).toMatchObject([{ status: 'ACTIVE' }]);
      await adjust(productId, 1);
      await subscriptions.sweep(); // hodisa hali relayda — tekshiruv ham oladi
      await relay();
      expect(stockSms()).toHaveLength(1);
    });

    it('sotuvdan olingan mahsulot qoldig‘i qaytsa SMS yo‘q; sotuvga qaytgach — tekshiruv yuboradi', async () => {
      await subscribe(productId);
      const block = (value: boolean) =>
        sources.catalog.query(
          `UPDATE catalog.product SET is_blocked = $2 WHERE id = $1`,
          [productId, value],
        );
      await block(true);
      await receive(productId);
      await relay();
      await subscriptions.sweep();
      expect(stockSms()).toEqual([]);
      expect(
        (await call('POST', `${back}/code`, { phone: OTHER, productId }))
          .status,
      ).toBe(404);
      await block(false);
      await subscriptions.sweep();
      expect(stockSms()).toHaveLength(1);
    });

    it('omborda bor mahsulotga — 409 `PRODUCT_IN_STOCK`, yo‘q mahsulotga — 404; kod yuborilmaydi', async () => {
      await receive(productId);
      expect(
        await call('POST', `${back}/code`, { phone: PHONE, productId }),
      ).toMatchObject({ status: 409, body: { errorCode: 'PRODUCT_IN_STOCK' } });
      expect(
        (
          await call('POST', `${back}/code`, {
            phone: PHONE,
            productId: '999999',
          })
        ).status,
      ).toBe(404);
      for (const body of [
        { phone: '901234567', productId },
        { phone: '+998001234567', productId: '0' },
        { phone: PHONE },
      ])
        expect((await call('POST', `${back}/code`, body)).status).toBe(400);
      expect(sent).toEqual([]);
    });

    it('SMS sozlanmagan yoki sozlama o‘chirilgan — obuna sarflanmaydi; provayder xatosida o‘sha SMS qayta uriniladi', async () => {
      await subscribe(productId);
      await receive(productId);
      smsConfigured = false;
      await relay();
      smsConfigured = true;
      env[BACK_IN_STOCK_ENABLED_ENV] = 'off';
      await subscriptions.sweep();
      expect(await rows()).toMatchObject([{ status: 'ACTIVE' }]);
      env[BACK_IN_STOCK_ENABLED_ENV] = 'on';
      smsFails = 1;
      await subscriptions.sweep();
      expect(stockSms()).toEqual([]);
      await sources.notification.query(
        `UPDATE notification.notification_delivery SET next_retry_at = now()`,
      );
      await notifications.retryDue();
      await subscriptions.sweep();
      expect(stockSms()).toHaveLength(1);
    });

    it('muddati tugagan obuna yopiladi va raqami o‘chadi — sozlama o‘chiq bo‘lsa ham', async () => {
      await subscribe(productId);
      await sources.notification.query(
        `UPDATE notification.back_in_stock_subscription SET expires_at = now() - interval '1 second'`,
      );
      await receive(productId);
      await relay();
      delete env[BACK_IN_STOCK_ENABLED_ENV];
      await subscriptions.sweep();
      expect(await rows()).toEqual([
        { productId, phone: null, status: 'EXPIRED' },
      ]);
      expect(stockSms()).toEqual([]);
    });

    it('navbat ishlamay turganda ham obuna yo‘qolmaydi: relay keyin yetkazadi', async () => {
      await call('POST', `${back}/code`, { phone: PHONE, productId });
      const code = lastCode(PHONE);
      notificationDown = true;
      expect(
        (await call('POST', back, { phone: PHONE, productId, code })).status,
      ).toBe(200);
      expect(await rows()).toEqual([]);
      notificationDown = false;
      await identityRelay.relayPending();
      expect(await rows()).toMatchObject([{ phone: PHONE, status: 'ACTIVE' }]);
      expect(logs.join('\n')).not.toContain(PHONE.slice(1));
    });

    it('ombor hodisasi faqat qoldiq 0 dan ko‘tarilganda: tuzatish, band bekor bo‘lishi; muddati yaqin partiya — yo‘q', async () => {
      const variantId = await variantOf(productId);
      await receive(productId, 2); // 0 → 2
      await receive(productId, 3); // 2 → 5
      await adjust(productId, 1); // 5 → 6
      expect(await restockEvents()).toEqual([[variantId]]);
      const reserve = (orderRef: string, quantity: number) =>
        inventory.reserveAvailable({
          orderRef,
          items: [{ variantId, quantity }],
          idempotencyKey: `be136-${orderRef}`,
        });
      await reserve(`8${seq}1`, 6); // bo‘sh qoldiq 0
      await inventory.release({
        orderRef: `8${seq}1`,
        idempotencyKey: `be136-release-${seq}`,
      }); // 0 → 6
      expect(await restockEvents()).toHaveLength(2);

      const other = await makeProduct(`Muddatli ${seq}`);
      const soon = new Date(Date.now() + 10 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      await receive(other, 4, soon); // sotuvga yaroqsiz partiya
      expect(await restockEvents()).toHaveLength(2);
    });
  });
});
