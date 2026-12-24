// BE-130: validate-production-env.sh sirlarni qanday tekshiradi. Qiymatlar sintetik.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const validator = resolve('scripts/validate-production-env.sh');
const LONG = 'sinov'.repeat(13); // 65 belgi
const base = {
  DB_PASSWORD: LONG,
  RABBITMQ_PASSWORD: LONG,
  RABBITMQ_URL: `amqp://marketplace:${LONG}@rabbitmq:5672`,
  JWT_SECRET: LONG,
  JWT_REFRESH_SECRET: `${LONG}-2`,
  INTEGRATION_CREDENTIAL_SECRET: LONG,
  MINIO_ACCESS_KEY: LONG,
  MINIO_SECRET_KEY: LONG,
  CORS_ORIGINS: 'https://admin.marketplace.uz',
  ELCHI_PARTNER_API_URL: 'https://elchi.uz',
  ELCHI_PARTNER_API_KEY: LONG,
  DOMAIN: ':80',
};

function run(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'be130-env-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'app.env');
  const env = { ...base, ...extra };
  writeFileSync(
    file,
    Object.entries(env)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(''),
  );
  // faqat PATH: tashqi muhitdagi qiymatlar natijaga aralashmasin
  const result = spawnSync('sh', [validator, file], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
  });
  assert.ok(
    !result.stderr.includes(LONG) && !result.stdout.includes(LONG),
    'qiymat ekranga chiqmasin',
  );
  return result;
}

test('BE-130: ixtiyoriy sir yo‘q — deploy to‘xtamaydi, nomi bitta qatorda aytiladi', (t) => {
  const result = run(t);
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stderr,
    /sozlanmagan ixtiyoriy sirlar.*OTP_HASH_SECRET.*TWO_FACTOR_SECRET_KEY/,
  );
  const set = run(t, { OTP_HASH_SECRET: LONG });
  assert.equal(set.status, 0, set.stderr);
  assert.doesNotMatch(set.stderr, /OTP_HASH_SECRET/);
});

test('SEED_ADMIN_*: birinchi ishga tushirishda (qatorlar bor) ham, keyin (o‘chirilgan) ham deploy o‘tadi', (t) => {
  const phone = { SEED_ADMIN_PHONE: '+998900004101' };
  for (const seed of [{ ...phone, SEED_ADMIN_PASSWORD: LONG }, {}]) {
    const result = run(t, seed);
    assert.equal(result.status, 0, result.stderr);
  }
  // o‘chirish o‘rniga bo‘sh qoldirilgan qator bilan servislar ko‘tarilmaydi (Joi)
  for (const key of ['SEED_ADMIN_PHONE', 'SEED_ADMIN_PASSWORD']) {
    const empty = run(t, { [key]: '' });
    assert.notEqual(empty.status, 0);
    assert.match(empty.stderr, new RegExp(`${key} bo‘sh`));
  }
});

test('BE-130: servis usiz ko‘tarilmaydigan sirlar majburiy', (t) => {
  for (const key of ['RABBITMQ_URL', 'MINIO_ACCESS_KEY']) {
    const result = run(t, { [key]: undefined });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(key));
  }
});

test('BE-130: bo‘sh qator — zaxira qiymat ishlamaydigan sirda xato', (t) => {
  for (const value of ['', '""', "''"])
    for (const key of [
      'OTP_HASH_SECRET',
      'JWT_REGISTRATION_SECRET',
      'TWO_FACTOR_TOKEN_SECRET',
      'MONITOR_TOKEN',
    ]) {
      const result = run(t, { [key]: value });
      assert.notEqual(result.status, 0, key);
      assert.match(result.stderr, new RegExp(`${key} bo‘sh`));
    }
  assert.equal(run(t, { CAPTCHA_SECRET_KEY: '' }).status, 0);
});

test('BE-130: qisqa kalit va namuna qiymat (URL ichida ham) o‘tmaydi', (t) => {
  for (const [key, value, message] of [
    ['TWO_FACTOR_SECRET_KEY', 'x'.repeat(31), /kamida 32/],
    ['CALL_RECORDING_ENCRYPTION_KEY', 'x'.repeat(43), /kamida 44/],
    ['JWT_SECRET', 'change_me_dev_access', /namuna qiymat bor: JWT_SECRET/],
    ['RABBITMQ_URL', 'amqp://u:REPLACE_WITH_X@h', /namuna.*RABBITMQ_URL/],
  ]) {
    const result = run(t, { [key]: value });
    assert.notEqual(result.status, 0, key);
    assert.match(result.stderr, message);
  }
});

test('BE-137: ORDER_STATUS_URL https va /holat bilan; chala sozlama faqat ogohlantiradi', (t) => {
  const url = 'https://sayt.test/buyurtma/holat';
  assert.doesNotMatch(run(t, {}).stderr, /ORDER_STATUS_(URL|SECRET) yo‘q —/);
  const full = run(t, { ORDER_STATUS_URL: url, ORDER_STATUS_SECRET: LONG });
  assert.equal(full.status, 0, full.stderr);
  assert.doesNotMatch(full.stderr, /havolasi bo‘lmaydi/);
  for (const half of [
    { ORDER_STATUS_URL: `${url}/` },
    { ORDER_STATUS_SECRET: LONG },
  ]) {
    const result = run(t, half);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /havolasi bo‘lmaydi/);
  }
  for (const bad of ['http://sayt.test/holat', 'https://sayt.test/buyurtma'])
    assert.notEqual(run(t, { ORDER_STATUS_URL: bad }).status, 0, bad);
  assert.notEqual(run(t, { ORDER_STATUS_SECRET: 'qisqa' }).status, 0);
});

test('BE-130: compose e’tibor bermaydigan bo‘shliq va izoh deployni to‘xtatmaydi', (t) => {
  for (const [key, value] of [
    ['PAYOUT_SECRET_KEY', ' '],
    ['LANDING_REVALIDATE_URL', '  # keyin'],
    ['PAYOUT_API_URL', '""  # keyin'],
    ['TELEPHONY_API_URL', "''"],
    ['TWO_FACTOR_SECRET_KEY', `"${LONG}"  # izoh`],
    ['TWO_FACTOR_SECRET_KEY', `${LONG} # izoh`],
    ['MONITOR_TOKEN', `a#${'x'.repeat(14)}`], // bo'shliqsiz # — qiymatning o'zi
  ])
    assert.equal(run(t, { [key]: value }).status, 0, `${key}=${value}`);
  assert.notEqual(
    run(t, { TWO_FACTOR_SECRET_KEY: `qisqa # ${LONG}` }).status,
    0,
    'izoh uzunlikka qo‘shilmaydi',
  );
});

test('BE-130: asosiy sirlar — 16 belgidan qisqa bo‘lsa xato, JWT juftligi bir xil bo‘lsa ogohlantirish', (t) => {
  for (const key of [
    'JWT_SECRET',
    'JWT_REFRESH_SECRET',
    'INTEGRATION_CREDENTIAL_SECRET',
  ]) {
    const result = run(t, { [key]: 'x'.repeat(15) });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(`${key} kamida 16`));
  }
  const same = run(t, { JWT_REFRESH_SECRET: LONG });
  assert.equal(same.status, 0);
  assert.match(same.stderr, /bir xil — 7 kunlik refresh/);
  assert.doesNotMatch(run(t).stderr, /bir xil — 7 kunlik/);
});

test('BE-130: imkoniyat yoqilgan, siri yo‘q — deploydan oldin xato', (t) => {
  for (const [switchKey, on, off, secrets] of [
    ['ADMIN_2FA', 'on', 'off', ['TWO_FACTOR_SECRET_KEY']],
    ['TELEPHONY_API_URL', 'https://t.uz', '', ['TELEPHONY_WEBHOOK_SECRET']],
    [
      'PAYOUT_API_URL',
      'https://p.uz',
      '',
      ['PAYOUT_WEBHOOK_SECRET', 'PAYOUT_SECRET_KEY'],
    ],
    [
      'LANDING_REVALIDATE_URL',
      'https://l.uz',
      '',
      ['LANDING_REVALIDATE_SECRET'],
    ],
    ['CREATIVE_UPLOAD_ACCESS_KEY', LONG, '', ['CREATIVE_UPLOAD_SECRET_KEY']],
    ['CREATIVE_UPLOAD_SECRET_KEY', LONG, '', ['CREATIVE_UPLOAD_ACCESS_KEY']],
    [
      'CAPTCHA_PROVIDER',
      'siteverify',
      'off',
      ['CAPTCHA_VERIFY_URL', 'CAPTCHA_SECRET_KEY'],
    ],
  ]) {
    const all = Object.fromEntries(secrets.map((key) => [key, LONG]));
    assert.equal(run(t, { [switchKey]: off }).status, 0, switchKey);
    const ok = run(t, { [switchKey]: on, ...all });
    assert.equal(ok.status, 0, ok.stderr);
    for (const key of secrets) {
      const result = run(t, { [switchKey]: on, ...all, [key]: undefined });
      assert.notEqual(result.status, 0, key);
      assert.match(result.stderr, new RegExp(`${switchKey} yoqilgan.*${key}`));
    }
  }
});

test('BE-129: prodda stub, staging belgisi va stub prognoz kanali o‘tmaydi', (t) => {
  const list = (source, pattern) =>
    pattern.exec(source)[1].match(/[A-Z][A-Z_]+/g);
  const guard = readFileSync(
    resolve('libs/common/src/config/staging-guard.ts'),
    'utf8',
  );
  const keys = list(guard, /PROVIDER_URL_KEYS = \[([^\]]+)\]/);
  assert.deepEqual(
    list(readFileSync(validator, 'utf8'), /^provider_urls='([^']+)'$/m),
    keys,
    'staging-guard.ts dagi PROVIDER_URL_KEYS bilan bir xil bo‘lsin',
  );
  const secrets = {
    TELEPHONY_WEBHOOK_SECRET: LONG,
    PAYOUT_WEBHOOK_SECRET: LONG,
    PAYOUT_SECRET_KEY: LONG,
    LANDING_REVALIDATE_SECRET: LONG,
  };
  for (const key of keys)
    for (const url of [
      'http://provider-stub:4010/x',
      'https://u:p@STUB.example.uz/x?y',
    ]) {
      const result = run(t, { ...secrets, [key]: url });
      assert.notEqual(result.status, 0, `${key}=${url}`);
      assert.match(result.stderr, new RegExp(`${key} prodda stubga`));
    }
  // faqat hostdagi alohida so'z: yo'l, login yoki «stubborn» — stub emas
  for (const url of [
    'https://sms.example.uz/stub',
    'https://stub@sms.example.uz/',
    'https://stubborn.uz',
  ])
    assert.equal(run(t, { SMS_WEBHOOK_URL: url }).status, 0, url);

  for (const [key, value, ok] of [
    ['APP_ENV', '', true],
    ['APP_ENV', 'production', true],
    ['APP_ENV', 'staging', false],
    ['APP_ENV', 'prod', false],
    ['ELCHI_FORECAST_CHANNEL', 'off', true],
    ['ELCHI_FORECAST_CHANNEL', 'Stub', false],
  ]) {
    const result = run(t, { [key]: value });
    assert.equal(result.status === 0, ok, `${key}=${value}`);
    if (!ok) assert.match(result.stderr, new RegExp(key));
  }
});

test('BE-73, BE-112: log va WAL sozlamasi — xato qiymat deploydan oldin, yo‘q bo‘lsa jim', (t) => {
  for (const [key, good, bad] of [
    ['LOG_LEVEL', ['', 'INFO', 'debug'], ['baland']],
    ['LOG_FORMAT', ['json', 'Text'], ['xml']],
    ['WAL_ARCHIVE_MODE', ['', 'on', 'off'], ['yes', 'ON', 'always']],
    ['WAL_ARCHIVE_TIMEOUT', ['', '0', '300'], ['5m', '-1', '1.5', '300s']],
  ]) {
    for (const value of good)
      assert.equal(run(t, { [key]: value }).status, 0, `${key}=${value}`);
    for (const value of bad) {
      const result = run(t, { [key]: value });
      assert.notEqual(result.status, 0, `${key}=${value}`);
      assert.match(result.stderr, new RegExp(key));
    }
  }
  assert.doesNotMatch(run(t).stderr, /WAL_|LOG_|APP_ENV/);
});

test('BE-139: OPERATOR_PHONE_REVEAL — on yoki off; yoqilganda va telefoniya bilan birga ogohlantiriladi', (t) => {
  const telephony = {
    TELEPHONY_API_URL: 'https://t.uz',
    TELEPHONY_WEBHOOK_SECRET: LONG,
  };
  for (const [values, status, message] of [
    [{}, 0, null],
    [{ OPERATOR_PHONE_REVEAL: 'off', ...telephony }, 0, null],
    [{ OPERATOR_PHONE_REVEAL: '' }, 0, null],
    [{ OPERATOR_PHONE_REVEAL: 'on' }, 0, /to‘liq raqamini ko‘radi/],
    [{ OPERATOR_PHONE_REVEAL: 'on', ...telephony }, 0, /telefoniya ulanganda ishlamaydi/],
    [{ OPERATOR_PHONE_REVEAL: 'yes' }, 1, /OPERATOR_PHONE_REVEAL — on yoki off/],
  ]) {
    const result = run(t, values);
    assert.equal(result.status, status, result.stderr);
    if (message) assert.match(result.stderr, message);
    else assert.doesNotMatch(result.stderr, /OPERATOR_PHONE_REVEAL/);
  }
});
