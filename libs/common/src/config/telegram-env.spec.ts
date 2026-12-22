import { envValidationSchema } from './env.validation';

/** BE-84: Telegram bot sozlamalari — qanday berilsa ham servislar odatdagidek ko‘tariladi. */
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

  it('yo‘q, bo‘sh yoki noto‘g‘ri — hech bir servis yiqilmaydi (bot o‘chiq qoladi)', () => {
    expect(error({})).toBeUndefined();
    for (const value of ['', 'noto‘g‘ri +/='])
      expect(
        error({
          TELEGRAM_BOT_TOKEN: value,
          TELEGRAM_WEBHOOK_URL: value,
          TELEGRAM_WEBHOOK_SECRET: value,
          TELEGRAM_API_URL: value,
        }),
      ).toBeUndefined();
  });
});
