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
  'EMAIL_WEBHOOK_URL',
  'TELEPHONY_API_URL',
  'PAYOUT_API_URL',
  'CAPTCHA_VERIFY_URL',
  'LANDING_REVALIDATE_URL',
] as const;

/** Manzili kodda qat’iy provayderlar: stagingda yoqish uchun hosti ham `STAGING_SANDBOX_HOSTS` da bo‘lishi shart. */
const FIXED_HOST_PROVIDERS = [
  {
    key: 'TELEGRAM_BOT_TOKEN',
    host: 'api.telegram.org',
    enabled: (env: Env) => Boolean(text(env.TELEGRAM_BOT_TOKEN)),
  },
  {
    key: 'LEAD_CAPI',
    host: 'graph.facebook.com',
    enabled: (env: Env) => text(env.LEAD_CAPI) === 'on',
  },
] as const;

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
  if (staging) {
    for (const { key, host, enabled } of FIXED_HOST_PROVIDERS)
      if (enabled(env) && !sandboxHosts.includes(host))
        problems.push(
          `${key} stagingda ${host} ga haqiqiy so‘rov yuboradi: ataylab bo‘lsa STAGING_SANDBOX_HOSTS ga qo‘shing`,
        );
    if (text(env.LEAD_CAPI) === 'on' && !text(env.LEAD_CAPI_TEST_EVENT_CODE))
      problems.push(
        'LEAD_CAPI=on stagingda faqat LEAD_CAPI_TEST_EVENT_CODE bilan: test xaridi haqiqiy pikselga tushmasin',
      );
  }
  if (!staging && text(env.ELCHI_FORECAST_CHANNEL).toLowerCase() === 'stub')
    problems.push('ELCHI_FORECAST_CHANNEL=stub prodda ishlatilmaydi');
  if (staging && !text(env.DB_NAME).toLowerCase().includes('staging'))
    problems.push('APP_ENV=staging: DB_NAME ichida «staging» bo‘lishi kerak');
  return problems;
}
