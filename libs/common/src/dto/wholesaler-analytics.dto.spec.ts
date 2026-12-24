import { BadRequestException } from '@nestjs/common';
import { LeadRejectReason } from './lead-operator.dto';
import {
  nextTashkentWeek,
  WHOLESALER_ANALYTICS_MAX_PRODUCTS,
  WHOLESALER_ELCHI_REFUSED,
  WholesalerAnalyticsCell,
  wholesalerAnalyticsOrdersInput,
  wholesalerAnalyticsTotal,
  wholesalerAnalyticsView,
  wholesalerAnalyticsWeek,
  wholesalerRejectReasonsInput,
  WholesalerRejectSource,
  wholesalerShares,
} from './wholesaler-analytics.dto';
import { productSalesView, wholesalerSaleRate } from './wholesaler-sales.dto';

const PERIOD = { from: '2027-01-06', to: '2027-01-19' };
const cell = (
  regionSoato: string | null,
  week: string,
  c: Partial<WholesalerAnalyticsCell> = {},
): WholesalerAnalyticsCell => ({
  regionSoato,
  week,
  orders: 0,
  delivered: 0,
  refused: 0,
  warehouse: 0,
  transit: 0,
  cancelled: 0,
  ...c,
});
const view = (
  cells: WholesalerAnalyticsCell[],
  operatorRejects: Array<{ reason: LeadRejectReason; count: number }> = [],
) =>
  wholesalerAnalyticsView({
    period: PERIOD,
    productId: '42',
    cells,
    operatorRejects,
    regionName: (soato) =>
      ({ '1726': 'Toshkent shahri', '1703': 'Andijon viloyati' })[
        soato ?? ''
      ] ?? null,
    generatedAt: new Date('2027-01-20T04:00:00.000Z'),
    refreshAt: new Date('2027-01-24T19:00:00.000Z'),
  });

/** Mijoz ma’lumoti kaliti: ism, telefon, manzil, tuman, lid/buyurtma ID si. */
const CUSTOMER_KEY =
  /^(name|buyer.*|customer.*|.*phone.*|.*address.*|district.*|lead.*|order(Id|Number)s?)$/i;

/** Javobdagi hamma kalitlar (ichma-ich). */
function responseKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(responseKeys);
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([key, v]) => [
      key,
      ...responseKeys(v),
    ]);
  return [];
}

describe('BE-99 (OPT-5): optovik tahlili — sof hisob (libs/common)', () => {
  it('TC1: Toshkentda 8 yetkazildi, 2 rad → sotilish 80% (haftalar bo‘yicha bo‘lingan kataklardan)', () => {
    const result = view([
      cell('1726', '2027-01-04', { orders: 6, delivered: 5, refused: 1 }),
      cell('1726', '2027-01-11', {
        orders: 5,
        delivered: 3,
        refused: 1,
        transit: 1,
      }),
      cell('1703', '2027-01-11', { orders: 2, delivered: 1, warehouse: 1 }),
    ]);
    expect(result.regions[0]).toEqual({
      regionSoato: '1726',
      regionName: 'Toshkent shahri',
      orders: 11,
      delivered: 8,
      refused: 2,
      saleRate: 80,
    });
    // yakunlanmagan viloyat ham ko‘rinadi; rad yo‘q — 100
    expect(result.regions[1]).toMatchObject({
      regionSoato: '1703',
      delivered: 1,
      refused: 0,
      saleRate: 100,
    });
  });

  it('jami, viloyatlar va haftalar bitta kataklar to‘plamidan: yig‘indilar teng, sotilish % — `:id/sales` funksiyasi', () => {
    const cells = [
      cell('1726', '2027-01-04', {
        orders: 4,
        delivered: 2,
        refused: 1,
        cancelled: 1,
      }),
      cell('1703', '2027-01-04', { orders: 3, delivered: 1, refused: 2 }),
      cell('1726', '2027-01-11', {
        orders: 5,
        delivered: 3,
        warehouse: 1,
        transit: 1,
      }),
      cell('1703', '2027-01-18', { orders: 1, refused: 1 }),
    ];
    const result = view(cells);
    const sum = (
      rows: Array<{ orders: number; delivered: number; refused: number }>,
    ) =>
      rows.reduce(
        (a, r) => ({
          orders: a.orders + r.orders,
          delivered: a.delivered + r.delivered,
          refused: a.refused + r.refused,
        }),
        { orders: 0, delivered: 0, refused: 0 },
      );
    const total = {
      orders: result.total.orders,
      delivered: result.total.delivered,
      refused: result.total.refused,
    };
    expect(total).toEqual({ orders: 13, delivered: 6, refused: 4 });
    expect(sum(result.regions)).toEqual(total);
    expect(sum(result.weeks)).toEqual(total);
    // mahsulot kartasi «Sotuv» ko‘rinishi o‘sha guruhlardan — bir xil son va foiz
    const sales = productSalesView(
      PERIOD,
      wholesalerAnalyticsTotal(cells),
      {
        credited: { amount: 0, units: 0, unitPrice: null, reversedOrders: [] },
        lifetime: { units: 0, amount: 0 },
      },
      null,
    );
    expect(result.total).toEqual({
      orders: sales.orders,
      delivered: sales.delivered,
      refused: sales.refused,
      saleRate: sales.saleRate,
      inProgress: sales.inProgress,
      cancelled: sales.cancelled,
    });
    expect(result.total.saleRate).toBe(60);
  });

  it('haftalar: davrdagi har Toshkent haftasi (dushanba), bo‘sh hafta ham, chetlari davr bilan kesilgan', () => {
    const result = view([
      cell('1726', '2027-01-18', { orders: 2, delivered: 1, refused: 1 }),
    ]);
    expect(result.weeks).toEqual([
      // 2027-01-06 — chorshanba: hafta 2027-01-04 dan, davr 06 dan
      {
        week: '2027-01-04',
        from: '2027-01-06',
        to: '2027-01-10',
        orders: 0,
        delivered: 0,
        refused: 0,
        saleRate: null,
      },
      {
        week: '2027-01-11',
        from: '2027-01-11',
        to: '2027-01-17',
        orders: 0,
        delivered: 0,
        refused: 0,
        saleRate: null,
      },
      // 2027-01-19 — seshanba: davr shu kuni tugaydi
      {
        week: '2027-01-18',
        from: '2027-01-18',
        to: '2027-01-19',
        orders: 2,
        delivered: 1,
        refused: 1,
        saleRate: 50,
      },
    ]);
    expect(wholesalerAnalyticsWeek('2027-01-04')).toBe('2027-01-04');
    expect(wholesalerAnalyticsWeek('2027-01-10')).toBe('2027-01-04');
    expect(wholesalerAnalyticsWeek('2027-01-01')).toBe('2026-12-28');
  });

  it('TC2: rad sabablari — doim 5 qator (operator + Elchi), ulush yig‘indisi aniq 100; Elchi rad = jami rad', () => {
    const result = view(
      [cell('1726', '2027-01-04', { orders: 5, delivered: 2, refused: 3 })],
      [
        { reason: LeadRejectReason.TOO_EXPENSIVE, count: 1 },
        { reason: LeadRejectReason.NOT_NEEDED, count: 1 },
        { reason: LeadRejectReason.BOUGHT_ELSEWHERE, count: 1 },
        { reason: LeadRejectReason.OTHER, count: 0 },
      ],
    );
    expect(result.rejectReasons).toEqual({
      total: 6,
      operator: 3,
      elchi: 3,
      items: [
        {
          reason: 'TOO_EXPENSIVE',
          source: WholesalerRejectSource.OPERATOR,
          count: 1,
          share: 17,
        },
        {
          reason: 'NOT_NEEDED',
          source: WholesalerRejectSource.OPERATOR,
          count: 1,
          share: 17,
        },
        {
          reason: 'BOUGHT_ELSEWHERE',
          source: WholesalerRejectSource.OPERATOR,
          count: 1,
          share: 16,
        },
        {
          reason: 'OTHER',
          source: WholesalerRejectSource.OPERATOR,
          count: 0,
          share: 0,
        },
        {
          reason: WHOLESALER_ELCHI_REFUSED,
          source: WholesalerRejectSource.ELCHI,
          count: 3,
          share: 50,
        },
      ],
    });
    expect(result.rejectReasons.items.reduce((s, r) => s + r.share!, 0)).toBe(
      100,
    );
    // rad umuman yo‘q — ulushlar null, qatorlar baribir bor
    const none = view([
      cell('1726', '2027-01-04', { orders: 1, delivered: 1 }),
    ]);
    expect(none.rejectReasons.total).toBe(0);
    expect(
      none.rejectReasons.items.map((r) => [r.reason, r.count, r.share]),
    ).toEqual([
      ['TOO_EXPENSIVE', 0, null],
      ['NOT_NEEDED', 0, null],
      ['BOUGHT_ELSEWHERE', 0, null],
      ['OTHER', 0, null],
      ['ELCHI_REFUSED', 0, null],
    ]);
  });

  it('ulushlar: har qanday sonlarda yig‘indi 100, nol sababga ulush tushmaydi', () => {
    for (const counts of [
      [1, 1, 1],
      [2, 1, 0, 0, 0],
      [7, 3, 5, 11, 13],
      [1, 0, 0, 0, 999],
      [33, 33, 33, 1, 0],
    ]) {
      const shares = wholesalerShares(counts);
      expect(shares.reduce((s, n) => s! + n!, 0)).toBe(100);
      counts.forEach((n, i) => {
        if (n === 0) expect(shares[i]).toBe(0);
      });
    }
    expect(wholesalerShares([0, 0])).toEqual([null, null]);
  });

  it('sotilish foizi: maxraj 0 — null, yaxlitlash (`:id/sales` bilan bitta funksiya)', () => {
    expect(wholesalerSaleRate(0, 0)).toBeNull();
    expect(wholesalerSaleRate(8, 2)).toBe(80);
    expect(wholesalerSaleRate(31, 6)).toBe(84);
    expect(wholesalerSaleRate(0, 3)).toBe(0);
  });

  it('haftalik kesh chegarasi — keyingi dushanba 00:00 Toshkent (UTC+5)', () => {
    // seshanba 12:00 Toshkent → keyingi dushanba
    expect(
      nextTashkentWeek(new Date('2027-01-19T07:00:00.000Z')).toISOString(),
    ).toBe('2027-01-24T19:00:00.000Z');
    // yakshanba 23:59:59 Toshkent (UTC da hali yakshanba 18:59) → ertasi
    expect(
      nextTashkentWeek(new Date('2027-01-24T18:59:59.999Z')).toISOString(),
    ).toBe('2027-01-24T19:00:00.000Z');
    // dushanba 00:00 Toshkent (UTC da hali yakshanba) → bir haftadan keyin
    expect(
      nextTashkentWeek(new Date('2027-01-24T19:00:00.000Z')).toISOString(),
    ).toBe('2027-01-31T19:00:00.000Z');
  });

  it('javobda mijoz maydoni yo‘q — faqat viloyat (SOATO va nom)', () => {
    const result = view([
      cell('1726', '2027-01-04', { orders: 1, delivered: 1 }),
    ]);
    expect(
      responseKeys(result).filter((key) => CUSTOMER_KEY.test(key)),
    ).toEqual([]);
    expect(responseKeys(result)).toContain('regionName');
  });

  describe('ichki RPC kirishi', () => {
    const fail = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
        return (e as BadRequestException).getResponse() as {
          details: Array<{ field: string }>;
        };
      }
      throw new Error('xato kutilgan edi');
    };

    it('checkout: optovik, mahsulotlar (takrorsiz) va davr', () => {
      expect(
        wholesalerAnalyticsOrdersInput({
          wholesalerId: '15',
          productIds: ['42', '43', '42'],
          ...PERIOD,
        }),
      ).toEqual({ wholesalerId: '15', productIds: ['42', '43'], ...PERIOD });
      for (const [over, field] of [
        [{ wholesalerId: 'x' }, 'wholesalerId'],
        [{ productIds: [] }, 'productIds'],
        [{ productIds: '42' }, 'productIds'],
        [{ productIds: ['42', '0'] }, 'productIds'],
        [
          {
            productIds: Array.from(
              { length: WHOLESALER_ANALYTICS_MAX_PRODUCTS + 1 },
              (_, i) => String(i + 1),
            ),
          },
          'productIds',
        ],
        [{ from: '2027-02-30' }, 'from'],
        [{ from: '2027-01-20' }, 'from'],
      ] as Array<[Record<string, unknown>, string]>)
        expect(
          fail(() =>
            wholesalerAnalyticsOrdersInput({
              wholesalerId: '15',
              productIds: ['42'],
              ...PERIOD,
              ...over,
            }),
          ).details[0].field,
        ).toBe(field);
    });

    it('lead: mahsulotlar va davr (optovik kerak emas)', () => {
      expect(
        wholesalerRejectReasonsInput({ productIds: ['42'], ...PERIOD }),
      ).toEqual({ productIds: ['42'], ...PERIOD });
      expect(
        fail(() =>
          wholesalerRejectReasonsInput({ productIds: ['a'], ...PERIOD }),
        ).details[0].field,
      ).toBe('productIds');
      expect(
        fail(() =>
          wholesalerRejectReasonsInput({
            productIds: ['42'],
            from: '2026-01-01',
            to: '2027-01-19',
          }),
        ).details[0].field,
      ).toBe('to');
    });
  });
});
