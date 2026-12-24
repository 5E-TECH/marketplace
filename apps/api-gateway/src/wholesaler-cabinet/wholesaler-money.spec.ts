import {
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  CATALOG_DISPLAY_LOOKUP,
  Role,
  WHOLESALER_CABINET_RPC,
  WHOLESALER_MONEY_RPC,
  WholesalerMoneyMovementsQueryDto,
  WholesalerMoneyMovementsResult,
  WholesalerMoneyState,
} from '@app/common';
import { WholesalerMoneyController } from './wholesaler-money.controller';

const user = { sub: '501', role: Role.WHOLESALER } as never;

const ROW = (productId: string) => ({
  id: `2027-01-12:${productId}:PAYABLE:140000`,
  day: '2027-01-12',
  productId,
  state: WholesalerMoneyState.PAYABLE,
  quantity: 1,
  unitPrice: 140000,
  amount: 140000,
  entries: 1,
  elchiPaidAt: null,
  reconciliation: null,
  settlementNumber: null,
  orders: [],
  reversal: null,
});
const PAGE: WholesalerMoneyMovementsResult = {
  items: [ROW('501'), ROW('502')],
  total: 2,
  page: 1,
  limit: 10,
  totalPages: 1,
  entries: 2,
  amount: 280000,
  counts: { ALL: 2, HELD: 0, PAYABLE: 2, REVERSED: 0, PAID: 0 },
};

describe('BE-133: GET /wholesaler/money/movements — gateway', () => {
  const make = (options: { shop?: Error; names?: Error } = {}) => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }) => {
        if (pattern.cmd === WHOLESALER_CABINET_RPC.ME)
          return options.shop
            ? throwError(() => options.shop)
            : of({ id: '15', status: 'ACTIVE' });
        if (pattern.cmd === CATALOG_DISPLAY_LOOKUP)
          return options.names
            ? throwError(() => options.names)
            : of({
                shops: [],
                products: [
                  {
                    id: '501',
                    name: 'Simsiz quloqchinlar',
                    imageUrl: null,
                    expiryTracked: false,
                  },
                ],
                variants: [],
              });
        throw new Error(`kutilmagan: ${pattern.cmd}`);
      }),
    };
    const finance = { send: jest.fn(() => of(PAGE)) };
    return {
      controller: new WholesalerMoneyController(
        catalog as never,
        finance as never,
      ),
      catalog,
      finance,
    };
  };

  it('optovik — foydalanuvchiniki (so‘rovdan emas); filtrlar moliyaga; nom katalogdan, topilmasa #ID', async () => {
    const { controller, finance, catalog } = make();
    const res = await controller.movements(user, {
      state: WholesalerMoneyState.PAYABLE,
      search: 'L-1071',
      from: '2027-01-01',
      to: '2027-01-14',
      productId: '501',
      page: 2,
      limit: 5,
    });
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_CABINET_RPC.ME },
      { ownerUserId: '501' },
    );
    expect(finance.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_MONEY_RPC.MOVEMENTS },
      {
        wholesalerId: '15',
        state: 'PAYABLE',
        search: 'L-1071',
        from: '2027-01-01',
        to: '2027-01-14',
        productId: '501',
        page: 2,
        limit: 5,
      },
    );
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: CATALOG_DISPLAY_LOOKUP },
      { productIds: ['501', '502'] },
    );
    expect(res.items.map((r) => r.productName)).toEqual([
      'Simsiz quloqchinlar',
      '#502',
    ]);
    expect(res).toMatchObject({
      total: 2,
      amount: 280000,
      counts: PAGE.counts,
    });
  });

  it('katalog nomlari javob bermasa — ro‘yxat baribir (#ID)', async () => {
    const { controller } = make({ names: new Error('timeout') });
    const res = await controller.movements(user, {});
    expect(res.items.map((r) => r.productName)).toEqual(['#501', '#502']);
  });

  it('optovik yozuvi yo‘q — 403, moliyaga so‘rov ketmaydi', async () => {
    const { controller, finance } = make({
      shop: new NotFoundException('yo‘q'),
    });
    await expect(controller.movements(user, {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(finance.send).not.toHaveBeenCalled();
  });

  it('so‘rov DTO: noto‘g‘ri holat, sana, mahsulot va limit — 400', async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const meta = {
      type: 'query' as const,
      metatype: WholesalerMoneyMovementsQueryDto,
    };
    for (const bad of [
      { state: 'HOLD' },
      { from: '2027-02-30' },
      { productId: 'abc' },
      { limit: '101' },
      { page: '0' },
      { wholesalerId: '16' },
    ])
      await expect(pipe.transform(bad, meta)).rejects.toThrow();
    await expect(
      pipe.transform({ state: 'HELD', limit: '20', page: '2' }, meta),
    ).resolves.toMatchObject({ state: 'HELD', limit: 20, page: 2 });
  });
});
