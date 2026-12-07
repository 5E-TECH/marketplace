import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import { LeadOrderStatus } from './order-events.dto';
import {
  productSalesView,
  WHOLESALER_SALES_MAX_DAYS,
  WHOLESALER_SALES_STATUSES,
  wholesalerSalesInput,
  wholesalerSalesPeriod,
  WholesalerProductSalesQueryDto,
} from './wholesaler-sales.dto';

/** Xato javobi `details` — gateway filtri orqali (frontend shuni o‘qiydi). */
function detailsOf(error: unknown) {
  expect(error).toBeInstanceOf(BadRequestException);
  const json = jest.fn();
  new AllExceptionsFilter().catch(
    error as BadRequestException,
    {
      switchToHttp: () => ({
        getResponse: () => ({ status: () => ({ json }) }),
        getRequest: () => ({
          method: 'GET',
          url: '/wholesaler/products/42/sales',
        }),
      }),
    } as never,
  );
  const body = json.mock.calls[0][0] as {
    statusCode: number;
    details: Array<{ field: string; error: string }>;
  };
  expect(body.statusCode).toBe(400);
  return body.details;
}
const caught = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('xato kutilgan edi');
};

/** BE-25 (FE-23 §7): mahsulot kartasi «Sotuv» — davr, holat guruhlari va javob. */
describe('WholesalerProductSalesQueryDto', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const check = (query: Record<string, unknown>) =>
    pipe.transform(query, {
      type: 'query',
      metatype: WholesalerProductSalesQueryDto,
    }) as Promise<WholesalerProductSalesQueryDto>;

  it('from va to — majburiy, YYYY-MM-DD haqiqiy sana', async () => {
    await expect(
      check({ from: '2027-01-08', to: '2027-01-14' }),
    ).resolves.toEqual({ from: '2027-01-08', to: '2027-01-14' });
    // kabisa yili
    await expect(
      check({ from: '2028-02-29', to: '2028-02-29' }),
    ).resolves.toEqual({ from: '2028-02-29', to: '2028-02-29' });
  });

  it('noto‘g‘ri yoki yo‘q sana — 400, har maydonga bitta details qatori', async () => {
    for (const from of [
      undefined,
      '',
      '2027-1-08',
      '08.01.2027',
      '2027-02-30',
      '2027-02-29',
      '2027-13-01',
      '2027-01-08T00:00:00Z',
      // JS Date da bor, PostgreSQL `date` da yo‘q — 500 emas, 400
      '0000-01-01',
    ])
      expect(
        detailsOf(
          await check({ from, to: '2027-01-14' }).catch((e: unknown) => e),
        ),
      ).toEqual([
        { field: 'from', error: 'from YYYY-MM-DD sana bo‘lishi kerak' },
      ]);
    expect(
      detailsOf(await check({}).catch((e: unknown) => e)).map((d) => d.field),
    ).toEqual(['from', 'to']);
    expect(
      detailsOf(
        await check({
          from: '2027-01-08',
          to: '2027-01-14',
          wholesalerId: '16',
        }).catch((e: unknown) => e),
      ).map((d) => d.field),
    ).toEqual(['wholesalerId']);
  });
});

describe('wholesalerSalesPeriod / wholesalerSalesInput', () => {
  it('from ≤ to (bir kun ham), ko‘pi bilan 366 kun — ikkalasi ham kiradi', () => {
    expect(wholesalerSalesPeriod('2027-01-14', '2027-01-14')).toEqual({
      from: '2027-01-14',
      to: '2027-01-14',
    });
    // 2028 — kabisa: 2028-01-01 … 2028-12-31 = 366 kun
    expect(WHOLESALER_SALES_MAX_DAYS).toBe(366);
    expect(wholesalerSalesPeriod('2028-01-01', '2028-12-31')).toEqual({
      from: '2028-01-01',
      to: '2028-12-31',
    });
    expect(wholesalerSalesPeriod('2027-01-01', '2028-01-01')).toEqual({
      from: '2027-01-01',
      to: '2028-01-01',
    });
  });

  it('from > to — 400 details[from]; 367 kun — 400 details[to]; noto‘g‘ri sana — details[maydon]', () => {
    expect(
      detailsOf(
        caught(() => wholesalerSalesPeriod('2027-01-15', '2027-01-14')),
      ),
    ).toEqual([{ field: 'from', error: 'from to dan keyin bo‘lmasin' }]);
    expect(
      detailsOf(
        caught(() => wholesalerSalesPeriod('2027-01-01', '2028-01-02')),
      ),
    ).toEqual([{ field: 'to', error: 'Davr 366 kundan oshmasin' }]);
    expect(
      detailsOf(
        caught(() => wholesalerSalesPeriod('2027-01-01', '2027-02-30')),
      ),
    ).toEqual([{ field: 'to', error: 'to YYYY-MM-DD sana bo‘lishi kerak' }]);
    expect(
      detailsOf(
        caught(() => wholesalerSalesPeriod('0000-12-31', '0001-01-02')),
      ),
    ).toEqual([
      { field: 'from', error: 'from YYYY-MM-DD sana bo‘lishi kerak' },
    ]);
    expect(wholesalerSalesPeriod('0001-01-01', '0001-01-01')).toEqual({
      from: '0001-01-01',
      to: '0001-01-01',
    });
    expect(
      detailsOf(caught(() => wholesalerSalesPeriod(20270101, '2027-02-01'))),
    ).toEqual([
      { field: 'from', error: 'from YYYY-MM-DD sana bo‘lishi kerak' },
    ]);
  });

  it('ichki RPC kirishi: optovik va mahsulot ID si musbat BIGINT satr — aks holda 400 details', () => {
    const ok = {
      wholesalerId: '15',
      productId: '42',
      from: '2027-01-08',
      to: '2027-01-14',
    };
    expect(wholesalerSalesInput({ ...ok, extra: 'x' })).toEqual(ok);
    for (const wholesalerId of [undefined, '', '0', 'x', 15, '-1'])
      expect(
        detailsOf(caught(() => wholesalerSalesInput({ ...ok, wholesalerId }))),
      ).toEqual([{ field: 'wholesalerId', error: 'Optovik ID si noto‘g‘ri' }]);
    for (const productId of [undefined, '0', '1.5', '99999999999999999999'])
      expect(
        detailsOf(caught(() => wholesalerSalesInput({ ...ok, productId }))),
      ).toEqual([{ field: 'productId', error: 'Mahsulot ID si noto‘g‘ri' }]);
    expect(
      detailsOf(
        caught(() => wholesalerSalesInput({ ...ok, to: '2027-01-07' })),
      ),
    ).toEqual([{ field: 'from', error: 'from to dan keyin bo‘lmasin' }]);
    expect(
      detailsOf(caught(() => wholesalerSalesInput(undefined))).map(
        (d) => d.field,
      ),
    ).toEqual(['wholesalerId']);
  });
});

describe('WHOLESALER_SALES_STATUSES', () => {
  it('har lid buyurtma holati aynan bitta guruhda — beshta natija yig‘indisi orders ga teng', () => {
    const all = Object.values(WHOLESALER_SALES_STATUSES).flat();
    expect([...all].sort()).toEqual(Object.values(LeadOrderStatus).sort());
    expect(new Set(all).size).toBe(all.length);
    expect(WHOLESALER_SALES_STATUSES.RETURN_PATH).toEqual([
      LeadOrderStatus.RETURNING,
      LeadOrderStatus.RETURNED_GRADED,
    ]);
    // qaytarish so‘ralgan — mijozda (pul to‘langan), qaror kutilmoqda
    expect(WHOLESALER_SALES_STATUSES.DELIVERED).toContain(
      LeadOrderStatus.RETURN_REQUESTED,
    );
  });
});

describe('productSalesView', () => {
  const period = { from: '2027-01-08', to: '2027-01-14' };
  const orders = {
    orders: 42,
    delivered: 31,
    refused: 6,
    inProgress: { warehouse: 3, transit: 1 },
    cancelled: 1,
  };
  const credit = {
    credited: {
      amount: 4200000,
      units: 30,
      unitPrice: 140000,
      reversedOrders: ['L-1031'],
    },
    lifetime: { units: 187, amount: 26180000 },
  };

  it('FE-23 §7 shakli: davr, sonlar, saleRate = yetkazilgan ÷ (yetkazilgan + rad), yaxlitlangan', () => {
    expect(productSalesView(period, orders, credit, 150000)).toEqual({
      from: '2027-01-08',
      to: '2027-01-14',
      orders: 42,
      delivered: 31,
      refused: 6,
      saleRate: 84,
      inProgress: { warehouse: 3, transit: 1 },
      cancelled: 1,
      credited: {
        amount: 4200000,
        units: 30,
        unitPrice: 140000,
        reversedOrders: ['L-1031'],
      },
      lifetime: { units: 187, amount: 26180000 },
    });
    expect(
      productSalesView(
        period,
        { ...orders, delivered: 1, refused: 2 },
        credit,
        1,
      ).saleRate,
    ).toBe(33);
    expect(
      productSalesView(
        period,
        { ...orders, delivered: 2, refused: 1 },
        credit,
        1,
      ).saleRate,
    ).toBe(67);
  });

  it('yetkazilgan ham, rad ham yo‘q — saleRate null; davrda dona yo‘q — unitPrice joriy bazaviy narx, u ham yo‘q — 0', () => {
    const empty = productSalesView(
      period,
      {
        orders: 2,
        delivered: 0,
        refused: 0,
        inProgress: { warehouse: 2, transit: 0 },
        cancelled: 0,
      },
      {
        credited: { amount: 0, units: 0, unitPrice: null, reversedOrders: [] },
        lifetime: { units: 0, amount: 0 },
      },
      140000,
    );
    expect(empty.saleRate).toBeNull();
    expect(empty.credited).toEqual({
      amount: 0,
      units: 0,
      unitPrice: 140000,
      reversedOrders: [],
    });
    expect(
      productSalesView(
        period,
        orders,
        { ...credit, credited: { ...credit.credited, unitPrice: null } },
        null,
      ).credited.unitPrice,
    ).toBe(0);
  });

  it('frontend o‘qiydigan har maydon doim bor va son: buzuq yoki yo‘q qism — 0, bo‘sh ro‘yxat', () => {
    const view = productSalesView(period, {} as never, {} as never, null);
    expect(view).toEqual({
      from: '2027-01-08',
      to: '2027-01-14',
      orders: 0,
      delivered: 0,
      refused: 0,
      saleRate: null,
      inProgress: { warehouse: 0, transit: 0 },
      cancelled: 0,
      credited: { amount: 0, units: 0, unitPrice: 0, reversedOrders: [] },
      lifetime: { units: 0, amount: 0 },
    });
  });
});
