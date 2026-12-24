import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// BE-26 TC3: Elchi xatolari 5 daqiqada 10 dan oshdi → ogohlantirish; me'yorga qaytdi → «hal bo'ldi». Lid navbati ham.
test('BE-26: ko‘rsatkich ogohlantirishlari bir marta yuboriladi va hal bo‘lganda yopiladi', async (t) => {
  process.env.MONITOR_API_URL = 'http://monitor.test/api/v1/health/readiness';
  process.env.RABBITMQ_MANAGEMENT_URL = '';
  process.env.ALERT_WEBHOOK_URL = 'http://alerts.test';
  process.env.MONITOR_OPS_TOKEN = 'monitor-token-0123456789';
  let ops = {
    elchiApiErrors5m: 11,
    leadQueue: { waiting: 3, oldestMinutes: 4 },
  };
  const sent = [];
  const opsCalls = [];
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (url === process.env.ALERT_WEBHOOK_URL) {
      const body = JSON.parse(options.body);
      sent.push(`${body.status}: ${body.detail}`);
      return { ok: true, status: 200 };
    }
    if (url.endsWith('/health/ops')) {
      opsCalls.push(options.headers?.['x-monitor-token']);
      return { ok: true, json: async () => ({ statusCode: 200, data: ops }) };
    }
    return { ok: true, json: async () => [] };
  });
  const { checkOps } = await import('../health-monitor.mjs');

  await checkOps();
  await checkOps(); // takror — yangi ogohlantirish yo'q
  assert.deepEqual(sent, [
    'elchi_errors_firing: Elchi API xatolari 5 daqiqada 11 (chegara 10)',
  ]);
  assert.deepEqual(opsCalls, [
    'monitor-token-0123456789',
    'monitor-token-0123456789',
  ]);

  ops = { elchiApiErrors5m: 10, leadQueue: { waiting: 25, oldestMinutes: 14 } };
  await checkOps();
  assert.deepEqual(sent.slice(1), [
    'elchi_errors_resolved: Elchi API xatolari me’yorda',
    'lead_queue_firing: Navbatda lid 14 daqiqadan beri qo‘ng‘iroqsiz (kutyapti: 25; chegara 10 daq)',
  ]);

  ops = {
    elchiApiErrors5m: null,
    leadQueue: { waiting: 0, oldestMinutes: null },
  };
  await checkOps();
  assert.deepEqual(sent.slice(3), [
    'lead_queue_resolved: Lid navbati me’yorda',
  ]);
});

test('BE-26: health/ops o‘qilmasa (masalan, noto‘g‘ri token — 404) — chegaradan keyin ogohlantirish, tiklansa yopiladi', async (t) => {
  process.env.MONITOR_API_URL = 'http://monitor2.test/api/v1/health/readiness';
  process.env.MONITOR_FAILURE_THRESHOLD = '2';
  process.env.ALERT_WEBHOOK_URL = 'http://alerts2.test';
  process.env.MONITOR_OPS_TOKEN = 'monitor-token-0123456789';
  let status = 404;
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (url === process.env.ALERT_WEBHOOK_URL) {
      sent.push(JSON.parse(options.body).status);
      return { ok: true, status: 200 };
    }
    if (url.endsWith('/health/ops'))
      return status === 200
        ? {
            ok: true,
            json: async () => ({
              data: {
                elchiApiErrors5m: 0,
                leadQueue: { waiting: 0, oldestMinutes: null },
              },
            }),
          }
        : { ok: false, status };
    return { ok: true, json: async () => [] };
  });
  const { checkOps } = await import(`../health-monitor.mjs?ops=${Date.now()}`);
  await checkOps();
  assert.deepEqual(sent, []);
  await checkOps();
  assert.deepEqual(sent, ['ops_unavailable_firing']);
  status = 200;
  await checkOps();
  assert.deepEqual(sent, [
    'ops_unavailable_firing',
    'ops_unavailable_resolved',
  ]);
});

// BE-36: REDIS_URL berilgan, lekin Redis'ga ulanmagan — ketma-ket chegaradan keyin ogohlantirish; tiklansa yopiladi.
// Redis berilmagan (bitta nusxa) — ogohlantirish yo'q; bitta uzilish (qayta ulanish) — ham yo'q.
test('BE-36: rate limit Redis’siz qolsa ketma-ket chegaradan keyin ogohlantirish, tiklansa yopiladi', async (t) => {
  process.env.MONITOR_API_URL = 'http://monitor3.test/api/v1/health/readiness';
  process.env.ALERT_WEBHOOK_URL = 'http://alerts3.test';
  process.env.MONITOR_OPS_TOKEN = 'monitor-token-0123456789';
  process.env.MONITOR_FAILURE_THRESHOLD = '2';
  const redis = { redisConfigured: true, store: 'redis' };
  const memory = { redisConfigured: true, store: 'memory' };
  let rateLimit = { redisConfigured: false, store: 'memory' };
  let leadRateLimit = { redisConfigured: false, store: 'memory' };
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (url === process.env.ALERT_WEBHOOK_URL) {
      const body = JSON.parse(options.body);
      sent.push(`${body.status}: ${body.detail}`);
      return { ok: true, status: 200 };
    }
    if (url.endsWith('/health/ops'))
      return {
        ok: true,
        json: async () => ({
          data: {
            elchiApiErrors5m: 0,
            leadQueue: { waiting: 0, oldestMinutes: null },
            rateLimit,
            leadRateLimit,
          },
        }),
      };
    return { ok: true, json: async () => [] };
  });
  const { checkOps } = await import(
    `../health-monitor.mjs?redis=${Date.now()}`
  );
  await checkOps();
  await checkOps();
  assert.deepEqual(sent, []);
  // bitta uzilish (masalan Redis qayta ishga tushdi) — ogohlantirish yo'q
  rateLimit = memory;
  await checkOps();
  rateLimit = redis;
  leadRateLimit = redis;
  await checkOps();
  assert.deepEqual(sent, []);
  // ketma-ket 2 marta: gateway va lead-service
  rateLimit = memory;
  leadRateLimit = memory;
  await checkOps();
  await checkOps();
  await checkOps(); // takror — yangi ogohlantirish yo'q
  assert.deepEqual(sent, [
    'rate_limit_redis_firing: Rate limit Redis’ga ulanmagan (gateway, lead-service) — har nusxa o‘z xotirasida sanaydi',
  ]);
  // lead-service javob bermadi (null) — noma'lum: ogohlantirish yopilmaydi
  rateLimit = redis;
  leadRateLimit = null;
  await checkOps();
  assert.equal(sent.length, 1);
  leadRateLimit = redis;
  await checkOps();
  assert.deepEqual(sent.slice(1), [
    'rate_limit_redis_resolved: Rate limit yana Redis’da (umumiy)',
  ]);
});

// BE-74 TC3 (navbatchi): kechki balans tekshiruvida farq → ogohlantirish; tekshiruv o'tmay qolsa ham.
test('BE-74: balans tekshiruvida farq va eskirgan tekshiruv — alohida ogohlantirishlar', async (t) => {
  process.env.MONITOR_API_URL = 'http://monitor4.test/api/v1/health/readiness';
  process.env.ALERT_WEBHOOK_URL = 'http://alerts4.test';
  process.env.MONITOR_OPS_TOKEN = 'monitor-token-0123456789';
  const hoursAgo = (hours) =>
    new Date(Date.now() - hours * 3_600_000).toISOString();
  let balanceCheck = { ok: true, diffAbsTotal: 0, checkedAt: hoursAgo(1) };
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (url === process.env.ALERT_WEBHOOK_URL) {
      const body = JSON.parse(options.body);
      sent.push(`${body.status}: ${body.detail}`);
      return { ok: true, status: 200 };
    }
    return { ok: true, json: async () => ({ data: { balanceCheck } }) };
  });
  t.mock.method(console, 'log', () => undefined);
  const { checkOps } = await import(
    `../health-monitor.mjs?balance=${Date.now()}`
  );
  await checkOps();
  assert.deepEqual(sent, []);

  balanceCheck = { ok: false, diffAbsTotal: 21000, checkedAt: hoursAgo(1) };
  await checkOps();
  await checkOps(); // takror emas
  assert.equal(sent.length, 1);
  assert.match(
    sent[0],
    /^balance_check_firing: Kechki balans tekshiruvida farq 21000 so‘m/,
  );

  // finance javob bermadi — noma'lum: ogohlantirish yopilmaydi
  balanceCheck = null;
  await checkOps();
  assert.equal(sent.length, 1);

  // keyingi kecha ham farq bor (summa boshqa) — yana bitta xabar
  balanceCheck = { ok: false, diffAbsTotal: 5000000, checkedAt: hoursAgo(0) };
  await checkOps();
  await checkOps();
  assert.equal(sent.length, 2);
  assert.match(sent.pop(), /^balance_check_firing: .* 5000000 so‘m/);

  // tekshiruv 27 soatdan beri o'tmagan
  balanceCheck = { ok: true, diffAbsTotal: 0, checkedAt: hoursAgo(27) };
  await checkOps();
  assert.equal(sent[1], 'balance_check_resolved: Balans tekshiruvi: farq 0');
  assert.match(sent[2], /^balance_check_stale_firing: .*26 soatdan beri/);

  balanceCheck = null;
  await checkOps(); // o'qilmadi — ochiq qoladi
  balanceCheck = { ok: true, diffAbsTotal: 0, checkedAt: hoursAgo(0) };
  await checkOps();
  assert.deepEqual(sent.slice(3), [
    'balance_check_stale_resolved: Kechki balans tekshiruvi o‘tdi',
  ]);
});

// BE-74: yangi (bo'sh) bazada birinchi kechagacha soxta xabar yo'q; natija 26 soat o'qilmasa — jim qolmaydi.
test('BE-74: balans tekshiruvi hali o‘tmagan yoki natijasi o‘qilmayapti — 26 soatdan keyin ogohlantirish', async (t) => {
  process.env.MONITOR_API_URL = 'http://monitor6.test/api/v1/health/readiness';
  process.env.ALERT_WEBHOOK_URL = 'http://alerts6.test';
  process.env.MONITOR_OPS_TOKEN = 'monitor-token-0123456789';
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let balanceCheck = { ok: null, diffAbsTotal: 0, checkedAt: null };
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (url === process.env.ALERT_WEBHOOK_URL) {
      sent.push(JSON.parse(options.body).status);
      return { ok: true, status: 200 };
    }
    return { ok: true, json: async () => ({ data: { balanceCheck } }) };
  });
  t.mock.method(console, 'log', () => undefined);
  const { checkOps } = await import(
    `../health-monitor.mjs?stale=${Date.now()}`
  );
  await checkOps();
  t.mock.timers.tick(25 * 3_600_000);
  balanceCheck = null; // finance javob bermayapti
  await checkOps();
  assert.deepEqual(sent, []);
  t.mock.timers.tick(2 * 3_600_000);
  await checkOps();
  assert.deepEqual(sent, ['balance_check_stale_firing']);
});

// BE-74 TC1: Prometheus qoidasi yondi (`firing`) → navbatchiga o'sha kanal orqali; `pending` — hali yo'q.
test('BE-74 TC1: Prometheus ogohlantirishlari webhookka uzatiladi; Prometheus o‘chsa — alohida xabar', async (t) => {
  process.env.MONITOR_API_URL = 'http://monitor5.test/api/v1/health/readiness';
  process.env.ALERT_WEBHOOK_URL = 'http://alerts5.test';
  process.env.MONITOR_PROMETHEUS_URL = 'http://prometheus.test:9090';
  process.env.MONITOR_FAILURE_THRESHOLD = '2';
  t.after(() => delete process.env.MONITOR_PROMETHEUS_URL);
  const rule = (state, monitor, summary) => ({
    state,
    labels: { alertname: 'X', monitor },
    annotations: { summary },
  });
  let alerts = [rule('pending', 'lead_p95', 'POST /leads p95 625ms')];
  let up = true;
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (url === process.env.ALERT_WEBHOOK_URL) {
      const body = JSON.parse(options.body);
      sent.push(`${body.status}: ${body.detail}`);
      return { ok: true, status: 200 };
    }
    assert.equal(url, 'http://prometheus.test:9090/api/v1/alerts');
    if (!up) throw new Error('ECONNREFUSED');
    return { ok: true, json: async () => ({ data: { alerts } }) };
  });
  t.mock.method(console, 'log', () => undefined);
  const { checkPrometheus } = await import(
    `../health-monitor.mjs?prometheus=${Date.now()}`
  );
  await checkPrometheus();
  assert.deepEqual(sent, []);

  alerts = [
    rule('firing', 'lead_p95', 'POST /leads p95 625ms'),
    rule('firing', 'operator_p95', 'GET a p95 2s'),
    rule('firing', 'operator_p95', 'GET b p95 3s'),
  ];
  await checkPrometheus();
  await checkPrometheus(); // takror emas
  assert.deepEqual(sent, [
    'lead_p95_firing: POST /leads p95 625ms',
    'operator_p95_firing: GET a p95 2s; GET b p95 3s',
  ]);

  up = false;
  await checkPrometheus();
  await checkPrometheus();
  assert.equal(sent.length, 3); // ochiq p95 ogohlantirishlari «hal bo'ldi» bo'lmaydi
  assert.match(sent[2], /^prometheus_unavailable_firing/);

  up = true;
  alerts = [rule('firing', 'operator_p95', 'GET a p95 2s')];
  await checkPrometheus();
  assert.deepEqual(sent.slice(3), [
    'prometheus_unavailable_resolved: Prometheus tiklandi',
    'lead_p95_resolved: Lid qabul tezligi me’yorda',
  ]);

  // har qoidaning nomi monitorda bor — aks holda u yonsa ham xabar ketmaydi
  const rules = readFileSync('deploy/monitoring/alert-rules.yml', 'utf8');
  const names = [...rules.matchAll(/^ +monitor: (\w+)$/gm)].map((m) => m[1]);
  assert.equal(names.length, [...rules.matchAll(/- alert:/g)].length);
  sent.length = 0;
  alerts = [];
  await checkPrometheus();
  sent.length = 0;
  alerts = names.map((name) => rule('firing', name, name));
  await checkPrometheus();
  assert.deepEqual(
    sent.sort(),
    names.map((name) => `${name}_firing: ${name}`).sort(),
  );
});
