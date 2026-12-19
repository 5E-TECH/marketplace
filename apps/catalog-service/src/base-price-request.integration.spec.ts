import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  BASE_PRICE_REVIEWED_EVENT,
  BasePriceRequestStatus,
  PriceStatus,
  ProductStatus,
  ShopStatus,
} from '@app/common';
import { BasePriceRequestService } from './base-price-request.service';
import { CatalogOfferService } from './catalog-offer.service';
import { CATALOG_DB } from './database';
import { Category } from './entities/category.entity';
import { Creative } from './entities/creative.entity';
import {
  BannedItem,
  ModerationCheckItem,
} from './entities/moderation-rules.entity';
import { Product } from './entities/product.entity';
import { ProductVariant } from './entities/product-variant.entity';
import {
  ElchiTariffEntity,
  PriceDecision,
  PricePolicy,
} from './entities/pricing.entity';
import { Shop } from './entities/shop.entity';
import { CreativeService } from './creative.service';
import { ModerationRulesService } from './moderation-rules.service';
import { PricingService } from './pricing.service';
import { ProductService } from './product.service';
import { WholesalerService } from './wholesaler.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** catalog sxemasiga tegadigan spec’lar bilan bir xil qulf (ketma-ket). */
const CATALOG_SCHEMA_TEST_LOCK = 2_304_004;

const OWNER_A = '7001';
const OWNER_B = '7002';
const ADMIN = '5';
const REASON = 'Yetkazib beruvchi narxi 7% oshdi';

/** 400 javobidagi `details[].field` lar. */
async function fieldsOf(promise: Promise<unknown>): Promise<string[]> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(BadRequestException);
  const body = (error as HttpException).getResponse() as {
    details?: Array<{ field: string }>;
  };
  return (body.details ?? []).map((d) => d.field);
}

/**
 * BE-100 (TZ 6.9 OPT-6, 6.13 NRX-6, NRX-10) haqiqiy PostgreSQL da, hamma catalog migratsiyasi bilan (global narx
 * sukuti va Elchi tarifi migratsiyadan; mahsulot — 2.3 jadvali: B 140 000, A 65 000, 450 g, tasdiqlangan 262 000).
 * TC1: 140 000 → 150 000 tasdiqlandi — yangi buyurtma nusxasi yangi narxda, avvalgisi o‘zgarmagan; TC2: qizil — 400;
 * TC3: rad sababsiz — 400; TC4: boshqa optovik mahsuloti — 403; takroriy ochiq so‘rov — 409.
 */
describeWithPostgres('BE-100 bazaviy narx so‘rovi (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let pricing: PricingService;
  let offers: CatalogOfferService;
  let products: ProductService;
  let svc: BasePriceRequestService;
  let shopA: string;
  let productA: string;
  let productB: string;

  const outbox = async (eventType: string) =>
    (
      (await ds.query(
        `SELECT payload FROM catalog.outbox_event WHERE event_type = $1 ORDER BY id`,
        [eventType],
      )) as Array<{ payload: Record<string, unknown> }>
    ).map((row) => row.payload);
  const productRow = (id: string) =>
    ds.getRepository(Product).findOneByOrFail({ id });
  const requestRows = async (productId: string) =>
    (await ds.query(
      `SELECT id::text, status, current_base_price::int AS "current", new_base_price::int AS "next",
              decided_by::text AS "decidedBy", decision_note AS "note", price_decision_id::text AS "decisionId"
         FROM catalog.base_price_request WHERE product_id = $1 ORDER BY id`,
      [productId],
    )) as Array<Record<string, unknown>>;
  const newProduct = async (shopId: string, name: string) => {
    const p = await products.adminCreate(shopId, {
      wholesalerId: shopId,
      name,
      imageUrl: 'https://cdn.example.com/q.jpg',
      basePrice: 140_000,
      affiliateFee: 65_000,
      weightGrams: 450,
      lengthMm: 200,
      widthMm: 120,
      heightMm: 80,
      mxikCode: '08517001001000000',
      packageCode: '1500012',
    });
    await products.adminApprove(String(p.id), undefined, []);
    await pricing.decide(String(p.id), ADMIN, { price: 262_000 });
    return String(p.id);
  };
  const request = (productId: string, newBasePrice: number, over = {}) =>
    svc.request({
      ownerUserId: OWNER_A,
      productId,
      dto: { newBasePrice, reason: REASON, ...over },
    });

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    lock = new Client({ connectionString: url });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [CATALOG_SCHEMA_TEST_LOCK]);
    await lock.query('DROP SCHEMA IF EXISTS catalog CASCADE');
    await lock.query('CREATE SCHEMA catalog');
    ds = await new DataSource({
      type: 'postgres',
      url,
      schema: 'catalog',
      entities: CATALOG_DB.entities as never,
      migrations: CATALOG_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    const quiet = { emit: () => of(undefined) } as never;
    pricing = new PricingService(
      ds.getRepository(Product),
      ds.getRepository(PricePolicy),
      ds.getRepository(ElchiTariffEntity),
      ds.getRepository(PriceDecision),
    );
    offers = new CatalogOfferService(
      ds.getRepository(Product),
      pricing,
      ds.getRepository(ProductVariant),
      { send: () => of({}) } as never, // qoldiq — BE-16 testida
      new CreativeService(
        ds.getRepository(Creative),
        ds.getRepository(Product),
      ),
    );
    products = new ProductService(
      ds.getRepository(Product),
      ds.getRepository(Shop),
      ds.getRepository(Category),
      ds.getRepository(ProductVariant),
      quiet,
      quiet,
      new ModerationRulesService(
        ds.getRepository(BannedItem),
        ds.getRepository(ModerationCheckItem),
        ds.getRepository(Category),
      ),
    );
    svc = new BasePriceRequestService(ds, pricing);
    const wholesalers = new WholesalerService(ds.getRepository(Shop));
    const shop = async (tin: string, owner: string) => {
      const w = await wholesalers.create({
        name: `Optovik ${tin}`,
        legalType: 'LEGAL_ENTITY' as never,
        tin,
        bankName: 'Kapitalbank',
        bankAccount: `2020800090012345${tin.slice(-4)}`,
        bankMfo: '01158',
        contractNumber: `K-${tin}`,
        contractDate: '2026-11-20',
      });
      await ds.query(
        'UPDATE catalog.shop SET owner_user_id = $1 WHERE id = $2',
        [owner, w.id],
      );
      return String(w.id);
    };
    shopA = await shop('305123456', OWNER_A);
    const shopB = await shop('305123457', OWNER_B);
    productA = await newProduct(shopA, 'Simsiz quloqchin');
    productB = await newProduct(shopB, 'Termos 1 l');
  }, 120_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS catalog CASCADE');
      await ds.destroy();
    }
    await lock?.end();
  });

  it('TC4: boshqa optovik mahsuloti — 403 (oldindan ko‘rish ham), yo‘q mahsulot — 404, so‘rov yozilmaydi', async () => {
    await expect(request(productB, 150_000)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      request(productB, 150_000, { preview: true }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      svc.latest({ ownerUserId: OWNER_A, productId: productB }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(request('999999', 150_000)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    // kabinet egasi bo‘lmagan foydalanuvchi
    await expect(
      svc.request({
        ownerUserId: '7999',
        productId: productA,
        dto: { newBasePrice: 150_000, reason: REASON },
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(await requestRows(productB)).toEqual([]);
  });

  it('oldindan ko‘rish: BE-09 hisobi yangi bazaviy narx bilan, holat rangi joriy mijoz narxida; hech narsa yozilmaydi', async () => {
    const result = await request(productA, 150_000, {
      preview: true,
      reason: undefined,
    });
    expect(result.request).toBeNull();
    expect(result.pricing).toMatchObject({
      productId: productA,
      basePrice: 150_000,
      currentBasePrice: 140_000,
      affiliateFee: 65_000,
      approvedPrice: 262_000,
      priceStatus: PriceStatus.GREEN,
      calculation: {
        basePrice: 150_000,
        recommended: 272_000,
        yellowFrom: 261_379,
        orangeFrom: 246_025,
        deliveryMode: 'PARTIAL',
      },
      // 262 000 yangi bazaviy narxda — sariq (tasdiqlanadi, sababsiz)
      evaluation: { status: PriceStatus.YELLOW, price: 262_000 },
    });
    // optovikka ichki siyosat va yaxlitlanmagan tavsiya berilmaydi (BE-30 qoidasi)
    expect(result.pricing).not.toHaveProperty('params');
    expect(result.pricing).not.toHaveProperty('tariff');
    expect(result.pricing.calculation).not.toHaveProperty(
      'recommendedBaseExact',
    );
    expect(result.pricing.evaluation).not.toHaveProperty('maxAffiliateFee');
    // 170 000 — joriy narx qizilga tushadi (TC2 asosi)
    const red = await request(productA, 170_000, { preview: true });
    expect(red.pricing.evaluation.status).toBe(PriceStatus.RED);
    expect(await requestRows(productA)).toEqual([]);
    await expect(productRow(productA)).resolves.toMatchObject({
      basePrice: 140_000,
    });
  });

  it('tekshiruv: joriy narx bilan bir xil, sababsiz, noto‘g‘ri narx — 400; sotuvda emas — 409', async () => {
    expect(await fieldsOf(request(productA, 140_000))).toEqual([
      'newBasePrice',
    ]);
    expect(
      await fieldsOf(request(productA, 150_000, { reason: '  ' })),
    ).toEqual(['reason']);
    expect(
      await fieldsOf(request(productA, 150_000, { reason: undefined })),
    ).toEqual(['reason']);
    expect(await fieldsOf(request(productA, 0))).toEqual(['newBasePrice']);
    expect(await fieldsOf(request(productA, 1.5))).toEqual(['newBasePrice']);

    const draft = await products.adminCreate(shopA, {
      wholesalerId: shopA,
      name: 'Hali tasdiqlanmagan',
      imageUrl: 'https://cdn.example.com/d.jpg',
      basePrice: 90_000,
      weightGrams: 300,
      lengthMm: 100,
      widthMm: 100,
      heightMm: 100,
    });
    expect(draft.status).toBe(ProductStatus.PENDING_REVIEW);
    await expect(request(String(draft.id), 95_000)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(await requestRows(productA)).toEqual([]);
  });

  it('so‘rov: PENDING, bitta ochiq so‘rov — takrori 409 (bir vaqtda ham); kabinetda oxirgisi; navbatda va hisoblagichda', async () => {
    const created = await request(productA, 150_000);
    expect(created.request).toMatchObject({
      productId: productA,
      status: BasePriceRequestStatus.PENDING,
      currentBasePrice: 140_000,
      newBasePrice: 150_000,
      reason: REASON,
      decidedAt: null,
      decisionNote: null,
    });
    expect(created.pricing.evaluation.status).toBe(PriceStatus.YELLOW);
    // kabinetda xodim ID lari yo‘q
    expect(created.request).not.toHaveProperty('requestedBy');

    await expect(request(productA, 155_000)).rejects.toBeInstanceOf(
      ConflictException,
    );
    // poyga: ikkala so‘rov bir vaqtda — bittasi o‘tadi, ikkinchisi 409 (qisman UNIQUE indeks)
    const other = await newProduct(shopA, 'Powerbank');
    const race = await Promise.allSettled([
      request(other, 150_000),
      request(other, 151_000),
    ]);
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = race.find((r) => r.status === 'rejected');
    expect(failed?.reason).toBeInstanceOf(ConflictException);
    await ds.query(
      `UPDATE catalog.base_price_request SET status = 'REJECTED', decided_by = 5, decided_at = now(),
              decision_note = 'test' WHERE product_id = $1`,
      [other],
    );

    await expect(
      svc.latest({ ownerUserId: OWNER_A, productId: productA }),
    ).resolves.toMatchObject({
      id: created.request!.id,
      status: BasePriceRequestStatus.PENDING,
    });
    await expect(
      svc.latest({ ownerUserId: OWNER_B, productId: productB }),
    ).resolves.toBeNull();

    const queue = await svc.queue();
    expect(queue.items).toEqual([
      expect.objectContaining({
        id: created.request!.id,
        productId: productA,
        productName: 'Simsiz quloqchin',
        wholesalerId: shopA,
        wholesalerName: 'Optovik 305123456',
        requestedBy: OWNER_A,
        approvedPrice: 262_000,
        priceStatus: PriceStatus.GREEN,
        affiliateFee: 65_000,
        pricing: {
          recommended: 272_000,
          yellowFrom: 261_379,
          orangeFrom: 246_025,
          price: 262_000,
          status: PriceStatus.YELLOW,
        },
      }),
    ]);
    const summary = await offers.moderationSummary();
    expect(summary.basePricesPending).toBe(queue.total);
    expect(queue.total).toBe(1);
  });

  it('TC1 (NRX-10): 140 000 → 150 000 tasdiqlandi — yangi narx qarori, yangi buyurtma nusxasi yangi narxda, avvalgisi o‘zgarmagan', async () => {
    const [open] = await requestRows(productA);
    // tasdiqdan oldin yaratilgan buyurtma — checkout shu nusxani buyurtmaga muhrlaydi (BE-18)
    const before = await offers.orderSnapshot(productA, 1, 'CENTER');
    const sealed = structuredClone(before);
    expect(before).toMatchObject({
      basePrice: 140_000,
      approvedPrice: 262_000,
    });

    // admin oldindan ko‘radi — hech narsa yozilmaydi
    const preview = await svc.approve({
      requestId: String(open.id),
      actorId: ADMIN,
      dto: { preview: true },
    });
    expect(preview).toMatchObject({
      decision: null,
      request: { status: BasePriceRequestStatus.PENDING },
      calculation: { basePrice: 150_000, recommended: 272_000 },
      evaluation: { status: PriceStatus.YELLOW, price: 262_000 },
    });
    await expect(productRow(productA)).resolves.toMatchObject({
      basePrice: 140_000,
    });

    const approved = await svc.approve({
      requestId: String(open.id),
      actorId: ADMIN,
      dto: {},
    });
    expect(approved.request).toMatchObject({
      status: BasePriceRequestStatus.APPROVED,
      newBasePrice: 150_000,
    });
    expect(approved.decision).toMatchObject({
      productId: productA,
      basePrice: 150_000,
      price: 262_000,
      affiliateFee: 65_000,
      recommended: 272_000,
      status: PriceStatus.YELLOW,
      decidedBy: ADMIN,
    });
    // javob — qarordan keyingi hisob (`GET /admin/products/:id/pricing` shaklida)
    expect(approved).toMatchObject({
      approvedPrice: 262_000,
      priceStatus: PriceStatus.YELLOW,
      approvalCurrent: true,
      calculation: { basePrice: 150_000 },
    });
    await expect(productRow(productA)).resolves.toMatchObject({
      basePrice: 150_000,
      approvedPrice: 262_000,
      price: 262_000,
      priceStatus: PriceStatus.YELLOW,
    });
    expect(await requestRows(productA)).toEqual([
      expect.objectContaining({
        status: 'APPROVED',
        decidedBy: ADMIN,
        decisionId: approved.decision!.id,
      }),
    ]);
    const history = await pricing.history(productA);
    expect(history[0]).toMatchObject({
      id: approved.decision!.id,
      basePrice: 150_000,
    });
    expect(history[1]).toMatchObject({ basePrice: 140_000 });

    // yangi buyurtma — yangi bazaviy narx bilan; avvalgi nusxa (buyurtmada) o‘zgarmagan
    const after = await offers.orderSnapshot(productA, 1, 'CENTER');
    expect(after).toMatchObject({
      basePrice: 150_000,
      approvedPrice: 262_000,
      cpaAvailable: true,
    });
    expect(before).toEqual(sealed);
    expect(before!.basePrice).toBe(140_000);
    // offer sotuvda qoladi (tasdiq joriy)
    await expect(offers.get(productA)).resolves.toMatchObject({
      approvedPrice: 262_000,
    });

    // BE-68: qaror xabari shu tranzaksiyada outboxda, eventId bilan; sariq — superadminga xabar yo‘q
    expect(await outbox(BASE_PRICE_REVIEWED_EVENT)).toEqual([
      expect.objectContaining({
        eventId: `base-price-request:${open.id}`,
        requestId: String(open.id),
        productId: productA,
        productName: 'Simsiz quloqchin',
        wholesalerId: shopA,
        ownerUserId: OWNER_A,
        decision: 'APPROVED',
        currentBasePrice: 140_000,
        newBasePrice: 150_000,
        previousApprovedPrice: 262_000,
        approvedPrice: 262_000,
      }),
    ]);
    expect(await outbox('price.decision.orange')).toEqual([]);

    // yopilgan so‘rovga qayta qaror — 409
    await expect(
      svc.approve({ requestId: String(open.id), actorId: ADMIN, dto: {} }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      svc.reject({
        requestId: String(open.id),
        actorId: ADMIN,
        dto: { reason: 'Kech' },
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect((await svc.queue()).total).toBe(0);
  });

  it('TC2: yangi bazaviy narxda qizil — tasdiq 400, hech narsa o‘zgarmaydi; to‘q sariq — sabab majburiy, superadminga xabar', async () => {
    const { request: open } = await request(productA, 170_000);
    const decisions = (await pricing.history(productA)).length;
    // sukut — joriy mijoz narxi 262 000: 170 000 da qizil
    const error = await svc
      .approve({ requestId: open!.id, actorId: ADMIN, dto: {} })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as HttpException).getResponse()).toMatchObject({
      details: [{ field: 'price', error: 'Eng kam narx 266418' }],
    });
    // admin aniq qizil narx bersa ham
    await expect(
      svc.approve({
        requestId: open!.id,
        actorId: ADMIN,
        dto: { price: 266_000, reason: 'Pilot' },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(productRow(productA)).resolves.toMatchObject({
      basePrice: 150_000,
      approvedPrice: 262_000,
    });
    expect((await pricing.history(productA)).length).toBe(decisions);
    expect(
      await svc.latest({ ownerUserId: OWNER_A, productId: productA }),
    ).toMatchObject({ status: BasePriceRequestStatus.PENDING });
    // oldindan ko‘rishda qizil ko‘rinadi
    await expect(
      svc.approve({
        requestId: open!.id,
        actorId: ADMIN,
        dto: { preview: true },
      }),
    ).resolves.toMatchObject({
      decision: null,
      evaluation: { status: PriceStatus.RED },
    });

    // to‘q sariq (266 418 ≤ narx < 281 772): sababsiz — 400, sabab bilan — saqlanadi va superadminga xabar
    await expect(
      svc.approve({
        requestId: open!.id,
        actorId: ADMIN,
        dto: { price: 270_000 },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    const orange = await svc.approve({
      requestId: open!.id,
      actorId: ADMIN,
      dto: { price: 270_000, reason: 'Raqobatchi narxi past' },
    });
    expect(orange.decision).toMatchObject({
      status: PriceStatus.ORANGE,
      price: 270_000,
      basePrice: 170_000,
      reason: 'Raqobatchi narxi past',
    });
    expect(orange.request.decisionNote).toBe('Raqobatchi narxi past');
    expect(await outbox('price.decision.orange')).toEqual([
      expect.objectContaining({
        eventId: `price-decision:${orange.decision!.id}`,
        productId: productA,
        price: 270_000,
      }),
    ]);
    expect((await outbox(BASE_PRICE_REVIEWED_EVENT)).pop()).toMatchObject({
      decision: 'APPROVED',
      previousApprovedPrice: 262_000,
      approvedPrice: 270_000,
    });
    await expect(productRow(productA)).resolves.toMatchObject({
      basePrice: 170_000,
      approvedPrice: 270_000,
      priceStatus: PriceStatus.ORANGE,
    });
  });

  it('TC3: rad sababsiz — 400; sabab bilan — REJECTED, narx o‘zgarmaydi, optovikka xabar; keyin yangi so‘rov mumkin', async () => {
    const { request: open } = await request(productA, 160_000);
    for (const reason of [undefined, '', '   ', 'ok'])
      expect(
        await fieldsOf(
          svc.reject({
            requestId: open!.id,
            actorId: ADMIN,
            dto: { reason } as never,
          }),
        ),
      ).toEqual(['reason']);
    const rejected = await svc.reject({
      requestId: open!.id,
      actorId: ADMIN,
      dto: { reason: '  Narx oshishi hujjat bilan tasdiqlanmagan ' },
    });
    expect(rejected).toMatchObject({
      status: BasePriceRequestStatus.REJECTED,
      decisionNote: 'Narx oshishi hujjat bilan tasdiqlanmagan',
    });
    expect(rejected.decidedAt).not.toBeNull();
    await expect(productRow(productA)).resolves.toMatchObject({
      basePrice: 170_000,
      approvedPrice: 270_000,
    });
    await expect(
      svc.latest({ ownerUserId: OWNER_A, productId: productA }),
    ).resolves.toMatchObject({
      id: open!.id,
      status: BasePriceRequestStatus.REJECTED,
      decisionNote: 'Narx oshishi hujjat bilan tasdiqlanmagan',
    });
    expect((await outbox(BASE_PRICE_REVIEWED_EVENT)).pop()).toMatchObject({
      eventId: `base-price-request:${open!.id}`,
      decision: 'REJECTED',
      note: 'Narx oshishi hujjat bilan tasdiqlanmagan',
      previousApprovedPrice: 270_000,
      approvedPrice: 270_000,
    });
    // yo‘q so‘rov — 404
    await expect(
      svc.reject({
        requestId: '999999',
        actorId: ADMIN,
        dto: { reason: 'Yo‘q' },
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    // rad etilgandan keyin yangi so‘rov ochiladi
    await expect(request(productA, 160_000)).resolves.toMatchObject({
      request: { status: BasePriceRequestStatus.PENDING },
    });
  });

  it('so‘rovdan keyin bazaviy narx boshqa yo‘l bilan o‘zgargan — tasdiq 409 (admin tuzatishi yo‘qolmaydi); optovik to‘xtatilgan — 403', async () => {
    const open = (await requestRows(productA)).find(
      (row) => row.status === 'PENDING',
    )!;
    expect(open).toMatchObject({ current: 170_000, next: 160_000 });
    await ds.query(
      'UPDATE catalog.product SET base_price = 165000 WHERE id = $1',
      [productA],
    );
    await expect(
      svc.approve({ requestId: String(open.id), actorId: ADMIN, dto: {} }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(productRow(productA)).resolves.toMatchObject({
      basePrice: 165_000,
    });
    await svc.reject({
      requestId: String(open.id),
      actorId: ADMIN,
      dto: { reason: 'Bazaviy narx admin tomonidan yangilangan' },
    });

    await ds.query('UPDATE catalog.shop SET status = $1 WHERE id = $2', [
      ShopStatus.SUSPENDED,
      shopA,
    ]);
    await expect(request(productA, 170_000)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await ds.query('UPDATE catalog.shop SET status = $1 WHERE id = $2', [
      ShopStatus.ACTIVE,
      shopA,
    ]);
  });

  it('bazada: ochiq so‘rov ikkinchisi va sababsiz rad CHECK/UNIQUE bilan ham to‘xtaydi', async () => {
    const shopB = String(
      (await ds.getRepository(Product).findOneByOrFail({ id: productB }))
        .shopId,
    );
    const insert = (status: string) =>
      ds.query(
        `INSERT INTO catalog.base_price_request
           (product_id, shop_id, status, current_base_price, new_base_price, reason, requested_by)
         VALUES ($1, $2, $3, 140000, 150000, 'Sabab', $4)`,
        [productB, shopB, status, OWNER_B],
      );
    await insert('PENDING');
    await expect(insert('PENDING')).rejects.toThrow(
      /uq_catalog_base_price_request_open/,
    );
    await expect(
      ds.query(
        `UPDATE catalog.base_price_request SET status = 'REJECTED', decided_by = 5, decided_at = now()
          WHERE product_id = $1`,
        [productB],
      ),
    ).rejects.toThrow(/chk_catalog_bpr_rejected_note/);
    await expect(
      ds.query(
        `UPDATE catalog.base_price_request SET status = 'APPROVED', decided_by = 5, decided_at = now()
          WHERE product_id = $1`,
        [productB],
      ),
    ).rejects.toThrow(/chk_catalog_bpr_approved_decision/);
  });
});
