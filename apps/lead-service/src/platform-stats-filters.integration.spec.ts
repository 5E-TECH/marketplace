import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  PlatformAffiliateIncomeQuery,
  PlatformLeadMetricsRowDto,
  PlatformLeadStatsQuery,
  PlatformMetricsGroupBy,
} from '@app/common';
import { LeadTestDb, openLeadTestDb } from '../test/lead-test-db';
import { seedPlatformStats } from '../test/platform-stats.fixture';
import { AdminSellerService } from './admin-seller.service';
import { LeadStatsService } from './lead-stats.service';
import { PlatformStatsService } from './platform-stats.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
const { DAY, AFFILIATE, OFFER, OPERATOR } = PlatformMetricsGroupBy;
const FROM = '2026-12-01';
const TO = '2026-12-02';

/** Daromad va EPC dan tashqari hamma maydon. */
const noIncome = (r: PlatformLeadMetricsRowDto) => ({
  ...r,
  affiliateIncome: undefined,
  epc: undefined,
});

/**
 * BE-55 — platforma ko‘rsatkichlari filtrlari (BE-46 ma’lumoti: sotuvchilar 42/43, operatorlar 41/51), PostgreSQL:
 * sotuvchi va operator filtrlari, kun kesimi operator rejimida, bo‘sh massivlar, daromadsiz rejim, sotuvchilar
 * ro‘yxati qatori == platform() == BE-28.
 */
describeWithPostgres(
  'BE-55 platforma ko‘rsatkichlari filtrlari (PostgreSQL)',
  () => {
    let t: LeadTestDb;
    const db = (): DataSource => t.db;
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
    const svc = () =>
      new PlatformStatsService(db(), { send: financeSend } as never);
    const platform = (q: Omit<PlatformLeadStatsQuery, 'from' | 'to'>) =>
      svc().platform({ from: FROM, to: TO, ...q });

    beforeAll(async () => {
      t = await openLeadTestDb(testDatabaseUrl!);
      jest
        .spyOn(LeadStatsService.prototype as never, 'todayTashkent' as never)
        .mockReturnValue('2026-12-31' as never);
      await seedPlatformStats(db());
    }, 300_000); // lead sxemasi qulfini boshqa spec’lar ushlab turishi mumkin

    afterAll(async () => {
      await t?.close();
    });

    beforeEach(() => financeSend.mockClear());

    it('affiliateIds: faqat shu sotuvchilar, qatorlar filtrsiz bilan bir xil (daromad va EPC null), moliya so‘ralmaydi', async () => {
      const all = await platform({ groupBy: AFFILIATE });
      financeSend.mockClear();
      const sql = jest.spyOn(db(), 'query');
      const only = await platform({
        groupBy: AFFILIATE,
        affiliateIds: ['42', '42'],
      });
      expect(only.rows.map(noIncome)).toEqual([noIncome(all.rows[0])]);
      expect(only.rows[0]).toMatchObject({
        key: '42',
        affiliateIncome: null,
        epc: null,
      });
      expect(only.totals).toMatchObject({
        leads: 10,
        clicks: 20,
        confirmed: 3,
        firstCallMedianMinutes: 15,
      });
      // Faqat bog‘langan parametr: ID lar SQL matnida yo‘q
      for (const [text, params] of sql.mock.calls) {
        expect(text).not.toContain('42');
        expect(params).toContainEqual(['42']);
      }
      sql.mockRestore();

      const offers = await platform({
        groupBy: OFFER,
        affiliateIds: ['43', '42'],
      });
      const allOffers = await platform({ groupBy: OFFER, income: 'skip' });
      expect(offers.rows).toEqual(allOffers.rows);
      const days = await platform({ groupBy: DAY, affiliateIds: ['43'] });
      expect(
        days.rows.map((r) => [
          r.key,
          r.leads,
          r.confirmed,
          r.delivered,
          r.affiliateIncome,
        ]),
      ).toEqual([
        ['2026-12-01', 2, 1, 0, null],
        ['2026-12-02', 0, 0, 1, null],
      ]);
      expect(financeSend).not.toHaveBeenCalled();
    });

    it('income: skip — moliya so‘ralmaydi, daromad va EPC null; qolgani bir xil', async () => {
      const include = await platform({ groupBy: DAY });
      financeSend.mockClear();
      const skip = await platform({ groupBy: DAY, income: 'skip' });
      expect(financeSend).not.toHaveBeenCalled();
      expect(skip.rows.map(noIncome)).toEqual(include.rows.map(noIncome));
      expect(skip.totals).toMatchObject({ affiliateIncome: null, epc: null });
      expect(include.totals).toMatchObject({
        affiliateIncome: 130000,
        epc: 5200,
      });
    });

    it('operatorIds: OPERATOR — faqat jamoa (TC6: A jamoasida 41, 51 yo‘q); DAY — kun bo‘yicha operator formulalari', async () => {
      const all = await platform({ groupBy: OPERATOR });
      const a = await platform({ groupBy: OPERATOR, operatorIds: ['41'] });
      expect(a.rows).toEqual([all.rows.find((r) => r.key === '41')]);
      expect(a.totals).toEqual({
        ...all.rows.find((r) => r.key === '41'),
        key: 'TOTAL',
      });
      expect(a.rows.map((r) => r.key)).not.toContain('51');

      const both = await platform({ groupBy: DAY, operatorIds: ['41', '51'] });
      expect(
        both.rows.map((r) => [
          r.key,
          r.attempts,
          r.worked,
          r.confirmed,
          r.delivered,
          r.refused,
          r.leads,
        ]),
      ).toEqual([
        ['2026-12-01', 5, 3, 4, 3, 1, null],
        ['2026-12-02', 0, 0, 0, 0, 0, null], // bo‘sh kun ham qator
      ]);
      expect(both.totals).toEqual(all.totals);
      const one = await platform({ groupBy: DAY, operatorIds: ['41'] });
      expect(one.rows[0]).toEqual({
        ...all.rows.find((r) => r.key === '41'),
        key: '2026-12-01',
      });
      expect(one.totals).toEqual(a.totals);
      expect(financeSend.mock.calls).toHaveLength(0);
    });

    it('bo‘sh massiv — «hech kim»: SQL va moliya yo‘q, nol qatorlar', async () => {
      const sql = jest.spyOn(db(), 'query');
      const noSellers = await platform({
        groupBy: AFFILIATE,
        affiliateIds: [],
      });
      expect(noSellers.rows).toEqual([]);
      expect(noSellers.totals).toMatchObject({
        key: 'TOTAL',
        leads: 0,
        clicks: 0,
        affiliateIncome: null,
        epc: null,
      });
      const noSellerDays = await platform({ groupBy: DAY, affiliateIds: [] });
      expect(
        noSellerDays.rows.map((r) => [r.key, r.leads, r.attempts]),
      ).toEqual([
        ['2026-12-01', 0, null],
        ['2026-12-02', 0, null],
      ]);
      expect(
        (await platform({ groupBy: OPERATOR, operatorIds: [] })).rows,
      ).toEqual([]);
      const noTeam = await platform({ groupBy: DAY, operatorIds: [] });
      expect(
        noTeam.rows.map((r) => [r.key, r.attempts, r.worked, r.leads]),
      ).toEqual([
        ['2026-12-01', 0, 0, null],
        ['2026-12-02', 0, 0, null],
      ]);
      expect(noTeam.totals).toMatchObject({
        attempts: 0,
        confirmed: 0,
        leads: null,
      });
      expect(sql).not.toHaveBeenCalled();
      expect(financeSend).not.toHaveBeenCalled();
      sql.mockRestore();
    });

    it('noto‘g‘ri filtr — 400: ikkalasi birga, kesim, income, ID lar', async () => {
      const ids = Array.from({ length: 1001 }, (_, i) => String(i + 1));
      for (const q of [
        { groupBy: AFFILIATE, affiliateIds: ['42'], operatorIds: ['41'] },
        { groupBy: OPERATOR, affiliateIds: ['42'] },
        {
          groupBy: AFFILIATE,
          affiliateIds: ['42'],
          income: 'include' as const,
        },
        { groupBy: AFFILIATE, operatorIds: ['41'] },
        { groupBy: OFFER, operatorIds: ['41'] },
        { groupBy: AFFILIATE, affiliateIds: ['x'] },
        { groupBy: AFFILIATE, affiliateIds: null as never },
        { groupBy: AFFILIATE, affiliateIds: '42' as never },
        { groupBy: AFFILIATE, affiliateIds: ids },
        { groupBy: DAY, income: 'all' as never },
      ])
        await expect(platform(q)).rejects.toMatchObject({ status: 400 });
    });

    it('sotuvchilar ro‘yxati qatori == platform() AFFILIATE qatori == BE-28 sotuvchi statistikasi (daromad va EPC dan tashqari)', async () => {
      const rows = await new AdminSellerService(db(), svc()).summary({
        affiliateIds: ['43', '42'],
        from: FROM,
        to: TO,
      });
      const all = await platform({ groupBy: AFFILIATE });
      const be28 = new LeadStatsService(db(), {
        send: jest.fn(() => of({ lines: [] })),
      } as never);
      for (const r of rows) {
        const row = all.rows.find((x) => x.key === r.affiliateId)!;
        expect(noIncome(r.stats)).toEqual(noIncome(row));
        expect(r.stats).toMatchObject({ affiliateIncome: null, epc: null });
        const { totals } = await be28.affiliateStats({
          affiliateId: r.affiliateId,
          query: { from: FROM, to: TO },
        });
        expect({
          clicks: r.stats.clicks,
          leads: r.stats.leads,
          validLeads: r.stats.validLeads,
          confirmed: r.stats.confirmed,
          delivered: r.stats.delivered,
          refused: r.stats.refused,
        }).toEqual({
          clicks: totals.clicks,
          leads: totals.leads,
          validLeads: totals.validLeads,
          confirmed: totals.confirmed,
          delivered: totals.delivered,
          refused: totals.refused,
        });
      }
    });
  },
);
