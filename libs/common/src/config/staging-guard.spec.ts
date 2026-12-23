import { envValidationSchema } from './env.validation';
import {
  isStubHost,
  PROVIDER_URL_KEYS,
  stagingGuardProblems,
} from './staging-guard';

const STUB = 'http://provider-stub:4010';

describe('stagingGuardProblems — BE-129', () => {
  const prod = { NODE_ENV: 'production', DB_NAME: 'elchi_marketplace' };
  const staging = {
    NODE_ENV: 'production',
    APP_ENV: 'staging',
    DB_NAME: 'elchi_marketplace_staging',
  };

  it('stub hosti faqat «stub» so‘zi bo‘yicha taniladi', () => {
    for (const host of [
      'provider-stub',
      'stub.example.uz',
      'staging-stub.example.uz',
      'STUB',
    ])
      expect(isStubHost(host)).toBe(true);
    for (const host of ['api.elchipochta.uz', 'stubborn.uz', 'sms.example.uz'])
      expect(isStubHost(host)).toBe(false);
  });

  it.each(PROVIDER_URL_KEYS)(
    'prod: %s stubga qarasa — xato, haqiqiy manzil — joyida',
    (key) => {
      for (const APP_ENV of [undefined, '', 'production'])
        expect(
          stagingGuardProblems({ ...prod, APP_ENV, [key]: `${STUB}/x` }),
        ).toEqual([expect.stringContaining(key)]);
      expect(
        stagingGuardProblems({ ...prod, [key]: 'https://api.example.uz' }),
      ).toEqual([]);
    },
  );

  it('prod: prognoz stub kanali — xato (SENT deb yozib, Elchi’ga yubormaydi)', () => {
    expect(
      stagingGuardProblems({ ...prod, ELCHI_FORECAST_CHANNEL: ' Stub ' }),
    ).toHaveLength(1);
    expect(
      stagingGuardProblems({ ...prod, ELCHI_FORECAST_CHANNEL: 'off' }),
    ).toEqual([]);
  });

  it.each(PROVIDER_URL_KEYS)(
    'staging: %s haqiqiy provayderga qarasa — xato; stub va ro‘yxatdagi sandbox — joyida',
    (key) => {
      const real = { ...staging, [key]: 'https://api.example.uz/v1' };
      expect(stagingGuardProblems(real)).toEqual([
        expect.stringContaining(key),
      ]);
      expect(
        stagingGuardProblems({
          ...real,
          STAGING_SANDBOX_HOSTS: 'boshqa.uz, API.example.uz',
        }),
      ).toEqual([]);
      expect(
        stagingGuardProblems({
          ...real,
          STAGING_SANDBOX_HOSTS: 'example.uz',
        }),
      ).toHaveLength(1);
      expect(stagingGuardProblems({ ...staging, [key]: STUB })).toEqual([]);
    },
  );

  it('BE-71: staging Eskiz orqali haqiqiy raqamga SMS yubormaydi — hosti ataylab qo‘shilmasa', () => {
    const eskiz = { ...staging, SMS_PROVIDER: 'Eskiz' };
    expect(stagingGuardProblems(eskiz)).toEqual([
      expect.stringContaining('notify.eskiz.uz'),
    ]);
    expect(
      stagingGuardProblems({
        ...eskiz,
        STAGING_SANDBOX_HOSTS: 'notify.eskiz.uz',
      }),
    ).toEqual([]);
    expect(
      stagingGuardProblems({
        ...eskiz,
        ESKIZ_API_URL: 'https://notify.eskiz.uz/api',
      }),
    ).toEqual([expect.stringContaining('ESKIZ_API_URL')]);
    expect(stagingGuardProblems({ ...prod, SMS_PROVIDER: 'eskiz' })).toEqual(
      [],
    );
  });

  it('staging: Telegram — faqat hosti ro‘yxatga ataylab qo‘shilsa', () => {
    const bot = { ...staging, TELEGRAM_BOT_TOKEN: '1:x' };
    expect(stagingGuardProblems(bot)).toEqual([
      expect.stringContaining('api.telegram.org'),
    ]);
    expect(
      stagingGuardProblems({
        ...bot,
        STAGING_SANDBOX_HOSTS: 'api.telegram.org',
      }),
    ).toEqual([]);
    // o‘z Bot API serveri: manzilning o‘zi tekshiriladi
    expect(
      stagingGuardProblems({ ...bot, TELEGRAM_API_URL: 'https://tg.uz' }),
    ).toEqual([expect.stringContaining('TELEGRAM_API_URL')]);
    expect(stagingGuardProblems({ ...bot, TELEGRAM_API_URL: STUB })).toEqual(
      [],
    );
    expect(
      stagingGuardProblems({ ...prod, TELEGRAM_BOT_TOKEN: '1:x' }),
    ).toEqual([]);
  });

  it.each([
    ['LEAD_CAPI', 'graph.facebook.com', 'LEAD_CAPI_TEST_EVENT_CODE'],
    ['LEAD_TIKTOK', 'business-api.tiktok.com', 'LEAD_TIKTOK_TEST_EVENT_CODE'],
  ])(
    'staging: %s — hosti ro‘yxatda va test hodisasi kodi bilan',
    (flag, host, testCode) => {
      const on = { ...staging, [flag]: 'on', [testCode]: 'T1' };
      const listed = { STAGING_SANDBOX_HOSTS: host };
      expect(stagingGuardProblems(on)).toEqual([expect.stringContaining(host)]);
      expect(stagingGuardProblems({ ...on, ...listed })).toEqual([]);
      expect(
        stagingGuardProblems({ ...on, ...listed, [testCode]: '' }),
      ).toEqual([expect.stringContaining(testCode)]);
      expect(stagingGuardProblems({ ...staging, [flag]: '' })).toEqual([]);
      expect(stagingGuardProblems({ ...prod, [flag]: 'on' })).toEqual([]);
    },
  );

  it('prod env’ga APP_ENV=staging yozib himoyani o‘chirib bo‘lmaydi: baza nomi va haqiqiy manzil to‘xtatadi', () => {
    expect(
      stagingGuardProblems({
        ...prod,
        APP_ENV: 'staging',
        ELCHI_PARTNER_API_URL: 'https://api.elchipochta.uz',
      }),
    ).toEqual([
      expect.stringContaining('ELCHI_PARTNER_API_URL'),
      expect.stringContaining('DB_NAME'),
    ]);
  });

  it('lokal (development, test) — tekshirilmaydi', () => {
    for (const NODE_ENV of ['development', 'test'])
      expect(
        stagingGuardProblems({ NODE_ENV, ELCHI_PARTNER_API_URL: STUB }),
      ).toEqual([]);
  });
});

describe('envValidationSchema — BE-129: servis noto‘g‘ri muhitda ishga tushmaydi', () => {
  const base = {
    NODE_ENV: 'production',
    DB_HOST: 'x',
    DB_USERNAME: 'x',
    DB_PASSWORD: 'x',
    DB_NAME: 'elchi_marketplace',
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
      { ...base, ...over },
      { allowUnknown: true, abortEarly: false },
    ).error?.message;
  const payout = {
    PAYOUT_WEBHOOK_SECRET: 'w'.repeat(32),
    PAYOUT_SECRET_KEY: 'k'.repeat(32),
  };

  it('prod: APP_ENV siz avvalgidek ishlaydi, stub manzili bilan — yo‘q', () => {
    expect(error({})).toBeUndefined();
    expect(
      error({ ELCHI_PARTNER_API_URL: 'https://api.elchipochta.uz' }),
    ).toBeUndefined();
    expect(error({ SMS_WEBHOOK_URL: `${STUB}/sms` })).toContain(
      'SMS_WEBHOOK_URL prodda stubga qaragan',
    );
  });

  it('kartaga to‘lov: http faqat stagingdagi stubga; prodda faqat https', () => {
    const staging = {
      ...payout,
      APP_ENV: 'staging',
      DB_NAME: 'elchi_marketplace_staging',
    };
    expect(
      error({ ...staging, PAYOUT_API_URL: `${STUB}/payout` }),
    ).toBeUndefined();
    expect(
      error({ ...staging, PAYOUT_API_URL: 'http://pay.example.uz' }),
    ).toContain('PAYOUT_API_URL stagingda haqiqiy provayderga qaragan');
    expect(
      error({ ...payout, PAYOUT_API_URL: 'http://pay.example.uz' }),
    ).toContain('PAYOUT_API_URL');
    expect(
      error({ ...payout, PAYOUT_API_URL: 'https://pay.example.uz' }),
    ).toBeUndefined();
  });

  it('noma’lum APP_ENV — xato (masalan «stage» jim prod deb o‘qilmaydi)', () => {
    expect(error({ APP_ENV: 'stage' })).toContain('APP_ENV');
  });
});
