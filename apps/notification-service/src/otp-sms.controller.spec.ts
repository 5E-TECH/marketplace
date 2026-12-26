import { Logger } from '@nestjs/common';
import { OtpSmsController, otpText } from './otp-sms.controller';
import { SmsProviderError } from './sms/sms-provider';

describe('BE-06 TC4: SMS kod hodisasi notification-service ga yetadi', () => {
  const event = { phone: '+998901234567', code: '305918', purpose: 'REGISTER' };
  const config = (env: Record<string, string>) =>
    ({ get: (key: string) => env[key] }) as never;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('SMS adapteri sozlangan — kod SMS bilan yuboriladi (bazaga yozilmaydi)', async () => {
    const sms = {
      isConfigured: () => true,
      send: jest.fn(async () => undefined),
    };
    await new OtpSmsController(sms as never, config({})).onCode(event);
    expect(sms.send).toHaveBeenCalledWith({
      recipient: '+998901234567',
      title: 'Elchi',
      body: '305918 — ro‘yxatdan o‘tish kodi. 5 daqiqa amal qiladi. Kodni hech kimga aytmang.',
    });
  });

  it('test stub: adapter sozlanmagan, prod emas — kod logda ko‘rinadi', async () => {
    const sms = { isConfigured: () => false, send: jest.fn() };
    await new OtpSmsController(
      sms as never,
      config({ NODE_ENV: 'test' }),
    ).onCode(event);
    expect(sms.send).not.toHaveBeenCalled();
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain('305918');
    // BE-73: raqam stub logida ham to‘liq emas
    expect(line).toContain('****4567');
    expect(line).not.toContain('+998901234567');
  });

  it('prod’da adapter sozlanmagan — kod logga chiqmaydi, xato logi; noto‘g‘ri hodisa tashlanadi', async () => {
    const sms = { isConfigured: () => false, send: jest.fn() };
    await new OtpSmsController(
      sms as never,
      config({ NODE_ENV: 'production' }),
    ).onCode(event);
    expect(error).toHaveBeenCalledWith(expect.not.stringContaining('305918'));
    expect(warn).not.toHaveBeenCalled();
    await new OtpSmsController(sms as never, config({})).onCode({
      ...event,
      code: '12',
    });
    expect(sms.send).not.toHaveBeenCalled();
  });

  it('BE-24 TC5: provayder javob bermasa — 15 s va 60 s dan keyin qayta (kod yo‘qolmaydi)', async () => {
    jest.useFakeTimers();
    try {
      const sms = {
        isConfigured: () => true,
        send: jest
          .fn()
          .mockRejectedValueOnce(new Error('HTTP 503'))
          .mockRejectedValueOnce(new Error('HTTP 503'))
          .mockResolvedValue(undefined),
      };
      await new OtpSmsController(sms as never, config({})).onCode(event);
      expect(sms.send).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(15_000);
      expect(sms.send).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(60_000);
      expect(sms.send).toHaveBeenCalledTimes(3);
      expect(sms.send).toHaveBeenLastCalledWith(
        expect.objectContaining({ body: expect.stringContaining('305918') }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('provayder xato bersa — xato logi, hodisa yiqilmaydi', async () => {
    const sms = {
      isConfigured: () => true,
      send: jest.fn(async () => {
        throw new Error('HTTP 500');
      }),
    };
    await expect(
      new OtpSmsController(sms as never, config({})).onCode(event),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('HTTP 500'));
  });

  it('BE-24: yangi kod kelsa eski kodning qayta urinishi bekor (faqat eng yangi kod yuboriladi)', async () => {
    jest.useFakeTimers();
    try {
      const sms = {
        isConfigured: () => true,
        send: jest
          .fn()
          .mockRejectedValueOnce(new Error('HTTP 503'))
          .mockResolvedValue(undefined),
      };
      const ctrl = new OtpSmsController(sms as never, config({}));
      await ctrl.onCode(event); // 305918 — xato, 15 s dan keyin qayta
      await ctrl.onCode({ ...event, code: '777111' }); // yangi kod
      await jest.advanceTimersByTimeAsync(120_000);
      expect(sms.send.mock.calls.map((c) => c[0].body.slice(0, 6))).toEqual([
        '305918',
        '777111',
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('BE-71: yo‘ldagi eski kod yangisidan keyin xato bersa — eski kod qayta yuborilmaydi', async () => {
    jest.useFakeTimers();
    try {
      let failOld: (error: Error) => void = () => undefined;
      const sms = {
        isConfigured: () => true,
        send: jest
          .fn()
          .mockImplementationOnce(
            () => new Promise((_, reject) => (failOld = reject)),
          )
          .mockResolvedValue(undefined),
      };
      const ctrl = new OtpSmsController(sms as never, config({}));
      const old = ctrl.onCode(event);
      await ctrl.onCode({ ...event, code: '777111' });
      failOld(new Error('HTTP 503'));
      await old;
      await jest.advanceTimersByTimeAsync(120_000);
      expect(sms.send).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('BE-71: navbatda turib qolgan kod — muddati o‘tgani yuborilmaydi, o‘tmagani va muddatsiz (eski) hodisa yuboriladi', async () => {
    const sms = {
      isConfigured: () => true,
      send: jest.fn(async () => undefined),
    };
    const ctrl = new OtpSmsController(sms as never, config({}));
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    await ctrl.onCode({ ...event, expiresAt: at(-1) });
    expect(sms.send).not.toHaveBeenCalled();
    expect(String(warn.mock.calls[0][0])).not.toContain('305918');
    await ctrl.onCode({ ...event, expiresAt: at(60_000) });
    await ctrl.onCode(event);
    expect(sms.send).toHaveBeenCalledTimes(2);
  });

  it('BE-71: provayder raqamni rad etdi — qayta urinilmaydi; qabul qildi — jurnalda kod va ichki maqsad yo‘q', async () => {
    jest.useFakeTimers();
    try {
      const receipt = { provider: 'eskiz', messageId: 'a-1' };
      const sms = {
        isConfigured: () => true,
        send: jest
          .fn()
          .mockRejectedValueOnce(new SmsProviderError('eskiz HTTP 400', false))
          .mockResolvedValue(receipt),
      };
      const journal = { sent: jest.fn(async () => undefined) };
      const ctrl = new OtpSmsController(
        sms as never,
        config({}),
        undefined,
        journal as never,
      );
      await ctrl.onCode(event);
      await jest.advanceTimersByTimeAsync(120_000);
      expect(sms.send).toHaveBeenCalledTimes(1);
      await ctrl.onCode({ ...event, purpose: 'LOGIN' });
      await ctrl.onCode({ ...event, purpose: 'PC:501' });
      expect(journal.sent.mock.calls).toEqual([
        [receipt, { kind: 'otp:LOGIN', phone: event.phone }],
        [receipt, { kind: 'otp:OTHER', phone: event.phone }],
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('BE-25 13-tur: kirish raqamini almashtirish va bank hisobi kodlari — o‘z matni; noma’lum maqsad — umumiy matn', async () => {
    const sms = {
      isConfigured: () => true,
      send: jest.fn(async () => undefined),
    };
    await new OtpSmsController(sms as never, config({})).onCode({
      phone: '+998935554433',
      code: '481516',
      purpose: 'PHONE_CHANGE',
    });
    expect(sms.send).toHaveBeenCalledWith({
      recipient: '+998935554433',
      title: 'Elchi',
      body: '481516 — kirish raqamini almashtirish kodi. 5 daqiqa amal qiladi. Kodni hech kimga aytmang.',
    });
    // bank hisobi kodi — kirish raqamiga, o‘z matni; hisob raqami SMS da yo‘q
    await new OtpSmsController(sms as never, config({})).onCode({
      phone: '+998901110015',
      code: '271828',
      purpose: 'BANK_CHANGE',
    });
    expect(sms.send).toHaveBeenLastCalledWith({
      recipient: '+998901110015',
      title: 'Elchi',
      body: '271828 — bank hisobini o‘zgartirish kodi. 5 daqiqa amal qiladi. Kodni hech kimga aytmang.',
    });
    // bazadagi foydalanuvchi maqsadi (`PC:<id>`) SMS ga hech qachon chiqmaydi — matn faqat `PHONE_CHANGE` dan
    expect(otpText('481516', 'PC:501')).toBe(
      '481516 — tasdiqlash kodi. 5 daqiqa amal qiladi. Kodni hech kimga aytmang.',
    );
  });
});
