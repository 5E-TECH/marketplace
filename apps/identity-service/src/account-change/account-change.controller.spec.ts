import { PATTERN_METADATA } from '@nestjs/microservices/constants';
import { ACCOUNT_CHANGE_RPC } from '@app/common';
import { AccountChangeController } from './account-change.controller';
import { AccountChangeService } from './account-change.service';

/** BE-25 13-tur: identity RPC nomlari (gateway shu nomlar bilan chaqiradi) va to‘lovning xizmatga o‘tishi. */
describe('AccountChangeController', () => {
  const routes: Array<
    [keyof AccountChangeController, string, keyof AccountChangeService]
  > = [
    ['issueAccountOtp', ACCOUNT_CHANGE_RPC.OTP_ISSUE, 'issueAccountOtp'],
    ['verifyAccountOtp', ACCOUNT_CHANGE_RPC.OTP_VERIFY, 'verifyAccountOtp'],
    [
      'requestPhoneChange',
      ACCOUNT_CHANGE_RPC.PHONE_CHANGE_REQUEST,
      'requestPhoneChange',
    ],
    [
      'confirmPhoneChange',
      ACCOUNT_CHANGE_RPC.PHONE_CHANGE_CONFIRM,
      'confirmPhoneChange',
    ],
  ];

  it('bank kodi va kirish raqami: har RPC o‘z nomi bilan, to‘lov o‘zgarmay xizmatga', async () => {
    const svc = Object.fromEntries(
      routes.map(([, , method]) => [method, jest.fn(async () => ({ method }))]),
    );
    const controller = new AccountChangeController(svc as never);
    for (const [handler, cmd, method] of routes) {
      const metadata = Reflect.getMetadata(
        PATTERN_METADATA,
        AccountChangeController.prototype[handler],
      ) as unknown[];
      expect([handler, metadata]).toEqual([handler, [{ cmd }]]);
      const payload = { marker: handler };
      await expect(
        (controller[handler] as (data: unknown) => Promise<unknown>)(payload),
      ).resolves.toEqual({ method });
      expect(svc[method]).toHaveBeenCalledWith(payload);
    }
  });
});
