import { BadRequestException } from '@nestjs/common';
import { Client } from 'pg';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  DeliveryDisplayMode,
  CreativeType,
  OutboxEvent,
  OutboxService,
  PriceStatus,
} from '@app/common';
import { CatalogOutboxRelayService } from './catalog-outbox-relay.service';
import { CATALOG_DB } from './database';
import { Category } from './entities/category.entity';
import { Product } from './entities/product.entity';
import { ProductVariant } from './entities/product-variant.entity';
import { Shop } from './entities/shop.entity';
import {
  ElchiTariffEntity,
  PriceDecision,
  PricePolicy,
  PricePolicyScope,
} from './entities/pricing.entity';
import { CatalogOfferService } from './catalog-offer.service';
import { CreativeService } from './creative.service';
import { Creative } from './entities/creative.entity';
import { PricingService } from './pricing.service';
import { ProductService } from './product.service';
import { ModerationRulesService } from './moderation-rules.service';
import {
  BannedItem,
  ModerationCheckItem,
} from './entities/moderation-rules.entity';
import { WholesalerService } from './wholesaler.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** banner va wholesaler-cpa spec’lari bilan bir xil: catalog sxemasiga tegadigan spec’lar ketma-ket. */
const CATALOG_SCHEMA_TEST_LOCK = 2_304_004;

/**
 * BE-09 haqiqiy PostgreSQL da, hamma catalog migratsiyasi bilan (global sukut va Elchi tarifi migratsiyadan):
 * hisob (TC1, TC2), narx qarori va holatlar (TC3), NRX-13 (TC4), ko‘rinadigan yetkazish tarifdan oshmaydi (TC5),
 * bozor narxi (TC6), offer maydonlari va yetkazish narxi.
 */
describeWithPostgres('BE-09 narx kalkulyatori (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let pricing: PricingService;
  let offers: CatalogOfferService;
  let creatives: CreativeService;
  let productId: string;
  /** BE-68: hodisalar outbox jadvalidan (yuborishni relay qiladi). */
  const outboxed = async () =>
    (
      (await ds.query(
        `SELECT event_type AS "eventType", payload, status FROM catalog.outbox_event ORDER BY id`,
      )) as Array<{ eventType: string; payload: unknown; status: string }>
    ).map((e) => [e.eventType, e.payload, e.status]);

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
    const quiet = {
      emit: () => ({
        subscribe: (o: { complete?: () => void }) => o.complete?.(),
      }),
    } as never;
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
      (creatives = new CreativeService(
        ds.getRepository(Creative),
        ds.getRepository(Product),
      )),
    );
    const wholesalers = new WholesalerService(ds.getRepository(Shop));
    const products = new ProductService(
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
    const w = await wholesalers.create({
      name: 'Gadget Trade MChJ',
      legalType: 'LEGAL_ENTITY' as never,
      tin: '305123456',
      bankName: 'Kapitalbank',
      bankAccount: '20208000900123456001',
      bankMfo: '01158',
      contractNumber: 'K-2026/014',
      contractDate: '2026-11-20',
    });
    const p = await products.adminCreate(w.id, {
      wholesalerId: w.id,
      name: 'Simsiz quloqchin',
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
    productId = String(p.id);
    await products.adminApprove(productId, undefined, []);
  });

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS catalog CASCADE');
      await ds.destroy();
    }
    await lock?.end();
  });

  it('TC1/TC2: global sukut (qisman) — tavsiya 262 000 (251 000 + 11 000), zararsizlik 240 561, chegara 225 206; yetkazish 30 000, Elchi 40 000', async () => {
    const view = await pricing.calculate(productId);
    expect(view.calculation).toMatchObject({
      recommendedBase: 251_000,
      recommended: 262_000,
      breakevenBase: 240_561,
      hardFloorBase: 225_206,
      delivery: { tariffCenter: 40_000, visibleCenter: 30_000, hidden: 10_000 },
    });
    expect(view.evaluation.status).toBe(PriceStatus.GREEN);
    // narx tasdiqlanmaguncha offer sotuvchiga ochilmaydi
    await expect(offers.get(productId)).resolves.toMatchObject({
      approvedPrice: null,
      centerDeliveryFee: 30_000,
      addressDeliveryFee: 50_000,
    });
  });

  it('TC3: 230 000 — qizil, saqlanmaydi; 245 000 — sababsiz saqlanmaydi, sabab bilan saqlanadi va superadminga xabar', async () => {
    await expect(
      pricing.decide(productId, '7', { price: 230_000 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pricing.decide(productId, '7', { price: 245_000 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(pricing.history(productId)).resolves.toEqual([]);

    const orange = await pricing.decide(productId, '7', {
      price: 245_000,
      reason: 'Raqobatchi narxi past',
    });
    expect(orange.decision).toMatchObject({
      status: PriceStatus.ORANGE,
      price: 245_000,
      reason: 'Raqobatchi narxi past',
      decidedBy: '7',
    });
    // FE-13: javob — qarordan keyingi holat
    expect(orange).toMatchObject({
      approvedPrice: 245_000,
      priceStatus: PriceStatus.ORANGE,
      approvalCurrent: true,
    });
    // TC4 (NRX-13): zararsiz sotuvchi haqi
    expect(orange.evaluation.safeAffiliateFee).toBe(58_936);
    // BE-68: xabar qaror bilan bitta tranzaksiyada outboxga, eventId bilan (relay yuboradi)
    expect(await outboxed()).toEqual([
      [
        'price.decision.orange',
        expect.objectContaining({
          eventId: `price-decision:${orange.decision.id}`,
          productId,
          price: 245_000,
          reason: 'Raqobatchi narxi past',
        }),
        'PENDING',
      ],
    ]);
  });

  it('BE-68 TC4: to‘q sariq narx tasdiqlandi, notification-service navbati ishlamaydi — hodisa kutadi, qaytgach bir marta ketadi', async () => {
    const outbox = new OutboxService(ds.getRepository(OutboxEvent));
    const down = {
      emit: jest.fn(() => throwError(() => new Error('RMQ uzilgan'))),
    };
    await expect(
      new CatalogOutboxRelayService(outbox, down as never).relayPending(),
    ).resolves.toBe(0);
    expect((await outboxed()).map(([, , status]) => status)).toEqual([
      'PENDING',
    ]);

    const up = { emit: jest.fn(() => of(undefined)) };
    const relay = new CatalogOutboxRelayService(outbox, up as never);
    await expect(relay.relayPending()).resolves.toBe(1);
    const [[, payload]] = await outboxed();
    expect(up.emit).toHaveBeenCalledWith('price.decision.orange', payload);
    expect(payload).toMatchObject({
      eventId: expect.stringMatching(/^price-decision:\d+$/),
    });
    expect((await outboxed()).map(([, , status]) => status)).toEqual([
      'PROCESSED',
    ]);
    // yuborilgani qayta ketmaydi
    await expect(relay.relayPending()).resolves.toBe(0);
    expect(up.emit).toHaveBeenCalledTimes(1);
  });

  it('sariq va yashil saqlanadi (javob — qarordan keyingi holat); offerda tasdiqlangan narx va ustama chegarasi (NRX-4); tarix — kim, qachon, holat', async () => {
    const yellow = await pricing.decide(productId, '8', { price: 255_000 });
    expect(yellow.decision.status).toBe(PriceStatus.YELLOW);
    expect(yellow).toMatchObject({
      approvedPrice: 255_000,
      priceStatus: PriceStatus.YELLOW,
      approvalCurrent: true,
    });
    const green = await pricing.decide(productId, '8', { price: 262_000 });
    expect(green.decision.status).toBe(PriceStatus.GREEN);
    // QA (FE-13): ikkinchi qarorda eski kod oldingi YELLOW / 255 000 ni qaytarardi
    expect(green).toMatchObject({
      approvedPrice: 262_000,
      priceStatus: PriceStatus.GREEN,
      approvalCurrent: true,
      maxSalePrice: 287_000,
    });
    const { decision: _decision, ...after } = green;
    expect(after).toEqual(await pricing.calculate(productId));
    await expect(offers.get(productId)).resolves.toMatchObject({
      approvedPrice: 262_000,
      maxSalePrice: 287_000,
      cpaAvailable: true,
    });
    const history = await pricing.history(productId);
    expect(history.map((d) => [d.status, d.price, d.decidedBy])).toEqual([
      [PriceStatus.GREEN, 262_000, '8'],
      [PriceStatus.YELLOW, 255_000, '8'],
      [PriceStatus.ORANGE, 245_000, '7'],
    ]);
  });

  it('TC6 (NRX-5): bozor narxi — «mos»/«qimmat», eng yuqori bazaviy narx; summa saqlanadi va ustamani cheklaydi', async () => {
    // «Narx» varag‘i C62/C63 (docs/dizayn/manbalar/p-a1.md 2.2): 285 000 → qimmat, eng yuqori B 134 369
    const dear = await pricing.marketCheck(productId, {
      competitorTotal: 285_000,
      source: '  Uzum Market  ',
    });
    expect(dear).toEqual({
      ourTotal: 292_000,
      competitorTotal: 285_000,
      verdict: 'QIMMAT',
      maxBasePrice: 134_369,
      source: 'Uzum Market',
      checkedAt: expect.any(Date),
    });
    // BE-25 (FE-13): oxirgi tekshiruv hisobda, manbasi bilan; oldindan ko‘rish hech narsani o‘zgartirmaydi
    const view = await pricing.calculate(productId);
    expect(view.market).toEqual(dear);
    await expect(
      pricing.marketCheck(productId, {
        competitorTotal: 400_000,
        preview: true,
      }),
    ).resolves.toMatchObject({
      verdict: 'MOS',
      source: null,
      checkedAt: null,
    });
    await expect(pricing.calculate(productId)).resolves.toMatchObject({
      marketTotal: 285_000,
      market: { competitorTotal: 285_000, source: 'Uzum Market' },
    });
    const ok = await pricing.marketCheck(productId, {
      competitorTotal: 300_000,
    });
    expect(ok).toMatchObject({ verdict: 'MOS', source: null });
    // ustama: jami 300 000 dan oshmaydi → 300 000 − 30 000 = 270 000
    await expect(offers.get(productId)).resolves.toMatchObject({
      maxSalePrice: 270_000,
    });
  });

  it('TC5: ko‘rinadigan yetkazishni 45 000 (tarif 40 000) qilish → rad; 35 000 — saqlanadi va offerga ta’sir qiladi', async () => {
    await expect(
      pricing.setPolicy(
        PricePolicyScope.PRODUCT,
        productId,
        { visibleCenter: 45_000 },
        '1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    const set = await pricing.setPolicy(
      PricePolicyScope.PRODUCT,
      productId,
      { visibleCenter: 35_000 },
      '1',
    );
    expect(set.after).toMatchObject({ visibleCenter: 35_000, kSale70: null });
    await expect(offers.get(productId)).resolves.toMatchObject({
      centerDeliveryFee: 35_000,
    });
    // global darajada bo‘sh qiymat yo‘q
    await expect(
      pricing.setPolicy(PricePolicyScope.GLOBAL, null, { kSale70: null }, '1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('yetkazish narxi (FE-09): 1 dona — ko‘rinadigan; og‘irlik 3 kg dan oshsa tarif farqi qo‘shiladi; eshikkacha', async () => {
    await pricing.setPolicy(
      PricePolicyScope.PRODUCT,
      productId,
      { visibleCenter: null },
      '1',
    );
    const perKg = { perExtraKg: 4_000, baseWeightGrams: 3_000 };
    await expect(pricing.quote(productId, 1, 'CENTER')).resolves.toEqual({
      deliveryFee: 30_000,
      elchiTariff: 40_000,
      // BE-25 (FE-09): rejim, og‘irlik, ikkala yetkazish turi va «base + kg × narx» izohi
      deliveryMode: 'PARTIAL',
      weightGrams: 450,
      deliveryOptions: { CENTER: 30_000, ADDRESS: 50_000 },
      deliveryFormula: { base: 30_000, extraKg: 0, ...perKg },
    });
    // 450 g × 8 = 3 600 g → +1 kg → tarif 44 000; ko‘rinadigan 30 000 + 4 000
    await expect(pricing.quote(productId, 8, 'CENTER')).resolves.toEqual({
      deliveryFee: 34_000,
      elchiTariff: 44_000,
      deliveryMode: 'PARTIAL',
      weightGrams: 3_600,
      deliveryOptions: { CENTER: 34_000, ADDRESS: 54_000 },
      deliveryFormula: { base: 30_000, extraKg: 1, ...perKg },
    });
    await expect(pricing.quote(productId, 1, 'ADDRESS')).resolves.toMatchObject(
      { deliveryFee: 50_000, elchiTariff: 60_000 },
    );
    // BE-25: alohida rejim — Elchi bazasidan; bepul — izoh yo‘q. Formula har doim yetkazish summasiga teng
    const set = (deliveryMode: DeliveryDisplayMode | null) =>
      pricing.setPolicy(
        PricePolicyScope.PRODUCT,
        productId,
        { deliveryMode },
        '1',
      );
    await set(DeliveryDisplayMode.SEPARATE);
    for (const [quantity, kind] of [
      [1, 'CENTER'],
      [9, 'ADDRESS'],
      [20, 'CENTER'],
    ] as const) {
      const quote = await pricing.quote(productId, quantity, kind);
      const formula = quote.deliveryFormula!;
      expect(formula.base + formula.extraKg * formula.perExtraKg).toBe(
        quote.deliveryFee,
      );
      expect(formula.base).toBe(kind === 'ADDRESS' ? 60_000 : 40_000);
    }
    await expect(pricing.calculate(productId)).resolves.toMatchObject({
      params: { deliveryMode: 'SEPARATE', deliveryModeSource: 'PRODUCT' },
    });
    await set(DeliveryDisplayMode.FREE);
    await expect(pricing.quote(productId, 20, 'CENTER')).resolves.toMatchObject(
      { deliveryFee: 0, deliveryMode: 'FREE', deliveryFormula: null },
    );
    await set(null);
    const view = await pricing.calculate(productId);
    expect(view.params).toMatchObject({
      deliveryMode: 'PARTIAL',
      deliveryModeSource: 'GLOBAL',
    });
    expect(view.modes.map((m) => m.mode)).toEqual([
      'SEPARATE',
      'PARTIAL',
      'FREE',
    ]);
    expect(view.modes[1].goodsPrice).toBe(view.calculation.recommended);
  });

  it('BE-25 (FE-09): bir donasi 3 kg dan og‘ir (4,2 kg) mahsulot — uch rejimda formula yetkazish summasiga teng', async () => {
    await ds.query(
      `UPDATE catalog.product SET weight_grams = 4200 WHERE id = $1`,
      [productId],
    );
    const set = (deliveryMode: DeliveryDisplayMode | null) =>
      pricing.setPolicy(
        PricePolicyScope.PRODUCT,
        productId,
        { deliveryMode },
        '1',
      );
    // 4,2 kg → +2 kg (48 000); 2 dona 8,4 kg → +6 kg (64 000); qisman: 48 000 − 18 000 = 30 000 ko‘rinadi
    const expected = {
      SEPARATE: [
        { fee: 48_000, base: 40_000, extraKg: 2 },
        { fee: 64_000, base: 40_000, extraKg: 6 },
      ],
      PARTIAL: [
        { fee: 30_000, base: 30_000, extraKg: 0 },
        { fee: 46_000, base: 30_000, extraKg: 4 },
      ],
    };
    for (const mode of [
      DeliveryDisplayMode.SEPARATE,
      DeliveryDisplayMode.PARTIAL,
    ] as const) {
      await set(mode);
      for (const quantity of [1, 2]) {
        const quote = await pricing.quote(productId, quantity, 'CENTER');
        const want = expected[mode][quantity - 1];
        expect(quote.deliveryFee).toBe(want.fee);
        expect(quote.deliveryFormula).toMatchObject({
          base: want.base,
          extraKg: want.extraKg,
        });
        expect(want.base + want.extraKg * 4_000).toBe(want.fee);
      }
    }
    await set(DeliveryDisplayMode.FREE);
    await expect(pricing.quote(productId, 2, 'CENTER')).resolves.toMatchObject({
      deliveryFee: 0,
      deliveryFormula: null,
    });
    await set(null);
    await ds.query(
      `UPDATE catalog.product SET weight_grams = 450 WHERE id = $1`,
      [productId],
    );
  });

  it('BE-25 (FE-13): narx navbati `pricesPending` bilan bir xil; tasdiqlangan mahsulot chiqmaydi, asosi o‘zgarsa qaytadi', async () => {
    const queue = async () => {
      const [page, summary] = [
        await offers.priceQueue(),
        await offers.moderationSummary(),
      ];
      expect(page.total).toBe(page.items.length);
      expect(page.total).toBe(summary.pricesPending);
      return page.items;
    };
    expect((await queue()).map((i) => i.productId)).not.toContain(productId);
    // rejim bepulga o‘tsa tasdiqlangan 262 000 qizil bo‘ladi — yangi qaror kerak
    await pricing.setPolicy(
      PricePolicyScope.PRODUCT,
      productId,
      { deliveryMode: DeliveryDisplayMode.FREE },
      '1',
    );
    const item = (await queue()).find((i) => i.productId === productId);
    // tasdig‘i eskirgan — asos (rejim) o‘zgargan vaqt, mahsulotning eski sanasi emas
    const [policy] = (await ds.query(
      `SELECT updated_at AS at FROM catalog.price_policy WHERE scope = 'PRODUCT' AND scope_id = $1`,
      [productId],
    )) as Array<{ at: Date }>;
    expect(item!.queuedAt).toBe(new Date(policy.at).toISOString());
    // bozor narxi kiritilishi navbatdagi o‘rnini o‘zgartirmaydi
    const updatedAt = async () =>
      (
        (await ds.query(
          `SELECT updated_at AS at FROM catalog.product WHERE id = $1`,
          [productId],
        )) as Array<{ at: Date }>
      )[0].at.getTime();
    const before = await updatedAt();
    await pricing.marketCheck(productId, { competitorTotal: 300_000 });
    expect(await updatedAt()).toBe(before);
    expect(item).toEqual({
      productId,
      name: expect.any(String),
      shopName: 'Gadget Trade MChJ',
      basePrice: 140_000,
      recommended: 294_000,
      deliveryMode: 'FREE',
      queuedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    await pricing.setPolicy(
      PricePolicyScope.PRODUCT,
      productId,
      { deliveryMode: null },
      '1',
    );
    expect((await queue()).map((i) => i.productId)).not.toContain(productId);
  });

  it('BE-110 (SAYT-5): «takroriy» rejim — haq va reklamasiz + ulush (sinov 3%); sozlama 0 — eski javob', async () => {
    const withShare = (value: string | undefined) =>
      new CatalogOfferService(
        ds.getRepository(Product),
        pricing,
        ds.getRepository(ProductVariant),
        { send: () => of({}) } as never,
        creatives,
        { get: () => value } as never,
      );
    // sukut (sozlama yo‘q yoki 0): `repeat: true` bo‘lsa ham javob o‘zgarmaydi
    for (const value of [undefined, '0']) {
      const plain = await withShare(value).orderSnapshot(
        productId,
        1,
        'CENTER',
        null,
        true,
      );
      expect(plain).not.toHaveProperty('repeat');
      expect(plain!.approvedPrice).toBe(262_000);
    }
    const repeat = await withShare('3').orderSnapshot(
      productId,
      1,
      'CENTER',
      null,
      true,
    );
    // (262 000 − 65 000) / 0.97 → 204 000; ulush ⌊204 000 × 3%⌋ = 6 120; odatiy qatorlar o‘zgarmaydi
    expect(repeat).toMatchObject({
      approvedPrice: 262_000,
      affiliateFee: 65_000,
      repeat: {
        price: 204_000,
        normalPrice: 262_000,
        share: 6_120,
        sharePercent: 3,
        platformService: 204_000 - 140_000 - 6_120 - 12_000 - 11_000,
      },
    });
    // qabul 2: takroriy narx tasdiqlangandan past
    expect(repeat!.repeat!.price).toBeLessThan(repeat!.approvedPrice!);
    // belgisiz so‘rov — `repeat` yo‘q
    expect(
      await withShare('3').orderSnapshot(productId, 1, 'CENTER'),
    ).not.toHaveProperty('repeat');
    // ko‘p tovarli (sayt) yo‘l ham
    const many = await withShare('3').orderSnapshotMany(
      [{ productId, quantity: 1 }],
      'CENTER',
      true,
    );
    expect(many.items[0]!.repeat).toMatchObject({ price: 204_000 });
  });

  it('BE-18: buyurtma narx nusxasi — tasdiqlangan narxdagi taqsimot, variant, optovik; TC5: 4,2 kg → Elchi 48 000', async () => {
    const snapshot = await offers.orderSnapshot(productId, 1, 'CENTER');
    expect(snapshot).toMatchObject({
      productId,
      productName: 'Simsiz quloqchin',
      variantId: expect.any(String),
      wholesalerId: expect.any(String),
      weightGrams: 450,
      cpaAvailable: true,
      withdrawn: false,
      basePrice: 140_000,
      approvedPrice: 262_000,
      affiliateFee: 65_000,
      hiddenDelivery: 11_000,
      // FE-26: eshikkacha bo‘lsa 50 000 (dizayn DZ-05 «markazgacha · eshikkacha bo‘lsa 50 000»)
      delivery: {
        mode: 'PARTIAL',
        shown: 30_000,
        elchiTariff: 40_000,
        shownOther: 50_000,
      },
      // BE-41: chek qatori — kodlar va optovik (komitent) STIR i (`select: false` ustun faqat shu nusxada)
      fiscal: {
        mxikCode: '08517001001000000',
        packageCode: '1500012',
        wholesalerTin: '305123456',
      },
    });
    // to‘rt qator + yashirilgan yetkazish = tasdiqlangan narx (TZ 2.2; platforma xizmati — qoldiq)
    const s = snapshot!;
    expect(
      s.basePrice +
        s.affiliateFee +
        s.callCenterFee +
        s.hiddenDelivery +
        s.platformService,
    ).toBe(262_000);

    await ds
      .getRepository(Product)
      .update({ id: productId }, { weightGrams: 4_200 });
    try {
      await expect(
        offers.orderSnapshot(productId, 1, 'CENTER'),
      ).resolves.toMatchObject({
        weightGrams: 4_200,
        delivery: { elchiTariff: 48_000 },
      });
    } finally {
      await ds
        .getRepository(Product)
        .update({ id: productId }, { weightGrams: 450 });
    }
    await expect(offers.orderSnapshot('999999', 1, 'CENTER')).resolves.toBe(
      null,
    );
  });

  it('BE-102: sinov rejimi — narx yashirilgan yetkazish farqiga suriladi, taqsimot shu rejimda; offer har rejimni beradi', async () => {
    // sukut — qisman: yashirilgan 10 000 → narxda 11 000; bepul: 40 000 → 43 000 (+32 000); alohida: 0 (−11 000)
    const free = await offers.orderSnapshot(
      productId,
      1,
      'CENTER',
      DeliveryDisplayMode.FREE,
    );
    expect(free).toMatchObject({
      approvedPrice: 294_000,
      // taqsimotdagi yashirilgan yetkazish — narxga qo‘shilgan summa (TZ 2.4, NRX-9)
      hiddenDelivery: 43_000,
      delivery: { mode: 'FREE', shown: 0, elchiTariff: 40_000, shownOther: 0 },
    });
    const f = free!;
    expect(
      f.basePrice +
        f.affiliateFee +
        f.callCenterFee +
        f.hiddenDelivery +
        f.platformService,
    ).toBe(294_000);
    await expect(
      offers.orderSnapshot(
        productId,
        1,
        'ADDRESS',
        DeliveryDisplayMode.SEPARATE,
      ),
    ).resolves.toMatchObject({
      approvedPrice: 251_000,
      hiddenDelivery: 0,
      delivery: { mode: 'SEPARATE', shown: 60_000, shownOther: 40_000 },
    });
    // sukut rejimi berilsa — oddiy nusxa bilan bir xil
    await expect(
      offers.orderSnapshot(productId, 1, 'CENTER', DeliveryDisplayMode.PARTIAL),
    ).resolves.toMatchObject({
      approvedPrice: 262_000,
      hiddenDelivery: 11_000,
    });
    const offer = await offers.get(productId);
    expect(offer?.deliveryModes).toEqual({
      SEPARATE: {
        priceAdd: -11_000,
        centerDeliveryFee: 40_000,
        addressDeliveryFee: 60_000,
      },
      PARTIAL: {
        priceAdd: 0,
        centerDeliveryFee: 30_000,
        addressDeliveryFee: 50_000,
      },
      FREE: { priceAdd: 32_000, centerDeliveryFee: 0, addressDeliveryFee: 0 },
    });
    await expect(
      pricing.quote(productId, 1, 'CENTER', DeliveryDisplayMode.FREE),
    ).resolves.toMatchObject({ deliveryFee: 0, deliveryMode: 'FREE' });
  });

  it('BE-34: ko‘p tovarli posilka — har tovar nusxasi, yetkazish jami og‘irlik bo‘yicha (bitta tovar qoidasi bilan bir xil)', async () => {
    // bitta qator — orderSnapshot bilan bir xil
    const one = await offers.orderSnapshotMany(
      [{ productId, quantity: 1 }],
      'CENTER',
    );
    expect(one.delivery).toEqual({
      mode: 'PARTIAL',
      shown: 30_000,
      elchiTariff: 40_000,
      shownOther: 50_000,
    });
    expect(one.items[0]).toMatchObject({ productId, approvedPrice: 262_000 });
    // 450 g × (1 + 7) = 3 600 g → +1 kg → tarif 44 000; ko‘rinadigan 30 000 + 4 000 (quote(8) bilan bir xil)
    const two = await offers.orderSnapshotMany(
      [
        { productId, quantity: 1 },
        { productId, quantity: 7 },
      ],
      'CENTER',
    );
    // tanlanmagan tur (eshikkacha) — o‘sha qoida, bitta tovarda 8 dona bilan bir xil
    const eight = await offers.orderSnapshot(productId, 8, 'ADDRESS');
    expect(two.delivery).toEqual({
      mode: 'PARTIAL',
      shown: 34_000,
      elchiTariff: 44_000,
      shownOther: eight!.delivery.shown,
    });
    expect(eight!.delivery.shownOther).toBe(34_000);
    expect(two.items).toHaveLength(2);
    // BE-41: sayt buyurtmasi ham chek nusxasini oladi — optovik STIR i (`select: false`) bitta tovar yo‘li bilan bir xil;
    // usiz sayt buyurtmasi Elchi’ga chek maydonlarisiz ketadi (QA 2026-11-23)
    const fiscal = {
      mxikCode: '08517001001000000',
      packageCode: '1500012',
      wholesalerTin: '305123456',
    };
    expect(one.items[0]!.fiscal).toEqual(fiscal);
    expect(two.items.map((item) => item!.fiscal)).toEqual([fiscal, fiscal]);
    const single = await offers.orderSnapshot(productId, 1, 'CENTER');
    expect(one.items[0]).toEqual(single);
    // topilmagan mahsulot — null, posilka yetkazishi hisoblanmaydi
    await expect(
      offers.orderSnapshotMany(
        [
          { productId, quantity: 1 },
          { productId: '999999', quantity: 1 },
        ],
        'CENTER',
      ),
    ).resolves.toMatchObject({
      items: [expect.any(Object), null],
      delivery: null,
    });
  });

  it('yashil → sariq (M oshdi, hech kim zarar ko‘rmaydi) — tasdiq saqlanadi; soliq + to‘lov ≥ 50% — 400', async () => {
    await pricing.setPolicy(
      PricePolicyScope.PRODUCT,
      productId,
      { deliveryMode: null },
      '1',
    );
    await pricing.setPolicy(
      PricePolicyScope.GLOBAL,
      null,
      { targetMargin: 10_000 },
      '1',
    );
    await expect(pricing.calculate(productId)).resolves.toMatchObject({
      approvalCurrent: true,
      evaluation: { status: PriceStatus.YELLOW },
    });
    await expect(offers.get(productId)).resolves.toMatchObject({
      approvedPrice: 262_000,
    });
    await pricing.setPolicy(
      PricePolicyScope.GLOBAL,
      null,
      { targetMargin: 9_000 },
      '1',
    );
    await expect(
      pricing.setPolicy(
        PricePolicyScope.GLOBAL,
        null,
        { taxRate: 0.4, paymentRate: 0.2 },
        '1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('asosi o‘zgargan tasdiq: rejim bepulga o‘tsa (262 000 qizil) yoki B oshsa — offer narxi bo‘sh, yangi qaror kerak; qaytsa — tiklanadi', async () => {
    await expect(offers.get(productId)).resolves.toMatchObject({
      approvedPrice: 262_000,
    });
    await pricing.setPolicy(
      PricePolicyScope.PRODUCT,
      productId,
      { deliveryMode: 'FREE' as never },
      '1',
    );
    await expect(offers.get(productId)).resolves.toMatchObject({
      approvedPrice: null,
      maxSalePrice: null,
    });
    await expect(pricing.calculate(productId)).resolves.toMatchObject({
      approvedPrice: 262_000,
      approvalCurrent: false,
    });
    // BE-25 (FE-12): ro‘yxat narxi ham eskirgan tasdiqni ko‘rsatmaydi — bepul rejim tavsiyasi
    const listed = pricing.listPrice(
      await ds.getRepository(Product).findOneByOrFail({ id: productId }),
      await pricing.context(),
    );
    const fresh = await pricing.calculate(productId);
    expect(listed).toEqual({
      customer: fresh.calculation.recommended,
      recommended: true,
      delivery: 0,
      deliveryMode: 'FREE',
    });
    expect(listed!.customer).not.toBe(262_000);
    await pricing.setPolicy(
      PricePolicyScope.PRODUCT,
      productId,
      { deliveryMode: null },
      '1',
    );
    await expect(offers.get(productId)).resolves.toMatchObject({
      approvedPrice: 262_000,
    });
    // tasdiq yana amalda — ro‘yxatda tasdiqlangan narx
    expect(
      pricing.listPrice(
        await ds.getRepository(Product).findOneByOrFail({ id: productId }),
        await pricing.context(),
      ),
    ).toMatchObject({
      customer: 262_000,
      recommended: false,
      delivery: 30_000,
    });
    await ds.query(
      `UPDATE catalog.product SET base_price = 200000 WHERE id = $1`,
      [productId],
    );
    await expect(offers.get(productId)).resolves.toMatchObject({
      approvedPrice: null,
    });
    await ds.query(
      `UPDATE catalog.product SET base_price = 140000 WHERE id = $1`,
      [productId],
    );
  });

  it('eshikkacha summa: markazgacha + eshik qo‘shimchasidan farqli — 400', async () => {
    await expect(
      pricing.setPolicy(
        PricePolicyScope.PRODUCT,
        productId,
        { visibleCenter: 35_000, visibleAddress: 50_000 },
        '1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await pricing.setPolicy(
      PricePolicyScope.PRODUCT,
      productId,
      { visibleCenter: 35_000, visibleAddress: 55_000 },
      '1',
    );
    await expect(offers.get(productId)).resolves.toMatchObject({
      centerDeliveryFee: 35_000,
      addressDeliveryFee: 55_000,
    });
    await pricing.setPolicy(
      PricePolicyScope.PRODUCT,
      productId,
      { visibleCenter: null, visibleAddress: null },
      '1',
    );
  });

  it('NRX-7: yangi Elchi tarifi kuchga kirgach hisob o‘zgaradi, kelajakdagisi — hali yo‘q', async () => {
    await pricing.addTariff(
      {
        centerBase: 45_000,
        baseWeightGrams: 3_000,
        perExtraKg: 4_000,
        addressExtra: 20_000,
        effectiveFrom: new Date(Date.now() + 86_400_000).toISOString(),
      },
      '1',
    );
    await expect(pricing.quote(productId, 1, 'CENTER')).resolves.toMatchObject({
      elchiTariff: 40_000,
    });
    await pricing.addTariff(
      {
        centerBase: 45_000,
        baseWeightGrams: 3_000,
        perExtraKg: 4_000,
        addressExtra: 20_000,
      },
      '1',
    );
    await expect(pricing.quote(productId, 1, 'CENTER')).resolves.toMatchObject({
      elchiTariff: 45_000,
    });
    expect((await pricing.listTariffs()).length).toBe(3);
  });

  it('BE-08: kreativlar — mahsulotga bog‘lanadi, offer ularni tartib bilan beradi; o‘chirilgani chiqadi; chegara 20', async () => {
    const file = (n: number, type: CreativeType) => ({
      objectKey: `creatives/${productId}/0000000${n}-1111-4222-8333-944455556666.${type === CreativeType.VIDEO ? 'mp4' : 'png'}`,
      url: `https://api.elchi.test/media/m/creatives/${productId}/${n}`,
      type,
      mimeType: type === CreativeType.VIDEO ? 'video/mp4' : 'image/png',
      size: type === CreativeType.VIDEO ? 80 * 1024 * 1024 : 2048,
    });
    const video = await creatives.create({
      productId,
      file: file(1, CreativeType.VIDEO),
      actorId: '7',
    });
    const image = await creatives.create({
      productId,
      file: file(2, CreativeType.IMAGE),
      actorId: '7',
    });
    expect(video).toMatchObject({
      type: 'VIDEO',
      size: 80 * 1024 * 1024,
      position: 0,
    });
    expect(image.position).toBe(1);
    // takroriy tasdiq — o‘sha kreativ
    await expect(
      creatives.create({
        productId,
        file: file(1, CreativeType.VIDEO),
        actorId: '7',
      }),
    ).resolves.toMatchObject({ id: video.id });
    // boshqa mahsulot kaliti — rad
    await expect(
      creatives.create({
        productId,
        file: {
          ...file(3, CreativeType.IMAGE),
          objectKey: 'creatives/999/x.png',
        },
        actorId: '7',
      }),
    ).rejects.toThrow('noto‘g‘ri');

    await expect(offers.get(productId)).resolves.toMatchObject({
      creatives: [
        {
          id: video.id,
          type: 'VIDEO',
          url: video.url,
          createdAt: expect.any(String),
        },
        {
          id: image.id,
          type: 'IMAGE',
          url: image.url,
          createdAt: expect.any(String),
        },
      ],
    });
    await expect(creatives.list(productId)).resolves.toHaveLength(2);
    // BE-25 (FE-05): ZIP uchun — fayl kalitlari tartib bilan va mahsulot slug i
    const { slug } = (
      await ds.query(`SELECT slug FROM catalog.product WHERE id = $1`, [
        productId,
      ])
    )[0] as { slug: string };
    await expect(creatives.files(productId)).resolves.toEqual({
      slug,
      files: [
        {
          id: video.id,
          type: 'VIDEO',
          objectKey: file(1, CreativeType.VIDEO).objectKey,
          mimeType: 'video/mp4',
          size: 80 * 1024 * 1024,
          position: 0,
        },
        {
          id: image.id,
          type: 'IMAGE',
          objectKey: file(2, CreativeType.IMAGE).objectKey,
          mimeType: 'image/png',
          size: 2048,
          position: 1,
        },
      ],
    });
    await expect(creatives.files('999999')).rejects.toThrow('topilmadi');
    // gateway tasdiqdan oldin so‘raydi: bor — o‘sha kreativ, yo‘q — null
    await expect(
      creatives.find({
        productId,
        objectKey: file(1, CreativeType.VIDEO).objectKey,
      }),
    ).resolves.toMatchObject({ creative: { id: video.id } });
    await expect(
      creatives.find({
        productId,
        objectKey: file(7, CreativeType.VIDEO).objectKey,
      }),
    ).resolves.toEqual({ creative: null });

    await expect(
      creatives.delete({ productId, creativeId: image.id }),
    ).resolves.toEqual({
      id: image.id,
      objectKey: file(2, CreativeType.IMAGE).objectKey,
      type: CreativeType.IMAGE,
    });
    // o‘chirilgan kreativ fayli qayta tasdiqlanmaydi
    await expect(
      creatives.find({
        productId,
        objectKey: file(2, CreativeType.IMAGE).objectKey,
      }),
    ).rejects.toThrow('o‘chirilgan');
    const after = await offers.list({ productIds: [productId] } as never);
    expect(after.find((o) => o.productId === productId)?.creatives).toEqual([
      {
        id: video.id,
        type: 'VIDEO',
        url: video.url,
        createdAt: expect.any(String),
      },
    ]);

    for (let n = 10; n < 29; n++)
      await creatives.create({
        productId,
        file: file(n, CreativeType.IMAGE),
        actorId: null,
      });
    await expect(
      creatives.create({
        productId,
        file: file(29, CreativeType.IMAGE),
        actorId: null,
      }),
    ).rejects.toThrow('20');
  });
});
