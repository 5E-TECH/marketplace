// BE-75 TC2: oylik mashq skripti — tartib, hisobot, kanal va har holatda tozalash. Baza, RabbitMQ va servislar o'rnida
// `docker` o'rinbosari; nusxaning o'zi, uni ochish va fayllarni MinIO ga tiklash haqiqiy. To'liq mashq (haqiqiy
// konteynerlar) qo'lda: docs/BE-75-ZAXIRA.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  appendFile,
  readdir,
  readFile,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import {
  alertChannel,
  fakeMinio,
  newKey,
  run,
  workspace,
} from './backup-harness.mjs';

/** Zaxira serveri: shifrlangan baza nusxasi va MinIO nusxasi (haqiqiy minio-backup.sh bilan olingan). */
async function setup(t) {
  const s = await workspace(t);
  const source = await fakeMinio(t);
  const target = await fakeMinio(t);
  const channel = await alertChannel(t);
  source.put('marketplace-media', 'private/wholesaler/1/a.pdf', '%PDF-1 kyc');
  source.put('marketplace-media', 'creatives/1/b.mp4', 'video');
  await writeFile(
    join(s.dir, 'app.env'),
    Object.entries({
      ...source.env,
      BACKUP_REMOTE: `backup@zaxira:${s.remote}`,
      BACKUP_AGE_RECIPIENT: s.key.recipient,
    })
      .map(([name, value]) => `${name}='${value}'\n`)
      .join(''),
  );
  const copied = await run('sh', ['scripts/minio-backup.sh'], {
    ...s.env,
    APP_ENV_FILE: join(s.dir, 'app.env'),
  });
  assert.equal(copied.status, 0, copied.stderr);
  // nomi — vaqti: fayllar nusxasidan oldingi (2026) olinadi, keyingisi (deploydan qolgan, 2099) emas
  const dump = 'elchi-marketplace-20260101T000000Z-1.dump.age';
  const later = 'elchi-marketplace-20990101T000000Z-1.dump.age';
  for (const [name, body] of [
    [dump, 'baza dump'],
    [later, 'keyingi dump'],
  ])
    execFileSync('sh', [
      '-c',
      `printf '${body}' | node scripts/backup/age.mjs encrypt ${s.key.recipient} > '${s.remote}/${name}' && cd '${s.remote}' && sha256sum ${name} > ${name}.sha256`,
    ]);

  const restored = join(s.dir, 'restored.dump');
  const fake = join(s.dir, 'docker-fake.sh');
  await writeFile(
    fake,
    `case "$*" in
  *pg_restore*) cat > '${restored}'; exit 0 ;;
  *'config --format json'*) printf '%s' "$FAKE_CONFIG"; exit 0 ;;
  *api/v1/health/readiness*) exit "\${READY_EXIT:-0}" ;;
  *drill-check.mjs*) if [ -n "\${CHECK_FAIL:-}" ]; then echo 'XATO: KYC hujjati fayl zaxirasida yo‘q' >&2; exit 1; fi; echo '- Test buyurtma: №1 ochildi'; exit 0 ;;
  *minio-import.mjs*) export ${Object.entries(target.env)
    .map(([name, value]) => `${name}='${value}'`)
    .join(' ')} ;;
esac
`,
  );
  const config = (internal) => {
    const app = {
      image: 'elchi-marketplace:latest',
      restart: 'unless-stopped',
      depends_on: { postgres: {}, minio: {} },
    };
    return JSON.stringify({
      services: {
        'api-gateway': { ...app, build: { context: '.' } },
        'file-service': app,
        monitor: { ...app, depends_on: { 'api-gateway': {} } },
        caddy: { image: 'caddy:2.10-alpine', depends_on: { minio: {} } },
        postgres: { image: 'postgres:16-alpine', ports: ['5432:5432'] },
        minio: { image: 'minio/minio:latest', restart: 'unless-stopped' },
      },
      networks: { backend: { internal: true }, frontend: { internal } },
      volumes: { minio_data: {} },
    });
  };
  const env = {
    ...s.env,
    DOCKER_FAKE: fake,
    FAKE_CONFIG: config(true),
    BACKUP_DIR: s.remote,
    BACKUP_AGE_IDENTITY_FILE: s.key.file,
    ALERT_WEBHOOK_URL: channel.url,
    RESTORE_READY_ATTEMPTS: '1',
  };
  await writeFile(join(s.dir, 'calls'), '');
  return {
    ...s,
    target,
    dump,
    restored,
    alerts: channel.alerts,
    drill: (extra = {}) =>
      run('sh', ['scripts/restore-drill.sh'], { ...env, ...extra }),
    config: config(true),
    openNetwork: { FAKE_CONFIG: config(false) },
    calls: () => readFile(join(s.dir, 'calls'), 'utf8'),
    report: async () => {
      const names = (await readdir(join(s.remote, 'mashq'))).filter((name) =>
        name.endsWith('.md'),
      );
      return readFile(join(s.remote, 'mashq', names.at(-1)), 'utf8');
    },
  };
}

test('TC2: baza va fayllar tiklanadi, readiness, namuna tekshiriladi → hisobot fayli va kanal; ochiq nusxa qolmaydi', async (t) => {
  const s = await setup(t);
  const result = await s.drill();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(s.restored, 'utf8'), 'baza dump');
  assert.equal(
    s.target.buckets
      .get('marketplace-media')
      .get('private/wholesaler/1/a.pdf')
      .body.toString(),
    '%PDF-1 kyc',
  );
  const report = await s.report();
  assert.match(report, /O‘TDI/);
  for (const part of [
    s.dump,
    '2 ta fayldan 2 tasi tiklandi',
    'Readiness: 200',
    'Test buyurtma: №1 ochildi',
  ])
    assert.ok(report.includes(part), part);
  assert.deepEqual(
    s.alerts.map((alert) => alert.status),
    ['restore_drill_passed'],
  );

  const calls = (await s.calls()).split('\n');
  // nusxada superadmin bor: seeder mashqnikini yaratishi uchun rol tiklangandan keyin, servislardan oldin tushiriladi
  const order = [
    / pg_restore /,
    /-p elchi-mashq .* psql .*UPDATE identity\.users SET role = 'ADMIN' WHERE role = 'SUPERADMIN'$/,
    / up -d --no-build$/,
  ].map((pattern) => calls.findIndex((line) => pattern.test(line)));
  assert.ok(!order.includes(-1), order.join());
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
  assert.match(calls.filter((line) => / down /.test(line)).at(-1), /--volumes/);
  assert.ok(
    calls.every((line) => !/ up /.test(line) || /-p elchi-mashq/.test(line)),
  );
});

test('mashq yiqilsa: kanalga restore_drill_firing, hisobotda sabab, konteyner va volume’lar baribir o‘chiriladi', async (t) => {
  for (const [extra, reason] of [
    [{ CHECK_FAIL: '1' }, /KYC hujjati fayl zaxirasida yo‘q/],
    [{ READY_EXIT: '1' }, /readiness 200 bo‘lmadi/],
  ]) {
    const s = await setup(t);
    const result = await s.drill(extra);
    assert.notEqual(result.status, 0);
    assert.equal(s.alerts.length, 1);
    assert.equal(s.alerts[0].status, 'restore_drill_firing');
    assert.match(s.alerts[0].detail, reason);
    assert.match(await s.report(), /YIQILDI/);
    assert.match((await s.calls()).trim().split('\n').at(-1), /down --volumes/);
  }
});

test('tarmoq internetga ochiq qolsa ilova ko‘tarilmaydi (tiklangan SMS, posilka va to‘lov navbati haqiqiy)', async (t) => {
  const s = await setup(t);
  const result = await s.drill(s.openNetwork);
  assert.notEqual(result.status, 0);
  assert.match(s.alerts[0].detail, /frontend tarmog‘i internetga ochiq/);
  assert.doesNotMatch(await s.calls(), / up /); // baza ham, ilova ham
});

test('kalit yo‘q yoki boshqa kalit, buzilgan yoki eski nusxa — mashq to‘xtaydi va kanalga xabar boradi', async (t) => {
  const s = await setup(t);
  const other = await newKey(s.dir, 'other.txt');
  const failed = async (extra, reason) => {
    const result = await s.drill(extra);
    assert.notEqual(result.status, 0);
    const alert = s.alerts.at(-1);
    assert.equal(alert.status, 'restore_drill_firing');
    assert.match(alert.detail, reason);
  };
  await failed(
    { BACKUP_AGE_IDENTITY_FILE: join(s.dir, 'yoq') },
    /yopiq kalit qo‘yilmagan/,
  );
  await failed({ BACKUP_AGE_IDENTITY_FILE: other.file }, /bu nusxaga mos emas/);

  const old = new Date(Date.now() - 3 * 86_400_000);
  await utimes(join(s.remote, s.dump), old, old);
  await failed({}, /48 soatdan eski/);
  await utimes(join(s.remote, s.dump), new Date(), new Date());

  const blobs = join(s.remote, 'minio/blobs');
  const [first] = (await readdir(blobs, { recursive: true })).filter((name) =>
    name.endsWith('.age'),
  );
  await appendFile(join(blobs, first), 'x');
  await failed({}, /MinIO nusxasi buzilgan/);
  await appendFile(join(s.remote, s.dump), 'x');
  await failed({}, /baza nusxasi buzilgan/);
  assert.equal(s.target.buckets.size, 0);
});

test('mashq compose’i: faqat ilova va uning bazalari; portsiz, qayta yoqilganda ko‘tarilmaydi, nusxani ochadigan konteyner logsiz', async (t) => {
  const s = await setup(t);
  const stack = JSON.parse(
    execFileSync(
      process.execPath,
      ['scripts/backup/drill-stack.mjs', 'elchi-marketplace:latest'],
      { input: s.config },
    ),
  );
  assert.deepEqual(Object.keys(stack.services).sort(), [
    'api-gateway',
    'asbob',
    'file-service',
    'minio',
    'postgres',
  ]);
  for (const service of Object.values(stack.services)) {
    assert.equal(service.restart, 'no');
    assert.ok(!('ports' in service) && !('build' in service));
  }
  assert.deepEqual(stack.services.asbob.logging, { driver: 'none' });
  assert.deepEqual(stack.services.asbob.profiles, ['asbob']);
});

test('docker-compose.restore.yml prod compose’dagi har tarmoqni yopadi (internal: true)', async () => {
  const networks = async (file) => {
    const [, block] = /^networks:\n((?:[ #].*\n|\n)*)/m.exec(
      `${await readFile(file, 'utf8')}\n`,
    );
    return new Map(
      block
        .split(/^(?= {2}\w)/m)
        .map((part) => [/^ {2}([\w-]+):/.exec(part)?.[1], part])
        .filter(([name]) => name),
    );
  };
  const drill = await networks('docker-compose.restore.yml');
  const prod = await networks('docker-compose.prod.yml');
  assert.ok(prod.size > 0);
  for (const name of prod.keys())
    assert.match(drill.get(name) ?? '', /^ {4}internal: true$/m, name);
});
