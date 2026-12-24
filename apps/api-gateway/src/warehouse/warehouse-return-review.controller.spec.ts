import { BadRequestException, ConflictException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  RETURN_INSPECTION_RPC,
  RETURN_RECEIPT_RPC,
  Role,
  ROLES_KEY,
} from '@app/common';
import { WarehouseDefectActsController } from './warehouse-defect-acts.controller';
import { WarehouseReturnReceiptsController } from './warehouse-return-receipts.controller';
import { WarehouseReturnReviewController } from './warehouse-return-review.controller';

const ORDER_INFO = {
  orderId: '1284',
  status: 'RETURNED_GRADED',
  shipmentId: '5512093',
  qrCodeToken: 'qr-1',
  reason: 'REFUSED',
  reasonAt: '2026-12-18T09:20:00.000Z',
  arrivedAt: '2026-12-20T09:41:00.000Z',
  receiptId: 'QQ-0020',
  products: { '842': 'Bolalar konstruktori' },
};

describe('BE-25 FE-18: ombor qaytganlari (gateway)', () => {
  const user = { sub: '61', role: Role.WAREHOUSE } as never;
  const identity = {
    send: jest.fn(({ cmd }: { cmd: string }) =>
      of(
        cmd === 'identity.user.names'
          ? [{ id: '61', name: 'Otabek Nazarov', role: Role.WAREHOUSE }]
          : null,
      ),
    ),
  };

  it('yozish amallari — faqat omborchi va superadmin; ko‘rish — admin ham', () => {
    for (const method of [
      WarehouseReturnReviewController.prototype.photos,
      WarehouseReturnReviewController.prototype.alert,
      WarehouseReturnReceiptsController.prototype.create,
      WarehouseReturnReceiptsController.prototype.scan,
      WarehouseReturnReceiptsController.prototype.finish,
      WarehouseReturnReceiptsController.prototype.cancel,
    ])
      expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual([
        Role.WAREHOUSE,
        Role.SUPERADMIN,
      ]);
    for (const target of [
      WarehouseReturnReviewController,
      WarehouseReturnReceiptsController,
      WarehouseDefectActsController,
    ])
      expect(Reflect.getMetadata(ROLES_KEY, target)).toEqual([
        Role.ADMIN,
        Role.WAREHOUSE,
        Role.SUPERADMIN,
      ]);
  });

  it('saralanganlar: inventory qatori + checkout ma’lumoti + qisqa ism, BA- faqat brakda', async () => {
    const inventory = {
      send: jest.fn(() =>
        of({
          rows: [
            {
              inspectionId: '9',
              orderId: '1284',
              variantId: '842',
              sellable: 1,
              defective: 1,
              inspectedBy: '61',
              inspectedAt: '2026-12-20T10:05:00.000Z',
            },
            {
              inspectionId: '10',
              orderId: '1300',
              variantId: '900',
              sellable: 2,
              defective: 0,
              inspectedBy: '62',
              inspectedAt: '2026-12-20T10:00:00.000Z',
            },
          ],
          truncated: false,
        }),
      ),
    };
    const checkout = { send: jest.fn(() => of([ORDER_INFO])) };
    const controller = new WarehouseReturnReviewController(
      checkout as never,
      inventory as never,
      identity as never,
      {} as never,
    );
    const result = await controller.graded({ date: '2026-12-20' });
    expect(checkout.send).toHaveBeenCalledWith(
      { cmd: RETURN_RECEIPT_RPC.ORDERS_INFO },
      { orderIds: ['1284', '1300'] },
    );
    expect(result.items[0]).toEqual({
      orderId: '1284',
      qrCodeToken: 'qr-1',
      shipmentId: '5512093',
      variantId: '842',
      productName: 'Bolalar konstruktori',
      quantity: 2,
      reason: 'REFUSED',
      reasonAt: '2026-12-18T09:20:00.000Z',
      arrivedAt: '2026-12-20T09:41:00.000Z',
      receiptId: 'QQ-0020',
      sellable: 1,
      defective: 1,
      cell: null,
      defectAct: 'BA-001284',
      inspectedBy: 'Otabek N.',
      inspectedAt: '2026-12-20T10:05:00.000Z',
    });
    // checkout da topilmagan buyurtma ham chiqadi — nomi variant bilan
    expect(result.items[1]).toMatchObject({
      productName: 'variant 900',
      defectAct: null,
      inspectedBy: null,
      receiptId: null,
    });
  });

  it('brak aktlari: holat va OT- raqami', async () => {
    const inventory = {
      send: jest.fn(() =>
        of({
          rows: [
            {
              inspectionId: '9',
              orderId: '1284',
              variantId: '842',
              defective: 1,
              inspectedAt: '2026-12-20T10:05:00.000Z',
              actId: '3',
              actStatus: 'AWAITING_SIGNATURE',
            },
            {
              inspectionId: '9',
              orderId: '1284',
              variantId: '842',
              defective: 1,
              inspectedAt: '2026-12-20T10:05:00.000Z',
              actId: null,
              actStatus: null,
            },
          ],
          truncated: false,
        }),
      ),
    };
    const checkout = { send: jest.fn(() => of([ORDER_INFO])) };
    const result = await new WarehouseDefectActsController(
      checkout as never,
      inventory as never,
    ).list();
    expect(result.items).toEqual([
      expect.objectContaining({
        number: 'BA-001284',
        productName: 'Bolalar konstruktori',
        wholesalerActId: 'OT-000003',
        handoverState: 'AWAITING_SIGNATURE',
      }),
      expect.objectContaining({ wholesalerActId: null, handoverState: 'NEXT' }),
    ]);
  });

  describe('brak rasmlari', () => {
    const file = (size = 10) =>
      ({ size, buffer: Buffer.from('jpeg') }) as Express.Multer.File;

    it('fayl yo‘q — 400, inventory ga bormaydi', async () => {
      const inventory = { send: jest.fn() };
      const controller = new WarehouseReturnReviewController(
        {} as never,
        inventory as never,
        identity as never,
        {} as never,
      );
      await expect(
        controller.photos('1284', [file(0)], user, '1.2.3.4'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(inventory.send).not.toHaveBeenCalled();
    });

    it('joy tekshiruvi → saqlash → aktga yozish; yozish rad etilsa saqlangan fayl o‘chiriladi', async () => {
      const inventory = {
        send: jest.fn(({ cmd }: { cmd: string }) =>
          cmd === RETURN_INSPECTION_RPC.PHOTO_ADD
            ? throwError(() => new ConflictException('joy yo‘q'))
            : of({ orderRef: '1284', existing: 0 }),
        ),
      };
      const files = {
        send: jest.fn(({ cmd }: { cmd: string }) =>
          of(
            cmd === RETURN_INSPECTION_RPC.PHOTO_STORE
              ? {
                  objectKey: 'private/return-defects/1284/x.jpg',
                  contentType: 'image/jpeg',
                  size: 10,
                }
              : { removed: true },
          ),
        ),
      };
      const controller = new WarehouseReturnReviewController(
        {} as never,
        inventory as never,
        identity as never,
        files as never,
      );
      await expect(
        controller.photos('1284', [file()], user, '1.2.3.4'),
      ).rejects.toMatchObject({ status: 409 });
      expect(inventory.send).toHaveBeenCalledWith(
        { cmd: RETURN_INSPECTION_RPC.PHOTO_CHECK },
        { orderRef: '1284', count: 1 },
      );
      expect(files.send).toHaveBeenCalledWith(
        { cmd: RETURN_INSPECTION_RPC.PHOTO_REMOVE },
        { objectKey: 'private/return-defects/1284/x.jpg' },
      );
    });
  });

  it('qabul akti: amallar foydalanuvchi bilan checkout ga', async () => {
    const checkout = { send: jest.fn(() => of({ id: 'QQ-0020' })) };
    const controller = new WarehouseReturnReceiptsController(checkout as never);
    await controller.scan('QQ-0020', { code: 'qr-1' }, user);
    expect(checkout.send).toHaveBeenCalledWith(
      { cmd: RETURN_RECEIPT_RPC.SCAN },
      { receiptId: 'QQ-0020', code: 'qr-1', actorId: '61' },
    );
    await controller.finish('QQ-0020', { note: 'izoh' }, user);
    expect(checkout.send).toHaveBeenLastCalledWith(
      { cmd: RETURN_RECEIPT_RPC.FINISH },
      { receiptId: 'QQ-0020', note: 'izoh', actorId: '61' },
    );
  });
});
