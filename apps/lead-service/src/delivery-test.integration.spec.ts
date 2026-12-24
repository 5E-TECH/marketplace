import { ConfigService } from '@nestjs/config';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AffiliateStreamStatus,
  CheckoutDeliveryDestination,
  DeliveryDisplayMode,
  DeliveryTestState,
  DeliveryTestVerdict,
  LeadOrderStatus,
} from '@app/common';
import {
  offerSnapshot,
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import { DeliveryTestService } from './delivery-test.service';
import { Lead, Stream } from './entities';
import { LandingService } from './landing.service';
import { LeadAddressService } from './lead-address.service';
import { LeadIntakeService } from './lead-intake.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/**
 * BE-102 (NRX-11): yetkazish rejimi sinovi — sahifalarni teng bo‘lish (TC1), lidga rejim muhri va sahifa narxi,
 * hisobot statistikasi (TC2, TC3) va sinov tugagach sukut rejimi (TC4).
 */
describeWithPostgres('BE-102 yetkazish rejimi sinovi (PostgreSQL)', () => {
  let testDb: LeadTestDb;
  let db: DataSource;
  const NOW = new Date('2027-01-10T05:00:00.000Z');
  const START = '2027-01-10T00:00:00+05:00';
  const END = '2027-02-10T00:00:00+05:00';
  const geo = {
    ok: true,
    regionSoato: '1726',
    regionName: 'Toshkent shahri',
    districtSoato: '1726266',
    districtName: 'Yunusobod tumani',
    elchiRegionId: '1',
    elchiDistrictId: '10',
  };
  // Katalog: sukut — qisman; bepulda narx +32 000, yetkazish 0 (catalog pricing.service `deliveryModes`)
  const offer = offerSnapshot('501', {
    approvedPrice: 262_000,
    maxSalePrice: 288_000,
    deliveryModes: {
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
    },
  });
  const catalog = {
    get: jest.fn(async () => offer),
    list: jest.fn(async () => []),
  };
  const tests = () => new DeliveryTestService(db);
  const intake = () =>
    new LeadIntakeService(
      db,
      db.getRepository(Stream),
      catalog as never,
      new LeadAddressService(db, { send: jest.fn(() => of(geo)) } as never),
      new ConfigService({
        LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,95,97,98,99',
      }),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      tests(),
    );
  let seq = 0;
  const stream = (productId = '501', status = AffiliateStreamStatus.ACTIVE) =>
    db.getRepository(Stream).save({
      code: `dt${++seq}`,
      affiliateId: '77',
      productId,
      salePrice: '262000',
      status,
    });
  const create = (
    extra: Partial<{
      productId: string;
      modeA: DeliveryDisplayMode;
      modeB: DeliveryDisplayMode;
      startsAt: string;
      endsAt: string;
    }> = {},
  ) =>
    tests().create(
      {
        actorId: '9',
        dto: {
          productId: '501',
          modeA: DeliveryDisplayMode.PARTIAL,
          modeB: DeliveryDisplayMode.FREE,
          startsAt: START,
          endsAt: END,
          ...extra,
        },
      },
      NOW,
    );

  /** Sinov lidlari: `n` ta, shundan `confirmed` tasdiqlangan, `delivered` yetkazilgan (platforma ulushi bilan). */
  const seedLeads = (
    testId: string,
    mode: DeliveryDisplayMode,
    n: number,
    confirmed: number,
    delivered = 0,
    platformIncome = 0,
  ) =>
    db.query(
      `INSERT INTO lead.lead (source, product_id, name, phone_e164, sale_price, status, quantity,
                              confirmed_at, delivered_at, order_status, platform_income,
                              delivery_test_id, delivery_test_mode,
                              region_soato, district_soato, address_line, where_deliver, stream_id, affiliate_id,
                              reject_reason)
       SELECT 'LANDING', 501, 'Mijoz', '+99890' || lpad((g + $5 * 10000)::text, 7, '0'), 262000,
              CASE WHEN g <= $3 THEN 'CONFIRMED' ELSE 'REJECTED' END, 1,
              CASE WHEN g <= $3 THEN now() END,
              CASE WHEN g <= $4 THEN now() END,
              CASE WHEN g <= $4 THEN 'DELIVERED' END,
              CASE WHEN g <= $4 THEN $6::bigint END,
              $1, $2, '1726', '1726266', 'Turkiston ko‘chasi, 27-uy', 'CENTER', $8, 77,
              CASE WHEN g > $3 THEN 'OTHER' END
         FROM generate_series(1, $7::int) g`,
      [testId, mode, confirmed, delivered, ++seq, platformIncome, n, streamId],
    );

  beforeAll(async () => {
    testDb = await openLeadTestDb(testDatabaseUrl!);
    db = testDb.db;
  });

  afterAll(() => testDb?.close());

  /** Seed lidlari uchun sahifa (sotuvchi sahifasi lidi sahifasiz yozilmaydi). */
  let streamId: string;

  beforeEach(async () => {
    await truncateLead(db);
    catalog.get.mockClear();
    streamId = (await stream('600')).id;
  });

  it('TC1: 10 sahifa → 5 va 5; guruh o‘zgarmaydi; keyin ochilgan sahifa kam guruhga; to‘xtatilgan va boshqa mahsulot kirmaydi', async () => {
    const pages: Stream[] = [];
    for (let i = 0; i < 10; i++) pages.push(await stream());
    await stream('501', AffiliateStreamStatus.STOPPED);
    await stream('502');
    const test = await create();
    expect(test).toMatchObject({
      productId: '501',
      modeA: 'PARTIAL',
      modeB: 'FREE',
      state: DeliveryTestState.RUNNING,
      pagesA: 5,
      pagesB: 5,
      stoppedAt: null,
    });
    const modes = await Promise.all(
      pages.map((p) => tests().modeForStream(p, NOW)),
    );
    expect(modes.filter((m) => m?.mode === 'PARTIAL')).toHaveLength(5);
    expect(modes.filter((m) => m?.mode === 'FREE')).toHaveLength(5);
    // o‘zgarmaydi: takroriy so‘rovda o‘sha rejim
    for (const [i, p] of pages.entries())
      expect((await tests().modeForStream(p, NOW))?.mode).toBe(modes[i]?.mode);

    // sinov davomida ochilgan ikki sahifa: teng → A, keyin B
    const late1 = await stream();
    const late2 = await stream();
    expect((await tests().modeForStream(late1, NOW))?.mode).toBe('PARTIAL');
    expect((await tests().modeForStream(late2, NOW))?.mode).toBe('FREE');
    expect(await tests().get(test.id, NOW)).toMatchObject({
      pagesA: 6,
      pagesB: 6,
    });
    // boshqa mahsulot sahifasi sinovda emas
    const other = await stream('502');
    expect(await tests().modeForStream(other, NOW)).toBeNull();
    expect((await tests().report(test.id, NOW)).balanced).toBe(true);
  });

  it('tekshiruvlar: bir xil rejim va noto‘g‘ri davr — 400; kesishgan davr — 409; ketma-ket — mumkin', async () => {
    await expect(
      create({ modeB: DeliveryDisplayMode.PARTIAL }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(create({ endsAt: START })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      create({ endsAt: '2027-01-09T00:00:00+05:00', startsAt: START }),
    ).rejects.toMatchObject({ status: 400 });
    const first = await create();
    await expect(
      create({
        startsAt: '2027-02-01T00:00:00+05:00',
        endsAt: '2027-03-01T00:00:00+05:00',
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: { errorCode: 'DELIVERY_TEST_OVERLAP' },
    });
    await expect(
      create({ startsAt: END, endsAt: '2027-03-10T00:00:00+05:00' }),
    ).resolves.toMatchObject({ state: DeliveryTestState.SCHEDULED });
    await expect(create({ productId: '502' })).resolves.toMatchObject({
      productId: '502',
    });
    expect((await tests().list({ productId: '501' }, NOW)).items).toHaveLength(
      2,
    );
    expect((await tests().list(undefined, NOW)).items[2].id).toBe(first.id);
  });

  it('lid sahifa rejimida: narx va yetkazish shu rejimda, lidga sinov muhri; sinovsiz sahifa — sukut', async () => {
    const [a, b] = [await stream(), await stream()];
    const test = await create();
    const submit = (code: string, phone: string) =>
      intake().create({
        lead: {
          code,
          name: 'Gulchehra',
          phone,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.CENTER,
          consentVersion: '2026-11-16',
        } as never,
        ip: null,
        userAgent: 'jest',
      });
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const la = await submit(a.code, '+998901111111');
      const lb = await submit(b.code, '+998902222222');
      const leads = db.getRepository(Lead);
      expect(await leads.findOneByOrFail({ id: la.leadId })).toMatchObject({
        deliveryTestId: test.id,
        deliveryTestMode: 'PARTIAL',
        salePrice: '262000',
      });
      // bepul: narx 262 000 + 32 000 (yashirilgan yetkazish narxda), sotuvchi ustamasi o‘zgarmagan
      expect(await leads.findOneByOrFail({ id: lb.leadId })).toMatchObject({
        deliveryTestId: test.id,
        deliveryTestMode: 'FREE',
        salePrice: '294000',
      });
      // sotuvchi sahifasi o‘z rejimini ko‘rsatadi
      const landing = new LandingService(
        db.getRepository(Stream),
        db.getRepository('Click') as never,
        db.getRepository('OfferContent') as never,
        catalog as never,
        tests(),
      );
      await expect(landing.getLanding(b.code)).resolves.toMatchObject({
        price: {
          salePrice: 294_000,
          centerDeliveryFee: 0,
          addressDeliveryFee: 0,
          deliveryMode: 'FREE',
        },
      });
      await expect(landing.getLanding(a.code)).resolves.toMatchObject({
        price: {
          salePrice: 262_000,
          centerDeliveryFee: 30_000,
          deliveryMode: 'PARTIAL',
        },
      });

      // TC4: to‘xtatilgach — sukut rejimi, yangi lid muhrsiz
      await tests().stop({ id: test.id, actorId: '9' }, NOW);
      const after = await submit(b.code, '+998903333333');
      expect(await leads.findOneByOrFail({ id: after.leadId })).toMatchObject({
        deliveryTestId: null,
        deliveryTestMode: null,
        salePrice: '262000',
      });
      const page = await landing.getLanding(b.code);
      expect(page.price).toMatchObject({
        salePrice: 262_000,
        centerDeliveryFee: 30_000,
      });
      expect(page.price).not.toHaveProperty('deliveryMode');
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC4: sinov tugadi → sahifalar sukut rejimiga qaytdi; to‘xtatish — darhol; tugaganini qayta to‘xtatish — 409', async () => {
    const page = await stream();
    const test = await create();
    expect(await tests().modeForStream(page, NOW)).not.toBeNull();
    const after = new Date('2027-02-10T00:00:00+05:00');
    expect(await tests().modeForStream(page, after)).toBeNull();
    expect((await tests().get(test.id, after)).state).toBe(
      DeliveryTestState.FINISHED,
    );
    await expect(tests().stop({ id: test.id }, after)).rejects.toMatchObject({
      status: 409,
      response: { errorCode: 'DELIVERY_TEST_CLOSED' },
    });

    const second = await create({ productId: '502' });
    const p2 = await stream('502');
    expect(await tests().modeForStream(p2, NOW)).not.toBeNull();
    await expect(
      tests().stop({ id: second.id, actorId: '9' }, NOW),
    ).resolves.toMatchObject({ state: DeliveryTestState.STOPPED });
    expect(await tests().modeForStream(p2, NOW)).toBeNull();
    await expect(tests().get('999', NOW)).rejects.toMatchObject({
      status: 404,
    });
  });

  it('TC2: A 500 liddan 250 tasdiq, B 500 dan 200 → farq ishonchli (p < 0.05); platforma natijasi bir lidga', async () => {
    const test = await create();
    await seedLeads(
      test.id,
      DeliveryDisplayMode.PARTIAL,
      500,
      250,
      200,
      30_000,
    );
    await seedLeads(test.id, DeliveryDisplayMode.FREE, 500, 200, 120, 30_000);
    // qaytarilgan yetkazilgan lid — natijaga kirmaydi; dublikat — lid sifatida sanalmaydi
    await db.query(
      `UPDATE lead.lead SET order_status = $1
        WHERE id = (SELECT min(id) FROM lead.lead WHERE delivery_test_mode = 'PARTIAL' AND delivered_at IS NOT NULL)`,
      [LeadOrderStatus.RETURNED_GRADED],
    );
    const report = await tests().report(test.id, NOW);
    expect(report.arms).toEqual([
      expect.objectContaining({
        arm: 'A',
        mode: 'PARTIAL',
        leads: 500,
        confirmed: 250,
        confirmRate: 50,
        delivered: 200,
        platformResult: 199 * 30_000,
        platformResultPerLead: 11_940,
      }),
      expect.objectContaining({
        arm: 'B',
        mode: 'FREE',
        leads: 500,
        confirmed: 200,
        confirmRate: 40,
        delivered: 120,
        platformResult: 120 * 30_000,
        platformResultPerLead: 7_200,
      }),
    ]);
    expect(report.comparison.confirmRate).toMatchObject({
      difference: 0.1,
      verdict: DeliveryTestVerdict.SIGNIFICANT,
    });
    expect(report.comparison.confirmRate.pValue!).toBeLessThan(0.05);
    expect(report.comparison.platformResultPerLead).toMatchObject({
      difference: 4_740,
      verdict: DeliveryTestVerdict.SIGNIFICANT,
    });
    expect(report.note).toContain('z-test');
  });

  it('TC3: A 100 dan 50, B 100 dan 48 → «yetarli emas»', async () => {
    const test = await create();
    await seedLeads(test.id, DeliveryDisplayMode.PARTIAL, 100, 50);
    await seedLeads(test.id, DeliveryDisplayMode.FREE, 100, 48);
    const report = await tests().report(test.id, NOW);
    expect(report.comparison.confirmRate).toMatchObject({
      difference: 0.02,
      verdict: DeliveryTestVerdict.INSUFFICIENT,
    });
    // yetkazilgan yo‘q — sotilish % va natija bo‘yicha xulosa yo‘q
    expect(report.arms[0].saleRate).toBeNull();
    expect(report.comparison.saleRate.verdict).toBe(
      DeliveryTestVerdict.INSUFFICIENT,
    );
  });
});
