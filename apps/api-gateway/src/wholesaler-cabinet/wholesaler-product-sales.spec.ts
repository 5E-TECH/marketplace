import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  AllExceptionsFilter,
  Role,
  WHOLESALER_CABINET_RPC,
  WHOLESALER_SALES_RPC,
  WholesalerProductCreditResult,
  WholesalerProductOrdersResult,
  WholesalerProductSalesQueryDto,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { WholesalerProductsController } from './wholesaler-products.controller';
import { WHOLESALER_PRODUCT_SALES_EXAMPLE } from './wholesaler.examples';

const user = { sub: '501', role: Role.WHOLESALER } as never;
const PERIOD = { from: '2027-01-08', to: '2027-01-14' };
const ORDERS: WholesalerProductOrdersResult = {
  orders: 42,
  delivered: 31,
  refused: 6,
  inProgress: { warehouse: 3, transit: 1 },
  cancelled: 1,
};
const CREDIT: WholesalerProductCreditResult = {
  credited: {
    amount: 4200000,
    units: 30,
    unitPrice: 140000,
    reversedOrders: ['L-1031'],
  },
  lifetime: { units: 187, amount: 26180000 },
};

/** Gateway xato javobi (`AllExceptionsFilter`) — frontend `details` ni o‘qiydi. */
function body(error: unknown) {
  const json = jest.fn();
  new AllExceptionsFilter().catch(
    error as HttpException,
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
  return json.mock.calls[0][0] as {
    statusCode: number;
    details?: Array<{ field: string; error: string }>;
  };
}

describe('BE-25 (FE-23 §7): GET /wholesaler/products/{id}/sales — gateway', () => {
  const make = (
    options: {
      product?: Record<string, unknown>;
      productError?: Error;
      checkout?: WholesalerProductOrdersResult | Error;
      finance?: WholesalerProductCreditResult | Error;
    } = {},
  ) => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }) => {
        if (pattern.cmd !== WHOLESALER_CABINET_RPC.PRODUCT_GET)
          throw new Error(`kutilmagan: ${pattern.cmd}`);
        return options.productError
          ? throwError(() => options.productError)
          : of(
              options.product ?? {
                id: '42',
                shopId: '15',
                basePrice: 150000,
                status: 'ACTIVE',
              },
            );
      }),
    };
    const reply = (value: unknown) =>
      value instanceof Error ? throwError(() => value) : of(value);
    const checkout = {
      send: jest.fn(() => reply(options.checkout ?? ORDERS)),
    };
    const finance = {
      send: jest.fn(() => reply(options.finance ?? CREDIT)),
    };
    const files = { send: jest.fn() };
    return {
      controller: new WholesalerProductsController(
        catalog as never,
        files as never,
        checkout as never,
        finance as never,
        { send: jest.fn() } as never,
      ),
      catalog,
      checkout,
      finance,
    };
  };

  it('egalik catalog da (mahsulot kartasi bilan bir xil), optovik — mahsulot egasi; checkout va moliya bir xil kirish bilan', async () => {
    const { controller, catalog, checkout, finance } = make();
    await expect(controller.sales('42', PERIOD, user)).resolves.toEqual(
      WHOLESALER_PRODUCT_SALES_EXAMPLE,
    );
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_CABINET_RPC.PRODUCT_GET },
      { ownerUserId: '501', productId: '42' },
    );
    const input = { wholesalerId: '15', productId: '42', ...PERIOD };
    expect(checkout.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_SALES_RPC.ORDERS },
      input,
    );
    expect(finance.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_SALES_RPC.CREDITED },
      input,
    );
  });

  it('boshqa optovik mahsuloti — 403, yo‘q yoki o‘chirilgan — 404 (catalog o‘zgarmay); checkout va moliya so‘ralmaydi', async () => {
    for (const [error, status] of [
      [new ForbiddenException('Boshqa optovikning mahsuloti'), 403],
      [new NotFoundException('Mahsulot topilmadi'), 404],
    ] as const) {
      const { controller, checkout, finance } = make({ productError: error });
      await expect(controller.sales('43', PERIOD, user)).rejects.toMatchObject({
        status,
      });
      expect(checkout.send).not.toHaveBeenCalled();
      expect(finance.send).not.toHaveBeenCalled();
    }
  });

  it('davr: from > to va 366 kundan uzun — 400 details, hech qaysi servis so‘ralmaydi', async () => {
    const { controller, catalog, checkout, finance } = make();
    const reject = async (query: { from: string; to: string }) => {
      const error = await controller
        .sales('42', query, user)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      return body(error).details;
    };
    expect(await reject({ from: '2027-01-15', to: '2027-01-14' })).toEqual([
      { field: 'from', error: 'from to dan keyin bo‘lmasin' },
    ]);
    expect(await reject({ from: '2026-01-13', to: '2027-01-14' })).toEqual([
      { field: 'to', error: 'Davr 366 kundan oshmasin' },
    ]);
    expect(catalog.send).not.toHaveBeenCalled();
    expect(checkout.send).not.toHaveBeenCalled();
    expect(finance.send).not.toHaveBeenCalled();
    // chegara: bir kun va 366 kun — o‘tadi
    await expect(
      controller.sales('42', { from: '2027-01-14', to: '2027-01-14' }, user),
    ).resolves.toMatchObject({ from: '2027-01-14', to: '2027-01-14' });
    await expect(
      controller.sales('42', { from: '2026-01-14', to: '2027-01-14' }, user),
    ).resolves.toMatchObject({ from: '2026-01-14' });
  });

  it('so‘rov parametrlari (global ValidationPipe): from/to majburiy haqiqiy sana; noto‘g‘ri mahsulot ID si — 400', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const details = async (query: Record<string, unknown>) =>
      body(
        await pipe
          .transform(query, {
            type: 'query',
            metatype: WholesalerProductSalesQueryDto,
          })
          .catch((e: unknown) => e),
      ).details;
    expect(await details({ to: '2027-01-14' })).toEqual([
      { field: 'from', error: 'from YYYY-MM-DD sana bo‘lishi kerak' },
    ]);
    expect(await details({ from: '2027-01-08', to: '2027-02-30' })).toEqual([
      { field: 'to', error: 'to YYYY-MM-DD sana bo‘lishi kerak' },
    ]);
    expect(() => new ParseLeadIdPipe().transform('abc')).toThrow(
      BadRequestException,
    );
  });

  it('qisman javob yo‘q: checkout yoki moliya javob bermasa — xato (5xx), 404 emas (frontend panelga o‘tib ketmasin)', async () => {
    for (const fail of [
      { checkout: new Error('checkout yo‘q') },
      { finance: new Error('moliya yo‘q') },
    ]) {
      const { controller } = make(fail);
      const error = (await controller
        .sales('42', PERIOD, user)
        .catch((e: unknown) => e)) as HttpException;
      expect(error).toBeInstanceOf(HttpException);
      expect(error.getStatus()).toBe(500);
    }
  });

  it('davrda yozilgan dona yo‘q — unitPrice mahsulotning joriy bazaviy narxi; yetkazilgan ham, rad ham yo‘q — saleRate null', async () => {
    const { controller } = make({
      checkout: {
        orders: 2,
        delivered: 0,
        refused: 0,
        inProgress: { warehouse: 1, transit: 1 },
        cancelled: 0,
      },
      finance: {
        credited: { amount: 0, units: 0, unitPrice: null, reversedOrders: [] },
        lifetime: { units: 0, amount: 0 },
      },
    });
    await expect(controller.sales('42', PERIOD, user)).resolves.toEqual({
      ...PERIOD,
      orders: 2,
      delivered: 0,
      refused: 0,
      saleRate: null,
      inProgress: { warehouse: 1, transit: 1 },
      cancelled: 0,
      credited: { amount: 0, units: 0, unitPrice: 150000, reversedOrders: [] },
      lifetime: { units: 0, amount: 0 },
    });
  });

  it('frontend o‘qiydigan kalitlar doim bor (readDto: orders, delivered, refused, credited; lifetime, inProgress — obyekt)', async () => {
    const { controller } = make({
      product: { id: '42', shopId: '15', basePrice: null },
      finance: {
        credited: { amount: 0, units: 0, unitPrice: null, reversedOrders: [] },
        lifetime: { units: 0, amount: 0 },
      },
    });
    const view = await controller.sales('42', PERIOD, user);
    for (const key of [
      'from',
      'to',
      'orders',
      'delivered',
      'refused',
      'saleRate',
      'inProgress',
      'cancelled',
      'credited',
      'lifetime',
    ])
      expect(view).toHaveProperty(key);
    expect(view.credited.unitPrice).toBe(0);
    expect(Array.isArray(view.credited.reversedOrders)).toBe(true);
    // misol shartnomaga mos: beshta guruh yig‘indisi orders
    const e = WHOLESALER_PRODUCT_SALES_EXAMPLE;
    expect(
      e.delivered +
        e.refused +
        e.inProgress.warehouse +
        e.inProgress.transit +
        e.cancelled,
    ).toBe(e.orders);
  });
});
