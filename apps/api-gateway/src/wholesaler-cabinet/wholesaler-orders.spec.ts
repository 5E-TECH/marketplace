import {
  BadRequestException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  Role,
  ROLES_KEY,
  WHOLESALER_CABINET_RPC,
  WHOLESALER_ORDERS_RPC,
  WholesalerCabinetReturnActDto,
  WholesalerOrderInspection,
  WholesalerOrdersPageDto,
  WholesalerReturnActStatus,
  WholesalerReturnKind,
  WholesalerReturnOrdersPage,
  WholesalerReturnStage,
} from '@app/common';
import { WholesalerOrdersController } from './wholesaler-orders.controller';
import {
  WHOLESALER_ORDERS_PAGE_EXAMPLE,
  WHOLESALER_RETURNS_PAGE_EXAMPLE,
} from './wholesaler.examples';

const user = { sub: '501', role: Role.WHOLESALER } as never;

const ORDERS: WholesalerOrdersPageDto = WHOLESALER_ORDERS_PAGE_EXAMPLE;
const RETURNS: WholesalerReturnOrdersPage = {
  items: [
    {
      orderId: '1302',
      orderNumber: 'L-1302',
      kind: WholesalerReturnKind.REFUSED,
      stage: WholesalerReturnStage.AT_COURIER,
      returnedAt: '2027-01-15T12:05:00.000Z',
      productId: '42',
      productName: 'Simsiz quloqchin',
      quantity: 1,
      regionName: 'Farg‘ona viloyati',
      amount: null,
      variantIds: ['842'],
    },
    {
      orderId: '1284',
      orderNumber: 'L-1284',
      kind: WholesalerReturnKind.CUSTOMER_RETURN,
      stage: WholesalerReturnStage.SORTED,
      returnedAt: '2027-01-13T09:00:00.000Z',
      productId: '42',
      productName: 'Simsiz quloqchin',
      quantity: 2,
      regionName: 'Toshkent shahri',
      amount: 280000,
      variantIds: ['842', '942'],
    },
  ],
  total: 2,
  page: 1,
  limit: 20,
  counts: { ALL: 2, REFUSED: 1, CUSTOMER_RETURN: 1 },
};
const INSPECTIONS: WholesalerOrderInspection[] = [
  {
    orderRef: '1284',
    variantId: '842',
    sellable: 1,
    defective: 0,
    inspectedAt: '2027-01-14T07:30:00.000Z',
    handed: 0,
    act: null,
  },
  {
    orderRef: '1284',
    variantId: '942',
    sellable: 0,
    defective: 1,
    inspectedAt: '2027-01-14T07:30:00.000Z',
    handed: 1,
    act: 'OT-000003',
  },
];
const ACTS: WholesalerCabinetReturnActDto[] = [
  {
    id: 'OT-000003',
    number: 'OT-000003',
    status: WholesalerReturnActStatus.HANDED,
    createdAt: '2027-01-15T09:00:00.000Z',
    handedAt: '2027-01-16T11:00:00.000Z',
    quantity: 5,
    defective: 3,
    lotReturn: 2,
    lines: 3,
    signed: true,
  },
];

describe('BE-61 (OPT-3): GET /wholesaler/orders va /wholesaler/returns — gateway', () => {
  const reply = (value: unknown) =>
    value instanceof Error ? throwError(() => value) : of(value);

  const make = (
    options: {
      me?: unknown;
      orders?: unknown;
      returns?: unknown;
      acts?: unknown;
      inspections?: unknown;
    } = {},
  ) => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }) => {
        if (pattern.cmd === WHOLESALER_CABINET_RPC.ME)
          return reply(options.me ?? { id: '15', status: 'ACTIVE' });
        throw new Error(`kutilmagan: ${pattern.cmd}`);
      }),
    };
    const checkout = {
      send: jest.fn((pattern: { cmd: string }) =>
        pattern.cmd === WHOLESALER_ORDERS_RPC.ORDERS
          ? reply(options.orders ?? ORDERS)
          : reply(options.returns ?? RETURNS),
      ),
    };
    const inventory = {
      send: jest.fn((pattern: { cmd: string }) =>
        pattern.cmd === WHOLESALER_ORDERS_RPC.RETURN_ACTS
          ? reply(options.acts ?? ACTS)
          : reply(options.inspections ?? INSPECTIONS),
      ),
    };
    return {
      controller: new WholesalerOrdersController(
        catalog as never,
        checkout as never,
        inventory as never,
      ),
      catalog,
      checkout,
      inventory,
    };
  };

  it('faqat WHOLESALER roli (sinf darajasida)', () => {
    expect(Reflect.getMetadata(ROLES_KEY, WholesalerOrdersController)).toEqual([
      Role.WHOLESALER,
    ]);
  });

  it('orders: optovik — JWT foydalanuvchisidan (TC3), filtrlar checkout ga; javob o‘zgarishsiz', async () => {
    const { controller, catalog, checkout } = make();
    await expect(
      controller.orders(
        {
          status: 'DELIVERED' as never,
          productId: '42',
          from: '2027-01-01',
          to: '2027-01-31',
          page: 2,
          limit: 10,
        },
        user,
      ),
    ).resolves.toBe(ORDERS);
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_CABINET_RPC.ME },
      { ownerUserId: '501' },
    );
    expect(checkout.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_ORDERS_RPC.ORDERS },
      {
        wholesalerId: '15',
        status: 'DELIVERED',
        productId: '42',
        from: '2027-01-01',
        to: '2027-01-31',
        page: 2,
        limit: 10,
      },
    );
    await controller.orders({}, user);
    expect(checkout.send).toHaveBeenLastCalledWith(
      { cmd: WHOLESALER_ORDERS_RPC.ORDERS },
      {
        wholesalerId: '15',
        status: null,
        productId: null,
        from: null,
        to: null,
        page: null,
        limit: null,
      },
    );
  });

  it('davr from > to — 400 details[from], servislarga so‘rov ketmaydi', async () => {
    const { controller, catalog, checkout } = make();
    const error = (await controller
      .orders({ from: '2027-01-10', to: '2027-01-09' }, user)
      .catch((e: unknown) => e)) as BadRequestException;
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toMatchObject({
      details: [{ field: 'from' }],
    });
    await expect(
      controller.returns({ from: '2027-01-10', to: '2027-01-09' }, user),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(catalog.send).not.toHaveBeenCalled();
    expect(checkout.send).not.toHaveBeenCalled();
  });

  it('optovik yozuvi yo‘q — 403', async () => {
    const { controller, checkout } = make({
      me: new HttpException('Optovik topilmadi', 404),
    });
    await expect(controller.orders({}, user)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(controller.returns({}, user)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(checkout.send).not.toHaveBeenCalled();
  });

  it('returns: sahifa va OT-aktlar o‘z optovigi bilan; saralash natijasi faqat SORTED qator juftlari bilan', async () => {
    const { controller, checkout, inventory } = make();
    const view = await controller.returns(
      { kind: WholesalerReturnKind.CUSTOMER_RETURN },
      user,
    );
    expect(checkout.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_ORDERS_RPC.RETURNS },
      {
        wholesalerId: '15',
        kind: 'CUSTOMER_RETURN',
        productId: null,
        from: null,
        to: null,
        page: null,
        limit: null,
      },
    );
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_ORDERS_RPC.RETURN_ACTS },
      { wholesalerId: '15' },
    );
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_ORDERS_RPC.INSPECTIONS },
      {
        wholesalerId: '15',
        lines: [
          { orderRef: '1284', variantId: '842' },
          { orderRef: '1284', variantId: '942' },
        ],
      },
    );
    // Swagger misoli — haqiqiy javob shakli
    expect(view).toEqual(WHOLESALER_RETURNS_PAGE_EXAMPLE);
    // TC2: mijoz ma’lumoti va ichki variantlar yo‘q
    const text = JSON.stringify(view);
    for (const key of ['variantIds', 'phone', 'address', 'district', 'buyer'])
      expect(text).not.toContain(key);
  });

  it('returns: saralangan qator yo‘q — saralash so‘rovi ketmaydi', async () => {
    const { controller, inventory } = make({
      returns: { ...RETURNS, items: [RETURNS.items[0]], total: 1 },
    });
    const view = await controller.returns({}, user);
    expect(view.items[0].sorting).toBeNull();
    expect(inventory.send).toHaveBeenCalledTimes(1);
  });

  it('returns: qisman javob yo‘q — checkout yoki ombor ishlamasa xato', async () => {
    await expect(
      make({ acts: new HttpException('inventory', 504) }).controller.returns(
        {},
        user,
      ),
    ).rejects.toBeInstanceOf(HttpException);
    await expect(
      make({
        inspections: new HttpException('inventory', 500),
      }).controller.returns({}, user),
    ).rejects.toBeInstanceOf(HttpException);
    await expect(
      make({ returns: new HttpException('checkout', 504) }).controller.returns(
        {},
        user,
      ),
    ).rejects.toBeInstanceOf(HttpException);
  });
});
