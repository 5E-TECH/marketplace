import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { alertWebhook, run } from './ops-webhook.mjs';

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'be74-uptime-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Soxta asosiy server; `stop()` — butunlay o'chadi (port yopiladi), `start()` — o'sha portda qaytadi. */
async function mainServer(t) {
  let status = 200;
  let port = 0;
  let server;
  const start = async () => {
    server = createServer((req, res) => {
      res.statusCode = req.url === '/landing' ? 200 : status;
      res.setHeader('connection', 'close');
      res.end('ok');
    });
    await new Promise((done) => server.listen(port, '127.0.0.1', done));
    port = server.address().port;
  };
  const stop = () => new Promise((done) => server.close(done));
  await start();
  t.after(() => server.close());
  return {
    start,
    stop,
    setStatus: (value) => (status = value),
    url: (path) => `http://127.0.0.1:${port}${path}`,
  };
}

test('BE-74 TC2: asosiy server o‘chsa — tashqi tekshiruv ikki maqsad uchun ogohlantiradi, qaytsa yopadi', async (t) => {
  const webhook = await alertWebhook(t);
  const main = await mainServer(t);
  const dir = await tempDir(t);
  Object.assign(process.env, {
    ALERT_WEBHOOK_URL: webhook.url,
    UPTIME_LEAD_URL: main.url('/lead'),
    UPTIME_LANDING_URL: main.url('/landing'),
    UPTIME_DATA_DIR: dir,
    UPTIME_FAILURE_THRESHOLD: '2',
  });
  t.mock.method(console, 'log', () => undefined);
  t.mock.method(console, 'error', () => undefined);
  const { tick } = await import(`../uptime-check.mjs?tc2=${Date.now()}`);
  const statuses = () => webhook.sent.map((alert) => alert.status).sort();

  await tick();
  assert.deepEqual(statuses(), []);

  await main.stop();
  await tick(); // bitta xato — hali xabar yo'q
  assert.deepEqual(statuses(), []);
  webhook.state.fail = true;
  await tick(); // yetkazilmadi — keyingi tekshiruvda qayta
  webhook.state.fail = false;
  await tick();
  await tick(); // takror emas
  assert.deepEqual(statuses(), ['uptime_landing_firing', 'uptime_lead_firing']);
  assert.match(webhook.sent[0].detail, /ECONNREFUSED/);

  await main.start();
  await tick();
  assert.deepEqual(statuses(), [
    'uptime_landing_firing',
    'uptime_landing_resolved',
    'uptime_lead_firing',
    'uptime_lead_resolved',
  ]);

  // server tirik, lekin lid qabul 503 — faqat lid qabul ogohlantirishi
  webhook.sent.length = 0;
  main.setStatus(503);
  await tick();
  await tick();
  assert.deepEqual(statuses(), ['uptime_lead_firing']);
  assert.match(webhook.sent[0].detail, /HTTP 503/);

  const [file] = await readdir(dir);
  assert.match(file, /^uptime-\d{4}-\d{2}\.jsonl$/);
  const lines = (await readFile(join(dir, file), 'utf8')).trim().split('\n');
  assert.equal(lines.length, 16); // 8 tekshiruv × 2 maqsad
});

/** 2026-11: har daqiqada tekshiruv; `down` — shu daqiqalarda lid qabul ishlamagan. */
async function monthLog(dir, down) {
  const start = Date.parse('2026-11-01T00:00:00+05:00');
  const lines = [];
  for (let minute = 0; minute < 30 * 24 * 60; minute += 1) {
    const at = new Date(start + minute * 60_000).toISOString();
    const ok = !down(minute);
    lines.push(
      JSON.stringify({
        at,
        target: 'lead',
        ok,
        ...(!ok && { error: 'HTTP 502' }),
      }),
      JSON.stringify({ at, target: 'landing', ok: true }),
    );
  }
  lines.push('{"at":"2026-11-30T'); // server o'chganda yarim yozilgan qator
  await writeFile(join(dir, 'uptime-2026-11.jsonl'), lines.join('\n'));
}

test('BE-74 TC5: oylik hisobotda lid qabul uptime foizi, uzilishlar va maqsad', async (t) => {
  const webhook = await alertWebhook(t);
  const dir = await tempDir(t);
  const env = {
    ...process.env,
    UPTIME_DATA_DIR: dir,
    ALERT_WEBHOOK_URL: webhook.url,
  };
  const report = (...args) =>
    run('node', [resolve('scripts/uptime-report.mjs'), ...args], { env });

  // 2 uzilish: 40 + 4 daqiqa = 44 / 43200 → 99.898...% — 99.9 dan past, yaxlitlab yashirilmaydi
  await monthLog(dir, (m) => (m >= 600 && m < 640) || (m >= 5000 && m < 5004));
  const { status, stdout } = await report('2026-11', '--send');
  assert.equal(status, 0);
  assert.match(
    stdout,
    /Lid qabul: 99\.898% \(maqsad 99\.9% — BAJARILMADI\); uzilish ~44 daqiqa, 2 marta; tekshiruvlar 43200, qamrov 100\.000%/,
  );
  assert.match(stdout, /2026-11-01 10:00 — ~40 daqiqa: HTTP 502/);
  assert.match(
    stdout,
    /Sotuvchi sahifasi: 100\.000% \(maqsad 99\.9% — bajarildi\)/,
  );
  assert.equal(webhook.sent[0].status, 'uptime_report_below_target');
  assert.match(webhook.sent[0].detail, /Lid qabul: 99\.898%/);

  await monthLog(dir, (m) => m < 43);
  await report('2026-11', '--send');
  assert.equal(webhook.sent[1].status, 'uptime_report');

  // jurnal yo'q (tekshiruv ishlamagan) — «100%» emas
  const empty = await report('2026-10', '--send');
  assert.match(empty.stdout, /Lid qabul: ma’lumot yo‘q/);
  assert.equal(webhook.sent[2].status, 'uptime_report_below_target');
  assert.equal((await report('2026-13')).status, 2);

  // bitta tekshiruv «100%» — lekin maqsad bajarildi deyilmaydi
  await writeFile(
    join(dir, 'uptime-2026-09.jsonl'),
    '{"at":"2026-09-10T00:00:00Z","target":"lead","ok":true}\n',
  );
  const sparse = await report('2026-09', '--send');
  assert.match(
    sparse.stdout,
    /Lid qabul: 100\.000% .*ANIQLANMADI, qamrov past/,
  );
  assert.equal(webhook.sent[3].status, 'uptime_report_below_target');
});

test('BE-74: noto‘g‘ri manzil (docker --env-file qo‘shtirnoqni qoldiradi) — ishga tushmaydi', async () => {
  const { status, stderr } = await run(
    'node',
    [resolve('scripts/uptime-check.mjs')],
    {
      env: {
        ...process.env,
        ALERT_WEBHOOK_URL: '"http://a.test"',
        UPTIME_LEAD_URL: 'http://b.test',
        UPTIME_LANDING_URL: 'http://c.test',
      },
    },
  );
  assert.equal(status, 2);
  assert.match(stderr, /qo‘shtirnoqsiz/);
});
