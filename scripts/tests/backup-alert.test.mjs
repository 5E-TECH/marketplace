import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { alertWebhook, run } from './ops-webhook.mjs';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'be74-backup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  await mkdir(bin);
  await writeFile(
    join(bin, 'docker'),
    `#!/bin/sh
case "$*" in
  *pg_dump*) printf 'test dump'; exit "\${DUMP_EXIT:-0}" ;;
  *pg_restore*) exit "\${RESTORE_EXIT:-0}" ;;
esac
`,
    { mode: 0o700 },
  );
  // disk to'lishi: haqiqiy disk holatiga bog'liq bo'lmasin
  await writeFile(
    join(bin, 'df'),
    `#!/bin/sh
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n'
printf '/dev/x 100 1 1 %s%% %s\\n' "\${DISK_USED:-40}" "$2"
`,
    { mode: 0o700 },
  );
  const webhook = await alertWebhook(t);
  const envFile = join(dir, 'app.env');
  // manzil faqat env faylida — GitHub Actions zaxirasi ham shunday chaqiradi (production-backup.yml)
  await writeFile(
    envFile,
    `DB_USERNAME=test\nDB_NAME=test\nALERT_WEBHOOK_URL="${webhook.url}"  # navbatchi kanali\n`,
  );
  const { ALERT_WEBHOOK_URL: _, ...parentEnv } = process.env;
  const env = {
    ...parentEnv,
    PATH: `${bin}:${process.env.PATH}`,
    HOME: dir,
    APP_ENV_FILE: envFile,
    BACKUP_DIR: join(dir, 'backups'),
    RESTORE_READY_ATTEMPTS: '1',
  };
  const sh = (script, extra = {}) =>
    run('sh', [resolve('scripts', script)], { env: { ...env, ...extra } });
  return { dir, env, sh, webhook };
}

test('BE-74 TC4: zaxira yoki tiklash sinovi yiqilsa — navbatchiga xabar; muvaffaqiyatda jim', async (t) => {
  const { sh, webhook } = await setup(t);
  assert.equal((await sh('db-backup.sh')).status, 0);
  assert.equal((await sh('db-restore-test.sh')).status, 0);
  assert.deepEqual(webhook.sent, []);

  assert.equal((await sh('db-backup.sh', { DUMP_EXIT: '7' })).status, 7);
  assert.equal(webhook.sent.length, 1);
  assert.equal(webhook.sent[0].service, 'elchi-marketplace');
  assert.equal(webhook.sent[0].status, 'backup_failed');
  assert.match(webhook.sent[0].detail, /chiqish kodi 7/);
  assert.ok(Date.parse(webhook.sent[0].timestamp));

  // tashqi serverga yuborilmadi (BACKUP_REMOTE_REQUIRED) ham «olinmadi»
  await sh('db-backup.sh', { BACKUP_REMOTE_REQUIRED: 'on' });
  assert.match(webhook.sent[1].detail, /chiqish kodi 3/);

  assert.notEqual(
    (await sh('db-restore-test.sh', { RESTORE_EXIT: '1' })).status,
    0,
  );
  assert.equal(webhook.sent[2].status, 'restore_test_failed');
  assert.match(webhook.sent[2].detail, /elchi-marketplace-.*\.dump/);
});

test('BE-74: webhook ishlamasa yoki berilmasa ham zaxira xatosi o‘z chiqish kodi bilan qoladi', async (t) => {
  const { dir, sh, webhook } = await setup(t);
  webhook.state.fail = true;
  assert.equal((await sh('db-backup.sh', { DUMP_EXIT: '7' })).status, 7);
  const missing = await sh('db-backup.sh', {
    APP_ENV_FILE: join(dir, 'yoq.env'),
  });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /ALERT_WEBHOOK_URL yo‘q/);
});

test('BE-74: SSH uzilib stderr/stdout yopilsa ham (GitHub Actions zaxirasi) xabar ketadi', async (t) => {
  const { env, webhook } = await setup(t);
  const script = resolve('scripts/db-backup.sh');
  // chiqishni o'qiydigan tomon darhol yopiladi — keyingi har yozish SIGPIPE
  await run(
    'bash',
    ['-c', 'set -o pipefail; (sleep 0.3; sh "$0") 2>&1 | true', script],
    { env: { ...env, DUMP_EXIT: '7' } },
  );
  assert.deepEqual(
    webhook.sent.map((alert) => alert.status),
    ['backup_failed'],
  );
  // dump tayyor, lekin «Backup tayyor» yozishda uzildi: tashqi serverga yuborilmadi — bu ham «olinmadi»
  await run(
    'bash',
    ['-c', 'set -o pipefail; (sleep 0.3; sh "$0") 2>&1 | true', script],
    { env },
  );
  assert.equal(webhook.sent.length, 2);
});

test('BE-74: matndagi qo‘shtirnoq va yangi qator JSON ni buzmaydi', async (t) => {
  const { env, webhook } = await setup(t);
  const detail = 'disk "C:\\data"\nto‘ldi';
  const { status } = await run(
    'sh',
    [resolve('scripts/ops-alert.sh'), 'sinov', detail],
    { env },
  );
  assert.equal(status, 0);
  assert.match(webhook.sent[0].detail, /disk "C:\\data" to‘ldi$/);
});

test('BE-74 TC4: zaxira umuman olinmagan va disk to‘lgan — soatlik tekshiruv bir marta xabar beradi, tuzalsa yopadi', async (t) => {
  const { env, sh, webhook } = await setup(t);
  const statuses = () => webhook.sent.map((alert) => alert.status);

  await sh('ops-host-check.sh'); // zaxira katalogi yo'q
  assert.deepEqual(statuses(), ['backup_stale_firing']);
  await sh('ops-host-check.sh'); // takror emas
  assert.equal(webhook.sent.length, 1);

  await mkdir(env.BACKUP_DIR);
  const dump = join(env.BACKUP_DIR, 'elchi-marketplace-1.dump');
  await writeFile(dump, 'dump');
  await sh('ops-host-check.sh');
  assert.deepEqual(statuses().slice(1), ['backup_stale_resolved']);

  // kechagi 02:15 dagi zaxiradan keyin yangisi yo'q: 27 soat
  const old = new Date(Date.now() - 27 * 3_600_000);
  await utimes(dump, old, old);
  webhook.state.fail = true; // yetkazilmadi — keyingi soatda qayta
  await sh('ops-host-check.sh');
  webhook.state.fail = false;
  await sh('ops-host-check.sh', { DISK_USED: '91' });
  assert.deepEqual(statuses().slice(2), ['disk_firing', 'backup_stale_firing']);
  assert.match(webhook.sent[2].detail, /\/ — 91% \(chegara 85%\)/);

  await sh('ops-host-check.sh', { DISK_USED: '84' });
  assert.deepEqual(statuses().slice(4), ['disk_resolved']);

  // belgi yozib bo'lmasa (disk to'la) ham ikkala tekshiruv o'tadi
  const broken = await sh('ops-host-check.sh', {
    DISK_USED: '100',
    OPS_STATE_DIR: '/proc/yoq',
  });
  assert.equal(broken.status, 0);
  assert.deepEqual(statuses().slice(5), ['disk_firing', 'backup_stale_firing']);
});

test('BE-74, BE-75: zaxira serveridagi shifrlangan nusxa (.dump.age) yangi sanaladi, yarim yuklangani — yo‘q', async (t) => {
  const { env, sh, webhook } = await setup(t);
  const statuses = () => webhook.sent.map((alert) => alert.status);
  await mkdir(env.BACKUP_DIR);
  const encrypted = join(env.BACKUP_DIR, 'elchi-marketplace-1.dump.age');

  await writeFile(`${encrypted}.partial`, 'yarim');
  await sh('ops-host-check.sh');
  assert.deepEqual(statuses(), ['backup_stale_firing']);

  await writeFile(encrypted, 'age');
  await sh('ops-host-check.sh');
  assert.deepEqual(statuses().slice(1), ['backup_stale_resolved']);

  const old = new Date(Date.now() - 27 * 3_600_000);
  await utimes(encrypted, old, old);
  await sh('ops-host-check.sh');
  assert.deepEqual(statuses().slice(2), ['backup_stale_firing']);
});

test('BE-75: MinIO nusxasi 26 soatdan beri yangilanmagan — ogohlantirish (prodda ham, zaxira serverida ham); o‘rnatilmagan bo‘lsa — jim', async (t) => {
  for (const mark of [
    'last-success.json', // prod: minio-backup.sh yozadi
    'snapshots/20261222T232000Z-1.sha256', // zaxira serveri: e'lon qilingan nusxa
  ]) {
    const { env, sh, webhook } = await setup(t);
    const statuses = () =>
      webhook.sent
        .map((alert) => alert.status)
        .filter((status) => status.startsWith('minio'));
    await mkdir(env.BACKUP_DIR);
    await sh('ops-host-check.sh');
    assert.deepEqual(statuses(), []);

    const file = join(env.BACKUP_DIR, 'minio', mark);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, 'x');
    const old = new Date(Date.now() - 27 * 3_600_000);
    await utimes(file, old, old);
    await sh('ops-host-check.sh');
    assert.deepEqual(statuses(), ['minio_backup_stale_firing']);

    await utimes(file, new Date(), new Date());
    await sh('ops-host-check.sh');
    assert.deepEqual(statuses().slice(1), ['minio_backup_stale_resolved']);
  }
});
