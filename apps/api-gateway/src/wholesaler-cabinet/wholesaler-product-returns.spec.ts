import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  Role,
  WHOLESALER_CABINET_RPC,
  WHOLESALER_RETURNS_RPC,
  WholesalerProductReturnOrdersResult,
  WholesalerProductReturnState as S,
  WholesalerProductReversal,
  WholesalerReturnInspectionsResult,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { WholesalerProductsController } from './wholesaler-products.controller';
import { WHOLESALER_PRODUCT_RETURNS_EXAMPLE } from './wholesaler.examples';

const user = { sub: '501', role: Role.WHOLESALER } as never;
/** Toshkent 2027-01-14 15:00 — oyna boshi 2026-12-16 (bugun bilan 30 kun). */
const NOW = new Date('2027-01-14T10:00:00.000Z');
const INPUT = { wholesalerId: '15', productId: '42', since: '2026-12-16' };

const ORDERS: WholesalerProductReturnOrdersResult = {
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
  graded: [
    { orderId: '1029', orderNumber: 'L-1029', variantIds: ['842'] },
    { orderId: '1012', orderNumber: 'L-1012', variantIds: ['842', '1842'] },
  ],
};
const INSPECTIONS: WholesalerReturnInspectionsResult = {
  restocked: [
    { orderRef: '1029', quantity: 1, at: '2027-01-14T05:44:00.000Z' },
  ],
  defective: 2,
};
const REVERSALS: WholesalerProductReversal[] = [
  {
    orderNumber: 'L-1031',
    at: '2027-01-14T07:05:00.000Z',
    quantity: 1,
    amount: 140000,
  },
];
/** Panel variantlari (`catalog.wholesaler.variants`) — optovikning hamma mahsuloti. */
const VARIANTS = [
  { productId: '41', productName: 'Choynak', variantId: '841', sku: 'K-41' },
  { productId: '42', productName: 'Quloqchin', variantId: '842', sku: 'E-42' },
  { productId: '42', productName: 'Quloqchin', variantId: '942', sku: 'E-42B' },
];

describe('BE-25 (FE-23 §7): GET /wholesaler/products/{id}/returns — gateway', () => {
  beforeEach(() => {
    // faqat sana: rxjs `timeout` haqiqiy taymerda qoladi
    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
        'nextTick',
        'queueMicrotask',
      ],
    });
  });
  afterEach(() => jest.useRealTimers());

  const reply = (value: unknown) =>
    value instanceof Error ? throwError(() => value) : of(value);

  const make = (
    options: {
      productError?: Error;
      variants?: unknown;
      checkout?: WholesalerProductReturnOrdersResult | Error;
      finance?: WholesalerProductReversal[] | Error;
      inventory?: WholesalerReturnInspectionsResult | Error;
    } = {},
  ) => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }) => {
        if (pattern.cmd === WHOLESALER_CABINET_RPC.PRODUCT_GET)
          return options.productError
            ? throwError(() => options.productError)
            : of({ id: '42', shopId: '15', basePrice: 140000 });
        if (pattern.cmd === WHOLESALER_CABINET_RPC.VARIANTS)
          return reply(options.variants ?? VARIANTS);
        throw new Error(`kutilmagan: ${pattern.cmd}`);
      }),
    };
    const checkout = { send: jest.fn(() => reply(options.checkout ?? ORDERS)) };
    const finance = {
      send: jest.fn(() => reply(options.finance ?? REVERSALS)),
    };
    const inventory = {
      send: jest.fn(() => reply(options.inventory ?? INSPECTIONS)),
    };
    return {
      controller: new WholesalerProductsController(
        catalog as never,
        { send: jest.fn() } as never,
        checkout as never,
        finance as never,
        inventory as never,
      ),
      catalog,
      checkout,
      finance,
      inventory,
    };
  };

  it('egalik catalog da, optovik — mahsulot egasi; uch manba bitta kirish bilan; ombor — checkout juftlari va shu mahsulot panel variantlari', async () => {
    const { controller, catalog, checkout, finance, inventory } = make();
    await expect(controller.returns('42', user)).resolves.toEqual(
      WHOLESALER_PRODUCT_RETURNS_EXAMPLE,
    );
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_CABINET_RPC.PRODUCT_GET },
      { ownerUserId: '501', productId: '42' },
    );
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_CABINET_RPC.VARIANTS },
      { wholesalerId: '15' },
    );
    expect(checkout.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_RETURNS_RPC.ORDERS },
      INPUT,
    );
    expect(finance.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_RETURNS_RPC.REVERSALS },
      INPUT,
    );
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_RETURNS_RPC.INSPECTIONS },
      {
        ...INPUT,
        // boshqa mahsulot varianti berilmaydi
        variants: VARIANTS.filter((v) => v.productId === '42'),
        lines: [
          { orderRef: '1029', variantId: '842' },
          { orderRef: '1012', variantId: '842' },
          { orderRef: '1012', variantId: '1842' },
        ],
      },
    );
  });

  it('oyna — bugun bilan oxirgi 30 Toshkent kuni: 23:59:59.999 va 00:00 (UTC+5) chegarasida bir kun suriladi', async () => {
    for (const [now, since] of [
      ['2027-01-14T18:59:59.999Z', '2026-12-16'],
      ['2027-01-14T19:00:00.000Z', '2026-12-17'],
    ]) {
      jest.setSystemTime(new Date(now));
      const { controller, checkout, finance, inventory } = make();
      await controller.returns('42', user);
      for (const client of [checkout, finance, inventory])
        expect(client.send).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ since }),
        );
    }
  });

  it('boshqa optovik mahsuloti — 403, yo‘q yoki o‘chirilgan — 404 (catalog o‘zgarmay); boshqa manba so‘ralmaydi', async () => {
    for (const [error, status] of [
      [new ForbiddenException('Boshqa optovikning mahsuloti'), 403],
      [new NotFoundException('Mahsulot topilmadi'), 404],
    ] as const) {
      const { controller, catalog, checkout, finance, inventory } = make({
        productError: error,
      });
      await expect(controller.returns('43', user)).rejects.toMatchObject({
        status,
      });
      expect(catalog.send).toHaveBeenCalledTimes(1);
      expect(checkout.send).not.toHaveBeenCalled();
      expect(finance.send).not.toHaveBeenCalled();
      expect(inventory.send).not.toHaveBeenCalled();
    }
    expect(() => new ParseLeadIdPipe().transform('abc')).toThrow(
      BadRequestException,
    );
  });

  it('qisman javob yo‘q: checkout, moliya, katalog variantlari yoki ombor javob bermasa — xato (5xx), 404 emas', async () => {
    for (const fail of [
      { checkout: new Error('checkout yo‘q') },
      { finance: new Error('moliya yo‘q') },
      { variants: new Error('katalog yo‘q') },
      { inventory: new Error('ombor yo‘q') },
    ]) {
      const { controller } = make(fail);
      const error = (await controller
        .returns('42', user)
        .catch((e: unknown) => e)) as HttpException;
      expect(error).toBeInstanceOf(HttpException);
      expect(error.getStatus()).toBe(500);
    }
  });

  it('aralash buyurtma: ombor qaytargan, lekin checkout bermagan buyurtma (boshqa optovikniki) chiqmaydi', async () => {
    const { controller } = make({
      checkout: { open: [], graded: [ORDERS.graded[0]] },
      finance: [],
      inventory: {
        restocked: [
          { orderRef: '1029', quantity: 1, at: '2027-01-14T05:44:00.000Z' },
          { orderRef: '7777', quantity: 4, at: '2027-01-14T06:00:00.000Z' },
        ],
        defective: 0,
      },
    });
    await expect(controller.returns('42', user)).resolves.toEqual({
      items: [
        {
          state: S.RESTOCKED,
          orders: ['L-1029'],
          at: '2027-01-14T05:44:00.000Z',
          quantity: 1,
          amount: null,
        },
      ],
      defective: 0,
    });
  });

  it('variant ham, saralangan buyurtma ham yo‘q — ombor so‘ralmaydi, brak 0; frontend kalitlari doim bor (items, defective)', async () => {
    const { controller, inventory } = make({
      variants: [VARIANTS[0]],
      checkout: { open: [], graded: [] },
      finance: [],
    });
    const view = await controller.returns('42', user);
    expect(view).toEqual({ items: [], defective: 0 });
    expect(inventory.send).not.toHaveBeenCalled();
  });

  it('frontend o‘qiydigan maydonlar: har qatorda state, orders (massiv), at (ISO sana), quantity (son), amount (son yoki null)', async () => {
    const { controller } = make();
    const view = await controller.returns('42', user);
    expect(Array.isArray(view.items)).toBe(true);
    expect(typeof view.defective).toBe('number');
    for (const item of view.items) {
      expect(Object.values(S)).toContain(item.state);
      expect(Array.isArray(item.orders)).toBe(true);
      expect(item.orders.length).toBeGreaterThan(0);
      expect(item.orders.every((n) => /^L-\d+$/.test(n))).toBe(true);
      expect(new Date(item.at).toISOString()).toBe(item.at);
      expect(Number.isInteger(item.quantity)).toBe(true);
      if (item.state === S.REFUNDED)
        expect(Number.isInteger(item.amount)).toBe(true);
      else expect(item.amount).toBeNull();
    }
    // misol shartnomaga mos: eng yangisi tepada
    const times = WHOLESALER_PRODUCT_RETURNS_EXAMPLE.items.map((i) => i.at);
    expect([...times].sort().reverse()).toEqual(times);
  });
});
