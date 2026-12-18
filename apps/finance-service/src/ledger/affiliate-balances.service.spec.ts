import {
  ADMIN_SELLER_RPC_LIMITS,
  SelfEmployedStatus,
  WithdrawalStatus,
} from '@app/common';
import {
  affiliateIdsOf,
  AffiliateBalancesService,
} from './affiliate-balances.service';

/** BE-55 §6.4: finance RPC yuklamasi SQL dan oldin tekshiriladi (mikroservisda ValidationPipe yo‘q). */
describe('AffiliateBalancesService — yuklama tekshiruvi', () => {
  const query = jest.fn();
  const svc = new AffiliateBalancesService({ query } as never);
  const ids = (n: number, from = 1) =>
    Array.from({ length: n }, (_, i) => String(from + i));

  beforeEach(() => query.mockReset());

  const bad: Array<[string, unknown]> = [
    ['yuklama yo‘q', undefined],
    ['affiliateIds yo‘q', {}],
    ['massiv emas', { affiliateIds: '42' }],
    ['bo‘sh massiv', { affiliateIds: [] }],
    [
      `${ADMIN_SELLER_RPC_LIMITS.batch + 1} ta`,
      { affiliateIds: ids(ADMIN_SELLER_RPC_LIMITS.batch + 1) },
    ],
    ['son (satr emas)', { affiliateIds: [42] }],
    ['harf', { affiliateIds: ['42', 'abc'] }],
    ['nol', { affiliateIds: ['0'] }],
    ['boshida nol', { affiliateIds: ['007'] }],
    ['manfiy', { affiliateIds: ['-1'] }],
    ['BIGINT dan katta', { affiliateIds: ['9223372036854775808'] }],
    ['null element', { affiliateIds: [null] }],
    ['bo‘sh satr', { affiliateIds: [''] }],
  ];

  it.each(bad)('%s → 400, bazaga so‘rov yo‘q', async (_name, input) => {
    for (const call of [
      () => svc.balances(input as never),
      () => svc.selfEmployedStatuses(input as never),
    ])
      await expect(call()).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });

  it('chegaralar: 1 ta va 100 ta o‘tadi; takrorlar birinchi uchragan tartibda bir marta', () => {
    expect(affiliateIdsOf({ affiliateIds: ['42'] })).toEqual(['42']);
    expect(
      affiliateIdsOf({ affiliateIds: ids(ADMIN_SELLER_RPC_LIMITS.batch) }),
    ).toHaveLength(ADMIN_SELLER_RPC_LIMITS.batch);
    expect(
      affiliateIdsOf({ affiliateIds: ['9', '42', '9', '9223372036854775807'] }),
    ).toEqual(['9', '42', '9223372036854775807']);
  });

  it('balans: kiritma tartibida, hisobi yo‘q — nollar, yechish mumkin manfiy bo‘lmaydi; ochiq holatlar SQL ga', async () => {
    query.mockResolvedValueOnce([
      { affiliateId: '42', hold: '10', available: '500', reserved: '200' },
      { affiliateId: '43', hold: '0', available: '100', reserved: '300' },
      { affiliateId: '44', hold: null, available: null, reserved: '50' },
    ]);
    expect(
      await svc.balances({ affiliateIds: ['44', '43', '7', '42', '43'] }),
    ).toEqual([
      {
        affiliateId: '44',
        hold: 0,
        available: 0,
        reserved: 50,
        withdrawable: 0,
      },
      {
        affiliateId: '43',
        hold: 0,
        available: 100,
        reserved: 300,
        withdrawable: 0,
      },
      { affiliateId: '7', hold: 0, available: 0, reserved: 0, withdrawable: 0 },
      {
        affiliateId: '42',
        hold: 10,
        available: 500,
        reserved: 200,
        withdrawable: 300,
      },
    ]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1]).toEqual([
      ['44', '43', '7', '42'],
      [
        WithdrawalStatus.REQUESTED,
        WithdrawalStatus.APPROVED,
        WithdrawalStatus.PAYING,
      ],
    ]);
  });

  it('maqom: arizasi yo‘q — NOT_SUBMITTED, qolgani oxirgi ariza holati; kiritma tartibida', async () => {
    query.mockResolvedValueOnce([
      { affiliateId: '42', status: 'VERIFIED' },
      { affiliateId: '43', status: 'REJECTED' },
    ]);
    expect(
      await svc.selfEmployedStatuses({ affiliateIds: ['43', '1', '42'] }),
    ).toEqual([
      { affiliateId: '43', status: SelfEmployedStatus.REJECTED },
      { affiliateId: '1', status: SelfEmployedStatus.NOT_SUBMITTED },
      { affiliateId: '42', status: SelfEmployedStatus.VERIFIED },
    ]);
    expect(query.mock.calls[0][1]).toEqual([['43', '1', '42']]);
  });
});
