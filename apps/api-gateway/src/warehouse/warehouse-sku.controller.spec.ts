import { of } from 'rxjs';
import { Role, ROLES_KEY, WAREHOUSE_SKU_RPC } from '@app/common';
import { WarehouseSkuController } from './warehouse-sku.controller';

describe('WarehouseSkuController (BE-59)', () => {
  const user = { sub: '61', role: Role.WAREHOUSE } as never;
  const make = (reply: unknown = {}) => {
    const inventory = { send: jest.fn(() => of(reply)) };
    return {
      inventory,
      controller: new WarehouseSkuController(inventory as never),
    };
  };

  it('TC5: omborchi, admin, superadmin; yorliq o‘lchamini o‘zgartirish — faqat admin va superadmin', () => {
    expect(Reflect.getMetadata(ROLES_KEY, WarehouseSkuController)).toEqual([
      Role.ADMIN,
      Role.WAREHOUSE,
      Role.SUPERADMIN,
    ]);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        WarehouseSkuController.prototype.setLabelSettings,
      ),
    ).toEqual([Role.ADMIN, Role.SUPERADMIN]);
  });

  it('skan va ko‘chirish — inventory RPC (omborchi ID si jurnalga)', async () => {
    const { controller, inventory } = make();
    await controller.lookup('A-01', { type: 'cell' });
    expect(inventory.send).toHaveBeenLastCalledWith(
      { cmd: WAREHOUSE_SKU_RPC.LOOKUP },
      { code: 'A-01', type: 'cell' },
    );
    await controller.move(
      '811',
      { fromCell: 'A-01', toCell: 'B-02', quantity: 10 },
      user,
    );
    expect(inventory.send).toHaveBeenLastCalledWith(
      { cmd: WAREHOUSE_SKU_RPC.MOVE },
      {
        variantId: '811',
        fromCell: 'A-01',
        toCell: 'B-02',
        quantity: 10,
        lotId: undefined,
        actorId: '61',
      },
    );
  });

  it('yorliq — PDF fayl', async () => {
    const { controller, inventory } = make({
      fileName: 'sku-SKU-11.pdf',
      contentType: 'application/pdf',
      base64: Buffer.from('%PDF-1.3').toString('base64'),
    });
    const res = { setHeader: jest.fn() };
    const file = await controller.label('811', { copies: 2 }, res as never);
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: WAREHOUSE_SKU_RPC.LABEL },
      { variantId: '811', copies: 2, cell: undefined },
    );
    expect(file.getHeaders()).toMatchObject({
      type: 'application/pdf',
      disposition: 'attachment; filename="sku-SKU-11.pdf"',
    });
  });
});
