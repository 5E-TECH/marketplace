import { PATTERN_METADATA } from '@nestjs/microservices/constants';
import { FINANCE_AFFILIATE_ADMIN_RPC } from '@app/common';
import { AffiliateBalancesController } from './affiliate-balances.controller';
import { AffiliateBalancesService } from './affiliate-balances.service';

/** BE-55: finance RPC nomlari (gateway shu nomlar bilan chaqiradi) va yuklamaning o‘zgarmay xizmatga o‘tishi. */
describe('AffiliateBalancesController', () => {
  const routes: Array<
    [keyof AffiliateBalancesController, string, keyof AffiliateBalancesService]
  > = [
    ['balances', FINANCE_AFFILIATE_ADMIN_RPC.BALANCES, 'balances'],
    [
      'selfEmployedStatuses',
      FINANCE_AFFILIATE_ADMIN_RPC.SELF_EMPLOYED_STATUSES,
      'selfEmployedStatuses',
    ],
  ];

  it('har RPC o‘z nomi bilan, yuklama o‘zgarmay xizmatga', async () => {
    const svc = Object.fromEntries(
      routes.map(([, , method]) => [method, jest.fn(async () => ({ method }))]),
    );
    const controller = new AffiliateBalancesController(svc as never);
    for (const [handler, cmd, method] of routes) {
      const metadata = Reflect.getMetadata(
        PATTERN_METADATA,
        AffiliateBalancesController.prototype[handler],
      ) as unknown[];
      expect([handler, metadata]).toEqual([handler, [{ cmd }]]);
      const payload = { affiliateIds: ['42'] };
      await expect(
        (controller[handler] as (data: unknown) => Promise<unknown>)(payload),
      ).resolves.toEqual({ method });
      expect(svc[method]).toHaveBeenCalledWith(payload);
    }
  });
});
