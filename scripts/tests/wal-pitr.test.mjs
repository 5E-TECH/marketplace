// BE-112 TC1, TC2 va RPO — haqiqiy PostgreSQL 16 bilan: docker-compose.prod.yml dagi postgres xizmatining o'zi (arxiv
// yoqilgan), haqiqiy skriptlar va konteynerlar. «Zaxira serveri» — papka. Docker bo'lmasa o'tkazib yuboriladi (CI da bor).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { newKey, run, workspace } from './wal-harness.mjs';

const noDocker =
  spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0 &&
  'Docker yo‘q';

test('BE-112: tiklash vaqti — faqat aniq shakl: tushunarsiz zona («UTC», «kecha») jimgina boshqa vaqt bo‘lib ketmaydi', async () => {
  for (const wrong of [
    '2026-12-22 14:05 UTC',
    '2026-12-22',
    'kecha',
    '2026-12-22 14:05+5',
    '2026-13-22 14:05',
    '',
  ]) {
    const result = await run('sh', ['scripts/pitr-restore.sh', wrong], {
      PATH: process.env.PATH,
    });
    assert.equal(result.status, 2, `${wrong}: ${result.stderr}`);
    assert.match(result.stderr, /YYYY-MM-DD HH:MM/);
  }
});

test(
  'BE-112 TC1, TC2: haqiqiy Postgres — arxiv uzluksiz, so‘ralgan paytga tiklanadi: oldingi lid bor, keyingisi yo‘q',
  { skip: noDocker, timeout: 240_000 },
  async (t) => {
    const w = await workspace(t, { realDocker: true });
    await w.writeEnv({ WAL_ARCHIVE_MODE: 'on', WAL_ARCHIVE_TIMEOUT: '2' });
    const project = `be112-sinov-${process.pid}`;
    // docker CLI sozlamasi (kontekst, plaginlar) — chaqiruvchining uyidan
    const env = {
      ...process.env,
      ...w.env,
      COMPOSE_PROJECT_NAME: project,
      DOCKER_CONFIG:
        process.env.DOCKER_CONFIG ?? join(process.env.HOME ?? '/', '.docker'),
      PITR_OUT_DIR: join(w.dir, 'tiklash'),
    };
    await chmod(w.dir, 0o755);
    const compose = (...args) =>
      run(
        'docker',
        [
          'compose',
          '--env-file',
          env.APP_ENV_FILE,
          '-f',
          'docker-compose.prod.yml',
          ...args,
        ],
        env,
      );
    // papka (env fayli) dan oldin: `after` lar ro'yxatdan o'tgan tartibda yuradi
    w.before.push(() => compose('down', '--volumes', '--timeout', '3'));
    const up = await compose('up', '-d', 'postgres');
    assert.equal(up.status, 0, up.stderr);
    const postgres = (...args) => compose('exec', '-T', 'postgres', ...args);
    // 127.0.0.1: birinchi ishga tushishdagi vaqtinchalik server faqat soketda tinglaydi
    for (let i = 0; ; i += 1) {
      const ready = await postgres('pg_isready', '-h', '127.0.0.1');
      if (ready.status === 0) break;
      assert.ok(i < 120, ready.stderr);
      await sleep(500);
    }
    const sql = async (text) => {
      const result = await postgres(
        ...['psql', '-X', '-U', 'sinov', '-d', 'sinov', '-Atc', text],
      );
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const lead = (name) =>
      sql(`INSERT INTO lead.lead (name) VALUES ('${name}')`);
    const wal = (command, extra = {}) =>
      run('sh', ['scripts/wal-archive.sh', command], { ...env, ...extra });
    const restore = (target, extra = {}) =>
      run('sh', ['scripts/pitr-restore.sh', target], {
        ...env,
        BACKUP_DIR: w.remote,
        BACKUP_AGE_IDENTITY_FILE: w.key.file,
        ...extra,
      });
    /** Dumpdagi lidlar */
    const leads = async (output) => {
      const dump = /Dump tayyor: (.+)/.exec(output)[1];
      const { stdout } = await run(
        'sh',
        [
          '-c',
          `docker run --rm -i --network none --entrypoint pg_restore postgres:16-alpine -f - -a -t lead < "$0"`,
          dump,
        ],
        env,
      );
      return [...stdout.matchAll(/^\d+\t([a-z]+)\t/gm)].map((m) => m[1]);
    };

    await sql(
      'CREATE SCHEMA lead; CREATE TABLE lead.lead (id bigserial, name text, created_at timestamptz DEFAULT now())',
    );
    await lead('nusxadan');
    const base = await wal('base');
    assert.equal(base.status, 0, base.stderr);

    await lead('oldin');
    await sleep(1500);
    const target = new Date();
    await sleep(1500);
    await lead('keyin');
    const lastLead = Date.now();
    // segmentni archive_timeout yopadi: qo'lda pg_switch_wal yo'q
    let lost;
    for (let i = 0; ; i += 1) {
      await sleep(1000);
      assert.equal((await wal('ship')).status, 0);
      const { stdout } = await wal('status');
      assert.match(stdout, /Uzluksiz: ha/);
      lost = Number(/oxirgi (\d+) soniya/.exec(stdout)[1]);
      if (Date.now() - lost * 1000 > lastLead + 1000) break;
      assert.ok(i < 60, stdout);
    }
    t.diagnostic(`yo‘qotish oynasi (archive_timeout=2 s): ${lost} s`);

    const at = (date) => date.toISOString().replace('T', ' ').slice(0, 19);
    const restored = await restore(`${at(target)}+00:00`);
    assert.equal(restored.status, 0, restored.stderr);
    assert.deepEqual(await leads(restored.stdout), ['nusxadan', 'oldin']);
    assert.match(restored.stdout, /lead\.lead: 2 ta/);
    assert.doesNotMatch(restored.stdout, /DIQQAT/);

    // Postgres'siz ham (prod yo'qolgan): arxiv oxirigacha; so'ralgan payt arxivdan keyin — ochiq aytiladi
    assert.equal((await compose('stop', '--timeout', '5')).status, 0);
    const beyond = await restore(`${at(new Date())}+00:00`);
    assert.equal(beyond.status, 0, beyond.stderr);
    assert.deepEqual(await leads(beyond.stdout), [
      'nusxadan',
      'oldin',
      'keyin',
    ]);
    assert.match(beyond.stdout, /DIQQAT: arxiv so‘ralgan paytgacha YETMADI/);

    const early = await restore('2020-01-01 00:00');
    assert.notEqual(early.status, 0);
    assert.match(early.stderr, /undan oldin tugagan asosiy nusxa yo‘q/);
    const other = await newKey(w.dir, 'other.txt');
    const closed = await restore('latest', {
      BACKUP_AGE_IDENTITY_FILE: other.file,
    });
    assert.notEqual(closed.status, 0);
    assert.match(closed.stderr, /ochilmadi/);
    // ochiq nusxa qolmaydi, dumplar — faqat muvaffaqiyatlilari
    const left = spawnSync('docker', ['volume', 'inspect', 'elchi-pitr']);
    assert.notEqual(left.status, 0);
    assert.equal((await readdir(env.PITR_OUT_DIR)).length, 4);
  },
);
