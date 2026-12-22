import { envValidationSchema } from './env.validation';

/** BE-84: Telegram bot sozlamalari — berilmasa yoki bo‘sh qolsa servislar odatdagidek ko‘tariladi. */
describe('envValidationSchema — BE-84 Telegram bot', () => {
  const required = {
    NODE_ENV: 'production',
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

  it('yo‘q, bo‘sh yoki faqat token — xato yo‘q', () => {
    expect(error({})).toBeUndefined();
    expect(
      error({
        TELEGRAM_BOT_TOKEN: '',
        TELEGRAM_WEBHOOK_URL: '',
        TELEGRAM_WEBHOOK_SECRET: '',
        TELEGRAM_API_URL: '',
      }),
    ).toBeUndefined();
    expect(error({ TELEGRAM_BOT_TOKEN: 'stub' })).toBeUndefined();
  });

  it('webhook manzili va prod’da Bot API manzili — faqat https', () => {
    expect(
      error({ TELEGRAM_WEBHOOK_URL: 'https://api.x.uz/api/v1/w' }),
    ).toBeUndefined();
    expect(
      error({ TELEGRAM_WEBHOOK_URL: 'http://api.x.uz/api/v1/w' }),
    ).toContain('TELEGRAM_WEBHOOK_URL');
    expect(error({ TELEGRAM_API_URL: 'http://stub' })).toContain(
      'TELEGRAM_API_URL',
    );
    expect(
      error({ NODE_ENV: 'development', TELEGRAM_API_URL: 'http://stub' }),
    ).toBeUndefined();
  });

  it('webhook kaliti — kamida 32 belgi, faqat Telegram ruxsat bergan belgilar', () => {
    expect(
      error({ TELEGRAM_WEBHOOK_SECRET: 'aZ0_-'.repeat(8) }),
    ).toBeUndefined();
    for (const value of ['qisqa', 'a'.repeat(31), `${'a'.repeat(40)}+/=`])
      expect(error({ TELEGRAM_WEBHOOK_SECRET: value })).toContain(
        'TELEGRAM_WEBHOOK_SECRET',
      );
  });
});
