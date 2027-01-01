import { of } from 'rxjs';
import { ORDER_ADDRESS_RPC, Role, ROLES_KEY } from '@app/common';
import { AdminOrderAddressController } from './admin-order-address.controller';

const result = (changed: boolean) => ({
  orderId: '7001',
  changed,
  previous: {
    regionSoato: '1726',
    districtSoato: '1726266',
    addressLine: 'Eski',
  },
  current: {
    regionSoato: '1726',
    districtSoato: '1726264',
    addressLine: 'Yangi',
  },
  parcels: changed ? [{ seq: 1, action: 'ELCHI_UPDATED' }] : [],
  reprintLabel: false,
  problemResolved: false,
});

function setup(changed = true) {
  const checkout = jest.fn((pattern: { cmd: string }) =>
    of(
      pattern.cmd === ORDER_ADDRESS_RPC.UPDATE
        ? result(changed)
        : { id: '7001', status: 'PACKED' },
    ),
  );
  const identity = jest.fn(() => of(null));
  const other = { send: jest.fn(() => of(null)) } as never;
  return {
    controller: new AdminOrderAddressController(
      { send: checkout } as never,
      { send: identity } as never,
      other,
      other,
      other,
    ),
    checkout,
    identity,
  };
}

const dto = {
  regionSoato: '1726',
  districtSoato: '1726264',
  addressLine: 'Yangi',
  reason: 'Mijoz so‘radi',
};
const user = { sub: '9', role: Role.SUPERVISOR };

describe('AdminOrderAddressController (BE-143, FE-74)', () => {
  it('rollar: nazoratchi, admin, superadmin', () => {
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        AdminOrderAddressController.prototype.update,
      ),
    ).toEqual([Role.SUPERVISOR, Role.ADMIN, Role.SUPERADMIN]);
  });

  it('checkout ga aktyor bilan boradi, auditga eski va yangi manzil, javob — buyurtma kartasi va addressUpdate', async () => {
    const { controller, checkout, identity } = setup();
    const response = await controller.update(
      '7001',
      dto,
      user as never,
      '10.0.0.1',
    );
    expect(checkout).toHaveBeenNthCalledWith(
      1,
      { cmd: ORDER_ADDRESS_RPC.UPDATE },
      {
        orderId: '7001',
        ...dto,
        whereDeliver: null,
        actor: { id: '9', role: Role.SUPERVISOR },
      },
    );
    expect(identity).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        action: 'order.address.update',
        entityId: '7001',
        meta: expect.objectContaining({
          reason: dto.reason,
          before: result(true).previous,
          after: result(true).current,
          ip: '10.0.0.1',
        }),
      }),
    );
    expect(response).toMatchObject({
      id: '7001',
      status: 'PACKED',
      addressUpdate: { changed: true },
    });
  });

  it('o‘zgarish bo‘lmasa audit yozilmaydi', async () => {
    const { controller, identity } = setup(false);
    await controller.update('7001', dto, user as never, '');
    expect(identity).not.toHaveBeenCalled();
  });
});
