import { PATTERN_METADATA } from '@nestjs/microservices/constants';
import { WHOLESALER_CHANGE_RPC } from '@app/common';
import { WholesalerChangeRequestController } from './wholesaler-change-request.controller';
import { WholesalerChangeRequestService } from './wholesaler-change-request.service';

/** BE-25 13-tur: catalog RPC nomlari (gateway shu nomlar bilan chaqiradi) va to‘lovning xizmatga o‘tishi. */
describe('WholesalerChangeRequestController', () => {
  const routes: Array<
    [
      keyof WholesalerChangeRequestController,
      string,
      keyof WholesalerChangeRequestService,
    ]
  > = [
    [
      'createRequisites',
      WHOLESALER_CHANGE_RPC.REQUISITES_CREATE,
      'createRequisites',
    ],
    ['prepareBank', WHOLESALER_CHANGE_RPC.BANK_PREPARE, 'prepareBank'],
    ['abortBank', WHOLESALER_CHANGE_RPC.BANK_ABORT, 'abortBank'],
    [
      'preConfirmBank',
      WHOLESALER_CHANGE_RPC.BANK_PRE_CONFIRM,
      'preConfirmBank',
    ],
    ['confirmBank', WHOLESALER_CHANGE_RPC.BANK_CONFIRM, 'confirmBank'],
    ['cancel', WHOLESALER_CHANGE_RPC.CANCEL, 'cancel'],
    ['review', WHOLESALER_CHANGE_RPC.REVIEW, 'review'],
    [
      'loginPhoneChanged',
      WHOLESALER_CHANGE_RPC.LOGIN_PHONE_CHANGED,
      'loginPhoneChanged',
    ],
  ];

  it('har RPC o‘z nomi bilan, to‘lov o‘zgarmay xizmatga', async () => {
    const svc = Object.fromEntries(
      routes.map(([, , method]) => [method, jest.fn(async () => ({ method }))]),
    );
    const controller = new WholesalerChangeRequestController(svc as never);
    for (const [handler, cmd, method] of routes) {
      const metadata = Reflect.getMetadata(
        PATTERN_METADATA,
        WholesalerChangeRequestController.prototype[handler],
      ) as unknown[];
      expect([handler, metadata]).toEqual([handler, [{ cmd }]]);
      const payload = { marker: handler };
      await expect(
        (controller[handler] as (data: unknown) => Promise<unknown>)(payload),
      ).resolves.toEqual({ method });
      expect(svc[method]).toHaveBeenCalledWith(payload);
    }
    expect(new Set(routes.map(([, cmd]) => cmd)).size).toBe(
      Object.keys(WHOLESALER_CHANGE_RPC).length,
    );
  });
});
