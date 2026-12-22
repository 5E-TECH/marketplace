import { of } from 'rxjs';
import { JwtUser, Role, TELEGRAM_BOT_RPC } from '@app/common';
import { TelegramNotificationsController } from './telegram-notifications.controller';

describe('TelegramNotificationsController (BE-84)', () => {
  const send = jest.fn(() => of({}));
  const controller = new TelegramNotificationsController({ send } as never);
  const user = { sub: '77', role: Role.AFFILIATE } as JwtUser;
  beforeEach(() => send.mockClear());

  it('foydalanuvchi va rol faqat tokendan', async () => {
    await controller.status(user);
    await controller.link(user);
    await controller.unlink(user);
    await controller.setTopic(user, 'payout', { enabled: false });
    expect(send.mock.calls).toEqual([
      [{ cmd: TELEGRAM_BOT_RPC.STATUS }, { userId: '77', role: 'AFFILIATE' }],
      [{ cmd: TELEGRAM_BOT_RPC.LINK }, { userId: '77' }],
      [{ cmd: TELEGRAM_BOT_RPC.UNLINK }, { userId: '77', role: 'AFFILIATE' }],
      [
        { cmd: TELEGRAM_BOT_RPC.SET_TOPIC },
        { userId: '77', role: 'AFFILIATE', topic: 'payout', enabled: false },
      ],
    ]);
  });

  it('superadmin «nomidan kirish» rejimida faqat ko‘radi: ulash, uzish va sozlash — 403', async () => {
    const impersonated = { ...user, impersonatedBy: '1' } as JwtUser;
    expect(() => controller.link(impersonated)).toThrow(/Impersonation/);
    expect(() => controller.unlink(impersonated)).toThrow(/Impersonation/);
    expect(() =>
      controller.setTopic(impersonated, 'payout', { enabled: false }),
    ).toThrow(/Impersonation/);
    expect(send).not.toHaveBeenCalled();
    await controller.status(impersonated);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
