type Env = Record<string, unknown>;

const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

/**
 * BE-129: test (staging) muhiti va prod provayderlari aralashib ketmasin.
 *
 * `APP_ENV=staging` — test muhiti belgisi (`docker-compose.staging.yml` qo‘yadi). Ikki tomonlama to‘siq, servis ishga
 * tushishida tekshiriladi (`env.validation.ts`):
 * - prod (`NODE_ENV=production`, `APP_ENV` staging emas) — provayder o‘rnida stub turgan bo‘lsa servis ishga tushmaydi:
 *   aks holda posilka, SMS yoki to‘lov «ketdi» deb yozilib, aslida hech qayerga ketmasdi;
 * - staging — baza nomida `staging` bo‘lishi va har provayder manzili stub yoki `STAGING_SANDBOX_HOSTS` dagi sandbox
 *   bo‘lishi shart: test buyurtmasi haqiqiy Elchi’ga, SMS haqiqiy odamga, to‘lov haqiqiy kartaga ketmaydi. Shu sabab
 *   prod env’ga adashib `APP_ENV=staging` yozilsa ham himoya o‘chib qolmaydi — servis ishga tushmaydi.
 */
export const PROVIDER_URL_KEYS = [
  'ELCHI_PARTNER_API_URL',
  'SMS_WEBHOOK_URL',
  'ESKIZ_API_URL',
  'EMAIL_WEBHOOK_URL',
  'TELEPHONY_API_URL',
  'PAYOUT_API_URL',
  'CAPTCHA_VERIFY_URL',
  'LANDING_REVALIDATE_URL',
  'TELEGRAM_API_URL',
] as const;

/**
 * Manzili kodda (yoki sukutda) haqiqiy provayderniki: stagingda yoqish uchun hosti ham `STAGING_SANDBOX_HOSTS` da
 * bo‘lishi shart. Reklama tarmoqlari (Meta CAPI, TikTok Events API) — test hodisasi kodi bilan ham: test xaridi haqiqiy
 * pikselga tushmasin.
 */
const FIXED_HOST_PROVIDERS: ReadonlyArray<{
  key: string;
  host: string;
  enabled: (env: Env) => boolean;
  testCode?: string;
}> = [
  {
    key: 'TELEGRAM_BOT_TOKEN',
    host: 'api.telegram.org',
    // boshqa manzil berilgan bo‘lsa — `TELEGRAM_API_URL` PROVIDER_URL_KEYS bilan tekshiriladi
    enabled: (env) =>
      Boolean(text(env.TELEGRAM_BOT_TOKEN)) && !text(env.TELEGRAM_API_URL),
  },
  {
    // BE-71: Eskiz — haqiqiy raqamlarga SMS
    key: 'SMS_PROVIDER',
    host: 'notify.eskiz.uz',
    enabled: (env) =>
      text(env.SMS_PROVIDER).toLowerCase() === 'eskiz' &&
      !text(env.ESKIZ_API_URL),
  },
  {
    key: 'LEAD_CAPI',
    host: 'graph.facebook.com',
    enabled: (env) => text(env.LEAD_CAPI) === 'on',
    testCode: 'LEAD_CAPI_TEST_EVENT_CODE',
  },
  {
    key: 'LEAD_TIKTOK',
    host: 'business-api.tiktok.com',
    enabled: (env) => text(env.LEAD_TIKTOK) === 'on',
    testCode: 'LEAD_TIKTOK_TEST_EVENT_CODE',
  },
];

/** Stub hosti: nomining biror qismi `stub` so‘zi — `provider-stub`, `staging-stub.example.uz`, `stub.example.uz`. */
export function isStubHost(host: string): boolean {
  return host
    .toLowerCase()
    .split('.')
    .some((label) => label.split('-').includes('stub'));
}

export function isStagingEnv(env: Env): boolean {
  return text(env.APP_ENV) === 'staging';
}

/** Muhit va provayderlar mos emas — sabablar; bo‘sh ro‘yxat — joyida. Xabarda faqat nom va host (kalit yo‘q). */
export function stagingGuardProblems(env: Env): string[] {
  const staging = isStagingEnv(env);
  if (!staging && text(env.NODE_ENV) !== 'production') return [];

  const problems: string[] = [];
  const sandboxHosts = text(env.STAGING_SANDBOX_HOSTS)
    .toLowerCase()
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean);
  for (const key of PROVIDER_URL_KEYS) {
    const value = text(env[key]);
    // noto‘g‘ri URL — Joi’ning o‘z xatosi
    if (!value || !URL.canParse(value)) continue;
    const host = new URL(value).hostname;
    if (!staging && isStubHost(host))
      problems.push(`${key} prodda stubga qaragan (${host})`);
    if (staging && !isStubHost(host) && !sandboxHosts.includes(host))
      problems.push(
        `${key} stagingda haqiqiy provayderga qaragan (${host}): stub yoki STAGING_SANDBOX_HOSTS dagi sandbox kerak`,
      );
  }
  if (staging)
    for (const { key, host, enabled, testCode } of FIXED_HOST_PROVIDERS) {
      if (!enabled(env)) continue;
      if (!sandboxHosts.includes(host))
        problems.push(
          `${key} stagingda ${host} ga haqiqiy so‘rov yuboradi: ataylab bo‘lsa STAGING_SANDBOX_HOSTS ga qo‘shing`,
        );
      if (testCode && !text(env[testCode]))
        problems.push(`${key}=on stagingda faqat ${testCode} bilan`);
    }
  if (!staging && text(env.ELCHI_FORECAST_CHANNEL).toLowerCase() === 'stub')
    problems.push('ELCHI_FORECAST_CHANNEL=stub prodda ishlatilmaydi');
  if (staging && !text(env.DB_NAME).toLowerCase().includes('staging'))
    problems.push('APP_ENV=staging: DB_NAME ichida «staging» bo‘lishi kerak');
  return problems;
}
