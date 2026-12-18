import { NEVER, of, throwError, TimeoutError } from 'rxjs';
import {
  AFFILIATE_BLOCK_CHECK_TIMEOUT_MS,
  AffiliateIdentityClient,
} from './affiliate-identity.client';

describe('BE-55 AffiliateIdentityClient.isBlocked', () => {
  const client = (send: jest.Mock) =>
    new AffiliateIdentityClient({ send } as never);

  afterEach(() => jest.useRealTimers());

  it('identity.user.admin-get: bloklangan yoki o‘chirilgan — true, faol — false', async () => {
    const send = jest.fn(() => of({ id: '42', isBlocked: false }));
    await expect(client(send).isBlocked('42')).resolves.toBe(false);
    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.user.admin-get' },
      { userId: '42' },
    );
    for (const user of [{ isBlocked: true }, { isDeleted: true }, null])
      await expect(
        client(jest.fn(() => of(user))).isBlocked('42'),
      ).resolves.toBe(true);
  });

  it('identity 409 («Foydalanuvchi topilmadi» — o‘chirilgan) — true; boshqa xato — tashlanadi', async () => {
    const conflict = { statusCode: 409, message: 'Foydalanuvchi topilmadi' };
    await expect(
      client(jest.fn(() => throwError(() => conflict))).isBlocked('42'),
    ).resolves.toBe(true);
    const down = { statusCode: 500, message: 'Ichki xato' };
    await expect(
      client(jest.fn(() => throwError(() => down))).isBlocked('42'),
    ).rejects.toBe(down);
  });

  it('3 soniyada javob bo‘lmasa — TimeoutError (sendRpc ning 10 soniyasi emas)', async () => {
    jest.useFakeTimers();
    const pending = client(jest.fn(() => NEVER)).isBlocked('42');
    const settled = expect(pending).rejects.toBeInstanceOf(TimeoutError);
    jest.advanceTimersByTime(AFFILIATE_BLOCK_CHECK_TIMEOUT_MS);
    await settled;
    expect(AFFILIATE_BLOCK_CHECK_TIMEOUT_MS).toBe(3_000);
  });
});
