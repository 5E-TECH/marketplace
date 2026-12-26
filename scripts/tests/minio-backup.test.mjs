// BE-75: MinIO fayllarining kunlik zaxirasi — TC1 (checksum), TC3 (ogohlantirish), TC4 (kalitsiz ochilmaydi).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  access,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { TEMPORARY_FOLDERS, readManifest } from '../backup/minio-store.mjs';
import {
  alertChannel,
  fakeMinio,
  newKey,
  run,
  workspace,
} from './backup-harness.mjs';

const KYC = 'private/wholesaler/7/5dd176a8-fa51-47d3-b319-8c61d8f8f710.pdf';
const kycBody = Buffer.from('%PDF-1.4 PASPORT AB1234567 '.repeat(5000));
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

async function setup(t, overrides = {}) {
  const space = await workspace(t);
  const minio = await fakeMinio(t);
  const channel = await alertChannel(t);
  minio.put('marketplace-media', KYC, kycBody, {
    'content-type': 'application/pdf',
    'x-amz-meta-elchi-name': 'cGFzcG9ydA',
  });
  minio.put('marketplace-media', 'creatives/1/video.mp4', 'video', {
    'content-type': 'video/mp4',
  });
  minio.put('marketplace-media', 'products/bo‘sh joy & belgi.jpg', '');
  minio.put('call-recordings', '2026/1.enc', 'ELCR yozuv');
  // 1 kunda o'chadigan, tasdiqlanmagan yuklama
  minio.put('marketplace-media', 'private-uploads/7/vaqtincha.pdf', 'x');
  const values = {
    ...minio.env,
    BACKUP_REMOTE: `backup@zaxira:${space.remote}`,
    BACKUP_AGE_RECIPIENT: space.key.recipient,
    ALERT_WEBHOOK_URL: channel.url,
    ...overrides,
  };
  await writeFile(
    join(space.dir, 'app.env'),
    Object.entries(values)
      .map(([name, value]) => `${name}='${value}'\n`)
      .join(''),
  );
  const env = { ...space.env, APP_ENV_FILE: join(space.dir, 'app.env') };
  const store = join(space.remote, 'minio');
  return {
    ...space,
    minio,
    alerts: channel.alerts,
    store,
    backup: (extra = {}, ...args) =>
      run('sh', ['scripts/minio-backup.sh', ...args], { ...env, ...extra }),
    snapshots: async () =>
      (await readdir(join(store, 'snapshots')).catch(() => []))
        .filter((name) => name.endsWith('.sha256'))
        .map((name) => name.replace('.sha256', ''))
        .sort(),
    blobs: async () =>
      (
        await readdir(join(store, 'blobs'), {
          recursive: true,
          withFileTypes: true,
        })
      )
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name)),
    success: async () =>
      JSON.parse(
        await readFile(
          join(space.dir, 'backups/minio/last-success.json'),
          'utf8',
        ),
      ),
  };
}

test('TC1: yuklangan KYC fayli zaxirada, checksum mos; ikkinchi kuni faqat yangi fayl ketadi; tiklanganda aynan o‘zi', async (t) => {
  const s = await setup(t);
  const first = await s.backup();
  assert.equal(first.status, 0, first.stderr);
  const [snapshot] = await s.snapshots();

  // zaxira serverida, kalitsiz: har fayl butun
  execFileSync('sha256sum', ['-c', `snapshots/${snapshot}.sha256`], {
    cwd: s.store,
  });
  // kalit bilan: ro'yxatda KYC ning asl SHA-256 i; vaqtinchalik yuklama yo'q; hamma bucket bor
  const manifest = await readManifest(s.store, snapshot, [s.key.identity]);
  const kyc = manifest.find((entry) => entry.key === KYC);
  assert.equal(kyc.sha256, sha256(kycBody));
  assert.deepEqual(
    manifest.map((entry) => `${entry.bucket}/${entry.key}`).sort(),
    [
      'call-recordings/2026/1.enc',
      'marketplace-media/creatives/1/video.mp4',
      `marketplace-media/${KYC}`,
      'marketplace-media/products/bo‘sh joy & belgi.jpg',
    ].sort(),
  );

  s.minio.put('marketplace-media', 'products/yangi.jpg', 'yangi');
  assert.equal((await s.backup()).status, 0);
  const second = await s.success();
  assert.deepEqual([second.objects, second.sent], [5, 1]);
  assert.equal((await s.snapshots()).length, 2);
  assert.deepEqual(s.alerts, []);

  // boshqa (bo'sh) MinIO ga tiklash
  const target = await fakeMinio(t);
  const restore = (...args) =>
    run(
      process.execPath,
      [
        'scripts/backup/minio-import.mjs',
        s.store,
        second.snapshot,
        s.key.file,
        ...args,
      ],
      { ...process.env, ...target.env },
    );
  const restored = await restore();
  assert.equal(restored.status, 0, restored.stderr);
  const file = target.buckets.get('marketplace-media').get(KYC);
  assert.ok(file.body.equals(kycBody));
  assert.equal(file.headers['content-type'], 'application/pdf');
  assert.equal(file.headers['x-amz-meta-elchi-name'], 'cGFzcG9ydA');
  assert.equal(target.buckets.get('marketplace-media').size, 4);
  assert.equal(target.buckets.get('call-recordings').size, 1);

  // bor faylga tegilmaydi; --only — bitta papka
  target.put('marketplace-media', KYC, 'yangiroq');
  assert.match((await restore()).stdout, /0 tasi tiklandi.*oldindan bor: 5/);
  const only = await restore(
    '--only',
    'marketplace-media/private/wholesaler/7/',
    '--overwrite',
  );
  assert.match(only.stdout, /1 ta fayldan 1 tasi tiklandi/);
  assert.ok(
    target.buckets.get('marketplace-media').get(KYC).body.equals(kycBody),
  );
});

test('TC4: zaxira serveridagi nusxani kalitsiz yoki boshqa kalit bilan ochib bo‘lmaydi; nomlar ham ko‘rinmaydi', async (t) => {
  const s = await setup(t);
  assert.equal((await s.backup()).status, 0);
  const [snapshot] = await s.snapshots();
  const files = [
    ...(await s.blobs()),
    join(s.store, `snapshots/${snapshot}.manifest.age`),
    join(s.store, `snapshots/${snapshot}.sha256`),
  ];
  for (const file of files) {
    const bytes = await readFile(file);
    for (const secret of ['PASPORT', 'private/wholesaler', 'elchi-name'])
      assert.ok(!bytes.includes(secret), `${file}: ${secret} ochiq turibdi`);
  }

  const other = await newKey(s.dir, 'other.txt');
  const target = await fakeMinio(t);
  for (const identity of [other.file, join(s.dir, 'yoq.txt')]) {
    const result = await run(
      process.execPath,
      ['scripts/backup/minio-import.mjs', s.store, snapshot, identity],
      { ...process.env, ...target.env },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /kalit/);
  }
  assert.equal(target.buckets.size, 0);
});

test('shifrsiz yuborilmaydi: ochiq kalit yo‘q yoki o‘rniga yopiq kalit qo‘yilgan — nusxa yo‘q, kalit xabarga chiqmaydi', async (t) => {
  const missing = await setup(t, { BACKUP_AGE_RECIPIENT: '' });
  const refused = await missing.backup();
  assert.equal(refused.status, 2);
  await assert.rejects(access(join(missing.dir, 'calls'))); // docker ham, ssh ham chaqirilmagan
  assert.match(missing.alerts[0].detail, /BACKUP_AGE_RECIPIENT/);

  const s = await setup(t);
  const env = join(s.dir, 'app.env');
  await writeFile(
    env,
    (await readFile(env, 'utf8')).replace(s.key.recipient, s.key.identity),
  );
  const leaked = await s.backup();
  assert.notEqual(leaked.status, 0);
  assert.deepEqual(await s.snapshots(), []);
  assert.ok(
    !`${leaked.stdout}${leaked.stderr}${JSON.stringify(s.alerts)}`.includes(
      s.key.identity,
    ),
  );
});

test('TC3: MinIO nusxasi yiqildi → kanalga minio_backup_firing, nusxa e’lon qilinmaydi; tuzalgach — resolved (bir marta)', async (t) => {
  const s = await setup(t);
  const env = join(s.dir, 'app.env');
  const good = await readFile(env, 'utf8');
  await writeFile(env, good.replace(s.minio.env.MINIO_PORT, '1'));
  const failed = await s.backup();
  assert.notEqual(failed.status, 0);
  assert.deepEqual(await s.snapshots(), []);
  assert.equal(s.alerts.length, 1);
  assert.deepEqual(Object.keys(s.alerts[0]), [
    'service',
    'status',
    'detail',
    'timestamp',
  ]);
  assert.equal(s.alerts[0].service, 'elchi-marketplace');
  assert.equal(s.alerts[0].status, 'minio_backup_firing');
  assert.match(s.alerts[0].detail, /nusxalash.*ECONNREFUSED/);

  await writeFile(env, good);
  // zaxira serveriga ulanib bo'lmasa ham
  assert.equal((await s.backup({ SSH_FAIL: '1' })).status, 255);
  assert.match(s.alerts[1].detail, /zaxira serveriga ulanish/);

  assert.equal((await s.backup()).status, 0);
  assert.equal((await s.backup()).status, 0);
  assert.deepEqual(
    s.alerts.map((alert) => alert.status),
    ['minio_backup_firing', 'minio_backup_firing', 'minio_backup_resolved'],
  );
});

test('yuklash uzilsa nusxa e’lon qilinmaydi, yetib borgan fayllar qayta yuborilmaydi', async (t) => {
  const s = await setup(t);
  const cut = await s.backup({ SSH_CUT: '3000' }); // birinchi fayl(lar) yetadi, KYC yarmida uziladi
  assert.notEqual(cut.status, 0);
  assert.deepEqual(await s.snapshots(), []);
  assert.equal(s.alerts[0].status, 'minio_backup_firing');

  const again = await s.backup();
  assert.equal(again.status, 0, again.stderr);
  const { objects, sent } = await s.success();
  assert.equal(objects, 4);
  assert.ok(sent < objects, `qayta yuborildi: ${sent}`);
  const [snapshot] = await s.snapshots();
  execFileSync('sha256sum', ['-c', `snapshots/${snapshot}.sha256`], {
    cwd: s.store,
  });
});

test('zaxira serverida tekshiruvning o‘zi yiqilsa (disk to‘la) yarim fayl «bor» bo‘lib qolmaydi', async (t) => {
  const s = await setup(t);
  // yarim yuklangan blob o'z nomi bilan turibdi va checksum hisoblab bo'lmayapti
  const failed = await s.backup({ SSH_CUT: '20000', SHA_FAIL: '1' });
  assert.notEqual(failed.status, 0);
  assert.equal(s.alerts[0].status, 'minio_backup_firing');
  assert.deepEqual(await s.blobs(), []);
  assert.deepEqual(await s.snapshots(), []);

  const again = await s.backup();
  assert.equal(again.status, 0, again.stderr);
  const [snapshot] = await s.snapshots();
  execFileSync('sha256sum', ['-c', `snapshots/${snapshot}.sha256`], {
    cwd: s.store,
  });
});

test('eksport konteyneri: logsiz (nusxa prod diskiga yozilmasin), nomli va oqim uzilsa ham o‘chiriladi', async (t) => {
  const s = await setup(t);
  await s.backup({ SSH_CUT: '3000' });
  const calls = (await readFile(join(s.dir, 'calls'), 'utf8')).split('\n');
  const runs = calls.filter((line) => / run /.test(line));
  assert.equal(runs.length, 1);
  assert.match(
    runs[0],
    /-f \S+compose\.no-log\.yml run --rm --name elchi-minio-backup /,
  );
  assert.match(
    await readFile('scripts/backup/compose.no-log.yml', 'utf8'),
    /^ {2}file-service:\n {4}logging:\n {6}driver: none$/m,
  );
  assert.ok(
    calls.lastIndexOf('rm -f elchi-minio-backup') > calls.indexOf(runs[0]),
  );
});

test('zaxira serverida yo‘qolgan fayl keyingi nusxada qayta yuboriladi', async (t) => {
  const s = await setup(t);
  assert.equal((await s.backup()).status, 0);
  await rm((await s.blobs())[0]);
  assert.equal((await s.backup()).status, 0);
  assert.equal((await s.success()).sent, 1);
});

test('saqlash muddati: eski nusxa va faqat unda bor fayl o‘chadi, qolgani va oxirgi nusxa turadi', async (t) => {
  const s = await setup(t, { BACKUP_REMOTE_KEEP_DAYS: '30' });
  assert.equal((await s.backup()).status, 0);
  const [old] = await s.snapshots();
  assert.equal((await s.blobs()).length, 4);
  s.minio.buckets.get('marketplace-media').delete('creatives/1/video.mp4');

  const age = (days) => new Date(Date.now() - days * 86_400_000);
  const list = join(s.store, `snapshots/${old}.sha256`);
  await utimes(list, age(29), age(29));
  assert.equal((await s.backup()).status, 0);
  assert.equal((await s.snapshots()).length, 2);
  assert.equal((await s.blobs()).length, 4);

  await utimes(list, age(32), age(32));
  assert.equal((await s.backup()).status, 0);
  const left = await s.snapshots();
  assert.equal(left.length, 2);
  assert.ok(!left.includes(old));
  assert.equal((await s.blobs()).length, 3); // o'chirilgan video ham ketdi
  assert.equal(
    (await readdir(join(s.store, 'snapshots'))).length,
    left.length * 2,
  );
});

test('fayllar to‘satdan yarmidan ko‘p kamaysa nusxa olinmaydi (eski nusxalar o‘chib ketmasin); --allow-shrink — olinadi', async (t) => {
  const s = await setup(t);
  assert.equal((await s.backup()).status, 0);
  s.minio.buckets.get('marketplace-media').clear();
  const refused = await s.backup();
  assert.notEqual(refused.status, 0);
  assert.match(s.alerts[0].detail, /1 ta fayl, oldingi nusxada 4 ta/);
  assert.equal((await s.snapshots()).length, 1);
  const allowed = await s.backup({}, '--allow-shrink');
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal((await s.success()).objects, 1);
});

test('kalit almashsa hamma fayl qayta shifrlanadi; ikkita ochiq kalit — har biri bilan ochiladi', async (t) => {
  const s = await setup(t);
  assert.equal((await s.backup()).status, 0);
  const next = await newKey(s.dir, 'next.txt');
  const env = join(s.dir, 'app.env');
  await writeFile(
    env,
    (await readFile(env, 'utf8')).replace(
      s.key.recipient,
      `${s.key.recipient},${next.recipient}`,
    ),
  );
  assert.equal((await s.backup()).status, 0);
  const { snapshot, sent } = await s.success();
  assert.equal(sent, 4);
  for (const identity of [s.key.identity, next.identity])
    assert.equal((await readManifest(s.store, snapshot, [identity])).length, 4);
});

test('zaxiraga olinmaydigan papkalar — aynan 1 kunda o‘chadigan yuklama papkalari (file-service lifecycle)', async () => {
  const [service, creative, academy] = await Promise.all(
    [
      'apps/file-service/src/creative-file.service.ts',
      'libs/common/src/dto/creative.dto.ts',
      'libs/common/src/dto/academy.dto.ts',
    ].map((file) => readFile(file, 'utf8')),
  );
  const [, rules] = /UPLOAD_EXPIRY_RULES = \[([\s\S]*?)\n\]/.exec(service);
  // qiymat — matn yoki dto dagi konstanta
  const folders = [...rules.matchAll(/prefix: (?:'([^']+)'|(\w+))/g)].map(
    ([, value, name]) =>
      value ?? new RegExp(`${name} = '([^']+)'`).exec(creative + academy)?.[1],
  );
  assert.deepEqual(folders.sort(), [...TEMPORARY_FOLDERS].sort());
});
