import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  DeliveryDisplayMode,
  TZ_DEFAULT_ELCHI_TARIFF,
  TZ_DEFAULT_PRICING,
} from '@app/common';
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
import {
  BannedItem,
  ModerationCheckItem,
} from './entities/moderation-rules.entity';
import { ModerationRulesService } from './moderation-rules.service';
import { PricingService } from './pricing.service';
import { ProductService } from './product.service';
import { WholesalerService } from './wholesaler.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** pricing, banner va wholesaler-cpa spec’lari bilan bir xil: catalog sxemasiga tegadigan spec’lar ketma-ket. */
const CATALOG_SCHEMA_TEST_LOCK = 2_304_004;

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const COMMENT = 'Superadmin so‘rovi: yangi yildan';
const { GLOBAL } = PricePolicyScope;

/**
 * BE-25 (FE-14 «Sozlamalar», ADM-2) haqiqiy PostgreSQL da, hamma catalog migratsiyasi bilan: §1 narx sozlamasini
 * rejalashtirish (vaqtida kuchga kirishi — narx hisobi, yetkazish va buyurtma nusxasida; NRX-8 shu paytdagi Elchi tarifi
 * bilan; 400/404/409), §2 ta’sir hisobi (BE-09 kalkulyatori, saqlanmaydi), §3 kelgusi Elchi tarifini tuzatish va bekor
 * qilish (404/409/400), o‘tgan sanali yangi tarif — 400 [taklif].
 *
 * «Vaqt o‘tdi» — rejalashtirilgan qator vaqti SQL da o‘tmishga suriladi (kutmasdan, aniq).
 */
describeWithPostgres('BE-25 / FE-14: narx sozlamalari (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let pricing: PricingService;
  let productId: string;

  const global = () =>
    pricing.getPolicy(GLOBAL, null) as unknown as Promise<
      Record<string, unknown> & {
        scheduled: Array<Record<string, unknown>>;
      }
    >;
  const schedule = (
    values: Record<string, unknown>,
    at: number,
    comment: string | null = COMMENT,
  ) =>
    pricing.setPolicy(
      GLOBAL,
      null,
      { ...values, effectiveFrom: iso(at) },
      '1',
      comment,
    );
  /** «Vaqt o‘tdi»: rejalashtirilgan qator endi kuchga kirgan (hozirdan bir lahza oldin — sozlama yozilganidan keyin). */
  const elapse = async (at: number, by = Date.now() - 1) =>
    ds.query(
      `UPDATE catalog.price_policy_schedule SET effective_from = $2 WHERE effective_from = $1`,
      [new Date(at), new Date(by)],
    );
  const product = () =>
    ds.getRepository(Product).findOneByOrFail({ id: productId });
  const addTariff = (centerBase: number, at?: number) =>
    pricing.addTariff(
      {
        ...TZ_DEFAULT_ELCHI_TARIFF,
        centerBase,
        ...(at === undefined ? {} : { effectiveFrom: iso(at) }),
      },
      '1',
    );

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
      tin: '305123457',
      bankName: 'Kapitalbank',
      bankAccount: '20208000900123456002',
      bankMfo: '01158',
      contractNumber: 'K-2026/015',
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
  });

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS catalog CASCADE');
      await ds.destroy();
    }
    await lock?.end();
  });

  // har test TZ sukutidan: global sozlama, faqat boshlang‘ich tarif, rejalashtirilgan yo‘q
  beforeEach(async () => {
    await ds.query('DELETE FROM catalog.price_policy_schedule');
    await ds.query('DELETE FROM catalog.elchi_tariff WHERE id > 1');
    await ds
      .getRepository(PricePolicy)
      .update({ scope: GLOBAL }, { ...TZ_DEFAULT_PRICING });
  });

  describe('§1 rejalashtirish', () => {
    it('kelajak vaqt — hozir o‘zgarmaydi, `scheduled[]` da; vaqti kelgach narx hisobi, yetkazish va buyurtma nusxasi yangi qiymatni oladi', async () => {
      const at = Date.now() + DAY;
      const result = await schedule(
        { targetMargin: 20_000, visibleCenter: 25_000, visibleAddress: 45_000 },
        at,
      );
      // audit: faqat o‘zgargan maydonlar — o‘sha paytgacha amaldagi va yangi
      expect(result).toMatchObject({
        before: {
          targetMargin: 9_000,
          visibleCenter: 30_000,
          visibleAddress: 50_000,
        },
        after: {
          targetMargin: 20_000,
          visibleCenter: 25_000,
          visibleAddress: 45_000,
        },
        effectiveFrom: iso(at),
      });
      const before = await global();
      expect(before).toMatchObject({
        targetMargin: 9_000,
        visibleCenter: 30_000,
      });
      expect(before.scheduled).toEqual([
        {
          values: {
            targetMargin: 20_000,
            visibleCenter: 25_000,
            visibleAddress: 45_000,
          },
          effectiveFrom: iso(at),
          changedBy: '1',
          comment: COMMENT,
          createdAt: expect.any(String),
        },
      ]);
      expect(result.view).toEqual(before);
      await expect(pricing.calculate(productId)).resolves.toMatchObject({
        calculation: {
          recommended: 262_000,
          delivery: { visibleCenter: 30_000 },
        },
      });
      // kontekst kelajak payt uchun — yangi qiymat
      const later = await pricing.context(new Date(at + 1000));
      expect(
        pricing.paramsFor({ id: productId, categoryId: null }, later),
      ).toMatchObject({ targetMargin: 20_000, visibleCenter: 25_000 });

      await elapse(at);
      const after = await global();
      expect(after).toMatchObject({
        targetMargin: 20_000,
        visibleCenter: 25_000,
        visibleAddress: 45_000,
        updatedBy: '1',
        scheduled: [],
      });
      const view = await pricing.calculate(productId);
      expect(view.params).toMatchObject({ targetMargin: 20_000 });
      expect(view.calculation.delivery).toMatchObject({
        visibleCenter: 25_000,
        hidden: 15_000,
      });
      await expect(
        pricing.quote(productId, 1, 'CENTER'),
      ).resolves.toMatchObject({
        deliveryFee: 25_000,
      });
      const order = await pricing.orderPricing(await product(), 1, 'ADDRESS');
      expect(order.delivery).toMatchObject({
        shown: 45_000,
        shownOther: 25_000,
      });
      expect(order.recommendedPrice).toBe(view.calculation.recommended);
      // o‘qish hech narsa yozmaydi: qator hali qo‘llanmagan (keyingi darhol o‘zgarishda yoziladi)
      const [row] = await ds.query(
        'SELECT applied_at FROM catalog.price_policy_schedule',
      );
      expect(row.applied_at).toBeNull();
    });

    it('darhol o‘zgarish vaqti kelgan rejalashtirilganni yo‘qotmaydi va uning ustidan yozadi (`applied_at`)', async () => {
      const at = Date.now() + DAY;
      await schedule({ targetMargin: 20_000, callCenterFee: 13_000 }, at);
      await elapse(at);
      const result = await pricing.setPolicy(
        GLOBAL,
        null,
        { targetMargin: 11_000 },
        '2',
      );
      // «oldin» — effektiv qiymat (rejalashtirilgan kuchga kirgan)
      expect(result.before).toMatchObject({
        targetMargin: 20_000,
        callCenterFee: 13_000,
      });
      expect(result.after).toMatchObject({
        targetMargin: 11_000,
        callCenterFee: 13_000,
        updatedBy: '2',
      });
      await expect(global()).resolves.toMatchObject({
        targetMargin: 11_000,
        callCenterFee: 13_000,
        scheduled: [],
      });
      const [row] = await ds.query(
        'SELECT applied_at FROM catalog.price_policy_schedule',
      );
      expect(row.applied_at).not.toBeNull();
    });

    it('bir nechta rejalashtirilgan — eng yaqini birinchi; har biri o‘z vaqtida; «oldin» — o‘sha paytgacha amaldagi', async () => {
      const first = Date.now() + DAY;
      const second = first + DAY;
      await schedule({ targetMargin: 12_000 }, second);
      const early = await schedule({ targetMargin: 10_000 }, first);
      expect(early.before).toEqual({ targetMargin: 9_000 });
      const third = await schedule({ targetMargin: 15_000 }, second + DAY);
      expect(third.before).toEqual({ targetMargin: 12_000 });
      const { scheduled } = await global();
      expect(scheduled.map((row) => row.effectiveFrom)).toEqual([
        iso(first),
        iso(second),
        iso(second + DAY),
      ]);
      await elapse(first);
      await expect(global()).resolves.toMatchObject({ targetMargin: 10_000 });
      await elapse(second);
      await expect(global()).resolves.toMatchObject({
        targetMargin: 12_000,
        scheduled: [
          expect.objectContaining({ effectiveFrom: iso(second + DAY) }),
        ],
      });
    });

    it('NRX-8: rejalashtirilgan qiymat o‘sha paytdagi Elchi tarifi bilan tekshiriladi', async () => {
      const tariffAt = Date.now() + 2 * DAY;
      await addTariff(45_000, tariffAt);
      // tarif 45 000 kuchga kirgunga qadar markazgacha 43 000 — 40 000 dan oshadi
      await expect(
        schedule(
          { visibleCenter: 43_000, visibleAddress: 63_000 },
          tariffAt - DAY,
        ),
      ).rejects.toThrow(
        'Ko‘rinadigan yetkazish (markazgacha) Elchi tarifidan (40000) oshmaydi',
      );
      // yangi tarif kuchga kirgandan keyin — mumkin
      await expect(
        schedule(
          { visibleCenter: 43_000, visibleAddress: 63_000 },
          tariffAt + DAY,
        ),
      ).resolves.toMatchObject({ after: { visibleCenter: 43_000 } });
      // hozir ham 40 000 dan oshmaydi (darhol)
      await expect(
        pricing.setPolicy(GLOBAL, null, { visibleCenter: 43_000 }, '1'),
      ).rejects.toBeInstanceOf(BadRequestException);
      // qisman rejimda eshikkacha = markazgacha + eshik qo‘shimchasi (o‘sha tarif bilan)
      await expect(
        schedule(
          { visibleCenter: 44_000, visibleAddress: 60_000 },
          tariffAt + 2 * DAY,
        ),
      ).rejects.toThrow(
        'Eshikkacha ko‘rinadigan summa markazgacha + eshik qo‘shimchasi bo‘lishi kerak: 64000',
      );
    });

    it('keyingi rejalashtirilgan yangi qiymat bilan buzilsa — 400 (darhol o‘zgarishda ham)', async () => {
      const at = Date.now() + DAY;
      await schedule({ paymentRate: 0.2 }, at);
      await expect(schedule({ taxRate: 0.35 }, at - 3600_000)).rejects.toThrow(
        /Keyingi rejalashtirilgan sozlama .* 50% dan kam/,
      );
      await expect(
        pricing.setPolicy(GLOBAL, null, { taxRate: 0.35 }, '1'),
      ).rejects.toThrow(/Rejalashtirilgan sozlama .* 50% dan kam/);
      await expect(global()).resolves.toMatchObject({ taxRate: 0.04 });
    });

    it('o‘tgan vaqt — 400; 1 daqiqagacha orqada — darhol; shu vaqtga bor — 409; bo‘sh qiymat — 400; kategoriyada — 400', async () => {
      await expect(
        schedule({ targetMargin: 10_000 }, Date.now() - 5 * 60_000),
      ).rejects.toThrow('Kuchga kirish vaqti o‘tmishda bo‘lmaydi');
      const now = await schedule({ targetMargin: 10_500 }, Date.now() - 5_000);
      expect(now.effectiveFrom).toBeUndefined();
      await expect(global()).resolves.toMatchObject({
        targetMargin: 10_500,
        scheduled: [],
      });
      const at = Date.now() + DAY;
      await schedule({ targetMargin: 11_000 }, at);
      await expect(schedule({ adCost: 52_000 }, at)).rejects.toBeInstanceOf(
        ConflictException,
      );
      await expect(schedule({}, at + 1000)).rejects.toThrow(
        'Rejalashtirish uchun kamida bitta qiymat kerak',
      );
      await expect(schedule({ kSale70: null }, at + 1000)).rejects.toThrow(
        'Global sozlamada kSale70 bo‘sh bo‘lmaydi',
      );
      await expect(
        pricing.setPolicy(
          PricePolicyScope.CATEGORY,
          '5',
          { targetMargin: 10_000, effectiveFrom: iso(at) },
          '1',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('bekor qilish: kelgusi — yozuv qoladi (kim, izoh), ro‘yxatdan chiqadi; qayta yoki kuchga kirgan — 404', async () => {
      const at = Date.now() + DAY;
      await schedule({ targetMargin: 20_000 }, at, 'Rejalashtirdim');
      const cancelled = await pricing.cancelSchedule({
        effectiveFrom: iso(at),
        comment: '  Aksiya bekor bo‘ldi  ',
        actorId: '3',
      });
      expect(cancelled).toEqual({
        values: { targetMargin: 20_000 },
        effectiveFrom: iso(at),
        changedBy: '1',
        comment: 'Rejalashtirdim',
        createdAt: expect.any(String),
      });
      await expect(global()).resolves.toMatchObject({
        targetMargin: 9_000,
        scheduled: [],
      });
      const [row] = await ds.query(
        'SELECT cancelled_by, cancel_comment, cancelled_at FROM catalog.price_policy_schedule',
      );
      expect(row).toMatchObject({
        cancelled_by: '3',
        cancel_comment: 'Aksiya bekor bo‘ldi',
      });
      await expect(
        pricing.cancelSchedule({
          effectiveFrom: iso(at),
          comment: 'Yana bir bor',
          actorId: '3',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
      // bekor qilingan vaqtga qayta rejalashtirish mumkin
      await schedule({ targetMargin: 21_000 }, at);
      const past = Date.now() - 1000;
      await elapse(at, past);
      await expect(
        pricing.cancelSchedule({
          effectiveFrom: iso(past),
          comment: 'Kech qoldim',
          actorId: '3',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(global()).resolves.toMatchObject({ targetMargin: 21_000 });
      await expect(
        pricing.cancelSchedule({
          effectiveFrom: iso(at),
          comment: 'ab',
          actorId: '3',
        }),
      ).rejects.toThrow('Izoh majburiy (3–500 belgi)');
    });
  });

  describe('§2 ta’sir hisobi', () => {
    it('BE-09 kalkulyatori: nazorat qatori (alohida, 3 kg) va qisman rejim (262 000 → ustama bilan 287 000); hech narsa saqlanmaydi', async () => {
      const { items } = await pricing.previewPolicy({
        samples: [
          {
            basePrice: 140_000,
            affiliateFee: 65_000,
            weightGrams: 3_000,
            deliveryMode: DeliveryDisplayMode.SEPARATE,
          },
          { basePrice: 140_000 },
        ],
      });
      expect(items[0]).toMatchObject({
        basePrice: 140_000,
        affiliateFee: 65_000,
        weightGrams: 3_000,
        deliveryMode: DeliveryDisplayMode.SEPARATE,
        calculation: {
          recommended: 251_000,
          recommendedBase: 251_000,
          breakevenBase: 240_561,
          hardFloorBase: 225_206,
          delivery: { tariffCenter: 40_000, visibleCenter: 40_000, hidden: 0 },
        },
      });
      expect(items[0].modes.map((row) => row.mode)).toEqual([
        'SEPARATE',
        'PARTIAL',
        'FREE',
      ]);
      // haq berilmasa — tavsiya (50 420 × 1.29 → 65 000), og‘irlik — 3 kg, rejim — sozlamadagi (qisman)
      expect(items[1]).toMatchObject({
        affiliateFee: 65_000,
        weightGrams: 3_000,
        deliveryMode: DeliveryDisplayMode.PARTIAL,
        calculation: {
          recommended: 262_000,
          maxSalePrice: 287_000,
          delivery: { visibleCenter: 30_000, hiddenPriceAdd: 11_000 },
        },
        evaluation: {
          split: {
            wholesaler: 140_000,
            affiliate: 65_000,
            hiddenDelivery: 11_000,
          },
        },
      });
      expect(items[1].evaluation.platformResult70).toBeGreaterThanOrEqual(
        9_000,
      );
    });

    it('`params` global ustiga (saqlanmaydi): M oshsa tavsiya oshadi; bepul rejim; soliq + to‘lov ≥ 50% — 400; namuna 0 yoki 21 — 400', async () => {
      const base = await pricing.previewPolicy({
        samples: [{ basePrice: 140_000, affiliateFee: 65_000 }],
      });
      const draft = await pricing.previewPolicy({
        params: {
          targetMargin: 20_000,
          deliveryMode: DeliveryDisplayMode.FREE,
        },
        samples: [{ basePrice: 140_000, affiliateFee: 65_000 }],
      });
      expect(draft.items[0].deliveryMode).toBe(DeliveryDisplayMode.FREE);
      expect(draft.items[0].calculation.recommendedBase).toBeGreaterThan(
        base.items[0].calculation.recommendedBase,
      );
      expect(draft.items[0].calculation.delivery.visibleCenter).toBe(0);
      await expect(global()).resolves.toMatchObject({
        targetMargin: 9_000,
        deliveryMode: DeliveryDisplayMode.PARTIAL,
      });
      // rejalashtirilgan ta’siri (FE «kelgusi» kartasi): params — rejalashtirilgan qiymatlar
      await expect(
        pricing.previewPolicy({
          params: { taxRate: 0.4, paymentRate: 0.1 },
          samples: [{ basePrice: 140_000 }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        pricing.previewPolicy({ samples: [] }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        pricing.previewPolicy({
          samples: Array.from({ length: 21 }, () => ({ basePrice: 1 })),
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('vaqti kelgan rejalashtirilgan sozlama — ta’sir hisobining asosi', async () => {
      const at = Date.now() + DAY;
      await schedule({ deliveryMode: DeliveryDisplayMode.SEPARATE }, at);
      const sample = { basePrice: 140_000, affiliateFee: 65_000 };
      await expect(
        pricing.previewPolicy({ samples: [sample] }),
      ).resolves.toMatchObject({
        items: [{ deliveryMode: DeliveryDisplayMode.PARTIAL }],
      });
      await elapse(at);
      await expect(
        pricing.previewPolicy({ samples: [sample] }),
      ).resolves.toMatchObject({
        items: [{ deliveryMode: DeliveryDisplayMode.SEPARATE }],
      });
    });
  });

  describe('§3 kelgusi Elchi tarifi', () => {
    it('tuzatish: qiymat va vaqt o‘zgaradi (kim — `updated_by`); kuchga kirgan — 409; o‘tgan vaqt — 400; yo‘q — 404', async () => {
      const at = Date.now() + DAY;
      const row = await addTariff(45_000, at);
      const result = await pricing.updateTariff(
        String(row.id),
        {
          ...TZ_DEFAULT_ELCHI_TARIFF,
          centerBase: 46_000,
          perExtraKg: 4_500,
          effectiveFrom: iso(at + DAY),
        },
        '7',
      );
      expect(result).toEqual({
        before: expect.objectContaining({
          id: String(row.id),
          centerBase: 45_000,
          perExtraKg: 4_000,
          effectiveFrom: iso(at),
        }),
        after: expect.objectContaining({
          centerBase: 46_000,
          perExtraKg: 4_500,
          effectiveFrom: iso(at + DAY),
        }),
        fields: ['centerBase', 'perExtraKg', 'effectiveFrom'],
      });
      const [list] = await pricing.listTariffs();
      expect(list).toMatchObject({ id: String(row.id), centerBase: 46_000 });
      // ro‘yxat javobida yangi xizmat ustunlari yo‘q
      expect(list.updatedBy).toBeUndefined();
      expect(list.cancelledAt).toBeUndefined();
      const [db] = await ds.query(
        'SELECT updated_by FROM catalog.elchi_tariff WHERE id = $1',
        [row.id],
      );
      expect(db.updated_by).toBe('7');

      await expect(
        pricing.updateTariff(
          String(row.id),
          { ...TZ_DEFAULT_ELCHI_TARIFF, effectiveFrom: iso(Date.now() - 1000) },
          '7',
        ),
      ).rejects.toThrow('Kuchga kirish vaqti kelajakda bo‘lsin');
      await expect(
        pricing.updateTariff(
          '1',
          { ...TZ_DEFAULT_ELCHI_TARIFF, effectiveFrom: iso(at) },
          '7',
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        pricing.updateTariff(
          '999',
          { ...TZ_DEFAULT_ELCHI_TARIFF, effectiveFrom: iso(at) },
          '7',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('bekor qilish: ro‘yxat va hisobdan chiqadi, iz qoladi; qayta — 404; kuchga kirgan — 409', async () => {
      const at = Date.now() + DAY;
      const row = await addTariff(45_000, at);
      const cancelled = await pricing.cancelTariff(
        String(row.id),
        '7',
        'Elchi kechiktirdi',
      );
      expect(cancelled).toEqual({
        id: String(row.id),
        ...TZ_DEFAULT_ELCHI_TARIFF,
        centerBase: 45_000,
        effectiveFrom: iso(at),
      });
      expect((await pricing.listTariffs()).map((t) => t.id)).toEqual(['1']);
      const [db] = await ds.query(
        'SELECT is_deleted, cancelled_by, cancel_comment, cancelled_at FROM catalog.elchi_tariff WHERE id = $1',
        [row.id],
      );
      expect(db).toMatchObject({
        is_deleted: true,
        cancelled_by: '7',
        cancel_comment: 'Elchi kechiktirdi',
      });
      // vaqti kelsa ham bekor qilingani ishlatilmaydi
      await ds.query(
        `UPDATE catalog.elchi_tariff SET effective_from = now() - interval '1 second' WHERE id = $1`,
        [row.id],
      );
      await expect(
        pricing.quote(productId, 1, 'CENTER'),
      ).resolves.toMatchObject({
        elchiTariff: 40_000,
      });
      await expect(
        pricing.cancelTariff(String(row.id), '7'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(pricing.cancelTariff('1', '7')).rejects.toBeInstanceOf(
        ConflictException,
      );
      // izohsiz ham bekor qilinadi (FE `{}` yuboradi)
      const next = await addTariff(47_000, at);
      await pricing.cancelTariff(String(next.id), '7');
      const [plain] = await ds.query(
        'SELECT cancel_comment FROM catalog.elchi_tariff WHERE id = $1',
        [next.id],
      );
      expect(plain.cancel_comment).toBeNull();
    });

    it('[taklif] yangi tarif: o‘tgan sana — 400; berilmasa yoki 1 daqiqagacha orqada — hozirdan', async () => {
      await expect(
        addTariff(45_000, Date.now() - 10 * 60_000),
      ).rejects.toBeInstanceOf(BadRequestException);
      const now = await addTariff(45_000, Date.now() - 5_000);
      expect(now.effectiveFrom.getTime()).toBeGreaterThanOrEqual(
        Date.now() - 1_000,
      );
      await expect(
        pricing.quote(productId, 1, 'CENTER'),
      ).resolves.toMatchObject({
        elchiTariff: 45_000,
      });
    });
  });
});
