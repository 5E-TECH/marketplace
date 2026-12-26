import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const validator = resolve('scripts/validate-production-env.sh');

const validEnv = {
  DB_PASSWORD: 'db-secret',
  RABBITMQ_PASSWORD: 'rabbit-secret',
  RABBITMQ_URL: 'amqp://marketplace:rabbit-secret@rabbitmq:5672',
  JWT_SECRET: 'sintetik-jwt-secret',
  JWT_REFRESH_SECRET: 'sintetik-refresh-secret',
  INTEGRATION_CREDENTIAL_SECRET: 'sintetik-integration-secret',
  MINIO_ACCESS_KEY: 'minio-user',
  MINIO_SECRET_KEY: 'minio-secret',
  CORS_ORIGINS: 'https://admin.marketplace.uz',
  ELCHI_PARTNER_API_URL: 'https://api.elchipochta.uz',
  ELCHI_PARTNER_API_KEY: 'elp_test_key',
  DOMAIN: ':80',
};

// Validator fayl bo'sh qolsa export qilingan qiymatni oladi — CI/dev muhitidagi
// qiymatlar natijaga aralashmasin.
const {
  TRUST_PROXY_HOPS: _hops,
  COMPOSE_PROFILES: _profiles,
  AUTH_TOKENS_IN_BODY: _authInBody,
  REDIS_URL: _redisUrl,
  REDIS_PASSWORD: _redisPassword,
  SELF_EMPLOYED_SECRET_KEY: _selfEmployedKey,
  ...baseEnv
} = process.env;

async function run(t, values) {
  const dir = await mkdtemp(join(tmpdir(), 'production-env-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, '.env.production');
  await writeFile(
    file,
    `${Object.entries(values)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n')}\n`,
  );
  return spawnSync('sh', [validator, file], { encoding: 'utf8', env: baseEnv });
}

test('Elchi partner konfiguratsiyasi bo‘lmasa production deployni to‘xtatadi', async (t) => {
  const { ELCHI_PARTNER_API_KEY: _, ...missingKey } = validEnv;
  const result = await run(t, missingKey);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /ELCHI_PARTNER_API_KEY/);
});

test('Elchi partner konfiguratsiyasi bilan production env auditdan o‘tadi', async (t) => {
  const result = await run(t, validEnv);

  assert.equal(result.status, 0, result.stderr);
});

test('C4.8: TRUST_PROXY_HOPS talab qilinmaydi — tunnel bilan ham, tunnelsiz ham', async (t) => {
  // Ishonchli proksilar endi tarmoq bo'yicha aniqlanadi
  // (apps/api-gateway/src/trust-proxy.ts) — zanjir uzunligiga bog'liq emas.
  for (const env of [validEnv, { ...validEnv, COMPOSE_PROFILES: 'tunnel' }]) {
    const result = await run(t, env);
    assert.equal(result.status, 0, result.stderr);
  }
});

test('C4.8: eski TRUST_PROXY_HOPS qolsa deploy to‘xtamaydi, faqat eslatiladi', async (t) => {
  const result = await run(t, { ...validEnv, TRUST_PROXY_HOPS: '2' });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /TRUST_PROXY_HOPS endi ishlatilmaydi/);
});

test('AUTH_TOKENS_IN_BODY false bo‘lmasa deploy to‘xtamaydi, lekin eslatiladi', async (t) => {
  const legacy = await run(t, { ...validEnv, AUTH_TOKENS_IN_BODY: 'true' });
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.match(legacy.stderr, /AUTH_TOKENS_IN_BODY=true/);

  const cookieOnly = await run(t, {
    ...validEnv,
    AUTH_TOKENS_IN_BODY: 'false',
  });
  assert.equal(cookieOnly.status, 0, cookieOnly.stderr);
  assert.doesNotMatch(cookieOnly.stderr, /AUTH_TOKENS_IN_BODY/);
});

test('BE-36/BE-138: servis DB rollari — 9 sxema; eski SEARCH kaliti faqat eslatiladi, noma’lumi to‘xtatadi', async (t) => {
  const roles = Object.fromEntries(
    [
      'IDENTITY',
      'CATALOG',
      'INVENTORY',
      'CHECKOUT',
      'PAYMENT',
      'FINANCE',
      'INTEGRATION',
      'NOTIFICATION',
      'LEAD',
    ].flatMap((schema) => [
      [`DB_USERNAME_${schema}`, `mkt_${schema.toLowerCase()}`],
      [`DB_PASSWORD_${schema}`, 'test-role-password'],
    ]),
  );
  const ok = await run(t, { ...validEnv, ...roles });
  assert.equal(ok.status, 0, ok.stderr);
  assert.doesNotMatch(ok.stderr, /DB_USERNAME/);

  const leftover = await run(t, {
    ...validEnv,
    ...roles,
    DB_USERNAME_SEARCH: 'mkt_search',
    DB_PASSWORD_SEARCH: 'test-role-password',
  });
  assert.equal(leftover.status, 0, leftover.stderr);
  assert.match(leftover.stderr, /DB_USERNAME_SEARCH.*endi ishlatilmaydi/);

  const typo = await run(t, {
    ...validEnv,
    ...roles,
    DB_USERNAME_CATLOG: 'mkt_catalog',
  });
  assert.notEqual(typo.status, 0);
  assert.match(
    typo.stderr,
    /Noma’lum servis DB roli kaliti: DB_USERNAME_CATLOG/,
  );

  const missing = await run(t, {
    ...validEnv,
    ...roles,
    DB_PASSWORD_LEAD: '',
  });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /DB_PASSWORD_LEAD/);
});

test('BE-36: Redis ixtiyoriy; REDIS_URL parol bilan, profil yoqilsa parol URL bilan bir xil', async (t) => {
  const password = 'a1b2c3d4e5f6a7b8c9d0e1f2';
  const enabled = {
    ...validEnv,
    COMPOSE_PROFILES: 'tunnel,redis',
    REDIS_PASSWORD: password,
    REDIS_URL: `redis://:${password}@redis:6379`,
  };
  const ok = await run(t, enabled);
  assert.equal(ok.status, 0, ok.stderr);
  assert.doesNotMatch(ok.stderr, /REDIS/);

  const noPassword = await run(t, {
    ...validEnv,
    REDIS_URL: 'redis://redis:6379',
  });
  assert.notEqual(noPassword.status, 0);
  assert.match(noPassword.stderr, /REDIS_URL parol bilan/);

  const mismatch = await run(t, {
    ...enabled,
    REDIS_URL: 'redis://:boshqa-parol@redis:6379',
  });
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /bir xil emas/);

  const profileWithoutPassword = await run(t, {
    ...validEnv,
    COMPOSE_PROFILES: 'redis',
  });
  assert.notEqual(profileWithoutPassword.status, 0);
  assert.match(profileWithoutPassword.stderr, /REDIS_PASSWORD kerak/);

  // Profil yoqilmagan — deploy to'xtamaydi, faqat eslatiladi (limit nusxa xotirasida).
  const noProfile = await run(t, {
    ...validEnv,
    REDIS_URL: `redis://:${password}@redis:6379`,
  });
  assert.equal(noProfile.status, 0, noProfile.stderr);
  assert.match(noProfile.stderr, /COMPOSE_PROFILES da redis yo‘q/);

  // Tashqi (boshqariladigan) Redis — profil shart emas.
  const external = await run(t, {
    ...validEnv,
    REDIS_URL: `rediss://default:${password}@cache.internal:6380`,
  });
  assert.equal(external.status, 0, external.stderr);
  assert.doesNotMatch(external.stderr, /REDIS/);
});

test('BE-25: JShShIR kaliti — yo‘q bo‘lsa ogohlantirish, qisqa bo‘lsa xato', async (t) => {
  const missing = await run(t, validEnv);
  assert.equal(missing.status, 0, missing.stderr);
  assert.match(missing.stderr, /SELF_EMPLOYED_SECRET_KEY yo‘q/);
  const short = await run(t, {
    ...validEnv,
    SELF_EMPLOYED_SECRET_KEY: 'qisqa',
  });
  assert.notEqual(short.status, 0);
  const quoted = await run(t, {
    ...validEnv,
    SELF_EMPLOYED_SECRET_KEY: `"${'k'.repeat(31)}"`,
  });
  assert.notEqual(quoted.status, 0);
  const empty = await run(t, { ...validEnv, SELF_EMPLOYED_SECRET_KEY: '""' });
  assert.equal(empty.status, 0, empty.stderr);
  const ok = await run(t, {
    ...validEnv,
    SELF_EMPLOYED_SECRET_KEY: 'k'.repeat(32),
  });
  assert.equal(ok.status, 0, ok.stderr);
  assert.doesNotMatch(ok.stderr, /SELF_EMPLOYED_SECRET_KEY/);
});

test('BE-75: age yopiq kaliti prod env faylida — deploy to‘xtaydi, qiymati ko‘rsatilmaydi; ochiq kalit yo‘q — ogohlantirish', async (t) => {
  const secret = 'AGE-SECRET-KEY-1TESTTESTTEST';
  const leaked = await run(t, { ...validEnv, BACKUP_AGE_RECIPIENT: secret });
  assert.equal(leaked.status, 1);
  assert.match(leaked.stderr, /YOPIQ kaliti/);
  assert.ok(!leaked.stderr.includes(secret));

  const remote = { ...validEnv, BACKUP_REMOTE: 'backup@zaxira:/srv/z' };
  const warned = await run(t, remote);
  assert.equal(warned.status, 0, warned.stderr);
  assert.match(warned.stderr, /BACKUP_AGE_RECIPIENT yo‘q/);
  const ready = await run(t, { ...remote, BACKUP_AGE_RECIPIENT: 'age1abc' });
  assert.doesNotMatch(ready.stderr, /BACKUP_AGE_RECIPIENT/);
});

test('BE-75: namunadan (.env.production.example) to‘ldirilgan fayl auditdan o‘tadi — izohlar yopiq kalit deb olinmaydi', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'production-env-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, '.env.production');
  const example = await readFile('.env.production.example', 'utf8');
  await writeFile(
    file,
    example
      .replace('REPLACE_WITH_AGE_PUBLIC_KEY', 'age1abc')
      .replace(/REPLACE_\w+/g, 'a'.repeat(40))
      .replace(/example\.com/g, 'elchi.uz'),
  );
  const result = spawnSync('sh', [validator, file], {
    encoding: 'utf8',
    env: baseEnv,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /YOPIQ|BACKUP_AGE_RECIPIENT/);
});
