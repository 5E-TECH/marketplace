import { BadRequestException } from '@nestjs/common';
import {
  GateCriterionStatus,
  PlatformLeadMetricsRowDto,
  PlatformLeadStatsQuery,
} from '@app/common';
import { GATE_CRITERIA, criterionStatus, evaluateGates } from './gate-criteria';
import { GateStatsService } from './gate-stats.service';

type Week = {
  delivered: number;
  approveRate: number | null;
  saleRate: number | null;
  firstCall?: number | null;
};

/** `platform` jami qatori (BE-46) namunasi — hafta `from` kuni bo‘yicha. */
function setup(byFrom: Record<string, Week>, active = 50, repeat = 12) {
  const platform = jest.fn(async (q: PlatformLeadStatsQuery) => {
    const w = byFrom[q.from] ?? {
      delivered: 0,
      approveRate: null,
      saleRate: null,
    };
    return {
      rows: [],
      totals: {
        key: 'TOTAL',
        delivered: w.delivered,
        approveRate: w.approveRate,
        saleRate: w.saleRate,
        firstCallMedianMinutes: w.firstCall ?? 4,
      } as PlatformLeadMetricsRowDto,
    };
  });
  const query = jest.fn(async (sql: string) =>
    sql.includes('cohort')
      ? [{ total: 100, active }]
      : [{ total: 100, repeat }],
  );
  const svc = new GateStatsService({ query } as never, { platform } as never);
  jest
    .spyOn(svc as never, 'today' as never)
    .mockReturnValue('2026-12-22' as never); // seshanba
  return { svc, platform };
}

const MONDAYS = ['2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14'];
const good: Week = { delivered: 310 * 7, approveRate: 46, saleRate: 71 };

describe('BE-123 darvozalar (TZ 10-bo‘lim)', () => {
  it('qabul mezoni 1: mezon qiymatlari TZ 10 dan, bitta ro‘yxatda', () => {
    const t = Object.fromEntries(
      GATE_CRITERIA.map((c) => [c.key, `${c.operator}${c.threshold}`]),
    );
    expect(t).toEqual({
      A_SALES_PER_DAY: '>=300',
      A_APPROVE_RATE: '>=45',
      A_SALE_RATE: '>=70',
      A_CONTRIBUTION: '>0',
      A_ACTIVE_AFFILIATES: '>=40',
      B_SALES_PER_DAY: '>=2500',
      B_APPROVE_RATE: '>=74',
      B_FIRST_CALL: '<=5',
      B_REPEAT_PURCHASE: '>=10',
      B_OPERATING_PROFIT: '>0',
    });
  });

  it('mezon holati: chegarada bajarilgan, null — ma’lumot yo‘q', () => {
    const ge = { operator: '>=' as const, threshold: 45 };
    expect(criterionStatus(ge, 45)).toBe(GateCriterionStatus.MET);
    expect(criterionStatus(ge, 44)).toBe(GateCriterionStatus.NOT_MET);
    expect(criterionStatus(ge, null)).toBe(GateCriterionStatus.NO_DATA);
    expect(criterionStatus({ operator: '<=', threshold: 5 }, 5)).toBe(
      GateCriterionStatus.MET,
    );
    expect(criterionStatus({ operator: '>', threshold: 0 }, 0)).toBe(
      GateCriterionStatus.NOT_MET,
    );
  });

  it('TC1: 4 hafta 310 sotuv/kun, tasdiq 46%, sotilish 71% → A «4 hafta»; hissa — ma’lumot yo‘q', async () => {
    const { svc, platform } = setup(
      Object.fromEntries(MONDAYS.map((m) => [m, good])),
    );
    const r = await svc.gates({ weeks: 4 });
    expect(r.weeks).toEqual([
      { from: '2026-11-23', to: '2026-11-29' },
      { from: '2026-11-30', to: '2026-12-06' },
      { from: '2026-12-07', to: '2026-12-13' },
      { from: '2026-12-14', to: '2026-12-20' }, // joriy hafta (21–27) kirmaydi
    ]);
    expect(platform).toHaveBeenCalledWith({
      from: '2026-12-14',
      to: '2026-12-20',
      groupBy: 'DAY',
      income: 'skip',
    });
    const a = r.gates.find((g) => g.gate === 'A')!;
    expect(a.consecutiveWeeks).toBe(4);
    const by = Object.fromEntries(a.criteria.map((c) => [c.key, c]));
    expect(by.A_SALES_PER_DAY).toMatchObject({
      value: 310,
      status: 'MET',
      consecutiveWeeks: 4,
    });
    expect(by.A_APPROVE_RATE).toMatchObject({ value: 46, consecutiveWeeks: 4 });
    expect(by.A_SALE_RATE).toMatchObject({ value: 71, consecutiveWeeks: 4 });
    expect(by.A_ACTIVE_AFFILIATES).toMatchObject({
      value: 50,
      consecutiveWeeks: 4,
    });
    expect(by.A_CONTRIBUTION).toMatchObject({
      value: null,
      status: 'NO_DATA',
      consecutiveWeeks: 0,
    });
    // EQ-21 gacha hissa yo‘q — darvoza «o‘tdi» deb belgilanmaydi
    expect(a.missingData).toEqual(['A_CONTRIBUTION']);
    expect(a.passed).toBe(false);
    const b = r.gates.find((g) => g.gate === 'B')!;
    expect(b.consecutiveWeeks).toBe(0); // 310 < 2 500
    expect(b.missingData).toEqual(['B_OPERATING_PROFIT']);
  });

  it('TC2: 3-haftada tasdiq 44% → ketma-ketlik 0 dan (oxirgi hafta — 1)', async () => {
    const { svc } = setup({
      [MONDAYS[0]]: good,
      [MONDAYS[1]]: good,
      [MONDAYS[2]]: { ...good, approveRate: 44 },
      [MONDAYS[3]]: good,
    });
    const a = (await svc.gates({ weeks: 4 })).gates.find(
      (g) => g.gate === 'A',
    )!;
    expect(a.consecutiveWeeks).toBe(1);
    const approve = a.criteria.find((c) => c.key === 'A_APPROVE_RATE')!;
    expect(approve.consecutiveWeeks).toBe(1);
    expect(approve.history.map((h) => h.status)).toEqual([
      'MET',
      'MET',
      'NOT_MET',
      'MET',
    ]);
    // boshqa mezonlar uzilmagan
    expect(
      a.criteria.find((c) => c.key === 'A_SALE_RATE')!.consecutiveWeeks,
    ).toBe(4);
  });

  it('faol sotuvchilar 40% dan kam — A ketma-ketligi uziladi', async () => {
    const { svc } = setup(
      Object.fromEntries(MONDAYS.map((m) => [m, good])),
      39,
    );
    const a = (await svc.gates({ weeks: 4 })).gates[0];
    expect(a.consecutiveWeeks).toBe(0);
  });

  it('B: 2 500/kun, tasdiq 74%, 1-qo‘ng‘iroq 5 daq, takroriy 10% → 4 hafta, foyda NO_DATA (passed emas)', async () => {
    const { svc } = setup(
      Object.fromEntries(
        MONDAYS.map((m) => [
          m,
          { delivered: 2500 * 7, approveRate: 74, saleRate: 80, firstCall: 5 },
        ]),
      ),
      50,
      10,
    );
    const r = await svc.gates({ weeks: 4 });
    const b = r.gates.find((g) => g.gate === 'B')!;
    expect(b.consecutiveWeeks).toBe(4);
    expect(b.passed).toBe(false);
  });

  it('to — o‘tgan sana: oxirgi hafta shu kundan oldingi yakshanbada tugaydi; kelajak — kecha bilan cheklanadi', async () => {
    const { svc } = setup({});
    expect((await svc.gates({ weeks: 1, to: '2026-12-13' })).weeks).toEqual([
      { from: '2026-12-07', to: '2026-12-13' },
    ]);
    expect((await svc.gates({ weeks: 1, to: '2026-12-12' })).weeks).toEqual([
      { from: '2026-11-30', to: '2026-12-06' },
    ]);
    expect((await svc.gates({ weeks: 1, to: '2027-01-31' })).weeks).toEqual([
      { from: '2026-12-14', to: '2026-12-20' },
    ]);
  });

  it('weeks va to tekshiriladi', async () => {
    const { svc } = setup({});
    await expect(svc.gates({ weeks: 0 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(svc.gates({ weeks: 27 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(svc.gates({ to: '2026-02-30' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('[taklif] NO_DATA hafta mezon ketma-ketligini buzmaydi va sanalmaydi', () => {
    const weeks = MONDAYS.map((m) => ({ from: m, to: m }));
    const v = (approveRate: number | null) => ({
      salesPerDay: 310,
      approveRate,
      saleRate: 71,
      contribution: null,
      activeAffiliateShare: 50,
      firstCallMedianMinutes: 4,
      repeatPurchaseShare: 12,
      operatingProfit: null,
    });
    const [a] = evaluateGates(weeks, [v(46), v(null), v(46), v(46)]);
    expect(
      a.criteria.find((c) => c.key === 'A_APPROVE_RATE')!.consecutiveWeeks,
    ).toBe(3);
    expect(a.consecutiveWeeks).toBe(4);
  });
});
