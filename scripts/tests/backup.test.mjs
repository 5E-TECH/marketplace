import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'c46-backup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'app.env'), 'DB_USERNAME=test\nDB_NAME=test\n');
  await writeFile(
    join(dir, 'docker'),
    `#!/bin/sh
printf '%s\\n' "$*" >> "$DOCKER_CALLS"
case "$*" in
  *pg_dump*) printf 'test dump'; exit "\${DUMP_EXIT:-0}" ;;
  *pg_isready*) exit "\${READY_EXIT:-0}" ;;
  *pg_restore*) exit "\${RESTORE_EXIT:-0}" ;;
  *psql*) exit "\${SCHEMA_EXIT:-0}" ;;
esac
`,
    { mode: 0o700 },
  );
  const env = {
    ...process.env,
    PATH: `${dir}:${process.env.PATH}`,
    APP_ENV_FILE: join(dir, 'app.env'),
    BACKUP_DIR: join(dir, 'backups'),
    DOCKER_CALLS: join(dir, 'calls'),
    RESTORE_READY_ATTEMPTS: '1',
  };
  return { dir, env };
}

test('failed dump is not published; successful backup has checksum and restores core tables', async (t) => {
  const { dir, env } = await setup(t);
  const backup = resolve('scripts/db-backup.sh');
  const restore = resolve('scripts/db-restore-test.sh');
  assert.notEqual(
    spawnSync('sh', [backup], { env: { ...env, DUMP_EXIT: '1' } }).status,
    0,
  );
  assert.deepEqual(await readdir(env.BACKUP_DIR), []);
  assert.equal(spawnSync('sh', [backup], { env }).status, 0);
  const files = await readdir(env.BACKUP_DIR);
  assert.equal(files.length, 2);
  assert.equal(spawnSync('sh', [restore], { env }).status, 0);
  const calls = await readFile(join(dir, 'calls'), 'utf8');
  assert.match(calls, /pg_restore --exit-on-error/);
  // BE-13 TC9: lid-sotuv jadvallari ham tekshiriladi
  for (const table of [
    'lead.lead',
    'checkout.parcel',
    'finance.account',
    'finance.journal',
    'finance.ledger_entry',
    'finance.withdrawal_request',
    'finance.wholesaler_settlement',
    'finance.fee_hold',
  ])
    assert.match(
      calls,
      new RegExp(`SELECT count\\(\\*\\) FROM ${table.replace('.', '\\.')};`),
    );
  assert.match(calls, /rm -f marketplace-restore-test-/);
  assert.notEqual(
    spawnSync('sh', [restore], { env: { ...env, SCHEMA_EXIT: '1' } }).status,
    0,
  );
  assert.notEqual(
    spawnSync('sh', [restore], { env: { ...env, RESTORE_EXIT: '1' } }).status,
    0,
  );
  assert.notEqual(
    spawnSync('sh', [restore], { env: { ...env, READY_EXIT: '1' } }).status,
    0,
  );
  const dump = files.find((name) => name.endsWith('.dump'));
  await writeFile(join(env.BACKUP_DIR, dump), 'corrupted');
  assert.notEqual(spawnSync('sh', [restore], { env }).status, 0);
});

/** Migratsiyalarda yaratilgan (yoki shu nomga o‘zgartirilgan) va keyin `up()` da o‘chirilmagan jadvalmi (`DROP TABLE` nomi yoki nomlar ro‘yxati). */
async function tableExists(schema, table) {
  const dir = resolve(`apps/${schema}-service/src/migrations`);
  const created = new RegExp(
    `CREATE TABLE (IF NOT EXISTS )?"?${schema}"?\\."?${table}"?\\s|RENAME TO "${table}"`,
  );
  const dropped = new RegExp(`DROP TABLE [^;\`]*"?\\b${table}\\b|'${table}'`);
  let exists = false;
  for (const file of (await readdir(dir)).sort()) {
    if (file.endsWith('.spec.ts')) continue;
    const source = await readFile(join(dir, file), 'utf8');
    const up = source.split(/async down\(/)[0];
    if (created.test(up)) exists = true;
    else if (up.includes('DROP TABLE') && dropped.test(up)) exists = false;
  }
  return exists;
}

test('BE-75: tiklash sinovi so‘raydigan har jadval hozirgi sxemada bor (o‘chirilgan jadval sinovni doim yiqitadi)', async () => {
  const script = await readFile('scripts/db-restore-test.sh', 'utf8');
  const tables = [...script.matchAll(/FROM ([a-z_]+)\.([a-z_]+);/g)];
  assert.ok(tables.length > 10);
  for (const [, schema, table] of tables)
    assert.ok(
      await tableExists(schema, table),
      `${schema}.${table} — migratsiyalarda yo‘q yoki o‘chirilgan`,
    );
  // tekshiruvning o‘zi ishlayotganining isboti: BE-70 o‘chirgan jadval
  assert.equal(await tableExists('finance', 'payout'), false);
});

test('BE-26: zaxira BACKUP_REMOTE ga .partial bilan yuboriladi, u yerda checksum mos kelgach nomlanadi; tiklash sinovi zaxira katalogida o‘tadi', async (t) => {
  const { dir, env } = await setup(t);
  const remote = join(dir, 'remote');
  // scp/ssh o'rnida: «server» — mahalliy papka (host: qismi tashlanadi)
  await writeFile(
    join(dir, 'scp'),
    `#!/bin/sh
for a in "$@"; do last="$a"; done
dest=\${last#*:}
mkdir -p "$(dirname "$dest")"
for a in "$@"; do
  case "$a" in -*|"$last") ;; *) [ -f "$a" ] && cp "$a" "$dest" ;; esac
done
`,
    { mode: 0o700 },
  );
  await writeFile(
    join(dir, 'ssh'),
    `#!/bin/sh
for a in "$@"; do last="$a"; done
if [ -n "\${SSH_FAIL:-}" ]; then exit 1; fi
sh -c "$last"
`,
    { mode: 0o700 },
  );
  const backup = resolve('scripts/db-backup.sh');
  const restore = resolve('scripts/db-restore-test.sh');
  const ok = spawnSync('sh', [backup], {
    env: { ...env, BACKUP_REMOTE: `backup@zaxira:${remote}` },
  });
  assert.equal(ok.status, 0, String(ok.stderr));
  assert.match(String(ok.stdout), /Tashqi zaxira tayyor/);
  const copied = await readdir(remote);
  assert.equal(copied.filter((f) => f.endsWith('.dump')).length, 1);
  assert.equal(copied.filter((f) => f.endsWith('.partial')).length, 0);
  assert.equal(copied.filter((f) => f.endsWith('.sha256')).length, 1);

  // TC2: kechagi nusxa zaxira serverining o'zida tiklanadi (checksum fayl nomi bilan)
  const restored = spawnSync('sh', [restore], {
    env: { ...env, BACKUP_DIR: remote },
  });
  assert.equal(restored.status, 0, String(restored.stderr));

  const bad = spawnSync('sh', [backup], {
    env: { ...env, BACKUP_REMOTE: `backup@zaxira:${remote}`, SSH_FAIL: '1' },
  });
  assert.equal(bad.status, 4);
  assert.match(String(bad.stderr), /checksum ga mos emas/);
  // mos kelmagan nusxa asl nomga o'tmadi
  assert.equal(
    (await readdir(remote)).filter((f) => f.endsWith('.dump')).length,
    1,
  );

  const missing = spawnSync('sh', [backup], {
    env: { ...env, BACKUP_REMOTE_REQUIRED: 'on' },
  });
  assert.equal(missing.status, 3);
  assert.match(String(missing.stderr), /BACKUP_REMOTE berilmagan/);
});
