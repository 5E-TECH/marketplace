import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  AdminLotReturnRequestQueryDto,
  CATALOG_DISPLAY_LOOKUP,
  IDENTITY_USER_NAMES,
  INBOUND_RPC,
  LOT_RETURN_REQUEST_RPC,
  LotReturnRequestStatus,
  Role,
  ROLES_KEY,
} from '@app/common';
import { AdminInventoryController } from './admin-inventory.controller';

describe('AdminInventoryController (C6.7)', () => {
  it('TC1/TC2: ADMIN/SUPERADMIN global stock va movement RPCni chaqiradi', async () => {
    // BE-05: qoldiqni omborchi ham ko‘radi (TZ 3-bo‘lim)
    expect(Reflect.getMetadata(ROLES_KEY, AdminInventoryController)).toEqual([
      Role.ADMIN,
      Role.WAREHOUSE,
      Role.SUPERADMIN,
    ]);
    const send = jest.fn(() => of({ items: [], total: 0 }));
    const controller = new AdminInventoryController(
      { send } as never,
      { send: jest.fn() } as never,
      { send: jest.fn() } as never,
    );
    await controller.stock({ page: 1, limit: 20, lowOnly: false });
    await controller.movements({ page: 1, limit: 20 });
    expect(send).toHaveBeenNthCalledWith(
      1,
      { cmd: 'inventory.admin.stock-list' },
      { query: { page: 1, limit: 20, lowOnly: false } },
    );
    expect(send).toHaveBeenNthCalledWith(
      2,
      { cmd: 'inventory.admin.movements-list' },
      { query: { page: 1, limit: 20 } },
    );
  });
});

/** BE-25 (FE-16): postavkada optovik nomi, kim kiritgani va qabul qilgani, «muddat kuzatiladi» belgisi. */
describe('AdminInventoryController: postavka nomlari (BE-25)', () => {
  const shipment = (over: Record<string, unknown> = {}) => ({
    id: '14',
    wholesalerId: '15',
    declaredBy: '3',
    receivedBy: null,
    items: [{ id: '7', productId: '42' }],
    ...over,
  });
  const setup = (answers: {
    inventory?: unknown;
    catalog?: () => unknown;
    identity?: () => unknown;
  }) => {
    const inventory = jest.fn(() => of(answers.inventory));
    const catalog = jest.fn(
      answers.catalog ??
        (() =>
          of({
            shops: [{ id: '15', name: 'Gadget Trade MChJ' }],
            products: [{ id: '42', imageUrl: null, expiryTracked: true }],
            variants: [],
          })),
    );
    const identity = jest.fn(
      answers.identity ??
        (() =>
          of([
            { id: '3', name: 'Nodira K.', role: Role.ADMIN },
            { id: '5', name: 'Jasur T.', role: Role.WAREHOUSE },
          ])),
    );
    return {
      controller: new AdminInventoryController(
        { send: inventory } as never,
        { send: identity } as never,
        { send: catalog } as never,
      ),
      inventory,
      catalog,
      identity,
    };
  };

  it('ro‘yxat: nomlar bitta so‘rovda, takroriy ID lar bir marta; sanoq va filtrlar o‘zgarmaydi', async () => {
    const page = {
      items: [shipment(), shipment({ id: '13', receivedBy: '5' })],
      total: 2,
      page: 1,
      limit: 20,
      counts: { DECLARED: 1, IN_TRANSIT: 0, RECEIVED: 1, DISCREPANCY: 0 },
    };
    const { controller, inventory, catalog, identity } = setup({
      inventory: page,
    });
    const query = { search: 'vitamin', expectedFrom: '2026-12-01' } as never;
    const result = await controller.shipments(query);
    expect(inventory).toHaveBeenCalledWith({ cmd: INBOUND_RPC.LIST }, query);
    expect(result).toMatchObject({ total: 2, counts: page.counts });
    expect(result.items[0]).toMatchObject({
      wholesalerName: 'Gadget Trade MChJ',
      declaredByName: 'Nodira K.',
      declaredByRole: Role.ADMIN,
      receivedByName: null,
      items: [{ id: '7', productId: '42', expiryTracked: true }],
    });
    expect(result.items[1].receivedByName).toBe('Jasur T.');
    expect(catalog).toHaveBeenCalledTimes(1);
    expect(catalog).toHaveBeenCalledWith(
      { cmd: CATALOG_DISPLAY_LOOKUP },
      { shopIds: ['15'], productIds: ['42'] },
    );
    expect(identity).toHaveBeenCalledWith(
      { cmd: IDENTITY_USER_NAMES },
      { ids: ['3', '5'] },
    );
  });

  it('katalog va identity javob bermasa ham postavka qaytadi — nomlar null', async () => {
    const { controller } = setup({
      inventory: shipment({ receivedBy: '5' }),
      catalog: () => throwError(() => new Error('katalog yo‘q')),
      identity: () => throwError(() => new Error('identity yo‘q')),
    });
    await expect(controller.shipment('14')).resolves.toMatchObject({
      id: '14',
      wholesalerName: null,
      declaredByName: null,
      declaredByRole: null,
      receivedByName: null,
      items: [{ expiryTracked: null }],
    });
  });

  it('partiyalarda optovik nomi; bo‘sh ro‘yxatda katalogga so‘rov yo‘q', async () => {
    const lots = setup({
      inventory: [{ id: '31', wholesalerId: '15', notifiedAt: null }],
    });
    await expect(lots.controller.lots({} as never)).resolves.toEqual([
      {
        id: '31',
        wholesalerId: '15',
        notifiedAt: null,
        wholesalerName: 'Gadget Trade MChJ',
      },
    ]);
    const empty = setup({ inventory: [] });
    await expect(empty.controller.lots({} as never)).resolves.toEqual([]);
    expect(empty.catalog).not.toHaveBeenCalled();
  });
});

/** BE-25 (FE-23 §9): optovik kabinetidan qaytarib olish so‘rovlari — admin va omborchi ko‘radi. */
describe('AdminInventoryController: qaytarib olish so‘rovlari (BE-25)', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: '2',
    number: 'RR-000002',
    status: LotReturnRequestStatus.REQUESTED,
    wholesalerId: '15',
    wholesalerName: null,
    lotId: '348',
    lotNumber: 'PS-000120',
    requestedBy: '501',
    requestedByName: null,
    quantity: 4,
    ...over,
  });
  const make = (
    items: Array<ReturnType<typeof row>>,
    fail: 'catalog' | 'identity' | null = null,
  ) => {
    const inventory = jest.fn(() =>
      of({ items, total: items.length, page: 1, limit: 20 }),
    );
    const catalog = jest.fn(() =>
      fail === 'catalog'
        ? throwError(() => new Error('katalog yo‘q'))
        : of({
            shops: [{ id: '15', name: 'Gadget Trade MChJ' }],
            products: [],
            variants: [],
          }),
    );
    const identity = jest.fn(() =>
      fail === 'identity'
        ? throwError(() => new Error('identity yo‘q'))
        : of([{ id: '501', name: 'Akmal Karimov', role: Role.WHOLESALER }]),
    );
    return {
      controller: new AdminInventoryController(
        { send: inventory } as never,
        { send: identity } as never,
        { send: catalog } as never,
      ),
      inventory,
      catalog,
      identity,
    };
  };

  it('filtrlar omborga o‘zgarmay; optovik nomi va so‘ragan ismi — bitta so‘rovda (takroriy ID bir marta)', async () => {
    const { controller, inventory, catalog, identity } = make([
      row(),
      row({ id: '1', number: 'RR-000001' }),
    ]);
    const page = await controller.lotReturnRequests({
      status: LotReturnRequestStatus.REQUESTED,
      wholesalerId: '15',
      page: 2,
      limit: 10,
    });
    expect(inventory).toHaveBeenCalledWith(
      { cmd: LOT_RETURN_REQUEST_RPC.LIST },
      { status: 'REQUESTED', wholesalerId: '15', page: 2, limit: 10 },
    );
    expect(page.total).toBe(2);
    expect(
      page.items.map((item) => [item.wholesalerName, item.requestedByName]),
    ).toEqual([
      ['Gadget Trade MChJ', 'Akmal Karimov'],
      ['Gadget Trade MChJ', 'Akmal Karimov'],
    ]);
    expect(catalog).toHaveBeenCalledTimes(1);
    expect(catalog).toHaveBeenCalledWith(
      { cmd: CATALOG_DISPLAY_LOOKUP },
      { shopIds: ['15'] },
    );
    expect(identity).toHaveBeenCalledWith(
      { cmd: IDENTITY_USER_NAMES },
      { ids: ['501'] },
    );
    // filtrsiz — null (hammasi)
    await controller.lotReturnRequests({ page: 1, limit: 20 });
    expect(inventory).toHaveBeenLastCalledWith(
      { cmd: LOT_RETURN_REQUEST_RPC.LIST },
      { status: null, wholesalerId: null, page: 1, limit: 20 },
    );
  });

  it('so‘rov parametrlari (global ValidationPipe): status — 5 holatdan biri, wholesalerId — musbat son, limit ≤ 100; sukut page 1, limit 20', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const check = (query: Record<string, unknown>) =>
      pipe
        .transform(query, {
          type: 'query',
          metatype: AdminLotReturnRequestQueryDto,
        })
        .catch((e: unknown) => e);
    const messages = async (query: Record<string, unknown>) => {
      const error = await check(query);
      expect(error).toBeInstanceOf(BadRequestException);
      return (error as BadRequestException).getResponse() as {
        message: string[];
      };
    };
    expect((await messages({ status: 'OPEN' })).message).toEqual([
      'status — REQUESTED, SCHEDULED, DONE, CANCELLED, REJECTED dan biri',
    ]);
    expect((await messages({ wholesalerId: '0' })).message).toEqual([
      'wholesalerId musbat son bo‘lishi kerak',
    ]);
    expect((await messages({ limit: '101' })).message).toHaveLength(1);
    await expect(check({})).resolves.toMatchObject({ page: 1, limit: 20 });
    await expect(
      check({ status: 'SCHEDULED', wholesalerId: '15', page: '2', limit: '5' }),
    ).resolves.toMatchObject({
      status: 'SCHEDULED',
      wholesalerId: '15',
      page: 2,
      limit: 5,
    });
  });

  it('katalog yoki identity javob bermasa — ro‘yxat baribir, nomlar null; bo‘sh ro‘yxatda nom so‘ralmaydi', async () => {
    for (const fail of ['catalog', 'identity'] as const) {
      const { controller } = make([row()], fail);
      const [item] = (
        await controller.lotReturnRequests({ page: 1, limit: 20 })
      ).items;
      expect(item.number).toBe('RR-000002');
      expect(
        fail === 'catalog' ? item.wholesalerName : item.requestedByName,
      ).toBeNull();
    }
    const empty = make([]);
    await expect(
      empty.controller.lotReturnRequests({ page: 1, limit: 20 }),
    ).resolves.toMatchObject({ items: [], total: 0 });
    expect(empty.catalog).not.toHaveBeenCalled();
    expect(empty.identity).not.toHaveBeenCalled();
  });
});
