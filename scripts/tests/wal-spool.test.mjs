// BE-112: archive_command (deploy/wal/spool.sh). Eng muhimi — arxiv bazani to'xtatmasin: chegaradan o'tganda kod 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

const SEGMENT = '000000010000000000000007';
const MB = 1024 * 1024;

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'be112-spool-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const data = join(dir, 'data');
  const spool = join(dir, 'spool');
  await mkdir(join(data, 'pg_wal'), { recursive: true });
  await mkdir(spool);
  await writeFile(join(data, 'pg_wal', SEGMENT), Buffer.alloc(MB, 'wal'));
  await mkdir(join(dir, 'bin'));
  // disk holati testga bog'liq bo'lmasin
  await writeFile(
    join(dir, 'bin/df'),
    `#!/bin/sh
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n/dev/x 1 1 %s 1%% /\\n' "$((\${FREE_MB:-90000} * 1024))"
`,
    { mode: 0o700 },
  );
  // Postgres kabi: joriy katalog — PGDATA, %p — nisbiy yo'l
  const archive = (extra = {}, name = SEGMENT) =>
    spawnSync(
      'sh',
      [resolve('deploy/wal/spool.sh'), `pg_wal/${SEGMENT}`, name],
      {
        cwd: data,
        encoding: 'utf8',
        env: {
          PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
          WAL_SPOOL_DIR: spool,
          ...extra,
        },
      },
    );
  return { data, spool, archive };
}

test('BE-112: segment siqilib navbatga tushadi, vaqti — yopilgan payt; yarim fayl qolmaydi', async (t) => {
  const { data, spool, archive } = await setup(t);
  const closed = new Date('2026-12-22T09:00:00Z');
  await utimes(join(data, 'pg_wal', SEGMENT), closed, closed);
  const result = archive();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(await readdir(spool), [`${SEGMENT}.gz`]);
  const file = join(spool, `${SEGMENT}.gz`);
  assert.ok(
    gunzipSync(await readFile(file)).equals(
      await readFile(join(data, 'pg_wal', SEGMENT)),
    ),
  );
  assert.equal((await stat(file)).mtimeMs, closed.getTime());
  // Postgres ishdan keyin qayta berishi mumkin
  assert.equal(archive().status, 0);
  // asosiy nusxa ma'lumotnomasi kerak emas
  assert.equal(archive({}, `${SEGMENT}.00000028.backup`).status, 0);
  assert.equal((await readdir(spool)).length, 1);
});

test('BE-112: diskda joy kam yoki navbat to‘lgan — segment tashlanadi, lekin kod 0: pg_wal o‘smaydi, baza to‘xtamaydi', async (t) => {
  const { spool, archive } = await setup(t);
  const low = archive({ FREE_MB: '2047' });
  assert.equal(low.status, 0);
  assert.match(low.stderr, /ARXIVLANMADI: diskda 2047 MB/);
  assert.deepEqual(await readdir(spool), ['dropped']);
  assert.match(await readFile(join(spool, 'dropped'), 'utf8'), /^2.*Z 0{7}1/);
  await rm(join(spool, 'dropped'));

  await writeFile(join(spool, 'eski.gz'), Buffer.alloc(3 * MB, 'x'));
  const full = archive({ WAL_SPOOL_MAX_MB: '3' });
  assert.equal(full.status, 0);
  assert.match(full.stderr, /ARXIVLANMADI: navbat 3 MB/);
  assert.deepEqual((await readdir(spool)).sort(), ['dropped', 'eski.gz']);
  // chegara bo'shagach yana arxivlanadi
  assert.equal(archive({ WAL_SPOOL_MAX_MB: '4' }).status, 0);
  assert.ok((await readdir(spool)).includes(`${SEGMENT}.gz`));
});

test('BE-112: navbatga yozib bo‘lmasa Postgres qayta uradi (kod 1), pg_wal chegaraga yetgach — kod 0', async (t) => {
  const { data, archive } = await setup(t);
  const missing = { WAL_SPOOL_DIR: join(data, 'yoq') };
  assert.equal(archive(missing).status, 1);
  await writeFile(join(data, 'pg_wal/boshqa'), Buffer.alloc(3 * MB, 'x'));
  const bounded = archive({ ...missing, WAL_SPOOL_MAX_MB: '3' });
  assert.equal(bounded.status, 0);
  assert.match(bounded.stderr, /ARXIVLANMADI: navbatga yozib bo‘lmayapti/);
});

test('BE-112: noto‘g‘ri chegara («4GB») hamma segmentni tashlab yubormaydi — sukutdagi qiymat', async (t) => {
  const { spool, archive } = await setup(t);
  const wrong = { WAL_SPOOL_MAX_MB: '4GB', WAL_SPOOL_MIN_FREE_MB: '2 GB' };
  assert.equal(archive(wrong).status, 0);
  assert.deepEqual(await readdir(spool), [`${SEGMENT}.gz`]);
});

test('BE-112: prod compose — arxiv sukutda o‘chiq; skript topilmasa ham archive_command 0 qaytaradi', async (t) => {
  const compose = await readFile('docker-compose.prod.yml', 'utf8');
  assert.match(compose, /archive_mode=\$\{WAL_ARCHIVE_MODE:-off\}/);
  assert.match(compose, /archive_timeout=\$\{WAL_ARCHIVE_TIMEOUT:-0\}/);
  const command = /- archive_command=(.+)/.exec(compose)[1];
  assert.match(command, /spool\.sh "%p" "%f"$/);
  const { data } = await setup(t);
  const lost = spawnSync('sh', ['-c', command], { cwd: data });
  assert.equal(lost.status, 0, String(lost.stderr));
});
