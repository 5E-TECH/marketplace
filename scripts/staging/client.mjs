/** BE-129: staging vositalari (seed, QA-01 zanjiri) uchun umumiy: muhit tekshiruvi, API va stub so'rovlari. */
import pg from 'pg';

export class StagingError extends Error {}

/** Bazada begona ma'lumot — deploy.sh shu chiqish kodi (3) bo'yicha stackni to'xtatadi. */
export class ForeignDataError extends StagingError {
  exitCode = 3;
}

/** Seed o'zi yaratgan optovik (shartnoma raqami yoki STIR) — bazada shu belgi bo'lsa, u staging bazasi. */
export const SEED_CONTRACT = 'STAGING-SEED-1';
export const SEED_TIN = '999999991';
export const SEED_PRODUCT = 'TEST simsiz quloqchin (staging)';

/** Vositalar faqat test muhitida ishlaydi: bayroqlar va baza nomi — uchalasi ham. */
export function assertStaging(env) {
  if (env.APP_ENV !== 'staging')
    throw new StagingError(
      'APP_ENV=staging emas — faqat test muhitida ishlaydi',
    );
  if (env.STAGING_SEED !== 'on')
    throw new StagingError('STAGING_SEED=on emas — seed o‘chirilgan');
  if (
    !String(env.DB_NAME ?? '')
      .toLowerCase()
      .includes('staging')
  )
    throw new StagingError(
      'DB_NAME ichida «staging» yo‘q — bu test bazasi emas',
    );
  for (const key of [
    'STAGING_API_URL',
    'STAGING_STUB_URL',
    'SEED_ADMIN_PHONE',
    'SEED_ADMIN_PASSWORD',
  ])
    if (!env[key]) throw new StagingError(`${key} kerak`);
}

export async function connectDatabase(env) {
  const db = new pg.Client({
    host: env.DB_HOST,
    port: Number(env.DB_PORT ?? 5432),
    user: env.DB_USERNAME,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
  });
  await db.connect();
  return db;
}

async function request(url, { method = 'GET', headers = {}, body } = {}) {
  const multipart = body instanceof FormData;
  const response = await fetch(url, {
    method,
    headers: {
      ...headers,
      ...(body === undefined || multipart
        ? {}
        : { 'content-type': 'application/json' }),
    },
    body: body === undefined || multipart ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  const text = await response.text();
  let payload = text;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    // PDF yoki matn
  }
  if (!response.ok) {
    const message = [payload?.message].flat().join('; ');
    throw new StagingError(
      `${method} ${new URL(url).pathname} → ${response.status} ${payload?.errorCode ?? ''} ${message}`.trim(),
    );
  }
  return { payload, headers: response.headers };
}

/** Token bilan API: javobdagi `data` qaytadi. */
export function apiClient(env, token) {
  const base = env.STAGING_API_URL.replace(/\/+$/, '');
  return async (method, path, body) => {
    const { payload } = await request(`${base}${path}`, {
      method,
      body,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    return payload?.data ?? payload;
  };
}

/** Kirish yoki ro'yxat: token tanada (AUTH_TOKENS_IN_BODY=true) yoki `accessToken` cookie'sida. */
export async function openSession(env, path, body) {
  const base = env.STAGING_API_URL.replace(/\/+$/, '');
  const { payload, headers } = await request(`${base}${path}`, {
    method: 'POST',
    body,
  });
  if (payload?.challengeToken)
    throw new StagingError('ADMIN_2FA yoqilgan — stagingda off bo‘lishi kerak');
  const cookie = headers
    .getSetCookie()
    .map((value) => /^accessToken=([^;]+)/.exec(value)?.[1])
    .find(Boolean);
  const token = payload?.accessToken || (cookie && decodeURIComponent(cookie));
  if (!token) throw new StagingError(`${path}: token kelmadi`);
  return apiClient(env, token);
}

export function stubClient(env) {
  const base = env.STAGING_STUB_URL.replace(/\/+$/, '');
  return async (method, path, body) =>
    (await request(`${base}${path}`, { method, body })).payload;
}

/** Shart bajarilguncha kutadi (outbox va navbat orqali keladigan natijalar uchun). */
export async function waitFor(what, probe, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline)
      throw new StagingError(`${what}: ${timeoutMs / 1000} s ichida bo‘lmadi`);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

/** Skript sifatida ishga tushirish: kutilgan xato — bitta qator, qolgani — to'liq. */
export async function runMain(main) {
  try {
    await main(process.env);
  } catch (error) {
    console.error(error instanceof StagingError ? error.message : error);
    process.exitCode = error.exitCode ?? 1;
  }
}
