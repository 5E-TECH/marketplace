import { ValidationPipe } from '@nestjs/common';
import { of } from 'rxjs';
import {
  CloseStockCountDto,
  CreateStockCountDto,
  RecordStockCountDto,
  Role,
  ROLES_KEY,
  STOCK_COUNT_RPC,
  StockCountKind,
} from '@app/common';
import { AdminStockCountController } from './admin-stock-count.controller';

const count = {
  id: '4',
  number: 'INV-000004',
  kind: StockCountKind.FULL,
  totals: { lines: 2 },
  lines: [
    { variantId: '901', adjusted: -3 },
    { variantId: '902', adjusted: null },
  ],
};

const user = { sub: '501' } as never;

describe('AdminStockCountController (BE-97)', () => {
  const setup = () => {
    const inventory = {
      send: jest.fn((_pattern: unknown, _data: unknown) => of(count)),
    };
    const identity = {
      send: jest.fn((_pattern: unknown, _data: unknown) => of({})),
    };
    return {
      inventory,
      identity,
      controller: new AdminStockCountController(
        inventory as never,
        identity as never,
      ),
    };
  };

  it('rollar: ochish va kiritish — omborchi, admin, superadmin; yopish va bekor qilish — faqat admin va superadmin', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminStockCountController)).toEqual([
      Role.ADMIN,
      Role.WAREHOUSE,
      Role.SUPERADMIN,
    ]);
    const proto = AdminStockCountController.prototype;
    for (const method of [proto.close, proto.cancel])
      expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual([
        Role.ADMIN,
        Role.SUPERADMIN,
      ]);
    for (const method of [proto.create, proto.record, proto.list, proto.get])
      expect(Reflect.getMetadata(ROLES_KEY, method)).toBeUndefined();
  });

  it('RPC ga foydalanuvchi bilan uzatadi va auditga yozadi (yopishda tuzatilgan qatorlar)', async () => {
    const { controller, inventory, identity } = setup();
    await controller.create(
      { kind: StockCountKind.SAMPLE, size: 5 },
      user,
      '1.1.1.1',
    );
    expect(inventory.send).toHaveBeenLastCalledWith(
      { cmd: STOCK_COUNT_RPC.CREATE },
      { kind: StockCountKind.SAMPLE, size: 5, actorId: '501' },
    );
    await controller.record(
      '4',
      { lines: [{ variantId: '901', counted: 7 }] },
      user,
      '1.1.1.1',
    );
    expect(inventory.send).toHaveBeenLastCalledWith(
      { cmd: STOCK_COUNT_RPC.RECORD },
      { id: '4', lines: [{ variantId: '901', counted: 7 }], actorId: '501' },
    );
    await controller.close('4', { reason: 'Oylik sanash' }, user, '1.1.1.1');
    expect(inventory.send).toHaveBeenLastCalledWith(
      { cmd: STOCK_COUNT_RPC.CLOSE },
      { id: '4', reason: 'Oylik sanash', actorId: '501' },
    );
    await controller.cancel('4', { reason: 'Xato' }, user, '1.1.1.1');
    expect(
      identity.send.mock.calls.map(
        (call) => (call[1] as { action: string }).action,
      ),
    ).toEqual([
      'inventory.count.create',
      'inventory.count.record',
      'inventory.count.close',
      'inventory.count.cancel',
    ]);
    expect(identity.send.mock.calls[2][1]).toMatchObject({
      entityType: 'StockCount',
      entityId: '4',
      meta: {
        number: 'INV-000004',
        reason: 'Oylik sanash',
        adjusted: [{ variantId: '901', delta: -3 }],
        ip: '1.1.1.1',
      },
    });
    await controller.list({ limit: 5 });
    expect(inventory.send).toHaveBeenLastCalledWith(
      { cmd: STOCK_COUNT_RPC.LIST },
      { query: { limit: 5 } },
    );
  });

  it('validatsiya: noto‘g‘ri tur, manfiy son, bo‘sh qatorlar va qisqa sabab — 400', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    const check = (metatype: unknown, value: unknown) =>
      pipe.transform(value, { type: 'body', metatype: metatype as never });
    await expect(
      check(CreateStockCountDto, { kind: 'WEEKLY' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      check(CreateStockCountDto, { kind: 'SAMPLE', size: 0 }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      check(RecordStockCountDto, { lines: [] }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      check(RecordStockCountDto, {
        lines: [{ variantId: '901', counted: -1 }],
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      check(CloseStockCountDto, { reason: 'ok' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      check(RecordStockCountDto, {
        lines: [{ variantId: '901', counted: '3' }],
      }),
    ).resolves.toMatchObject({ lines: [{ variantId: '901', counted: 3 }] });
  });
});
