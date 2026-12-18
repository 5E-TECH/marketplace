import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  StreamableFile,
  ValidationPipe,
} from '@nestjs/common';
import { NEVER, of, throwError } from 'rxjs';
import {
  AllExceptionsFilter,
  INBOUND_RPC,
  LOT_RETURN_REQUEST_RPC,
  LotReturnRequestStatus,
  lotReturnRequestNumber,
  parseStockActFile,
  Role,
  RpcHttpExceptionFilter,
  ShopStatus,
  WAREHOUSE_RPC,
  WHOLESALER_ATTENTION_RPC,
  WHOLESALER_CABINET_RPC,
  WHOLESALER_RETURN_RPC,
  WHOLESALER_STOCK_RPC,
  WholesalerHandoversResult,
  WholesalerLotReturnRequestDto,
  WholesalerLotStatus,
  WholesalerMovementActKind,
  WholesalerMovementSourceKind,
  WholesalerMovementsResult,
  WholesalerMovementType,
  WholesalerReturningVariant,
  WholesalerStockMovementDto,
  WholesalerStockMovementsQueryDto,
  WholesalerStockReservedOrdersDto,
} from '@app/common';
import { WholesalerShipmentsController } from './wholesaler-shipments.controller';
import {
  HANDOVERS_TIMEOUT_MS,
  WholesalerStockController,
} from './wholesaler-stock.controller';
import {
  WHOLESALER_LOT_RETURN_REQUEST_EXAMPLE,
  WHOLESALER_STOCK_DEFECTS_EXAMPLE,
  WHOLESALER_STOCK_IN_PROGRESS_EXAMPLE,
  WHOLESALER_STOCK_LOTS_EXAMPLE,
  WHOLESALER_STOCK_MOVEMENTS_EXAMPLE,
} from './wholesaler.examples';

const user = { sub: '501', role: Role.WHOLESALER } as never;
const variant = (productId: string, wholesalerId = '15') => ({
  wholesalerId,
  productId,
  productName: `Mahsulot ${productId}`,
  variantId: String(Number(productId) + 800),
  sku: `SKU-${productId}`,
  onSale: true,
});
const pdf = {
  fileName: 'brak-akti_BA-001284.pdf',
  contentType: 'application/pdf',
  base64: Buffer.from('%PDF-1.3').toString('base64'),
};
const move = (
  id: string,
  type: WholesalerMovementType,
  source: WholesalerStockMovementDto['source'],
  act: WholesalerStockMovementDto['act'] = null,
): WholesalerStockMovementDto => ({
  id,
  at: new Date('2027-01-13T10:00:00.000Z'),
  type,
  productId: '42',
  productName: 'Mahsulot 42',
  quantity: type === WholesalerMovementType.SHIPPED ? -2 : 3,
  onHand: 10,
  reserved: 1,
  lotNumber: null,
  source,
  act,
});
const order = (id: string) => ({
  kind: WholesalerMovementSourceKind.ORDER,
  id,
  number: `L-${id}`,
});
const T42 = 'T-0042';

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
          url: '/wholesaler/stock/movements',
        }),
      }),
    } as never,
  );
  return json.mock.calls[0][0] as {
    statusCode: number;
    details?: Array<{ field: string; error: string }>;
  };
}

describe('BE-25 (FE-23 §8, §9): optovik qoldiq sahifasi — gateway', () => {
  const make = (
    options: {
      status?: ShopStatus;
      noRecord?: boolean;
      variants?: ReturnType<typeof variant>[];
      checkout?: 'ok' | 'fail';
      inventoryError?: Error;
      returnAct?: Record<string, unknown> | null;
      returning?: WholesalerReturningVariant[];
      reserved?: WholesalerStockReservedOrdersDto[];
      movements?: WholesalerMovementsResult;
      handovers?: WholesalerHandoversResult;
      handoverError?: Error;
      handoverSilent?: boolean;
    } = {},
  ) => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }) => {
        if (pattern.cmd === WHOLESALER_CABINET_RPC.ME)
          return options.noRecord
            ? throwError(() => new NotFoundException('Optovik topilmadi'))
            : of({ id: '15', status: options.status ?? ShopStatus.ACTIVE });
        if (pattern.cmd === WHOLESALER_ATTENTION_RPC.CATALOG_VARIANTS)
          return of({
            wholesalers: [{ id: '15', name: 'Gadget' }],
            variants: options.variants ?? [variant('42'), variant('43')],
          });
        throw new Error(`kutilmagan: ${pattern.cmd}`);
      }),
    };
    const inventory = {
      send: jest.fn((pattern: { cmd: string }, data: unknown) => {
        if (options.inventoryError)
          return throwError(() => options.inventoryError);
        if (pattern.cmd === INBOUND_RPC.DEFECT_ACT_PDF) return of(pdf);
        if (pattern.cmd === WHOLESALER_RETURN_RPC.ACT_PDF)
          return of({
            ...pdf,
            fileName: 'optovikka-topshirish-akti_OT-000001.pdf',
          });
        if (pattern.cmd === WHOLESALER_STOCK_RPC.DEFECTS)
          return of({
            items: [{ id: 'RCV-1', quantity: 2 }],
            ...(options.returnAct !== undefined
              ? { returnAct: options.returnAct }
              : {}),
          });
        if (pattern.cmd === WHOLESALER_STOCK_RPC.RESERVED_ORDERS)
          return of({ items: options.reserved ?? [] });
        if (pattern.cmd === WHOLESALER_STOCK_RPC.MOVEMENTS)
          return of(options.movements ?? { items: [], truncated: false });
        return of({ items: [{ id: '348', data }] });
      }),
    };
    const checkout = {
      send: jest.fn((pattern: { cmd: string }) => {
        if (options.checkout === 'fail')
          return throwError(() => new Error('checkout yo‘q'));
        if (pattern.cmd === WHOLESALER_STOCK_RPC.RETURNING)
          return of(options.returning ?? []);
        if (
          pattern.cmd === WHOLESALER_STOCK_RPC.HANDOVERS &&
          options.handoverSilent
        )
          return NEVER;
        if (pattern.cmd === WHOLESALER_STOCK_RPC.HANDOVERS)
          return options.handoverError
            ? throwError(() => options.handoverError)
            : of(options.handovers ?? { last: null, orders: [] });
        if (pattern.cmd === WHOLESALER_STOCK_RPC.HANDOVER_ACT_PDF)
          return options.handoverError
            ? throwError(() => options.handoverError)
            : of({ ...pdf, fileName: 'topshirish-akti_T-0042.pdf' });
        return of({ orderId: '1284', shipmentId: '1251177' });
      }),
    };
    return {
      controller: new WholesalerStockController(
        catalog as never,
        inventory as never,
        checkout as never,
        { send: jest.fn(() => of(undefined)) } as never,
      ),
      catalog,
      inventory,
      checkout,
    };
  };
  const res = () => ({ setHeader: jest.fn() }) as never;

  it('partiyalar: optovik JWT dan, productId o‘zgarmay (berilmasa null); har qanday holatdagi optovik o‘qiydi', async () => {
    for (const status of [
      ShopStatus.ACTIVE,
      ShopStatus.PENDING,
      ShopStatus.SUSPENDED,
    ]) {
      const { controller, inventory } = make({ status });
      await expect(controller.lots({ productId: '42' }, user)).resolves.toEqual(
        {
          items: [{ id: '348', data: { wholesalerId: '15', productId: '42' } }],
        },
      );
      await controller.lots({}, user);
      expect(inventory.send.mock.calls.map(([p, d]) => [p, d])).toEqual([
        [
          { cmd: WHOLESALER_STOCK_RPC.LOTS },
          { wholesalerId: '15', productId: '42' },
        ],
        [
          { cmd: WHOLESALER_STOCK_RPC.LOTS },
          { wholesalerId: '15', productId: null },
        ],
      ]);
    }
  });

  it('optovik yozuvi yo‘q — 403, ombor va checkout so‘ralmaydi', async () => {
    const { controller, inventory, checkout } = make({ noRecord: true });
    await expect(controller.inProgress(user)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(checkout.send).not.toHaveBeenCalled();
    await expect(controller.lots({}, user)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(controller.defects(user)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      controller.act('BA-001284.pdf', user, res()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(inventory.send).not.toHaveBeenCalled();
  });

  it('brak (BE-57): imzo kutayotgan OT-akt ombordan o‘zgarmay o‘tadi', async () => {
    const returnAct = {
      id: 'OT-000001',
      number: 'OT-000001',
      readyAt: '2026-12-18T09:15:00.000Z',
      quantity: 2,
    };
    const { controller } = make({ returnAct });
    await expect(controller.defects(user)).resolves.toEqual({
      items: [{ id: 'RCV-1', quantity: 2 }],
      returnAct,
    });
  });

  it('brak: o‘z variantlari (o‘chirilganlari ham — attention-variants) omborga; ombor returnAct bermasa — null', async () => {
    const { controller, catalog, inventory } = make();
    await expect(controller.defects(user)).resolves.toEqual({
      items: [{ id: 'RCV-1', quantity: 2 }],
      returnAct: null,
    });
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_ATTENTION_RPC.CATALOG_VARIANTS },
      { wholesalerId: '15' },
    );
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_STOCK_RPC.DEFECTS },
      { wholesalerId: '15', variants: [variant('42'), variant('43')] },
    );
  });

  it('brak akti BA-: faqat o‘z variantlari bilan, Elchi posilkasi checkout dan; PDF attachment', async () => {
    const { controller, inventory, checkout } = make();
    const file = await controller.act('BA-001284.pdf', user, res());
    expect(file).toBeInstanceOf(StreamableFile);
    expect(file.getHeaders()).toMatchObject({
      type: 'application/pdf',
      disposition: 'attachment; filename="brak-akti_BA-001284.pdf"',
    });
    expect(checkout.send).toHaveBeenCalledWith(
      { cmd: WAREHOUSE_RPC.RETURN_INFO },
      { orderId: '1284' },
    );
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: INBOUND_RPC.DEFECT_ACT_PDF },
      { orderRef: '1284', shipmentId: '1251177', variantIds: ['842', '843'] },
    );
  });

  it('checkout javob bermasa — akt baribir (posilka «—»)', async () => {
    const { controller, inventory } = make({ checkout: 'fail' });
    await expect(
      controller.act('BA-001284.pdf', user, res()),
    ).resolves.toBeInstanceOf(StreamableFile);
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: INBOUND_RPC.DEFECT_ACT_PDF },
      expect.objectContaining({ shipmentId: null }),
    );
  });

  it('OT- (BE-57, TC5/TC8): o‘z akti — inventory act-pdf {id, wholesalerId}, katalog variantlarisiz; boshqa optovikniki — ombor 404 o‘zgarmay', async () => {
    const { controller, inventory, catalog } = make();
    await expect(
      controller.act('OT-000001.pdf', user, res()),
    ).resolves.toBeInstanceOf(StreamableFile);
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_RETURN_RPC.ACT_PDF },
      { id: '1', wholesalerId: '15' },
    );
    expect(catalog.send).not.toHaveBeenCalledWith(
      { cmd: WHOLESALER_ATTENTION_RPC.CATALOG_VARIANTS },
      expect.anything(),
    );
    const foreign = make({
      inventoryError: new NotFoundException('Akt topilmadi'),
    });
    await expect(
      foreign.controller.act('OT-0001', user, res()),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('noto‘g‘ri raqam yoki optovikda variant yo‘q — 404, ombor so‘ralmaydi; ombor 404 (boshqa optovik akti) o‘zgarmay', async () => {
    for (const name of [
      'OT-0.pdf',
      'OT-99999999999999999999.pdf',
      'OT-.pdf',
      'BA-0.pdf',
      'T-0.pdf',
      'akt.pdf',
    ]) {
      const { controller, inventory } = make();
      await expect(controller.act(name, user, res())).rejects.toThrow(
        new NotFoundException('Akt topilmadi'),
      );
      expect(inventory.send).not.toHaveBeenCalled();
    }
    const empty = make({ variants: [] });
    await expect(
      empty.controller.act('BA-001284.pdf', user, res()),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(empty.inventory.send).not.toHaveBeenCalled();
    const foreign = make({
      inventoryError: new NotFoundException('Akt topilmadi'),
    });
    await expect(
      foreign.controller.act('BA-001284.pdf', user, res()),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('jarayonda: qaytayotgan — mahsulot bo‘yicha (bir necha variant, o‘chirilgan mahsulot), 0 li va katalogda yo‘q variant chiqmaydi; receiving — []; band buyurtmalar ombordan; har qanday holatdagi optovik', async () => {
    const variants = [
      variant('42'),
      { ...variant('42'), variantId: '942', sku: 'SKU-42-2' },
      variant('43'),
      // o‘chirilgan mahsulot (attention-variants da bor)
      { ...variant('44'), onSale: false },
    ];
    const reserved = [{ productId: '43', orders: ['L-1232', 'L-1219'] }];
    for (const status of [
      ShopStatus.ACTIVE,
      ShopStatus.PENDING,
      ShopStatus.SUSPENDED,
    ]) {
      const { controller, catalog, checkout, inventory } = make({
        status,
        variants,
        reserved,
        returning: [
          { variantId: '842', sorting: 1, atCourier: 0 },
          { variantId: '942', sorting: 2, atCourier: 1 },
          { variantId: '843', sorting: 0, atCourier: 0 },
          { variantId: '844', sorting: 0, atCourier: 3 },
          // boshqa optovik varianti — catalog ro‘yxatida yo‘q
          { variantId: '899', sorting: 5, atCourier: 0 },
        ],
      });
      await expect(controller.inProgress(user)).resolves.toEqual({
        returning: [
          { productId: '42', sorting: 3, atCourier: 1 },
          { productId: '44', sorting: 0, atCourier: 3 },
        ],
        receiving: [],
        reservedOrders: reserved,
      });
      expect(catalog.send).toHaveBeenCalledWith(
        { cmd: WHOLESALER_ATTENTION_RPC.CATALOG_VARIANTS },
        { wholesalerId: '15' },
      );
      expect(checkout.send.mock.calls).toEqual([
        [
          { cmd: WHOLESALER_STOCK_RPC.RETURNING },
          { wholesalerId: '15', variantIds: ['842', '942', '843', '844'] },
        ],
      ]);
      expect(inventory.send.mock.calls).toEqual([
        [
          { cmd: WHOLESALER_STOCK_RPC.RESERVED_ORDERS },
          { wholesalerId: '15', variants },
        ],
      ]);
    }
  });

  it('jarayonda: qaytayotgan va band yo‘q — bo‘sh ro‘yxatlar; optovikda variant yo‘q — checkout va ombor so‘ralmaydi', async () => {
    const quiet = make();
    await expect(quiet.controller.inProgress(user)).resolves.toEqual({
      returning: [],
      receiving: [],
      reservedOrders: [],
    });
    const empty = make({ variants: [] });
    await expect(empty.controller.inProgress(user)).resolves.toEqual({
      returning: [],
      receiving: [],
      reservedOrders: [],
    });
    expect(empty.checkout.send).not.toHaveBeenCalled();
    expect(empty.inventory.send).not.toHaveBeenCalled();
  });

  it('jarayonda: checkout yoki ombor javob bermasa — qisman javob yo‘q, panel kabi xato (ichki tafsilot chiqmaydi)', async () => {
    for (const options of [
      { checkout: 'fail' as const },
      { inventoryError: new Error('ombor yo‘q') },
    ]) {
      const { controller } = make(options);
      const error = (await controller
        .inProgress(user)
        .catch((e: unknown) => e)) as { getStatus(): number; message: string };
      expect(error.getStatus()).toBe(500);
      expect(error.message).not.toMatch(/yo‘q/);
    }
    // xizmat bergan holat (masalan, 400) o‘zgarmay o‘tadi
    const rejected = make({
      inventoryError: Object.assign(new Error('Optovik ID si noto‘g‘ri'), {
        status: 400,
      }),
    });
    await expect(rejected.controller.inProgress(user)).rejects.toMatchObject({
      status: 400,
    });
  });

  it('topshirish akti T-: optovik ko‘chirmasi checkout dan (variant so‘ralmaydi, ombor yo‘q); boshqa optovik akti yoki yo‘q akt — checkout 404 o‘zgarmay', async () => {
    const { controller, catalog, inventory, checkout } = make();
    const file = await controller.act('T-0042.pdf', user, res());
    expect(file).toBeInstanceOf(StreamableFile);
    expect(file.getHeaders()).toMatchObject({
      type: 'application/pdf',
      disposition: 'attachment; filename="topshirish-akti_T-0042.pdf"',
    });
    expect(checkout.send).toHaveBeenCalledTimes(1);
    expect(checkout.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_STOCK_RPC.HANDOVER_ACT_PDF },
      { wholesalerId: '15', actId: '42' },
    );
    expect(catalog.send).toHaveBeenCalledTimes(1);
    expect(inventory.send).not.toHaveBeenCalled();
    const foreign = make({
      handoverError: new NotFoundException('Akt topilmadi'),
    });
    await expect(
      foreign.controller.act('T-0043.pdf', user, res()),
    ).rejects.toMatchObject({ status: 404 });
    const stranger = make({ noRecord: true });
    await expect(
      stranger.controller.act('T-0042.pdf', user, res()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(stranger.checkout.send).not.toHaveBeenCalled();
  });

  it('harakatlar: davr noto‘g‘ri — 400 details (optovik va xizmatlar so‘ralmaydi); 92 kun — o‘tadi', async () => {
    const { controller, catalog, inventory, checkout } = make();
    const details = async (query: { from: string; to: string }) =>
      body(await controller.movements(query, user).catch((e: unknown) => e))
        .details;
    expect(await details({ from: '2027-01-15', to: '2027-01-14' })).toEqual([
      { field: 'from', error: 'from to dan keyin bo‘lmasin' },
    ]);
    expect(await details({ from: '2026-10-14', to: '2027-01-14' })).toEqual([
      { field: 'to', error: 'Davr 92 kundan oshmasin' },
    ]);
    expect(await details({ from: '2027-02-30', to: '2027-03-01' })).toEqual([
      { field: 'from', error: 'from YYYY-MM-DD sana bo‘lishi kerak' },
    ]);
    expect(catalog.send).not.toHaveBeenCalled();
    expect(inventory.send).not.toHaveBeenCalled();
    expect(checkout.send).not.toHaveBeenCalled();
    await expect(
      controller.movements({ from: '2026-10-15', to: '2027-01-14' }, user),
    ).resolves.toEqual({
      items: [],
      handover: { last: null, openNumber: null },
      truncated: false,
    });
  });

  it('harakatlar so‘rovi (global ValidationPipe): from/to majburiy, type — 7 turdan biri, productId — musbat son, boshqa parametr — 400', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const check = (query: Record<string, unknown>) =>
      pipe
        .transform(query, {
          type: 'query',
          metatype: WholesalerStockMovementsQueryDto,
        })
        .catch((e: unknown) => e);
    const details = async (query: Record<string, unknown>) =>
      body(await check(query)).details;
    const PERIOD = { from: '2027-01-08', to: '2027-01-14' };
    expect(await details({ ...PERIOD, type: 'MOVED' })).toEqual([
      {
        field: 'type',
        error:
          'type — RECEIVED, RESERVED, RELEASED, SHIPPED, RETURNED, DEFECT, WRITTEN_OFF dan biri',
      },
    ]);
    expect(await details({ ...PERIOD, productId: '0' })).toEqual([
      { field: 'productId', error: 'productId musbat son bo‘lishi kerak' },
    ]);
    expect(await details({ to: '2027-01-14' })).toEqual([
      { field: 'from', error: 'from YYYY-MM-DD sana bo‘lishi kerak' },
    ]);
    expect(await details({ ...PERIOD, page: '2' })).toEqual([
      { field: 'page', error: 'property page should not exist' },
    ]);
    await expect(
      check({ ...PERIOD, type: 'SHIPPED', productId: '42' }),
    ).resolves.toEqual({ ...PERIOD, type: 'SHIPPED', productId: '42' });
  });

  it('harakatlar: optovik yozuvi yo‘q — 403; variant yo‘q — bo‘sh jurnal, ombor va checkout so‘ralmaydi', async () => {
    const PERIOD = { from: '2027-01-08', to: '2027-01-14' };
    const stranger = make({ noRecord: true });
    await expect(
      stranger.controller.movements(PERIOD, user),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const empty = make({ variants: [] });
    await expect(empty.controller.movements(PERIOD, user)).resolves.toEqual({
      items: [],
      handover: { last: null, openNumber: null },
      truncated: false,
    });
    for (const m of [stranger, empty]) {
      expect(m.inventory.send).not.toHaveBeenCalled();
      expect(m.checkout.send).not.toHaveBeenCalled();
    }
  });

  it('harakatlar: ombor — o‘z variantlari (o‘chirilganlari ham), davr va filtr; checkout — bitta so‘rov; aktdagi chiqim — T-, aktsizi — buyurtma', async () => {
    const variants = [
      variant('42'),
      { ...variant('42'), variantId: '942', sku: 'SKU-42-2' },
      variant('43'),
    ];
    const received = move(
      '896',
      WholesalerMovementType.RECEIVED,
      {
        kind: WholesalerMovementSourceKind.SHIPMENT,
        id: '110',
        number: 'PS-000110',
      },
      {
        kind: WholesalerMovementActKind.RECEIVING,
        id: '110',
        number: 'PS-000110',
      },
    );
    const { controller, catalog, inventory, checkout } = make({
      variants,
      movements: {
        items: [
          move('900', WholesalerMovementType.SHIPPED, order('1262')),
          move('899', WholesalerMovementType.SHIPPED, order('1263')),
          move('898', WholesalerMovementType.SHIPPED, order('1262')),
          move('897', WholesalerMovementType.RESERVED, order('1262')),
          received,
        ],
        truncated: true,
      },
      handovers: {
        last: {
          actId: '42',
          at: '2027-01-13T10:10:00.000Z',
          quantity: 7,
          parcels: 3,
        },
        orders: [
          { orderId: '1262', actId: '42' },
          { orderId: '9999', actId: '43' },
        ],
      },
    });
    const result = await controller.movements(
      {
        from: '2027-01-08',
        to: '2027-01-14',
        type: WholesalerMovementType.SHIPPED,
        productId: '42',
      },
      user,
    );
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_ATTENTION_RPC.CATALOG_VARIANTS },
      { wholesalerId: '15' },
    );
    expect(inventory.send.mock.calls).toEqual([
      [
        { cmd: WHOLESALER_STOCK_RPC.MOVEMENTS },
        {
          wholesalerId: '15',
          variants,
          from: '2027-01-08',
          to: '2027-01-14',
          type: 'SHIPPED',
          productId: '42',
        },
      ],
    ]);
    expect(checkout.send.mock.calls).toEqual([
      [
        { cmd: WHOLESALER_STOCK_RPC.HANDOVERS },
        {
          wholesalerId: '15',
          productIds: ['42', '43'],
          orderIds: ['1262', '1263'],
        },
      ],
    ]);
    const handover = {
      kind: WholesalerMovementSourceKind.HANDOVER,
      id: T42,
      number: T42,
    };
    const handoverAct = {
      kind: WholesalerMovementActKind.HANDOVER,
      id: T42,
      number: T42,
    };
    expect(result.items.map((i) => [i.id, i.source, i.act])).toEqual([
      ['900', handover, handoverAct],
      ['899', order('1263'), null],
      ['898', handover, handoverAct],
      ['897', order('1262'), null],
      ['896', received.source, received.act],
    ]);
    expect(result.items[0]).toMatchObject({
      quantity: -2,
      onHand: 10,
      reserved: 1,
      lotNumber: null,
    });
    expect(result.handover).toEqual({
      last: {
        number: T42,
        at: new Date('2027-01-13T10:10:00.000Z'),
        quantity: 7,
        parcels: 3,
      },
      openNumber: null,
    });
    expect(result.truncated).toBe(true);
    // filtrsiz: type va productId — null
    const plain = make();
    await plain.controller.movements(
      { from: '2027-01-08', to: '2027-01-14' },
      user,
    );
    expect(plain.inventory.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_STOCK_RPC.MOVEMENTS },
      expect.objectContaining({ type: null, productId: null }),
    );
    expect(plain.checkout.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_STOCK_RPC.HANDOVERS },
      expect.objectContaining({ orderIds: [] }),
    );
  });

  it('harakatlar: checkout javob bermasa — jurnal baribir (chiqim buyurtma bilan, last null); ombor javob bermasa — xato, ichki tafsilot chiqmaydi', async () => {
    const PERIOD = { from: '2027-01-08', to: '2027-01-14' };
    const shipped = move('900', WholesalerMovementType.SHIPPED, order('1262'));
    for (const options of [
      { handoverError: new Error('checkout yo‘q') },
      { handoverError: new NotFoundException('yo‘q') },
      { checkout: 'fail' as const },
    ]) {
      const { controller } = make({
        ...options,
        movements: { items: [shipped], truncated: false },
      });
      await expect(controller.movements(PERIOD, user)).resolves.toEqual({
        items: [shipped],
        handover: { last: null, openNumber: null },
        truncated: false,
      });
    }
    // checkout umuman javob bermasa (navbat turib qolgan) — umumiy 10 s emas, HANDOVERS_TIMEOUT_MS dan keyin jurnal
    // baribir qaytadi (frontend chegarasi 10 s)
    jest.useFakeTimers();
    try {
      const silent = make({
        handoverSilent: true,
        movements: { items: [shipped], truncated: false },
      });
      let settled: unknown;
      const pending = silent.controller.movements(PERIOD, user).then((r) => {
        settled = r;
        return r;
      });
      await jest.advanceTimersByTimeAsync(HANDOVERS_TIMEOUT_MS - 1);
      expect(settled).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({
        items: [shipped],
        handover: { last: null, openNumber: null },
        truncated: false,
      });
      expect(HANDOVERS_TIMEOUT_MS).toBeLessThan(10_000);
    } finally {
      jest.useRealTimers();
    }
    const down = make({ inventoryError: new Error('ombor yo‘q') });
    const error = (await down.controller
      .movements(PERIOD, user)
      .catch((e: unknown) => e)) as HttpException;
    expect(error.getStatus()).toBe(500);
    expect(error.message).not.toMatch(/yo‘q/);
    expect(down.checkout.send).not.toHaveBeenCalled();
    const rejected = make({
      inventoryError: Object.assign(new Error('type noto‘g‘ri'), {
        status: 400,
      }),
    });
    await expect(
      rejected.controller.movements(PERIOD, user),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('Swagger misoli FE-23 §9 harakatlar shartnomasi bilan: qator maydonlari, manba/hujjat turlari, T- va BA- fayl nomlari', () => {
    const example = WHOLESALER_STOCK_MOVEMENTS_EXAMPLE;
    expect(Object.keys(example).sort()).toEqual([
      'handover',
      'items',
      'truncated',
    ]);
    for (const row of example.items) {
      expect(Object.keys(row).sort()).toEqual([
        'act',
        'at',
        'id',
        'lotNumber',
        'onHand',
        'productId',
        'productName',
        'quantity',
        'reserved',
        'source',
        'type',
      ]);
      expect(Object.values(WholesalerMovementType)).toContain(row.type);
      expect(Object.values(WholesalerMovementSourceKind)).toContain(
        row.source.kind,
      );
      if (row.act)
        expect(Object.values(WholesalerMovementActKind)).toContain(
          row.act.kind,
        );
      if (row.lotNumber !== null) expect(row.lotNumber).toMatch(/^PS-\d{6}$/);
    }
    expect(Object.keys(example.handover).sort()).toEqual([
      'last',
      'openNumber',
    ]);
    expect(example.handover.openNumber).toBeNull();
    expect(Object.keys(example.handover.last!).sort()).toEqual([
      'at',
      'number',
      'parcels',
      'quantity',
    ]);
    const actOf = (kind: WholesalerMovementActKind) =>
      example.items.find((row) => row.act?.kind === kind)!.act!;
    expect(
      parseStockActFile(`${actOf(WholesalerMovementActKind.HANDOVER).id}.pdf`),
    ).toEqual({ kind: 'HANDOVER', actId: '42' });
    expect(
      parseStockActFile(`${actOf(WholesalerMovementActKind.DEFECT).id}.pdf`),
    ).toEqual({ kind: 'DEFECT', orderRef: '1031' });
    expect(actOf(WholesalerMovementActKind.RECEIVING).id).toMatch(/^\d+$/);
  });

  it('Swagger misollari FE-23 §8, §9 maydonlari bilan; COUNTING yo‘q, returnAct — OT-akt (BE-57)', () => {
    const lotKeys = [
      'id',
      'number',
      'shipmentId',
      'productId',
      'productName',
      'receivedAt',
      'declared',
      'received',
      'defective',
      'onHand',
      'status',
      'expiryDate',
      'daysLeft',
      'saleUntil',
      'cell',
      'expiryWarning',
    ];
    for (const lot of WHOLESALER_STOCK_LOTS_EXAMPLE.items) {
      expect(Object.keys(lot)).toEqual(expect.arrayContaining(lotKeys));
      expect(Object.values(WholesalerLotStatus)).toContain(lot.status);
      expect(lot.number).toMatch(/^PS-\d{6}$/);
    }
    expect(Object.values(WholesalerLotStatus)).not.toContain('COUNTING');
    const defectKeys = [
      'id',
      'productId',
      'productName',
      'quantity',
      'origin',
      'shipmentId',
      'shipmentNumber',
      'orderNumber',
      'act',
      'at',
      'comment',
    ];
    for (const defect of WHOLESALER_STOCK_DEFECTS_EXAMPLE.items)
      expect(Object.keys(defect).sort()).toEqual([...defectKeys].sort());
    expect(
      Object.keys(WHOLESALER_STOCK_DEFECTS_EXAMPLE.returnAct!).sort(),
    ).toEqual(['id', 'number', 'quantity', 'readyAt']);
    expect(
      parseStockActFile(
        `${WHOLESALER_STOCK_DEFECTS_EXAMPLE.returnAct!.id}.pdf`,
      ),
    ).toEqual({ kind: 'RETURN_TO_SUPPLIER', actId: '1' });
    // jarayonda: frontend `readDto(['returning', 'receiving'])` + `reservedOrders`
    expect(Object.keys(WHOLESALER_STOCK_IN_PROGRESS_EXAMPLE).sort()).toEqual([
      'receiving',
      'reservedOrders',
      'returning',
    ]);
    for (const row of WHOLESALER_STOCK_IN_PROGRESS_EXAMPLE.returning)
      expect(Object.keys(row).sort()).toEqual([
        'atCourier',
        'productId',
        'sorting',
      ]);
    expect(WHOLESALER_STOCK_IN_PROGRESS_EXAMPLE.receiving).toEqual([]);
    for (const row of WHOLESALER_STOCK_IN_PROGRESS_EXAMPLE.reservedOrders) {
      expect(Object.keys(row).sort()).toEqual(['orders', 'productId']);
      for (const order of row.orders) expect(order).toMatch(/^L-\d+$/);
    }
    expect(
      parseStockActFile(
        `${WHOLESALER_STOCK_DEFECTS_EXAMPLE.items[0].act!.id}.pdf`,
      ),
    ).toEqual({ kind: 'DEFECT', orderRef: '1284' });
  });
});

describe('BE-25 (FE-23 §6.6): kabinet postavkasi — kim kiritgan, xodimning qisqa ismi, boshqa optovikniki 404', () => {
  const shipment = (over: Record<string, unknown> = {}) => ({
    id: '9',
    wholesalerId: '15',
    status: 'RECEIVED',
    declaredBy: '501',
    receivedBy: '12',
    inTransitBy: '501',
    inTransitByRole: Role.WHOLESALER,
    items: [],
    ...over,
  });
  const make = (
    shipments: Array<ReturnType<typeof shipment>>,
    identityReply: 'ok' | 'fail' = 'ok',
  ) => {
    const catalog = {
      send: jest.fn(() => of({ id: '15', status: ShopStatus.ACTIVE })),
    };
    const inventory = {
      send: jest.fn((pattern: { cmd: string }) => {
        if (pattern.cmd === INBOUND_RPC.LIST)
          return of({ items: shipments, total: shipments.length, page: 1 });
        if (pattern.cmd === INBOUND_RPC.ACT_PDF) return of(pdf);
        return of(shipments[0]);
      }),
    };
    const identity = {
      send: jest.fn(() =>
        identityReply === 'fail'
          ? throwError(() => new Error('identity yo‘q'))
          : of([
              { id: '12', name: 'Jasur Toshmatov', role: Role.WAREHOUSE },
              { id: '3', name: 'Nodira Karimova', role: Role.ADMIN },
            ]),
      ),
    };
    return {
      controller: new WholesalerShipmentsController(
        catalog as never,
        inventory as never,
        identity as never,
        { send: jest.fn() } as never,
        {} as never,
      ),
      inventory,
      identity,
    };
  };

  it('ro‘yxat: o‘z arizasi — WHOLESALER, admin kiritgani — ADMIN; qabul va «Yo‘lda» xodimi — qisqa ism; to‘liq ism yo‘q', async () => {
    const { controller, identity } = make([
      shipment(),
      shipment({
        id: '10',
        declaredBy: '3',
        inTransitBy: '3',
        inTransitByRole: Role.ADMIN,
      }),
    ]);
    const page = await controller.list({} as never, user);
    expect(
      page.items.map((s) => [
        s.declaredByRole,
        s.declaredByName,
        s.receivedByName,
        s.inTransitByName,
      ]),
    ).toEqual([
      [Role.WHOLESALER, null, 'Jasur T.', null],
      [Role.ADMIN, null, 'Jasur T.', 'Nodira K.'],
    ]);
    expect(JSON.stringify(page)).not.toMatch(/Toshmatov|Karimova/);
    // o‘z ID si identity dan so‘ralmaydi; sahifaga bitta so‘rov
    expect(identity.send).toHaveBeenCalledTimes(1);
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.user.names' },
      { ids: ['12', '3'] },
    );
  });

  it('identity javob bermasa — ismlar null, o‘z arizasi baribir WHOLESALER; hammasi o‘ziniki — identity so‘ralmaydi', async () => {
    const failing = make([shipment(), shipment({ declaredBy: '3' })], 'fail');
    const page = await failing.controller.list({} as never, user);
    expect(page.items.map((s) => [s.declaredByRole, s.receivedByName])).toEqual(
      [
        [Role.WHOLESALER, null],
        [null, null],
      ],
    );
    const own = make([shipment({ receivedBy: null, status: 'DECLARED' })]);
    await expect(own.controller.get('9', user)).resolves.toMatchObject({
      declaredByRole: Role.WHOLESALER,
      receivedByName: null,
    });
    expect(own.identity.send).not.toHaveBeenCalled();
  });

  it('karta va akt: boshqa optovik postavkasi — 404 (yo‘q postavka bilan bir xil); ombor ham optovik bo‘yicha tekshiradi', async () => {
    const foreign = make([shipment({ wholesalerId: '16' })]);
    await expect(foreign.controller.get('9', user)).rejects.toThrow(
      new NotFoundException('Postavka topilmadi'),
    );
    await expect(
      foreign.controller.act('9', user, { setHeader: jest.fn() } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(foreign.inventory.send).not.toHaveBeenCalledWith(
      { cmd: INBOUND_RPC.ACT_PDF },
      expect.anything(),
    );
    const own = make([shipment()]);
    await own.controller.act('9', user, { setHeader: jest.fn() } as never);
    expect(own.inventory.send.mock.calls).toEqual([
      [{ cmd: INBOUND_RPC.GET }, { id: '9', wholesalerId: '15' }],
      [{ cmd: INBOUND_RPC.ACT_PDF }, { id: '9', wholesalerId: '15' }],
    ]);
  });
});

/** BE-25 (FE-23 §9): partiyani qaytarib olish so‘rovi — faqat faol optovik, ombor tartibi o‘zgarmay, audit. */
describe('BE-25 (FE-23 §9): partiyani qaytarib olish so‘rovi — gateway', () => {
  const created = {
    id: 'RR-000001',
    lotId: '348',
    quantity: 4,
    status: LotReturnRequestStatus.REQUESTED,
    createdAt: new Date('2026-12-07T09:15:00.000Z'),
    comment: 'Keyingi hafta olib ketamiz',
  };
  const make = (
    options: {
      status?: ShopStatus;
      noRecord?: boolean;
      inventoryError?: Error;
      auditError?: boolean;
    } = {},
  ) => {
    const catalog = {
      send: jest.fn(() =>
        options.noRecord
          ? throwError(() => new NotFoundException('Optovik topilmadi'))
          : of({ id: '15', status: options.status ?? ShopStatus.ACTIVE }),
      ),
    };
    // ombor xatosi RMQ dagi kabi — RpcHttpExceptionFilter seriyalagan ko‘rinishda
    const inventory = {
      send: jest.fn(() =>
        options.inventoryError
          ? new RpcHttpExceptionFilter().catch(
              options.inventoryError as HttpException,
              {} as never,
            )
          : of(created),
      ),
    };
    const identity = {
      send: jest.fn(() =>
        options.auditError
          ? throwError(() => new Error('identity yo‘q'))
          : of(undefined),
      ),
    };
    return {
      controller: new WholesalerStockController(
        catalog as never,
        inventory as never,
        { send: jest.fn() } as never,
        identity as never,
      ),
      catalog,
      inventory,
      identity,
    };
  };
  const dto = (over: Partial<WholesalerLotReturnRequestDto> = {}) =>
    ({ quantity: 4, comment: 'Keyingi hafta olib ketamiz', ...over }) as never;

  it('faol optovik: ombor so‘rovi optovik JWT dan (lotId — yo‘ldagi, shaffof), javob o‘zgarmay; audit `inventory.lot.return-request`', async () => {
    const { controller, inventory, identity, catalog } = make();
    await expect(
      controller.returnRequest('348', dto(), user, '10.0.0.7'),
    ).resolves.toEqual(created);
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: WHOLESALER_CABINET_RPC.ME },
      { ownerUserId: '501' },
    );
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: LOT_RETURN_REQUEST_RPC.CREATE },
      {
        wholesalerId: '15',
        lotId: '348',
        quantity: 4,
        comment: 'Keyingi hafta olib ketamiz',
        actorId: '501',
      },
    );
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '501',
        action: 'inventory.lot.return-request',
        entityType: 'LotReturnRequest',
        entityId: 'RR-000001',
        meta: { wholesalerId: '15', lotId: '348', quantity: 4, ip: '10.0.0.7' },
      },
    );
    // izohsiz — null; ID ko‘rinishi ombor hal qiladi (noto‘g‘ri — 404)
    await controller.returnRequest(
      'abc',
      dto({ comment: undefined }),
      user,
      '',
    );
    expect(inventory.send).toHaveBeenLastCalledWith(
      { cmd: LOT_RETURN_REQUEST_RPC.CREATE },
      expect.objectContaining({ lotId: 'abc', comment: null }),
    );
  });

  it('faol bo‘lmagan optovik yoki yozuv yo‘q — 403, ombor so‘ralmaydi, audit yo‘q', async () => {
    for (const options of [
      { status: ShopStatus.PENDING },
      { status: ShopStatus.SUSPENDED },
      { status: ShopStatus.REJECTED },
      { noRecord: true },
    ]) {
      const { controller, inventory, identity } = make(options);
      await expect(
        controller.returnRequest('348', dto(), user, ''),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(inventory.send).not.toHaveBeenCalled();
      expect(identity.send).not.toHaveBeenCalled();
    }
  });

  it('ombor rad etsa (404 boshqa optovik partiyasi, 409 qoldiqsiz yoki ochiq so‘rov, 400 details[quantity]) — o‘zgarmay, audit yo‘q', async () => {
    for (const error of [
      new NotFoundException('Partiya topilmadi'),
      new ConflictException('Partiyada qoldiq yo‘q'),
      new ConflictException('Bu partiya bo‘yicha so‘rov allaqachon yuborilgan'),
      new BadRequestException({
        message: 'quantity — 1 dan 6 gacha butun son',
        details: [
          { field: 'quantity', error: 'quantity — 1 dan 6 gacha butun son' },
        ],
      }),
    ]) {
      const { controller, identity } = make({ inventoryError: error });
      const failed = await controller
        .returnRequest('348', dto(), user, '')
        .catch((e: unknown) => e);
      // sendRpc RPC xatosini o‘sha holat va matn bilan qayta tiklaydi — frontend matnni ko‘rsatadi
      expect(failed).toBeInstanceOf(HttpException);
      expect(body(failed)).toMatchObject({
        statusCode: error.getStatus(),
        message: error.message,
      });
      expect(identity.send).not.toHaveBeenCalled();
    }
    const quantity = make({
      inventoryError: new BadRequestException({
        message: 'quantity — 1 dan 6 gacha butun son',
        details: [
          { field: 'quantity', error: 'quantity — 1 dan 6 gacha butun son' },
        ],
      }),
    });
    expect(
      body(
        await quantity.controller
          .returnRequest('348', dto({ quantity: 7 }), user, '')
          .catch((e: unknown) => e),
      ).details,
    ).toEqual([
      { field: 'quantity', error: 'quantity — 1 dan 6 gacha butun son' },
    ]);
  });

  it('audit yozilmasa ham so‘rov javobi qaytadi', async () => {
    const { controller } = make({ auditError: true });
    await expect(
      controller.returnRequest('348', dto(), user, ''),
    ).resolves.toEqual(created);
  });

  it('tana (global ValidationPipe): quantity — butun ≥ 1, izoh qirqiladi (bo‘sh — null), > 500 — 400, ortiqcha maydon — 400', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const check = (value: Record<string, unknown>) =>
      pipe
        .transform(value, {
          type: 'body',
          metatype: WholesalerLotReturnRequestDto,
        })
        .catch((e: unknown) => e);
    const fields = async (value: Record<string, unknown>) => [
      ...new Set((body(await check(value)).details ?? []).map((d) => d.field)),
    ];
    for (const quantity of [undefined, 0, -2, 1.5, '3', null])
      expect(await fields({ quantity })).toEqual(['quantity']);
    expect(await fields({ quantity: 1, comment: 'x'.repeat(501) })).toEqual([
      'comment',
    ]);
    expect(await fields({ quantity: 1, comment: 42 })).toEqual(['comment']);
    expect(await fields({ quantity: 1, lotId: '348' })).toEqual(['lotId']);
    await expect(
      check({ quantity: 60, comment: `  ${'y'.repeat(500)}  ` }),
    ).resolves.toEqual({ quantity: 60, comment: 'y'.repeat(500) });
    await expect(check({ quantity: 60, comment: '   ' })).resolves.toEqual({
      quantity: 60,
      comment: null,
    });
    await expect(check({ quantity: 60 })).resolves.toEqual({ quantity: 60 });
  });

  it('Swagger misollari frontend bilan: `readDto([id, status])`, RR- raqami; partiyada `returnRequest` (ochiq yoki null)', () => {
    expect(Object.keys(WHOLESALER_LOT_RETURN_REQUEST_EXAMPLE).sort()).toEqual([
      'comment',
      'createdAt',
      'id',
      'lotId',
      'quantity',
      'status',
    ]);
    expect(WHOLESALER_LOT_RETURN_REQUEST_EXAMPLE.id).toBe(
      lotReturnRequestNumber('1'),
    );
    expect(WHOLESALER_LOT_RETURN_REQUEST_EXAMPLE.status).toBe('REQUESTED');
    expect(
      WHOLESALER_STOCK_LOTS_EXAMPLE.items.map((lot) => lot.returnRequest),
    ).toEqual([
      {
        id: 'RR-000001',
        quantity: 60,
        status: LotReturnRequestStatus.REQUESTED,
        createdAt: expect.any(Date),
        // BE-57: olib ketish kuni — `REQUESTED` da null
        pickupDate: null,
      },
      null,
    ]);
    expect(
      WHOLESALER_STOCK_LOTS_EXAMPLE.items[0].returnRequest!.quantity,
    ).toBeLessThanOrEqual(WHOLESALER_STOCK_LOTS_EXAMPLE.items[0].onHand);
  });
});
