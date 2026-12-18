import { Logger } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AffiliateOfferDto,
  AffiliateOfferSort,
  CatalogOfferSnapshot,
  offerResultsPeriod,
  PlatformAffiliateIncomeQuery,
  PlatformMetricsGroupBy,
} from '@app/common';
import {
  LeadTestDb,
  offerSnapshot,
  openLeadTestDb,
} from '../test/lead-test-db';
import { seedPlatformStats } from '../test/platform-stats.fixture';
import { Lead, OfferContent } from './entities';
import { OFFER_RATES_TTL_MS, OfferService } from './offer.service';
import { PlatformStatsService } from './platform-stats.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
/** «Hozir» — 2026-12-19, 12:00 Toshkent: davr 2025-12-19..2026-12-19, ma’lumot kunlari (2026-12-01/02) ichida. */
const NOW = Date.parse('2026-12-19T07:00:00.000Z');

/** [offer, EPC, sotilish foizi] — katalog tartibida. */
const pick = (items: AffiliateOfferDto[]) =>
  items.map((o) => [o.productId, o.epc, o.saleRate]);

/**
 * BE-11 QA 2026-12-16 (TC14): sotuvchi offerlar katalogida EPC va sotilish foizi — admin ko‘rsatkichlarining offer
 * qatori bilan bir xil (`GET /admin/metrics?groupBy=OFFER` ning lid qismi = `lead.stats.platform`), haqiqiy
 * PostgreSQL. Ma’lumot — BE-46 namunasi (`platform-stats.fixture.ts`):
 * - offer 501: 20 klik; L1, L3 yetkazildi, L2 rad; sotuvchi daromadi 65 000 → EPC 3 250, sotilish 2/3 = 67%;
 * - offer 502: 5 klik; M1 yetkazildi; daromad 65 000 → EPC 13 000, sotilish 100%;
 * - offer 503: statistika yo‘q → ikkalasi null.
 */
describeWithPostgres(
  'BE-11 QA TC14: offerlar katalogida EPC va sotilish foizi (PostgreSQL)',
  () => {
    let t: LeadTestDb;
    let now: jest.SpyInstance<number, []>;
    let warn: jest.SpyInstance;
    const db = (): DataSource => t.db;
    // Sotuvchi daromadi ledgerdan (finance.metrics.affiliate-income namunasi; so‘rov finance testida tekshirilgan)
    const INCOME: Record<
      PlatformAffiliateIncomeQuery['groupBy'],
      Array<{ key: string; amount: number }>
    > = {
      DAY: [{ key: '2026-12-02', amount: 130000 }],
      AFFILIATE: [
        { key: '42', amount: 65000 },
        { key: '43', amount: 65000 },
      ],
      OFFER: [
        { key: '501', amount: 65000 },
        { key: '502', amount: 65000 },
      ],
    };
    const financeSend = jest.fn(
      (_pattern: unknown, q: PlatformAffiliateIncomeQuery) =>
        of({ rows: INCOME[q.groupBy], total: 130000 }),
    );
    const stats = () =>
      new PlatformStatsService(db(), { send: financeSend } as never);
    const video = [
      {
        id: '9001',
        type: 'VIDEO' as const,
        url: 'https://cdn.example.uz/c/9001.mp4',
      },
    ];
    const catalog: Record<string, CatalogOfferSnapshot> = {
      '501': offerSnapshot('501', {
        creatives: video,
        createdAt: '2026-11-10T09:00:00.000Z',
      }),
      '502': offerSnapshot('502', {
        name: 'Choynak',
        creatives: video,
        createdAt: '2026-11-12T09:00:00.000Z',
      }),
      '503': offerSnapshot('503', {
        name: 'Termos',
        creatives: video,
        createdAt: '2026-11-14T09:00:00.000Z',
      }),
    };
    const fakeCatalog = {
      get: jest.fn(async (id: string) => catalog[id] ?? null),
      list: jest.fn(async () => Object.values(catalog)),
    };
    const offers = (platform: PlatformStatsService = stats()) =>
      new OfferService(
        db().getRepository(Lead),
        db().getRepository(OfferContent),
        fakeCatalog as never,
        platform,
      );
    /** `GET /admin/metrics?groupBy=OFFER` ning lid qismi (gateway `loadPlatformMetrics` → `lead.stats.platform`), katalog davri bilan. */
    const adminOfferRows = async () => {
      const { from, to } = offerResultsPeriod(new Date(NOW));
      const res = await stats().platform({
        from,
        to,
        groupBy: PlatformMetricsGroupBy.OFFER,
      });
      return new Map(res.rows.map((r) => [r.key, r]));
    };
    /** Har offerning EPC va sotilish foizi admin offer qatoridagi bilan bir xil (qator yo‘q — null). */
    const expectSameAsAdmin = async (items: AffiliateOfferDto[]) => {
      const admin = await adminOfferRows();
      for (const item of items)
        expect([item.productId, item.epc, item.saleRate]).toEqual([
          item.productId,
          admin.get(item.productId)?.epc ?? null,
          admin.get(item.productId)?.saleRate ?? null,
        ]);
    };

    beforeAll(async () => {
      t = await openLeadTestDb(testDatabaseUrl!);
      await seedPlatformStats(db());
    }, 300_000); // lead sxemasi qulfini boshqa spec’lar ushlab turishi mumkin

    afterAll(async () => {
      await t?.close();
    });

    beforeEach(() => {
      now = jest.spyOn(Date, 'now').mockReturnValue(NOW);
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      financeSend.mockClear();
    });

    afterEach(() => {
      now.mockRestore();
      warn.mockRestore();
    });

    it('TC14: GET /affiliate/offers dagi epc va saleRate = admin offer qatori (oxirgi 365 kun); hamma offer — bitta hisob', async () => {
      const query = jest.spyOn(db(), 'query');
      const page = await offers().listForAffiliate({});

      expect(pick(page.items)).toEqual([
        ['503', null, null],
        ['502', 13000, 100],
        ['501', 3250, 67],
      ]);
      // offer soniga bog‘liq emas: kliklar, yetkazilgan, rad — 3 ta guruhlangan SQL va bitta moliya so‘rovi
      expect(query).toHaveBeenCalledTimes(3);
      expect(financeSend).toHaveBeenCalledTimes(1);
      expect(financeSend.mock.calls[0][1]).toEqual({
        from: '2025-12-19',
        to: '2026-12-19',
        groupBy: 'OFFER',
      });
      query.mockRestore();
      await expectSameAsAdmin(page.items);
    });

    it('TC14: offer kartasida (GET /affiliate/offers/:id) ham shu qiymatlar', async () => {
      const card = await offers().getForAffiliate('501');
      expect([card.epc, card.saleRate]).toEqual([3250, 67]);
      await expectSameAsAdmin([card]);
    });

    it('moliya javob bermasa — EPC null, sotilish foizi baribir; katalog ishlaydi', async () => {
      const down = new PlatformStatsService(db(), {
        send: jest.fn(() => throwError(() => new Error('finance o‘chiq'))),
      } as never);
      const page = await offers(down).listForAffiliate({});
      expect(pick(page.items)).toEqual([
        ['503', null, null],
        ['502', null, 100],
        ['501', null, 67],
      ]);
    });

    it('TC14: EPC bo‘yicha saralash — kattasi birinchi, bo‘sh oxirida; ma’lumot o‘zgarsa (1 daqiqalik keshdan keyin) tartib o‘zgaradi', async () => {
      const svc = offers();
      const byEpc = () =>
        svc.listForAffiliate({ sort: AffiliateOfferSort.EPC });
      // bir vaqtdagi so‘rovlar bitta hisobni kutadi
      const [first] = await Promise.all([byEpc(), byEpc()]);
      expect(financeSend).toHaveBeenCalledTimes(1);
      expect(pick(first.items)).toEqual([
        ['502', 13000, 100],
        ['501', 3250, 67],
        ['503', null, null],
      ]);

      // 502 ga yana 30 klik (2026-12-10): EPC 65 000 / 35 = 1 857 — endi 501 dan past
      await db().query(
        `INSERT INTO lead.click (stream_id, created_at)
         SELECT s.id, '2026-12-10T04:00:00Z' FROM lead.stream s, generate_series(1, 30) WHERE s.product_id = '502'`,
      );
      // kesh muddati ichida — eski qiymatlar, qayta hisob yo‘q
      expect((await byEpc()).items.map((o) => o.productId)).toEqual([
        '502',
        '501',
        '503',
      ]);
      expect(financeSend).toHaveBeenCalledTimes(1);

      now.mockReturnValue(NOW + OFFER_RATES_TTL_MS + 1);
      const after = await byEpc();
      expect(pick(after.items)).toEqual([
        ['501', 3250, 67],
        ['502', 1857, 100],
        ['503', null, null],
      ]);
      expect(financeSend).toHaveBeenCalledTimes(2);
      await expectSameAsAdmin(after.items);
      // NEWEST tartibi EPC ga bog‘liq emas
      expect(
        (await svc.listForAffiliate({})).items.map((o) => o.productId),
      ).toEqual(['503', '502', '501']);
    });
  },
);
