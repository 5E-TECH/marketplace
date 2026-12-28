import { of, throwError } from 'rxjs';
import { PARCEL_QUEUE_RPC, Role, ROLES_KEY } from '@app/common';
import { AdminIntegrationController } from './admin-integration.controller';

describe('AdminIntegrationController (C1.44)', () => {
  it('faqat ADMIN va SUPERADMIN uchun manual geo sync qiladi va audit yozadi', async () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminIntegrationController)).toEqual([
      Role.ADMIN,
      Role.SUPERADMIN,
    ]);
    const result = {
      regions: 14,
      districts: 181,
      added: 1,
      updated: 2,
      deleted: 3,
    };
    const integration = jest.fn(() => of(result));
    const identity = jest.fn(() => of({}));
    const controller = new AdminIntegrationController(
      { send: integration } as never,
      { send: identity } as never,
      { send: jest.fn() } as never,
    );

    await expect(
      controller.syncGeo({ sub: '7', role: Role.ADMIN } as never, '1.2.3.4'),
    ).resolves.toEqual(result);
    expect(integration).toHaveBeenCalledWith(
      { cmd: 'integration.geo.sync' },
      {},
    );
    expect(identity).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        actorId: '7',
        action: 'integration.geo.sync',
        entityType: 'GeoCache',
        meta: { ip: '1.2.3.4', ...result },
      }),
    );
  });

  it('C6.7 TC3/TC4: shipment va webhook ro‘yxatini checkoutdan oladi', async () => {
    const checkout = jest.fn(() => of({ items: [], total: 0 }));
    const controller = new AdminIntegrationController(
      { send: jest.fn() } as never,
      { send: jest.fn() } as never,
      { send: checkout } as never,
    );
    await controller.shipments({ page: 1, limit: 20 });
    await controller.webhooks({ page: 2, limit: 10 });
    expect(checkout).toHaveBeenNthCalledWith(
      1,
      { cmd: 'checkout.admin.integration.shipments-list' },
      { query: { page: 1, limit: 20 } },
    );
    expect(checkout).toHaveBeenNthCalledWith(
      2,
      { cmd: 'checkout.admin.integration.webhooks-list' },
      { query: { page: 2, limit: 10 } },
    );
  });

  describe('BE-142 (FE-37 §1.4): qatorda `queue`', () => {
    const page = {
      items: [
        { id: '11', salesOrderId: '701', parcelSeq: 1 },
        { id: '12', salesOrderId: '702', parcelSeq: 2 },
        { id: '13', salesOrderId: '703', parcelSeq: 1 },
      ],
      total: 3,
      page: 1,
      limit: 20,
      totalPages: 1,
    };
    const state = {
      status: 'PENDING',
      attempts: 4,
      lastError: 'Elchi API POST /partner/orders → 503: x',
      lastErrorCode: '503',
      lastAttemptAt: '2026-12-28T10:00:00.000Z',
      nextAttemptAt: '2026-12-28T10:05:00.000Z',
    };

    it('sahifa uchun bitta RPC; navbatda yo‘q posilkada null', async () => {
      const integration = jest.fn(() =>
        of([
          { orderId: '701', parcelSeq: 1, ...state },
          { orderId: '702', parcelSeq: 2, ...state, status: 'FAILED' },
        ]),
      );
      const controller = new AdminIntegrationController(
        { send: integration } as never,
        { send: jest.fn() } as never,
        { send: jest.fn(() => of(page)) } as never,
      );
      const result = (await controller.shipments({
        page: 1,
        limit: 20,
      })) as unknown as { total: number; items: Array<{ queue: unknown }> };
      expect(integration).toHaveBeenCalledTimes(1);
      expect(integration).toHaveBeenCalledWith(
        { cmd: PARCEL_QUEUE_RPC.STATE },
        {
          parcels: [
            { orderId: '701', parcelSeq: 1 },
            { orderId: '702', parcelSeq: 2 },
            { orderId: '703', parcelSeq: 1 },
          ],
        },
      );
      expect(result.items.map((i) => i.queue)).toEqual([
        state,
        { ...state, status: 'FAILED' },
        null,
      ]);
      expect(result.total).toBe(3);
    });

    it('integratsiya javob bermasa ro‘yxat ochiladi, `queue` null', async () => {
      const controller = new AdminIntegrationController(
        { send: jest.fn(() => throwError(() => new Error('down'))) } as never,
        { send: jest.fn() } as never,
        { send: jest.fn(() => of(page)) } as never,
      );
      const result = (await controller.shipments({ page: 1, limit: 20 })) as {
        items: Array<{ id: string; queue: unknown }>;
      };
      expect(result.items.map((i) => [i.id, i.queue])).toEqual([
        ['11', null],
        ['12', null],
        ['13', null],
      ]);
    });
  });
});
