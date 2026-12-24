// BE-71: SMS provayderi sozlamasi deploydan oldin tekshiriladi, xabarda qiymat chiqmaydi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const base = {
  DB_PASSWORD: 'db-secret',
  RABBITMQ_PASSWORD: 'rabbit-secret',
  RABBITMQ_URL: 'amqp://marketplace:rabbit-secret@rabbitmq:5672',
  JWT_SECRET: 'jwt-secret-0123456789',
  JWT_REFRESH_SECRET: 'refresh-secret-0123456789',
  INTEGRATION_CREDENTIAL_SECRET: 'integration-secret',
  MINIO_ACCESS_KEY: 'minio-access',
  MINIO_SECRET_KEY: 'minio-secret',
  CORS_ORIGINS: 'https://admin.marketplace.uz',
  ELCHI_PARTNER_API_URL: 'https://api.elchipochta.uz',
  ELCHI_PARTNER_API_KEY: 'elp_test_key',
  DOMAIN: ':80',
};
const callback = {
  ESKIZ_CALLBACK_URL: 'https://api.elchimarket.uz/api/v1/webhooks/sms/eskiz',
  ESKIZ_CALLBACK_SECRET: 'a'.repeat(64),
};
const eskiz = {
  SMS_PROVIDER: 'eskiz',
  ESKIZ_EMAIL: 'sms@elchimarket.uz',
  ESKIZ_PASSWORD: 'maxfiy-parol',
  ...callback,
};

function audit(t, values) {
  const dir = mkdtempSync(join(tmpdir(), 'be71-env-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, '.env.production');
  writeFileSync(
    file,
    Object.entries({ ...base, ...values })
      .map(([key, value]) => `${key}=${value}\n`)
      .join(''),
  );
  const { status, stderr } = spawnSync(
    'sh',
    [resolve('scripts/validate-production-env.sh'), file],
    { encoding: 'utf8', env: { PATH: process.env.PATH } },
  );
  assert.doesNotMatch(stderr, /maxfiy|a{32}/);
  return { status, stderr };
}

test('BE-71: to‘liq Eskiz sozlamasi o‘tadi; ESKIZ_FROM bo‘sh — 4546 haqida ma’lumot', (t) => {
  const result = audit(t, { ...eskiz, ESKIZ_FROM: 'ElchiMarket' });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /SMS o‘chiq|4546/);
  const unnamed = audit(t, { ...eskiz, ESKIZ_PASSWORD: "'maxfiy $x # y'" });
  assert.equal(unnamed.status, 0, unnamed.stderr);
  assert.match(unnamed.stderr, /4546/);
  // qo'shtirnoqdagi bo'shliq va qiymatdan keyingi izoh — joyida
  for (const ESKIZ_FROM of ["'Elchi Uz'", '"Elchi Uz"', 'Elchi # izoh'])
    assert.equal(audit(t, { ...eskiz, ESKIZ_FROM }).status, 0, ESKIZ_FROM);
});

test('BE-71: chala yoki noto‘g‘ri sozlama deployni to‘xtatadi', (t) => {
  for (const [values, name] of [
    [{ SMS_PROVIDER: 'eskis' }, /SMS_PROVIDER — eskiz/],
    [{ SMS_PROVIDER: 'webhook' }, /SMS_WEBHOOK_URL yo‘q/],
    [{ ...eskiz, ESKIZ_EMAIL: '' }, /ESKIZ_EMAIL yo‘q/],
    [{ ...eskiz, ESKIZ_PASSWORD: '""' }, /ESKIZ_PASSWORD yo‘q/],
    [{ ...eskiz, ESKIZ_FROM: 'JudaUzunNom12' }, /ESKIZ_FROM/],
    [{ ...eskiz, ESKIZ_API_URL: 'http://notify.eskiz.uz/api' }, /ESKIZ_API_URL/],
    [{ ...eskiz, ESKIZ_CALLBACK_SECRET: '' }, /ESKIZ_CALLBACK_SECRET/],
    [{ ...eskiz, ESKIZ_CALLBACK_SECRET: 'qisqa' }, /ESKIZ_CALLBACK_SECRET/],
    [{ ...eskiz, ESKIZ_CALLBACK_URL: '' }, /ESKIZ_CALLBACK_URL/],
    [
      {
        ...eskiz,
        ESKIZ_CALLBACK_URL:
          'https://api.marketplace.example.com/api/v1/webhooks/sms/eskiz',
      },
      /namuna domen/,
    ],
    // fayl shell bilan ham o'qiladi (`. ./.env.production`)
    [{ ...eskiz, ESKIZ_FROM: 'Elchi Uz' }, /ESKIZ_FROM da maxsus belgi/],
    [{ ...eskiz, ESKIZ_PASSWORD: 'maxfiy;ls' }, /ESKIZ_PASSWORD da maxsus/],
    [{ ...eskiz, ESKIZ_PASSWORD: 'maxfiy$x' }, /ESKIZ_PASSWORD da maxsus/],
    [{ ...eskiz, ESKIZ_PASSWORD: '"maxfiy$x"' }, /ESKIZ_PASSWORD da maxsus/],
    [
      {
        ...eskiz,
        ESKIZ_CALLBACK_URL: `${callback.ESKIZ_CALLBACK_URL}/${callback.ESKIZ_CALLBACK_SECRET}`,
      },
      /sirsiz/,
    ],
  ]) {
    const result = audit(t, values);
    assert.notEqual(result.status, 0, JSON.stringify(values));
    assert.match(result.stderr, name);
  }
});

test('BE-71: SMS o‘chiq yoki holat so‘ralmaydi — deploy to‘xtamaydi, ogohlantiriladi', (t) => {
  for (const [values, warning] of [
    [{}, /SMS o‘chiq/],
    [{ SMS_PROVIDER: 'stub', SMS_WEBHOOK_URL: 'https://a.uz/sms' }, /SMS o‘chiq/],
    [
      { ...eskiz, ESKIZ_CALLBACK_URL: '', ESKIZ_CALLBACK_SECRET: '' },
      /yetgan-yetmagani bilinmaydi/,
    ],
  ]) {
    const result = audit(t, values);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, warning);
  }
  const webhook = audit(t, { SMS_WEBHOOK_URL: 'https://a.uz/sms' });
  assert.equal(webhook.status, 0, webhook.stderr);
  assert.doesNotMatch(webhook.stderr, /SMS o‘chiq/);
});

test('BE-136: «Qaytganda xabar bering» SMS siz yoqilmaydi, qiymati on yoki off', (t) => {
  for (const [values, status] of [
    [{}, 0],
    [{ BACK_IN_STOCK_SMS_ENABLED: 'off' }, 0],
    [{ BACK_IN_STOCK_SMS_ENABLED: 'on' }, 1],
    [{ BACK_IN_STOCK_SMS_ENABLED: 'on', SMS_PROVIDER: 'stub' }, 1],
    [{ BACK_IN_STOCK_SMS_ENABLED: 'yes', ...eskiz }, 1],
    [{ BACK_IN_STOCK_SMS_ENABLED: 'on', ...eskiz }, 0],
    [
      { BACK_IN_STOCK_SMS_ENABLED: 'on', SMS_WEBHOOK_URL: 'https://a.uz/sms' },
      0,
    ],
  ]) {
    const result = audit(t, values);
    assert.equal(
      result.status,
      status,
      `${JSON.stringify(Object.keys(values))}: ${result.stderr}`,
    );
    if (status) assert.match(result.stderr, /BACK_IN_STOCK_SMS_ENABLED/);
  }
});

test('BE-140: SMS_LOGIN — on yoki off; SMS provayderisiz yoqiq bo‘lsa ogohlantiriladi', (t) => {
  for (const [values, status, message] of [
    [{}, 0, /SMS_LOGIN esa yoqiq/],
    [{ SMS_LOGIN: 'on', SMS_PROVIDER: 'stub' }, 0, /SMS_LOGIN esa yoqiq/],
    [{ SMS_LOGIN: 'on', ...eskiz }, 0, null],
    [{ SMS_LOGIN: 'off' }, 0, null],
    [{ SMS_LOGIN: 'yes', ...eskiz }, 1, /SMS_LOGIN — on yoki off/],
  ]) {
    const result = audit(t, values);
    assert.equal(result.status, status, result.stderr);
    if (message) assert.match(result.stderr, message);
    else assert.doesNotMatch(result.stderr, /SMS_LOGIN/);
  }
});

test('BE-109: reklama SMS i SMS va havolalarsiz yoqilmaydi, qiymati on yoki off', (t) => {
  const links = {
    REPEAT_OFFER_URL: 'https://elchimarket.uz/taklif',
    MARKETING_UNSUBSCRIBE_URL: 'https://elchimarket.uz/obuna/chiqish',
    MARKETING_UNSUBSCRIBE_SECRET: 'b'.repeat(40),
  };
  const on = { CUSTOMER_MARKETING_SMS_ENABLED: 'on' };
  for (const [values, status] of [
    [{ CUSTOMER_MARKETING_SMS_ENABLED: 'off' }, 0],
    [{ CUSTOMER_MARKETING_SMS_ENABLED: 'yes', ...links, ...eskiz }, 1],
    [{ ...on, ...links }, 1],
    [{ ...on, ...eskiz }, 1],
    [{ ...on, ...links, ...eskiz, REPEAT_OFFER_URL: '' }, 1],
    [{ ...on, ...links, ...eskiz }, 0],
  ]) {
    const result = audit(t, values);
    assert.equal(
      result.status,
      status,
      `${JSON.stringify(Object.keys(values))}: ${result.stderr}`,
    );
    if (status) assert.match(result.stderr, /CUSTOMER_MARKETING_SMS_ENABLED/);
  }
});

test('BE-71: namuna env dagi callback manzili gateway yo‘liga mos, kalitlar bo‘sh', () => {
  const example = readFileSync('.env.production.example', 'utf8');
  assert.match(example, /^# ESKIZ_PASSWORD=$/m);
  assert.match(example, /^# ESKIZ_CALLBACK_SECRET=$/m);
  const path = /^# ESKIZ_CALLBACK_URL=https:\/\/[^/]+\/api\/v1\/(\S+)$/m.exec(
    example,
  )?.[1];
  assert.match(
    readFileSync(
      'apps/api-gateway/src/webhooks/eskiz-sms-webhook.controller.ts',
      'utf8',
    ),
    new RegExp(`@Controller\\('${path}'\\)`),
  );
});
