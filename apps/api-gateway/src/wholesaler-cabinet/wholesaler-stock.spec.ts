import {
  ForbiddenException,
  NotFoundException,
  StreamableFile,
} from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  INBOUND_RPC,
  parseStockActFile,
  Role,
  ShopStatus,
  WAREHOUSE_RPC,
  WHOLESALER_ATTENTION_RPC,
  WHOLESALER_CABINET_RPC,
  WHOLESALER_STOCK_RPC,
  WholesalerLotStatus,
  WholesalerReturningVariant,
  WholesalerStockReservedOrdersDto,
} from '@app/common';
import { WholesalerShipmentsController } from './wholesaler-shipments.controller';
import { WholesalerStockController } from './wholesaler-stock.controller';
import {
  WHOLESALER_STOCK_DEFECTS_EXAMPLE,
  WHOLESALER_STOCK_IN_PROGRESS_EXAMPLE,
  WHOLESALER_STOCK_LOTS_EXAMPLE,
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

describe('BE-25 (FE-23 §8, §9): optovik qoldiq sahifasi — gateway', () => {
  const make = (
    options: {
      status?: ShopStatus;
      noRecord?: boolean;
      variants?: ReturnType<typeof variant>[];
      checkout?: 'ok' | 'fail';
      inventoryError?: Error;
      returning?: WholesalerReturningVariant[];
      reserved?: WholesalerStockReservedOrdersDto[];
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
        if (pattern.cmd === WHOLESALER_STOCK_RPC.DEFECTS)
          return of({ items: [{ id: 'RCV-1', quantity: 2 }] });
        if (pattern.cmd === WHOLESALER_STOCK_RPC.RESERVED_ORDERS)
          return of({ items: options.reserved ?? [] });
        return of({ items: [{ id: '348', data }] });
      }),
    };
    const checkout = {
      send: jest.fn((pattern: { cmd: string }) =>
        options.checkout === 'fail'
          ? throwError(() => new Error('checkout yo‘q'))
          : pattern.cmd === WHOLESALER_STOCK_RPC.RETURNING
            ? of(options.returning ?? [])
            : of({ orderId: '1284', shipmentId: '1251177' }),
      ),
    };
    return {
      controller: new WholesalerStockController(
        catalog as never,
        inventory as never,
        checkout as never,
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

  it('brak: o‘z variantlari (o‘chirilganlari ham — attention-variants) omborga; returnAct doim null', async () => {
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

  it('T-, OT-, noto‘g‘ri raqam yoki optovikda variant yo‘q — 404, ombor so‘ralmaydi; ombor 404 (boshqa optovik akti) o‘zgarmay', async () => {
    for (const name of ['T-000042.pdf', 'OT-0001.pdf', 'BA-0.pdf', 'akt.pdf']) {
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

  it('Swagger misollari FE-23 §8, §9 maydonlari bilan; COUNTING yo‘q, returnAct — null', () => {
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
    expect(WHOLESALER_STOCK_DEFECTS_EXAMPLE.returnAct).toBeNull();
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
