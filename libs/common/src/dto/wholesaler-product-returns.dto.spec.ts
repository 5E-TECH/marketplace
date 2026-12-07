import { BadRequestException } from '@nestjs/common';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import { LeadOrderStatus } from './order-events.dto';
import {
  productReturnsView,
  WHOLESALER_OPEN_RETURN_STATES,
  WHOLESALER_PRODUCT_RETURNS_LIMIT,
  WholesalerProductReturnOrdersResult,
  WholesalerProductReturnState as S,
  wholesalerReturnsInput,
  wholesalerReturnsSince,
} from './wholesaler-product-returns.dto';
import { WHOLESALER_RETURN_STAGES } from './wholesaler-stock.dto';

/** Xato javobi `details` — gateway filtri orqali (frontend shuni o‘qiydi). */
function detailsOf(fn: () => unknown) {
  let error: unknown;
  try {
    fn();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(BadRequestException);
  const json = jest.fn();
  new AllExceptionsFilter().catch(
    error as BadRequestException,
    {
      switchToHttp: () => ({
        getResponse: () => ({ status: () => ({ json }) }),
        getRequest: () => ({
          method: 'GET',
          url: '/wholesaler/products/42/returns',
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

const NO_ORDERS: WholesalerProductReturnOrdersResult = { open: [], graded: [] };
const graded = (...ids: string[]) =>
  ids.map((orderId) => ({
    orderId,
    orderNumber: `L-${orderId}`,
    variantIds: ['842'],
  }));

/** BE-25 (FE-23 §7): mahsulot kartasi «Qaytganlar» — oyna, ichki kirish va javob. */
describe('wholesalerReturnsSince', () => {
  it('bugun bilan oxirgi 30 Toshkent kuni — oyna boshi bugundan 29 kun oldin (UTC+5 chegarasi)', () => {
    // 2027-01-14 23:59:59.999 Toshkent — hali 14-yanvar
    expect(wholesalerReturnsSince(new Date('2027-01-14T18:59:59.999Z'))).toBe(
      '2026-12-16',
    );
    // 2027-01-15 00:00 Toshkent — yangi kun, oyna bir kun suriladi
    expect(wholesalerReturnsSince(new Date('2027-01-14T19:00:00.000Z'))).toBe(
      '2026-12-17',
    );
    // oy va kabisa yili chegarasi
    expect(wholesalerReturnsSince(new Date('2028-03-29T07:00:00.000Z'))).toBe(
      '2028-02-29',
    );
  });

  it('ochiq holatlar — qoldiq sahifasi «qaytmoqda» bilan bitta qoida (WHOLESALER_RETURN_STAGES)', () => {
    expect(
      WHOLESALER_OPEN_RETURN_STATES.map(({ state, statuses }) => [
        state,
        [...statuses],
      ]),
    ).toEqual([
      [S.SORTING, [...WHOLESALER_RETURN_STAGES.SORTING]],
      [S.AT_COURIER, [...WHOLESALER_RETURN_STAGES.AT_COURIER]],
    ]);
    expect(WHOLESALER_RETURN_STAGES).toEqual({
      SORTING: [LeadOrderStatus.RETURNING],
      AT_COURIER: [LeadOrderStatus.REFUSED],
    });
  });
});

describe('wholesalerReturnsInput', () => {
  const ok = { wholesalerId: '15', productId: '42', since: '2026-12-16' };

  it('ID lar va oyna boshi — to‘g‘ri bo‘lsa o‘sha qiymat', () => {
    expect(wholesalerReturnsInput({ ...ok, extra: 1 })).toEqual(ok);
  });

  it('noto‘g‘ri — 400 details[field]', () => {
    const cases: Array<[Record<string, unknown>, string, string]> = [
      [{ wholesalerId: 'x' }, 'wholesalerId', 'Optovik ID si noto‘g‘ri'],
      [{ wholesalerId: 15 }, 'wholesalerId', 'Optovik ID si noto‘g‘ri'],
      [{ productId: '0' }, 'productId', 'Mahsulot ID si noto‘g‘ri'],
      [{ productId: undefined }, 'productId', 'Mahsulot ID si noto‘g‘ri'],
      [
        { since: '2027-02-30' },
        'since',
        'since YYYY-MM-DD sana bo‘lishi kerak',
      ],
      [
        { since: '16.12.2026' },
        'since',
        'since YYYY-MM-DD sana bo‘lishi kerak',
      ],
      [{ since: undefined }, 'since', 'since YYYY-MM-DD sana bo‘lishi kerak'],
    ];
    for (const [over, field, error] of cases)
      expect(
        detailsOf(() => wholesalerReturnsInput({ ...ok, ...over })),
      ).toEqual([{ field, error }]);
    expect(detailsOf(() => wholesalerReturnsInput(undefined))).toEqual([
      { field: 'wholesalerId', error: 'Optovik ID si noto‘g‘ri' },
    ]);
  });
});

describe('productReturnsView', () => {
  it('manbalar birlashadi, eng yangisi tepada; amount faqat REFUNDED da; saralangan raqami checkout dan', () => {
    const view = productReturnsView(
      {
        open: [
          {
            state: S.SORTING,
            orders: ['L-1056', 'L-1044'],
            at: '2027-01-14T09:43:00.000Z',
            quantity: 2,
          },
          {
            state: S.AT_COURIER,
            orders: ['L-1101', 'L-1078'],
            at: '2027-01-13T08:10:00.000Z',
            quantity: 2,
          },
        ],
        graded: graded('1029'),
      },
      {
        restocked: [
          { orderRef: '1029', quantity: 1, at: '2027-01-14T05:44:00.000Z' },
        ],
        defective: 2,
      },
      [
        {
          orderNumber: 'L-1031',
          at: '2027-01-14T07:05:00.000Z',
          quantity: 1,
          amount: 140000,
        },
      ],
    );
    expect(view).toEqual({
      items: [
        {
          state: S.SORTING,
          orders: ['L-1056', 'L-1044'],
          at: '2027-01-14T09:43:00.000Z',
          quantity: 2,
          amount: null,
        },
        {
          state: S.REFUNDED,
          orders: ['L-1031'],
          at: '2027-01-14T07:05:00.000Z',
          quantity: 1,
          amount: 140000,
        },
        {
          state: S.RESTOCKED,
          orders: ['L-1029'],
          at: '2027-01-14T05:44:00.000Z',
          quantity: 1,
          amount: null,
        },
        {
          state: S.AT_COURIER,
          orders: ['L-1101', 'L-1078'],
          at: '2027-01-13T08:10:00.000Z',
          quantity: 2,
          amount: null,
        },
      ],
      defective: 2,
    });
  });

  it('bo‘sh manbalar — items [], defective 0 (frontend `items` va `defective` ni doim o‘qiydi)', () => {
    expect(
      productReturnsView(NO_ORDERS, { restocked: [], defective: 0 }, []),
    ).toEqual({ items: [], defective: 0 });
    expect(
      productReturnsView(
        undefined as never,
        undefined as never,
        undefined as never,
      ),
    ).toEqual({ items: [], defective: 0 });
  });

  it('checkout bermagan buyurtma, yaroqli donasi 0 va yaroqsiz vaqt — chiqmaydi (frontend `at` ni sana deb o‘qiydi)', () => {
    const view = productReturnsView(
      {
        open: [
          { state: S.SORTING, orders: ['L-1'], at: 'yo‘q', quantity: 1 },
          {
            state: S.AT_COURIER,
            orders: [],
            at: '2027-01-13T08:10:00.000Z',
            quantity: 0,
          },
          {
            state: 'RESTOCKED' as never,
            orders: ['L-2'],
            at: '2027-01-13T08:10:00.000Z',
            quantity: 1,
          },
        ],
        graded: graded('1029', '1030'),
      },
      {
        restocked: [
          // boshqa optovik buyurtmasi (checkout bermagan) — chiqmaydi
          { orderRef: '9999', quantity: 1, at: '2027-01-14T05:44:00.000Z' },
          { orderRef: '1029', quantity: 0, at: '2027-01-14T05:44:00.000Z' },
          { orderRef: '1030', quantity: 3, at: null as never },
        ],
        defective: -1,
      },
      [
        {
          orderNumber: '',
          at: '2027-01-14T07:05:00.000Z',
          quantity: 1,
          amount: 1,
        },
        { orderNumber: 'L-5', at: 'x', quantity: 1, amount: 1 },
      ],
    );
    expect(view).toEqual({ items: [], defective: 0 });
  });

  it('chegara: ochiq holat qatori doim, yopilgan voqealar eng yangisi — jami 50 tagacha; ochiq holatda buyurtmalar 50 tagacha, dona hammasidan', () => {
    const many = Array.from({ length: 60 }, (_, i) => String(2000 + i));
    const at = (i: number) =>
      new Date(Date.UTC(2027, 0, 14, 10, 0, 0) - i * 60_000).toISOString();
    const view = productReturnsView(
      {
        open: [
          {
            state: S.AT_COURIER,
            orders: many.map((id) => `L-${id}`),
            // eng eski — hamma yopilgan voqeadan ham eski
            at: '2026-11-01T00:00:00.000Z',
            quantity: 75,
          },
        ],
        graded: graded(...many),
      },
      {
        restocked: many.map((orderRef, i) => ({
          orderRef,
          quantity: 1,
          at: at(i),
        })),
        defective: 0,
      },
      [],
    );
    expect(view.items).toHaveLength(WHOLESALER_PRODUCT_RETURNS_LIMIT);
    // eng eski ochiq qator oxirida, lekin chiqdi
    expect(view.items[49]).toMatchObject({
      state: S.AT_COURIER,
      quantity: 75,
    });
    expect(view.items[49].orders).toHaveLength(
      WHOLESALER_PRODUCT_RETURNS_LIMIT,
    );
    expect(view.items[49].orders[0]).toBe('L-2000');
    // yopilganlardan eng yangi 49 tasi, yangisi tepada
    expect(view.items.slice(0, 49).map((item) => item.orders[0])).toEqual(
      many.slice(0, 49).map((id) => `L-${id}`),
    );
  });

  it('bir vaqtda — tartib aniq (holat, keyin buyurtma)', () => {
    const at = '2027-01-14T07:05:00.000Z';
    const view = productReturnsView(
      {
        open: [{ state: S.SORTING, orders: ['L-7'], at, quantity: 1 }],
        graded: graded('7'),
      },
      { restocked: [{ orderRef: '7', quantity: 1, at }], defective: 0 },
      [
        { orderNumber: 'L-7', at, quantity: 1, amount: 5 },
        { orderNumber: 'L-8', at, quantity: 1, amount: 5 },
      ],
    );
    expect(view.items.map((item) => [item.state, item.orders[0]])).toEqual([
      [S.SORTING, 'L-7'],
      [S.REFUNDED, 'L-8'],
      [S.REFUNDED, 'L-7'],
      [S.RESTOCKED, 'L-7'],
    ]);
  });
});
