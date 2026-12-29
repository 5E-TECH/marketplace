import { BadRequestException, HttpException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  IDENTITY_USER_NAMES,
  ORDER_TRAIL_RPC,
  OrderTrailFacts,
  OrderTrailLedger,
  parseOrderNumber,
  Role,
  ROLES_KEY,
} from '@app/common';
import { AdminOrderTrailController } from './admin-order-trail.controller';

const facts: OrderTrailFacts = {
  order: {
    id: '1071',
    number: 'L-1071',
    status: 'SETTLED',
    productName: 'Elektr choynak',
    goodsAmount: 299000,
    markup: 0,
    deliveryFee: 30000,
    sellerName: 'Sherzod A.',
    streamCode: 'm5t8kd',
    deliveryMode: 'PARTIAL',
    deliveryPoint: 'CENTER',
    weightGrams: 1800,
    createdAt: '2026-12-20T09:00:00.000Z',
    deliveredAt: '2026-12-21T09:00:00.000Z',
    refusedAt: null,
    returnedAt: null,
    statusAt: '2026-12-22T09:00:00.000Z',
  },
  affiliateId: '42',
  wholesalerId: '501',
  streamId: '31',
  visibleDelivery: 30000,
  hiddenDelivery: 10000,
  duplicates: [{ at: '2026-12-21T09:05:00.000Z', eventId: 'elchi:sold:1071' }],
};

const entry = (
  id: string,
  account: string,
  ownerId: string | null,
  amount: number,
) => ({
  id,
  journalKind: 'ORDER_DELIVERED',
  account,
  ownerId,
  streamId: '31',
  lineKind: 'X',
  amount,
  state: 'AVAILABLE',
  reversesEntryId: null,
  createdAt: '2026-12-21T09:00:00.000Z',
  availableAt: null,
  reversedAt: null,
});

const ledger: OrderTrailLedger = {
  entries: [
    entry('1', 'COD_CLEARING', null, -329000),
    entry('2', 'WHOLESALER', '501', 140000),
    entry('3', 'AFFILIATE', '42', 65000),
    entry('4', 'OPERATOR', '9', 12000),
    entry('5', 'PLATFORM_SERVICE', null, 72000),
    entry('6', 'ELCHI', null, 40000),
  ],
  balances: [
    { account: 'AFFILIATE', ownerId: '42', available: 65000 },
    { account: 'OPERATOR', ownerId: '9', available: 12000 },
    { account: 'WHOLESALER', ownerId: '501', available: 140000 },
  ],
  remittance: {
    collected: 329000,
    elchiFee: 40000,
    refusalFee: null,
    paid: 289000,
    receivedAt: '2026-12-23T10:00:00.000Z',
  },
};

function setup(
  over: {
    checkout?: jest.Mock;
    finance?: jest.Mock;
    identity?: jest.Mock;
    catalog?: jest.Mock;
  } = {},
) {
  const checkout = over.checkout ?? jest.fn(() => of(facts));
  const finance = over.finance ?? jest.fn(() => of(ledger));
  const identity =
    over.identity ?? jest.fn(() => of([{ id: '9', name: 'Operator Dilnoza' }]));
  const catalog =
    over.catalog ?? jest.fn(() => of({ id: '501', name: 'Namuna Savdo MChJ' }));
  const controller = new AdminOrderTrailController(
    { send: checkout } as never,
    { send: finance } as never,
    { send: identity } as never,
    { send: catalog } as never,
  );
  return { controller, checkout, finance, identity, catalog };
}

describe('AdminOrderTrailController (BE-142, FE-42 §5)', () => {
  it('rollar: FINANCE, ADMIN, SUPERADMIN (karta 3-mezon)', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminOrderTrailController)).toEqual([
      Role.FINANCE,
      Role.ADMIN,
      Role.SUPERADMIN,
    ]);
  });

  it('raqam: L-1071 va 1071 qabul, boshqa shakl — 400', async () => {
    expect(parseOrderNumber('L-1071')).toBe('1071');
    expect(parseOrderNumber('l-1071')).toBe('1071');
    expect(parseOrderNumber(' 1071 ')).toBe('1071');
    for (const bad of [
      'X-1071',
      'L-',
      'L-0',
      '0',
      '10 71',
      '1071a',
      '',
      'L-1071-2',
    ])
      expect(parseOrderNumber(bad)).toBeNull();
    const { controller, checkout } = setup();
    await expect(controller.trail('X-1071')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(checkout).not.toHaveBeenCalled();
  });

  it('javob yig‘iladi: COD_CLEARING chiqmaydi, yig‘indi alohida, ismlar va oqim, Elchi puli (TC1, TC4)', async () => {
    const { controller, checkout, finance, catalog, identity } = setup();
    const t = await controller.trail('L-1071');
    expect(checkout).toHaveBeenCalledWith(
      { cmd: ORDER_TRAIL_RPC.ORDER },
      { orderId: '1071' },
    );
    expect(finance).toHaveBeenCalledWith(
      { cmd: ORDER_TRAIL_RPC.LEDGER },
      { orderId: '1071' },
    );
    expect(catalog).toHaveBeenCalledWith(
      { cmd: 'catalog.wholesaler.admin-get' },
      { id: '501' },
    );
    expect(identity).toHaveBeenCalledWith(
      { cmd: IDENTITY_USER_NAMES },
      expect.anything(),
    );
    expect(t.order).toMatchObject({
      number: 'L-1071',
      wholesalerName: 'Namuna Savdo MChJ',
      remittedAt: '2026-12-23T10:00:00.000Z',
    });
    expect(t.entries.map((e) => e.account)).toEqual([
      'WHOLESALER',
      'AFFILIATE',
      'OPERATOR',
      'PLATFORM_SERVICE',
      'ELCHI',
    ]);
    expect(t.entries.map((e) => e.ownerName)).toEqual([
      'Namuna Savdo MChJ',
      'Sherzod A.',
      'Operator Dilnoza',
      null,
      null,
    ]);
    expect(t.entries.every((e) => e.streamCode === 'm5t8kd')).toBe(true);
    expect(t.entries[0]).not.toHaveProperty('streamId');
    expect(t.entriesTotal).toBe(0);
    expect(t.cash).toEqual({
      collected: 329000,
      elchiFee: 40000,
      visibleDelivery: 30000,
      hiddenDelivery: 10000,
      refusalFee: 0,
      remittance: 289000,
    });
    expect(t.balances.map((b) => b.ownerName)).toEqual([
      'Sherzod A.',
      'Operator Dilnoza',
      'Namuna Savdo MChJ',
    ]);
    expect(t.duplicates).toEqual([
      { at: '2026-12-21T09:05:00.000Z', eventId: 'elchi:sold:1071' },
    ]);
    expect(t.receipt).toBeNull();
  });

  it('yozuvi va o‘tkazmasi yo‘q buyurtma: bo‘sh ro‘yxat, cash null; ismlar kelmasa null', async () => {
    const { controller, identity } = setup({
      finance: jest.fn(() =>
        of({ entries: [], balances: [], remittance: null }),
      ),
      catalog: jest.fn(() => throwError(() => new Error('down'))),
    });
    const t = await controller.trail('1071');
    expect(t.entries).toEqual([]);
    expect(t.entriesTotal).toBe(0);
    expect(t.cash).toBeNull();
    expect(t.order.wholesalerName).toBeNull();
    expect(t.order.remittedAt).toBeNull();
    expect(identity).not.toHaveBeenCalled();
  });

  it('buyurtma topilmasa checkout xatosi (404 ORDER_NOT_FOUND) o‘zgarmaydi', async () => {
    const { controller } = setup({
      checkout: jest.fn(() =>
        throwError(() => ({
          statusCode: 404,
          message: 'Buyurtma topilmadi',
          errorCode: 'ORDER_NOT_FOUND',
        })),
      ),
    });
    const error = await controller.trail('L-9').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(404);
    expect((error as HttpException).getResponse()).toMatchObject({
      errorCode: 'ORDER_NOT_FOUND',
    });
  });
});
