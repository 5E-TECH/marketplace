import {
  ForbiddenException,
  HttpException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  AdminStaleLotDto,
  AdminStaleLotsQueryDto,
  AllExceptionsFilter,
  CATALOG_DISPLAY_LOOKUP,
  Role,
  ShopStatus,
  STALE_LOTS_RPC,
  WHOLESALER_CABINET_RPC,
  WholesalerStaleLotDto,
  WholesalerStaleLotsQueryDto,
} from '@app/common';
import { AdminInventoryController } from '../admin/admin-inventory.controller';
import { WholesalerStockController } from './wholesaler-stock.controller';
import { WHOLESALER_STALE_LOTS_EXAMPLE } from './wholesaler.examples';

const wholesalerUser = { sub: '501', role: Role.WHOLESALER } as never;
const admin = { sub: '7', role: Role.ADMIN } as never;

/** Gateway xato javobi (`AllExceptionsFilter`) — frontend `details` ni o‘qiydi. */
function body(error: unknown) {
  const json = jest.fn();
  new AllExceptionsFilter().catch(
    error as HttpException,
    {
      switchToHttp: () => ({
        getResponse: () => ({ status: () => ({ json }) }),
        getRequest: () => ({ method: 'GET', url: '/x' }),
      }),
    } as never,
  );
  return json.mock.calls[0][0] as {
    statusCode: number;
    details?: Array<{ field: string; error: string }>;
  };
}

const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});
const check = (metatype: new () => object, query: Record<string, unknown>) =>
  pipe
    .transform(query, { type: 'query', metatype })
    .catch((error: unknown) => error);

/**
 * BE-98 (TZ 6.6 OMB-8): 90 kun sotilmagan tovar — gateway. Optovik faqat o‘z partiyalarini so‘raydi (optovik JWT dan,
 * so‘rovda boshqa optovik berib bo‘lmaydi); admin hammasini filtr bilan ko‘radi va optovik nomi katalogdan qo‘shiladi;
 * haftalik xabarni qo‘lda ishga tushirish — RPC va audit.
 */
describe('BE-98 sotilmagan tovar — gateway', () => {
  it('optovik: ombor so‘rovi optovik JWT dan (productId o‘zgarmay, berilmasa null), javob o‘zgarmay; har qanday holatdagi optovik o‘qiydi', async () => {
    for (const status of [ShopStatus.ACTIVE, ShopStatus.SUSPENDED]) {
      const catalog = {
        send: jest.fn((pattern: { cmd: string }) => {
          if (pattern.cmd === WHOLESALER_CABINET_RPC.ME)
            return of({ id: '15', status });
          throw new Error(pattern.cmd);
        }),
      };
      const inventory = {
        send: jest.fn(() => of(WHOLESALER_STALE_LOTS_EXAMPLE)),
      };
      const controller = new WholesalerStockController(
        catalog as never,
        inventory as never,
        {} as never,
        {} as never,
      );
      await expect(
        controller.staleLots({ productId: '511' }, wholesalerUser),
      ).resolves.toBe(WHOLESALER_STALE_LOTS_EXAMPLE);
      await controller.staleLots({}, wholesalerUser);
      expect(inventory.send.mock.calls).toEqual([
        [
          { cmd: STALE_LOTS_RPC.WHOLESALER },
          { wholesalerId: '15', productId: '511' },
        ],
        [
          { cmd: STALE_LOTS_RPC.WHOLESALER },
          { wholesalerId: '15', productId: null },
        ],
      ]);
    }
  });

  it('optovik yozuvi yo‘q — 403, ombor so‘ralmaydi; so‘rovda boshqa optovik (wholesalerId) — 400, productId noto‘g‘ri — 400', async () => {
    const inventory = { send: jest.fn() };
    const controller = new WholesalerStockController(
      {
        send: () =>
          throwError(() => new NotFoundException('Optovik topilmadi')),
      } as never,
      inventory as never,
      {} as never,
      {} as never,
    );
    await expect(
      controller.staleLots({}, wholesalerUser),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(inventory.send).not.toHaveBeenCalled();

    expect(
      body(await check(WholesalerStaleLotsQueryDto, { wholesalerId: '17' }))
        .details,
    ).toEqual([
      {
        field: 'wholesalerId',
        error: 'property wholesalerId should not exist',
      },
    ]);
    expect(
      body(await check(WholesalerStaleLotsQueryDto, { productId: '0' }))
        .details,
    ).toEqual([
      { field: 'productId', error: 'productId musbat son bo‘lishi kerak' },
    ]);
  });

  const adminController = (options: { catalogDown?: boolean } = {}) => {
    const row = (id: string, wholesalerId: string): AdminStaleLotDto => ({
      ...(WHOLESALER_STALE_LOTS_EXAMPLE.items[0] as WholesalerStaleLotDto),
      id,
      wholesalerId,
      wholesalerName: null,
    });
    const inventory = {
      send: jest.fn((pattern: { cmd: string }) => {
        if (pattern.cmd === STALE_LOTS_RPC.ADMIN_LIST)
          return of({
            staleDays: 90,
            items: [row('348', '15'), row('360', '17')],
            total: 2,
            page: 1,
            limit: 20,
          });
        if (pattern.cmd === STALE_LOTS_RPC.NOTIFY)
          return of({
            ran: true,
            weekStart: '2026-12-14',
            wholesalers: 2,
            lots: 5,
          });
        throw new Error(pattern.cmd);
      }),
    };
    const catalog = {
      send: jest.fn((pattern: { cmd: string }) => {
        if (pattern.cmd !== CATALOG_DISPLAY_LOOKUP)
          throw new Error(pattern.cmd);
        return options.catalogDown
          ? throwError(() => new Error('katalog yo‘q'))
          : of({
              shops: [
                { id: '15', name: 'Gadget Trade' },
                { id: '17', name: 'Vita Savdo' },
              ],
              products: [],
            });
      }),
    };
    const identity = { send: jest.fn(() => of(undefined)) };
    return {
      controller: new AdminInventoryController(
        inventory as never,
        identity as never,
        catalog as never,
        {} as never,
        {} as never,
      ),
      inventory,
      identity,
    };
  };

  it('admin: filtr va sahifa omborga, optovik nomi katalogdan; katalog javob bermasa — nomsiz ro‘yxat', async () => {
    const { controller, inventory } = adminController();
    const page = await controller.staleLots({
      wholesalerId: '15',
      page: 1,
      limit: 20,
    });
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: STALE_LOTS_RPC.ADMIN_LIST },
      { wholesalerId: '15', productId: null, page: 1, limit: 20 },
    );
    expect(page.items.map((l) => [l.id, l.wholesalerName])).toEqual([
      ['348', 'Gadget Trade'],
      ['360', 'Vita Savdo'],
    ]);
    expect(page).toMatchObject({ staleDays: 90, total: 2 });

    const down = await adminController({
      catalogDown: true,
    }).controller.staleLots({ page: 1, limit: 20 });
    expect(down.items.map((l) => l.wholesalerName)).toEqual([null, null]);

    expect(
      body(await check(AdminStaleLotsQueryDto, { wholesalerId: 'abc' }))
        .details,
    ).toEqual([
      {
        field: 'wholesalerId',
        error: 'wholesalerId musbat son bo‘lishi kerak',
      },
    ]);
    expect(
      (await check(AdminStaleLotsQueryDto, { limit: '101' })) instanceof
        HttpException,
    ).toBe(true);
    await expect(
      check(AdminStaleLotsQueryDto, { productId: '42', page: '2' }),
    ).resolves.toMatchObject({ productId: '42', page: 2, limit: 20 });
  });

  it('admin: haftalik xabarni qo‘lda ishga tushirish — ombor RPC, natija o‘zgarmay; audit `inventory.stale-lots.notify`', async () => {
    const { controller, inventory, identity } = adminController();
    await expect(
      controller.notifyStaleLots(admin, '10.0.0.1'),
    ).resolves.toEqual({
      ran: true,
      weekStart: '2026-12-14',
      wholesalers: 2,
      lots: 5,
    });
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: STALE_LOTS_RPC.NOTIFY },
      {},
    );
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        actorId: '7',
        action: 'inventory.stale-lots.notify',
        entityId: '2026-12-14',
        meta: expect.objectContaining({ wholesalers: 2, ip: '10.0.0.1' }),
      }),
    );
  });

  it('Swagger misoli DTO maydonlari bilan', () => {
    const keys: Array<keyof WholesalerStaleLotDto> = [
      'id',
      'number',
      'stockLotId',
      'batch',
      'productId',
      'productName',
      'sku',
      'variantId',
      'receivedAt',
      'lastSaleAt',
      'daysWithoutSale',
      'onHand',
      'totalOnHand',
      'expiryDate',
      'notifiedAt',
      'returnRequest',
    ];
    for (const item of WHOLESALER_STALE_LOTS_EXAMPLE.items) {
      expect(Object.keys(item).sort()).toEqual([...keys].sort());
      expect(item.daysWithoutSale).toBeGreaterThanOrEqual(
        WHOLESALER_STALE_LOTS_EXAMPLE.staleDays,
      );
    }
  });
});
