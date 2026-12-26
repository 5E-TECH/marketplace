import { envValidationSchema } from './env.validation';

describe('envValidationSchema — BE-08 kreativ fayl turlari', () => {
  const check = (key: string, value: string) =>
    envValidationSchema.extract(key).validate(value).error;

  it('ma’lum turlar (bo‘shliq va katta harf bilan ham) qabul qilinadi', () => {
    expect(
      check('CREATIVE_VIDEO_TYPES', 'video/mp4, video/webm'),
    ).toBeUndefined();
    expect(check('CREATIVE_VIDEO_TYPES', 'video/mp4')).toBeUndefined();
    expect(
      check('CREATIVE_IMAGE_TYPES', 'image/jpeg,IMAGE/PNG,image/webp'),
    ).toBeUndefined();
  });

  it('noma’lum yoki boshqa guruh turi — servis ishga tushmaydi (jim tushib qolmaydi)', () => {
    for (const value of [
      'video/quicktime',
      'video/mp4,video/quicktime',
      'image/png',
      'video/mp4,',
    ])
      expect(check('CREATIVE_VIDEO_TYPES', value)).toBeDefined();
    expect(check('CREATIVE_IMAGE_TYPES', 'image/gif')).toBeDefined();
    expect(check('CREATIVE_IMAGE_TYPES', 'video/mp4')).toBeDefined();
  });
});

describe('envValidationSchema — BE-73 log sozlamasi', () => {
  const check = (key: string, value: string) =>
    envValidationSchema.extract(key).validate(value).error;

  it('daraja va shakl: katta-kichik harf farqsiz, bo‘sh — sukut; noma’lum qiymat — xato', () => {
    for (const level of ['info', 'INFO', 'log', 'verbose', ''])
      expect(check('LOG_LEVEL', level)).toBeUndefined();
    expect(check('LOG_FORMAT', 'JSON')).toBeUndefined();
    expect(check('LOG_LEVEL', 'baland')).toBeDefined();
    expect(check('LOG_FORMAT', 'xml')).toBeDefined();
  });
});

describe('envValidationSchema — BE-15 telefoniya', () => {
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

  it('telefoniyasiz (yo‘q yoki bo‘sh) — sozlama talab qilinmaydi', () => {
    expect(error({})).toBeUndefined();
    expect(
      error({
        TELEPHONY_API_URL: '',
        TELEPHONY_API_TOKEN: '',
        TELEPHONY_WEBHOOK_SECRET: '',
        TELEPHONY_CALLER_ID: '',
      }),
    ).toBeUndefined();
  });

  it('URL bor — webhook kaliti majburiy (aks holda hodisalar 401 bo‘lib, qo‘ng‘iroqlar tugamaydi)', () => {
    const url = { TELEPHONY_API_URL: 'https://pbx.example.com/api' };
    expect(error(url)).toContain('TELEPHONY_WEBHOOK_SECRET');
    expect(error({ ...url, TELEPHONY_WEBHOOK_SECRET: '' })).toContain(
      'TELEPHONY_WEBHOOK_SECRET',
    );
    expect(error({ ...url, TELEPHONY_WEBHOOK_SECRET: 'qisqa' })).toContain(
      'TELEPHONY_WEBHOOK_SECRET',
    );
    expect(
      error({ ...url, TELEPHONY_WEBHOOK_SECRET: 'yetarli-uzun-kalit-1' }),
    ).toBeUndefined();
    expect(
      error({
        ...url,
        TELEPHONY_WEBHOOK_SECRET: 'yetarli-uzun-kalit-1',
        TELEPHONY_CALLER_ID: '+79001234567',
      }),
    ).toContain('TELEPHONY_CALLER_ID');
  });

  it('BE-139: OPERATOR_PHONE_REVEAL — on yoki off (bo‘sh — o‘chiq), boshqa qiymatda servis ko‘tarilmaydi', () => {
    for (const value of ['on', 'off', 'true', 'false', ''])
      expect(error({ OPERATOR_PHONE_REVEAL: value })).toBeUndefined();
    expect(error({ OPERATOR_PHONE_REVEAL: 'yes' })).toContain(
      'OPERATOR_PHONE_REVEAL',
    );
  });
});

describe('envValidationSchema — BE-86 captcha', () => {
  const schema = envValidationSchema.fork(
    Object.keys(envValidationSchema.describe().keys).filter(
      (key) => !key.startsWith('CAPTCHA_') && key !== 'NODE_ENV',
    ),
    (field) => field.optional(),
  );
  const error = (over: Record<string, string>) =>
    schema.validate({ NODE_ENV: 'test', ...over }, { allowUnknown: true }).error
      ?.message;
  const url = 'https://captcha.example.com/siteverify';

  it('sozlanmagan, bo‘sh yoki off — manzil va kalit talab qilinmaydi (captcha o‘chiq)', () => {
    expect(error({})).toBeUndefined();
    for (const CAPTCHA_PROVIDER of ['', 'off'])
      expect(
        error({
          CAPTCHA_PROVIDER,
          CAPTCHA_VERIFY_URL: '',
          CAPTCHA_SECRET_KEY: '',
        }),
      ).toBeUndefined();
  });

  it('siteverify — manzil va kalit majburiy; prod’da faqat https; noma’lum provayder — xato', () => {
    const on = { CAPTCHA_PROVIDER: 'siteverify' };
    expect(error({ ...on, CAPTCHA_SECRET_KEY: 'sinov' })).toContain(
      'CAPTCHA_VERIFY_URL',
    );
    expect(error({ ...on, CAPTCHA_VERIFY_URL: url })).toContain(
      'CAPTCHA_SECRET_KEY',
    );
    expect(
      error({ ...on, CAPTCHA_VERIFY_URL: url, CAPTCHA_SECRET_KEY: '' }),
    ).toContain('CAPTCHA_SECRET_KEY');
    const full = { ...on, CAPTCHA_SECRET_KEY: 'sinov' };
    expect(error({ ...full, CAPTCHA_VERIFY_URL: url })).toBeUndefined();
    const http = { ...full, CAPTCHA_VERIFY_URL: 'http://localhost:9/verify' };
    expect(error(http)).toBeUndefined();
    expect(error({ ...http, NODE_ENV: 'production' })).toContain(
      'CAPTCHA_VERIFY_URL',
    );
    expect(error({ CAPTCHA_PROVIDER: 'boshqa' })).toContain('CAPTCHA_PROVIDER');
  });
});
