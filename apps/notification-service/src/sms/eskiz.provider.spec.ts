import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EskizMock } from '../../../../test/eskiz-mock';
import { SmsAdapter } from '../adapters/sms.adapter';
import { SmsProviderError } from './sms-provider';

const SECRET = 'eskiz_callback_secret_0123456789_ab';
const message = (body = 'Buyurtma — tayyor') => ({
  recipient: '+998901234567',
  title: 'Elchi',
  body,
});

describe('BE-71: Eskiz adapteri (soxta HTTP server)', () => {
  let eskiz: EskizMock;
  let error: jest.SpyInstance;

  beforeEach(async () => {
    eskiz = await new EskizMock().start();
    error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await eskiz.stop();
  });

  const adapter = (over: Record<string, string> = {}) =>
    new SmsAdapter(new ConfigService(eskiz.env(over)));
  const failure = async (sending: Promise<unknown>) => {
    const caught: unknown = await sending.then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(caught).toBeInstanceOf(SmsProviderError);
    return caught as SmsProviderError;
  };

  it('login, keyin SMS: 998… raqam, yuboruvchi nomi, GSM matn, callback manzili; ID qaytadi', async () => {
    const sms = adapter({
      ESKIZ_FROM: 'ElchiMarket',
      ESKIZ_CALLBACK_URL: 'https://api.example.uz/api/v1/webhooks/sms/eskiz/',
      ESKIZ_CALLBACK_SECRET: SECRET,
    });
    const receipt = await sms.send(message('To‘lov — «olganda»'));
    expect(eskiz.logins).toEqual([
      { email: eskiz.email, password: eskiz.password },
    ]);
    const [sent] = eskiz.sent;
    expect(sent).toEqual({
      id: sent.id,
      mobile_phone: '998901234567',
      message: 'To\'lov - "olganda"',
      from: 'ElchiMarket',
      callback_url: `https://api.example.uz/api/v1/webhooks/sms/eskiz/${SECRET}`,
    });
    expect(receipt).toEqual({ provider: 'eskiz', messageId: sent.id });
  });

  it('nom tasdiqlanmagan (ESKIZ_FROM bo‘sh) — 4546 dan; callback sozlanmagan — callback_url yo‘q', async () => {
    await adapter().send(message());
    expect(eskiz.sent[0].from).toBe('4546');
    expect(eskiz.sent[0]).not.toHaveProperty('callback_url');
  });

  it('token xotirada: ketma-ket va parallel SMS larga bitta login', async () => {
    const sms = adapter();
    await Promise.all([1, 2, 3, 4].map(() => sms.send(message())));
    await sms.send(message());
    expect(eskiz.logins).toHaveLength(1);
    expect(eskiz.sent).toHaveLength(5);
  });

  it('TC2: Eskiz 401 qaytardi — bir marta qayta login, SMS bir marta ketdi', async () => {
    const sms = adapter();
    await sms.send(message('birinchi'));
    eskiz.expireToken();
    // bir vaqtdagi ikkita SMS ham bitta login bilan yangilanadi
    await Promise.all([
      sms.send(message('ikkinchi')),
      sms.send(message('uchinchi')),
    ]);
    expect(eskiz.logins).toHaveLength(2);
    expect(eskiz.sent.map((item) => item.message).sort()).toEqual([
      'birinchi',
      'ikkinchi',
      'uchinchi',
    ]);
  });

  it('TC2: token muddati tugagani JWT dan ma’lum — 401 kutilmaydi, oldindan yangilanadi', async () => {
    eskiz.tokenLifetimeSeconds = 60;
    const sms = adapter();
    await sms.send(message());
    await sms.send(message());
    expect(eskiz.logins).toHaveLength(2);
    expect(eskiz.requests).toBe(2);
  });

  it('yangi token ham 401 — to‘xtaydi (cheksiz emas), keyinroq qayta urinish mumkin', async () => {
    const expired = { status: 401, body: { message: 'Expired' } };
    eskiz.failNext(expired, expired);
    const caught = await failure(adapter().send(message()));
    expect(caught.retryable).toBe(true);
    expect(eskiz.requests).toBe(2);
    expect(eskiz.logins).toHaveLength(2);
  });

  it('parol noto‘g‘ri — xato logi (qiymatsiz), qayta urinish mumkin; 30 s ichida yana login qilinmaydi', async () => {
    const sms = adapter({ ESKIZ_PASSWORD: 'xato-parol-77' });
    const first = await failure(sms.send(message()));
    const second = await failure(sms.send(message()));
    expect([first.retryable, second.retryable]).toEqual([true, true]);
    expect(eskiz.logins).toHaveLength(1);
    expect(eskiz.requests).toBe(0);
    const logged = JSON.stringify(error.mock.calls);
    expect(logged).toContain('ESKIZ_PASSWORD');
    expect(logged).not.toContain('xato-parol-77');

    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
    await failure(sms.send(message()));
    expect(eskiz.logins).toHaveLength(2);
  });

  it('login 5xx — keyingi SMS darhol qayta login qiladi', async () => {
    const sms = adapter();
    eskiz.loginReply = { status: 503, body: 'texnik ishlar' };
    expect(await failure(sms.send(message()))).toMatchObject({
      retryable: true,
      outcomeUnknown: false,
    });
    eskiz.loginReply = null;
    await sms.send(message());
    expect(eskiz.sent).toHaveLength(1);
  });

  it.each([
    [500, { message: 'Server error' }, true],
    [502, '<html>bad gateway</html>', true],
    [429, { message: 'Too many requests' }, true],
    [403, { message: 'Forbidden' }, true],
    // JSON emas (proksi sahifasi) — Eskiz ko‘rmagan
    [200, '<html>ok</html>', true],
    // xabarning o‘zi rad etildi
    [
      400,
      { status: 'error', message: 'Bu matn moderatsiyadan o‘tmagan' },
      false,
    ],
    [422, { message: { mobile_phone: ['noto‘g‘ri'] } }, false],
    [
      200,
      { status: 'error', message: 'Raqam qora ro‘yxatda', id: null },
      false,
    ],
    // hisobda pul yo‘q — xabar aybdor emas
    [400, { status: 'error', message: 'Недостаточно средств' }, true],
    [400, { status: 'error', message: 'Not enough balance' }, true],
    [400, { status: 'error', message: 'Insufficient funds' }, true],
    [400, { status: 'error', message: 'Hisobda pul yetarli emas' }, true],
  ])('javob %i %j — qayta urinish: %s', async (status, body, retryable) => {
    eskiz.failNext({ status, body });
    const caught = await failure(adapter().send(message()));
    expect(caught.retryable).toBe(retryable);
    // BE-109: 5xx va JSON bo‘lmagan 200 — SMS ketgan bo‘lishi mumkin
    expect(caught.outcomeUnknown).toBe(
      typeof body === 'string' || status >= 500,
    );
    expect(caught.message).toContain(`eskiz HTTP ${status}`);
    expect(eskiz.requests).toBe(1);
  });

  it.each([
    [{ status: 'waiting', message: 'Waiting for SMS provider' }],
    [{ status: 'success', data: { id: 'x' } }],
  ])(
    '2xx, lekin ID yo‘q (%j) — yuborilgan: takror SMS ketmaydi, logda ogohlantirish',
    async (body) => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      eskiz.failNext({ status: 200, body });
      await expect(adapter().send(message())).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('ID bermadi'));
    },
  );

  it('xato matnida telefon, kod, token va sir yo‘q', async () => {
    eskiz.failNext({
      status: 400,
      body: {
        message: `998901234567 ga «305918 — kabinetga kirish kodi» yuborilmadi`,
      },
    });
    const caught = await failure(
      adapter({
        ESKIZ_CALLBACK_URL: 'https://api.example.uz/api/v1/webhooks/sms/eskiz',
        ESKIZ_CALLBACK_SECRET: SECRET,
      }).send(message()),
    );
    expect(caught.message).toContain('****4567');
    expect(caught.message).not.toMatch(/998901234567|305918|eyJ/);
    expect(caught.message).not.toContain(SECRET);
  });

  it('server yo‘q — tarmoq xatosi, qayta urinish mumkin; begona raqam — so‘rovsiz rad', async () => {
    const sms = adapter({ ESKIZ_API_URL: 'http://127.0.0.1:9/api' });
    const caught = await failure(sms.send(message()));
    expect(caught.retryable).toBe(true);
    expect(caught.message).toContain('tarmoq xatosi');
    const foreign = await failure(
      adapter().send({ ...message(), recipient: '+79161234567' }),
    );
    expect(foreign.retryable).toBe(false);
    expect(eskiz.logins).toHaveLength(0);
  });
});
