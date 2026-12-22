// BE-112: WAL arxivini yuborish, uzluksizlik, asosiy nusxa va ogohlantirishlar (Postgres va Docker o'rnida o'rinbosar;
// haqiqiy Postgres bilan — wal-pitr.test.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { CLUSTER, read, run, workspace } from './wal-harness.mjs';

const hex = (n) => n.toString(16).toUpperCase().padStart(8, '0');
/** n-segment nomi: 0x1FF → …00000001000000FF */
const segment = (n, timeline = 1) =>
  hex(timeline) + hex(Math.floor(n / 256)) + hex(n % 256);
const minutesAgo = (n) => new Date(Date.now() - n * 60_000);

async function setup(t) {
  const w = await workspace(t);
  const spool = join(w.dir, 'navbat');
  await mkdir(spool);
  await w.tool('chown', 'exit 0\n');
  const fake = join(w.dir, 'fake.sh');
  await writeFile(
    fake,
    `case "$*" in
  *pg_basebackup*)
    printf 'MIJOZ BAZASI'
    if [ -n "\${BASE_FAIL:-}" ]; then exit 1; fi ;;
  *' psql '*)
    for sql in "$@"; do :; done
    case "$sql" in
      *system_identifier*) if [ -n "\${PG_DOWN:-}" ]; then exit 2; fi; cat '${w.dir}/info' ;;
      *pg_current_wal_lsn*) cat '${w.dir}/from' ;;
      *pg_switch_wal*) cat '${w.dir}/to' ;;
      *to_char*) date -u +%Y%m%dT%H%M%SZ ;;
    esac ;;
  *' sh -c '*)
    while [ "$1" != -c ]; do shift; done
    exec sh "$@" ;;
esac
`,
  );
  const info = (cluster = CLUSTER, rest = 'on|300|-') =>
    writeFile(join(w.dir, 'info'), `${cluster}|${rest}\n`);
  await info();
  const env = { ...w.env, DOCKER_FAKE: fake, WAL_SPOOL_DIR: spool };
  const wal = (command, extra = {}) =>
    run('sh', ['scripts/wal-archive.sh', ...command.split(' ')], {
      ...env,
      ...extra,
    });
  /** Postgres bergan segmentlar navbatda */
  const queue = async (numbers, closed = new Date()) => {
    for (const n of numbers) {
      const file = join(spool, `${segment(n)}.gz`);
      await writeFile(file, gzipSync(`MIJOZ WAL ${n}`));
      await utimes(file, closed, closed);
    }
  };
  /** asosiy nusxa olinadigan oraliq: boshlangan va tugagan paytdagi segment */
  const range = async (from, to) => {
    await writeFile(join(w.dir, 'from'), `${segment(from)}\n`);
    await writeFile(join(w.dir, 'to'), `${segment(to)}\n`);
  };
  const archived = (kind = 'segments', cluster = CLUSTER) =>
    readdir(join(w.remote, 'wal', cluster, kind)).then((names) => names.sort());
  const queued = () =>
    readdir(spool).then((names) => names.filter((n) => n.endsWith('.gz')));
  const state = join(w.env.BACKUP_DIR, 'wal');
  return { ...w, spool, info, wal, queue, range, archived, queued, state };
}

test('BE-112 TC1: segmentlar shifrlanib boradi, qabul qilingani navbatdan o‘chadi, zanjir uzluksiz (…FF dan keyin ham)', async (t) => {
  const { remote, wal, queue, range, archived, queued, statuses } =
    await setup(t);
  // 20 ta segment — ikki oqim (16 + 4); 0xFF dan keyingi raqam — keyingi «log»
  const numbers = Array.from({ length: 20 }, (_, i) => 0xf5 + i);
  const closed = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
  await queue(numbers, closed);
  await range(0xf5, 0xf6);
  const base = await wal('base');
  assert.equal(base.status, 0, base.stderr);
  assert.match(base.stdout, /Asosiy nusxa tayyor/);
  assert.deepEqual(
    await archived(),
    numbers.map((n) => `${segment(n)}.gz.age`),
  );
  assert.deepEqual(await queued(), []);
  const file = join(
    remote,
    'wal',
    CLUSTER,
    'segments',
    `${segment(256)}.gz.age`,
  );
  assert.equal((await stat(file)).mtimeMs, closed.getTime());
  const [name] = await archived('base');
  for (const path of [`segments/${segment(256)}.gz.age`, `base/${name}`])
    assert.ok(
      !(await read(remote, 'wal', CLUSTER, path)).includes('MIJOZ'),
      `${path} ochiq ketdi`,
    );
  const status = await wal('status');
  assert.match(status.stdout, /Uzluksiz: ha/);
  assert.match(status.stdout, /oxirgi 6\d soniya yo‘qoladi/);
  assert.deepEqual(statuses(), []);
});

test('BE-112 TC3: arxiv to‘xtadi — bitta uzilish jim, chegaradan keyin bitta ogohlantirish, WAL saqlanadi, tuzalsa yopiladi', async (t) => {
  const { wal, queue, queued, alerts, statuses, state } = await setup(t);
  await queue([1]);
  assert.equal((await wal('ship')).status, 0);
  await queue([2]);
  const down = { SSH_FAIL: '1' };
  assert.equal((await wal('ship', down)).status, 4);
  assert.deepEqual(statuses(), []); // oxirgi WAL hali yangi

  const age = (minutes) =>
    writeFile(
      join(state, 'newest'),
      `${Math.floor(minutesAgo(minutes) / 1000)}\n`,
    );
  await age(21);
  await wal('ship', down);
  assert.equal(alerts[0].service, 'elchi-marketplace');
  assert.match(alerts[0].detail, /21 daqiqa oldingi \(chegara 20\)/);
  assert.match(alerts[0].detail, /zaxira serveriga ulanib bo‘lmadi \(SSH\)/);
  await wal('ship', down); // takror emas
  assert.deepEqual(statuses(), ['wal_archive_firing']);
  assert.deepEqual(await queued(), [`${segment(2)}.gz`]);

  assert.equal((await wal('ship')).status, 0);
  assert.deepEqual(statuses(), ['wal_archive_resolved']);
  assert.deepEqual(await queued(), []);

  // zaxira serveri joyida, lekin Postgres WAL bermayapti yoki umuman o'chiq
  await age(30);
  const silent = await wal('ship', { PG_DOWN: '1' });
  assert.equal(silent.status, 3);
  assert.match(alerts[0].detail, /bazaga so‘rov o‘tmadi/);
});

test('BE-112 TC3: archive_command xato berayotgan bo‘lsa — sababi ogohlantirishda; disk to‘lib holat fayli bo‘sh qolsa ham xabar ketadi', async (t) => {
  const { info, wal, queue, remote, alerts, state } = await setup(t);
  await queue([1], minutesAgo(25));
  await info(CLUSTER, `on|300|${segment(2)}`);
  await wal('ship');
  assert.match(
    alerts[0].detail,
    new RegExp(`navbatga yozolmayapti \\(${segment(2)}`),
  );

  alerts.length = 0;
  await writeFile(join(state, 'newest'), '');
  await utimes(join(state, 'since'), minutesAgo(90), minutesAgo(90));
  await rm(join(state, 'wal_archive.open'));
  await wal('ship', { SSH_FAIL: '1' });
  assert.match(alerts[0].detail, /9\d daqiqa oldingi/);
  assert.ok((await readdir(join(remote, 'wal', CLUSTER))).length);
});

test('BE-112: oqim o‘rtada uzilsa yoki shifrlash yiqilsa — hech narsa qabul qilinmaydi va navbatdan o‘chmaydi', async (t) => {
  const { wal, queue, queued, archived } = await setup(t);
  await queue([1, 2, 3]);
  const cut = await wal('ship', { SSH_CUT: '1500' });
  assert.equal(cut.status, 4);
  assert.match(cut.stderr, /oqimi uzildi|oxirigacha kelmadi/);
  assert.deepEqual(await archived(), []);
  const closed = await wal('ship', { APP_FAIL: '1' });
  assert.equal(closed.status, 4);
  assert.match(closed.stderr, /WAL yuborilmadi .*shifrlash 1/);
  assert.equal((await queued()).length, 3);
  assert.equal((await wal('ship')).status, 0);
  assert.equal((await archived()).length, 3);
});

test('BE-112: Postgres segment tashlagan — darhol ogohlantirish, yangi asosiy nusxa o‘zi olinadi, keyin yopiladi', async (t) => {
  const { spool, wal, queue, range, archived, alerts, statuses } =
    await setup(t);
  await queue([1, 2]);
  await range(1, 2);
  await wal('base');
  assert.match((await wal('base')).stdout, /Yangi asosiy nusxa kerak emas/);

  await writeFile(
    join(spool, 'dropped'),
    `2026-12-22T09:00:00Z ${segment(3)} diskda 900 MB joy qoldi\n`,
  );
  await queue([4]);
  await wal('ship');
  assert.match(alerts[0].detail, /Postgres to‘xtamasligi uchun .* 900 MB/);
  assert.deepEqual(statuses(), ['wal_gap_firing']);
  assert.match(
    (await wal('status')).stdout,
    new RegExp(`YO‘Q — ${segment(3)}`),
  );
  await wal('ship');
  assert.deepEqual(statuses(), []);

  await queue([5, 6]);
  await range(5, 6);
  await new Promise((done) => setTimeout(done, 1100)); // nusxa nomi — soniyagacha
  const base = await wal('base');
  assert.match(base.stdout, /Asosiy nusxa tayyor/, base.stderr);
  await wal('ship');
  assert.deepEqual(statuses(), ['wal_gap_resolved']);
  assert.match((await wal('status')).stdout, /Uzluksiz: ha/);
  // uzilishdan oldingi vaqtga hali ham tiklash mumkin
  assert.equal((await archived('base')).length, 2);
});

test('BE-112: kerakli WAL i to‘liq bo‘lmagan yoki yarim asosiy nusxa e’lon qilinmaydi; 1 soat qayta urinilmaydi', async (t) => {
  const { wal, queue, range, archived } = await setup(t);
  await queue([1, 2, 4]); // 3 — tashlangan
  await range(1, 4);
  const hole = await wal('base');
  assert.equal(hole.status, 5);
  assert.match(hole.stderr, new RegExp(`to‘liq emas .*yo‘g‘i: ${segment(3)}`));
  assert.match((await wal('base')).stdout, /1 soatdan keyin/);
  assert.equal((await wal('base --force', { BASE_FAIL: '1' })).status, 4);
  assert.equal((await wal('base --force', { SSH_CUT: '5' })).status, 5);
  assert.deepEqual(await archived('base'), []);
});

test('BE-112: muddati o‘tgan nusxa va WAL yangi nusxadan keyin o‘chadi; oyna boshiga tiklaydigan nusxa qoladi', async (t) => {
  const { remote, wal, queue, range, archived, state, statuses } =
    await setup(t);
  await queue([1, 2, 3, 4, 5, 6, 7, 8]);
  await wal('ship');
  const old = async (from, to, days) => {
    const at = new Date(Date.now() - days * 86_400_000);
    const stamp = at.toISOString().replace(/[-:]|\.\d+/g, '');
    const name = `${stamp}.${segment(from)}.${segment(to)}.tar.gz.age`;
    const file = join(remote, 'wal', CLUSTER, 'base', name);
    await writeFile(file, 'eski');
    await utimes(file, at, at);
    return name;
  };
  await old(1, 2, 10);
  const anchor = await old(3, 4, 8); // 7 kunlik oynaning boshi shundan tiklanadi
  const recent = await old(5, 6, 2);
  // yangi nusxa olinmayapti: ogohlantirish bor, hech narsa o'chmaydi
  await range(7, 8);
  await wal('base --force', { BASE_FAIL: '1' });
  await wal('ship');
  assert.deepEqual(statuses(), ['wal_base_firing']);
  assert.equal((await archived('base')).length, 3);

  const base = await wal('base --force');
  assert.equal(base.status, 0, base.stderr);
  const left = await archived('base');
  assert.equal(left.length, 3);
  assert.deepEqual(left.slice(0, 2), [anchor, recent]);
  assert.deepEqual(
    await archived(),
    [3, 4, 5, 6, 7, 8].map((n) => `${segment(n)}.gz.age`),
  );
  await wal('ship');
  assert.deepEqual(statuses(), ['wal_base_resolved']);
  assert.ok(await read(state, 'base'));
});

test('BE-112: yangi server — yangi baza klasteri eski arxiv ustiga yozmaydi, eskisidan qolgan navbat aralashmaydi', async (t) => {
  const { wal, queue, info, archived, queued } = await setup(t);
  await queue([1, 2]);
  await wal('ship');
  await queue([3]); // yuborilmay qolgan
  await info('7360000000000000002');
  await wal('ship');
  assert.deepEqual(await queued(), []);
  await queue([1]);
  assert.equal((await wal('ship')).status, 0);
  assert.equal((await archived()).length, 2);
  assert.deepEqual(await archived('segments', '7360000000000000002'), [
    `${segment(1)}.gz.age`,
  ]);
});

test('BE-112: sozlama xatolari — aniq matn, WAL ochiq ketmaydi', async (t) => {
  const { wal, queue, info, writeEnv, remote } = await setup(t);
  await queue([1]);
  await info(CLUSTER, 'off|0|-');
  assert.match((await wal('ship')).stderr, /WAL_ARCHIVE_MODE=on/);
  await info(CLUSTER, 'on|0|-');
  assert.match((await wal('ship')).stderr, /WAL_ARCHIVE_TIMEOUT 1…1800/);
  await info();
  await writeEnv({ BACKUP_AGE_RECIPIENT: '' });
  const plain = await wal('ship');
  assert.equal(plain.status, 2);
  assert.match(plain.stderr, /shifrsiz yuborilmaydi/);
  await writeEnv({ BACKUP_REMOTE: '' });
  assert.equal((await wal('ship')).status, 2);
  assert.deepEqual(await readdir(remote), []);
  assert.equal((await wal('nimadir')).status, 2);
});

test('BE-112: zaxira serveridagi tekshiruv — prod butunlay jim bo‘lsa ham xabar shu yerdan ketadi', async (t) => {
  const { env, remote, wal, queue, alerts, statuses, dir } = await setup(t);
  const check = () =>
    run('sh', ['scripts/wal-check.sh'], { ...env, BACKUP_DIR: remote });
  await check();
  assert.match(alerts[0].detail, /hali birorta ham yo‘q/);
  assert.deepEqual(statuses(), ['wal_stale_firing']);
  await queue([1]);
  await wal('ship');
  assert.match((await check()).stdout, /Oxirgi WAL 0 daqiqa oldingi/);
  assert.deepEqual(statuses(), ['wal_stale_resolved']);

  const file = join(remote, 'wal', CLUSTER, 'segments', `${segment(1)}.gz.age`);
  await utimes(file, minutesAgo(21), minutesAgo(21));
  await check();
  await check();
  assert.match(alerts[0].detail, /oxirgisi 21 daqiqa oldingi/);
  assert.deepEqual(statuses(), ['wal_stale_firing']);
  assert.ok((await readdir(join(dir, '.elchi-ops'))).length);
});
