import { ConfigService } from '@nestjs/config';
import { SiteOrderSmsController } from './site-order-sms.controller';
import { SmsProviderError } from './sms/sms-provider';

describe('SiteOrderSmsController (BE-34)', () => {
  const event = (over: Record<string, unknown> = {}) =>
    ({
      eventId: 'e1',
      leadId: '7001',
      phone: '+998901234567',
      text: 'Elchi Market: buyurtma 541 000 so‘m. Tasdiqlash: https://elchimarket.uz/buyurtma/tasdiq/abc',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      ...over,
    }) as never;
  const make = (configured: boolean, env = 'production') => {
    const sms = {
      isConfigured: jest.fn(() => configured),
      send: jest.fn(async () => undefined),
    };
    return {
      sms,
      controller: new SiteOrderSmsController(
        sms as never,
        new ConfigService({ NODE_ENV: env }),
      ),
    };
  };

  it('SMS adapteri orqali mijoz telefoniga yuboradi', async () => {
    const { sms, controller } = make(true);
    await controller.send(event());
    expect(sms.send).toHaveBeenCalledWith({
      recipient: '+998901234567',
      title: 'Elchi Market',
      body: expect.stringContaining('Tasdiqlash: https://'),
    });
  });

  it('muddati o‘tgan havola, noto‘g‘ri telefon yoki sozlanmagan provayder — yuborilmaydi', async () => {
    const { sms, controller } = make(true);
    await controller.send(
      event({ expiresAt: new Date(Date.now() - 1).toISOString() }),
    );
    await controller.send(event({ phone: '901234567' }));
    expect(sms.send).not.toHaveBeenCalled();
    const off = make(false);
    await off.controller.send(event());
    expect(off.sms.send).not.toHaveBeenCalled();
  });

  describe('BE-71 TC3: provayder xatosi', () => {
    const down = new Error('sms provider HTTP 503');
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('15 s va 60 s dan keyin qayta; ID jurnalga yoziladi', async () => {
      const { sms } = make(true);
      const receipt = { provider: 'eskiz', messageId: 'a-1' };
      sms.send
        .mockRejectedValueOnce(down)
        .mockRejectedValueOnce(down)
        .mockResolvedValueOnce(receipt as never);
      const journal = { sent: jest.fn(async () => undefined) };
      const sending = new SiteOrderSmsController(
        sms as never,
        new ConfigService({ NODE_ENV: 'production' }),
        journal as never,
      ).send(
        event({ expiresAt: new Date(Date.now() + 600_000).toISOString() }),
      );
      await jest.advanceTimersByTimeAsync(14_000);
      expect(sms.send).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1_000);
      expect(sms.send).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(60_000);
      await sending;
      expect(sms.send).toHaveBeenCalledTimes(3);
      expect(journal.sent).toHaveBeenCalledWith(receipt, {
        kind: 'site_confirm',
        phone: '+998901234567',
      });
    });

    it('uch urinish ham xato — qayta tashlanadi (RMQ jurnali va DLQ)', async () => {
      const { sms, controller } = make(true);
      sms.send.mockRejectedValue(down);
      const sending = expect(
        controller.send(
          event({ expiresAt: new Date(Date.now() + 600_000).toISOString() }),
        ),
      ).rejects.toThrow('503');
      await jest.advanceTimersByTimeAsync(75_000);
      await sending;
      expect(sms.send).toHaveBeenCalledTimes(3);
    });

    it('havola qayta urinishgacha eskiradi yoki provayder raqamni rad etdi — kutilmaydi', async () => {
      const soon = make(true);
      soon.sms.send.mockRejectedValue(down);
      await expect(
        soon.controller.send(
          event({ expiresAt: new Date(Date.now() + 10_000).toISOString() }),
        ),
      ).rejects.toThrow('503');
      const rejected = make(true);
      rejected.sms.send.mockRejectedValue(
        new SmsProviderError('eskiz HTTP 400', false),
      );
      await expect(rejected.controller.send(event())).rejects.toThrow('400');
      expect(soon.sms.send).toHaveBeenCalledTimes(1);
      expect(rejected.sms.send).toHaveBeenCalledTimes(1);
    });
  });
});
