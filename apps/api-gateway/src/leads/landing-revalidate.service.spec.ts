import { Logger } from '@nestjs/common';
import { envValidationSchema } from '@app/common';
import {
  LANDING_REVALIDATE_TIMEOUT_MS,
  LandingRevalidateService,
} from './landing-revalidate.service';

const URL_ = 'https://landing.example.uz/api/revalidate/hidden-path';
const SECRET = 's'.repeat(32);

const config = (values: Record<string, string | undefined>) =>
  ({ get: (key: string) => values[key] }) as never;

describe('BE-55 (SF-03): landing keshini yangilash so‘rovi', () => {
  let fetchSpy: jest.SpyInstance;
  let warn: jest.SpyInstance;
  beforeEach(() => {
    fetchSpy = jest.spyOn(globalThis, 'fetch');
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('URL yoki kalit berilmasa — so‘rov yuborilmaydi', async () => {
    for (const values of [
      {},
      { LANDING_REVALIDATE_URL: '', LANDING_REVALIDATE_SECRET: '' },
      { LANDING_REVALIDATE_URL: URL_ },
      { LANDING_REVALIDATE_SECRET: SECRET },
    ])
      await new LandingRevalidateService(config(values)).revalidate('k7Qm2x');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('berilsa — bitta POST: JSON `{codes:[kod]}`, `x-revalidate-secret`, 2 s muddat, yo‘naltirish taqiqlangan', async () => {
    fetchSpy.mockResolvedValue(new Response(null, { status: 204 }));
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    await new LandingRevalidateService(
      config({
        LANDING_REVALIDATE_URL: ` ${URL_} `,
        LANDING_REVALIDATE_SECRET: SECRET,
      }),
    ).revalidate('k7Qm2x');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(URL_);
    expect(init).toMatchObject({
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-revalidate-secret': SECRET,
      },
      redirect: 'error',
    });
    expect(JSON.parse(String(init.body))).toEqual({ codes: ['k7Qm2x'] });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(timeout).toHaveBeenCalledWith(LANDING_REVALIDATE_TIMEOUT_MS);
    expect(LANDING_REVALIDATE_TIMEOUT_MS).toBe(2000);
    expect(warn).not.toHaveBeenCalled();
  });

  it('qabul qiluvchi 500 yoki vaqt tugasa — xato tashlanmaydi, faqat warn (host va status; URL yo‘li va kalit yo‘q)', async () => {
    const service = new LandingRevalidateService(
      config({
        LANDING_REVALIDATE_URL: URL_,
        LANDING_REVALIDATE_SECRET: SECRET,
      }),
    );
    fetchSpy.mockResolvedValueOnce(new Response('xato', { status: 500 }));
    await expect(service.revalidate('k7Qm2x')).resolves.toBeUndefined();
    fetchSpy.mockRejectedValueOnce(
      new DOMException('The operation timed out.', 'TimeoutError'),
    );
    await expect(service.revalidate('k7Qm2x')).resolves.toBeUndefined();
    expect(warn.mock.calls.map(([message]) => message)).toEqual([
      'landing revalidate failed host=landing.example.uz status=500',
      'landing revalidate failed host=landing.example.uz status=TimeoutError',
    ]);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain('hidden-path');
  });
});

describe('BE-55: LANDING_REVALIDATE_* muhit sxemasi', () => {
  const required = {
    NODE_ENV: 'test',
    DB_HOST: 'x',
    DB_USERNAME: 'x',
    DB_PASSWORD: 'x',
    DB_NAME: 'x',
    RABBITMQ_URL: 'amqp://x:5672',
    MINIO_ENDPOINT: 'x',
    MINIO_ACCESS_KEY: 'access-key-1',
    MINIO_SECRET_KEY: 'secret-key-1',
    MINIO_PUBLIC_URL: 'http://x',
    JWT_SECRET: 'x'.repeat(32),
    JWT_REFRESH_SECRET: 'y'.repeat(32),
    INTEGRATION_CREDENTIAL_SECRET: 'z'.repeat(32),
  };
  const error = (over: Record<string, string>) =>
    envValidationSchema.validate(
      { ...required, ...over },
      { allowUnknown: true },
    ).error?.message;

  it('berilmagan yoki bo‘sh — talab yo‘q', () => {
    expect(error({})).toBeUndefined();
    expect(
      error({ LANDING_REVALIDATE_URL: '', LANDING_REVALIDATE_SECRET: '' }),
    ).toBeUndefined();
  });

  it('URL bor — kalit majburiy va kamida 32 belgi; prod da faqat https', () => {
    expect(error({ LANDING_REVALIDATE_URL: URL_ })).toContain(
      'LANDING_REVALIDATE_SECRET',
    );
    expect(
      error({
        LANDING_REVALIDATE_URL: URL_,
        LANDING_REVALIDATE_SECRET: 'qisqa',
      }),
    ).toContain('LANDING_REVALIDATE_SECRET');
    expect(
      error({
        LANDING_REVALIDATE_URL: URL_,
        LANDING_REVALIDATE_SECRET: SECRET,
      }),
    ).toBeUndefined();
    const http = {
      LANDING_REVALIDATE_URL: 'http://landing.local/revalidate',
      LANDING_REVALIDATE_SECRET: SECRET,
    };
    expect(error(http)).toBeUndefined();
    expect(error({ ...http, NODE_ENV: 'production' })).toContain(
      'LANDING_REVALIDATE_URL',
    );
    expect(error({ LANDING_REVALIDATE_URL: 'landing' })).toContain(
      'LANDING_REVALIDATE_URL',
    );
  });
});
