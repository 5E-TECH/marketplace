// BE-130 (TC3): scripts/keys-backup.sh — ikki odamga nusxa, tekshirish, tiklash. Kalitlar tasodifiy (sintetik).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = resolve('scripts/keys-backup.sh');
const noAge =
  spawnSync('age', ['--version']).status === 0 ? false : 'age o‘rnatilmagan';
const random = () => randomBytes(32).toString('base64');

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'be130-keys-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = (name) => join(dir, name);
  const env = (name, values) =>
    writeFileSync(
      path(name),
      Object.entries(values)
        .map(([key, value]) => `${key}=${value}`)
        .join('\n'), // oxirida yangi qator yo'q — import shunga ham chidasin
    );
  const run = (envFile, args, input) =>
    spawnSync('sh', [script, ...args], {
      encoding: 'utf8',
      cwd: dir,
      input,
      env: { PATH: process.env.PATH, APP_ENV_FILE: path(envFile) },
    });
  return { path, env, run };
}

const copyOf = (values) =>
  [
    ...Object.entries(values).map(([key, value]) => `${key}=${value}`),
    '# oxiri\n',
  ].join('\n');

/** Env fayldagi amaldagi qiymat (oxirgi qator). */
const valueIn = (file, key) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .findLast((line) => line.startsWith(`${key}=`))
    ?.slice(key.length + 1);

test(
  'BE-130 TC3: ikki odamning har biri mustaqil ochadi, begona ocholmaydi; faqat shifrlash kalitlari kiradi',
  { skip: noAge },
  (t) => {
    const { path, env, run } = setup(t);
    const pinflKey = random();
    const jwt = random();
    env('server.env', {
      JWT_SECRET: jwt,
      SELF_EMPLOYED_SECRET_KEY: `"${pinflKey}"`,
      TWO_FACTOR_SECRET_KEY: 'REPLACE_WITH_ANOTHER_32_RANDOM_CHARACTERS',
    });
    const people = ['bir', 'ikki', 'begona'].map((name) => {
      spawnSync('age-keygen', ['-o', path(name)]);
      return spawnSync('age-keygen', ['-y', path(name)], { encoding: 'utf8' })
        .stdout;
    });
    writeFileSync(path('one.txt'), `# bir\n${people[0]}${people[0]}`);
    // bir odam ikki marta, biri Windows qator oxiri bilan — baribir bitta odam
    writeFileSync(path('crlf.txt'), `${people[0].trim()}\r\n${people[0]}`);
    writeFileSync(path('two.txt'), `# bir\n${people[0]}# ikki\n${people[1]}`);

    for (const list of ['one.txt', 'crlf.txt']) {
      const single = run('server.env', ['export', list, 'copy.age']);
      assert.notEqual(single.status, 0);
      assert.match(single.stderr, /kamida ikki odam/);
    }
    const priv = run('server.env', ['export', 'bir', 'copy.age']);
    assert.match(priv.stderr, /SHAXSIY kalit/);
    assert.equal(existsSync(path('copy.age')), false);

    const made = run('server.env', ['export', 'two.txt', 'copy.age']);
    assert.equal(made.status, 0, made.stderr);
    assert.match(made.stdout, /Nusxada: SELF_EMPLOYED_SECRET_KEY\n/);
    assert.ok(!(made.stdout + made.stderr).includes(pinflKey));
    assert.ok(!readFileSync(path('copy.age'), 'latin1').includes(pinflKey));
    assert.notEqual(
      run('server.env', ['export', 'two.txt', 'copy.age']).status,
      0,
      'ustidan yozilmaydi',
    );

    const open = (who) =>
      spawnSync('age', ['-d', '-i', path(who), path('copy.age')], {
        encoding: 'utf8',
      });
    for (const who of ['bir', 'ikki']) {
      const plain = open(who).stdout;
      assert.ok(!plain.includes(jwt), 'JWT nusxaga kirmaydi');
      assert.equal(run('server.env', ['check'], plain).status, 0);
    }
    assert.notEqual(open('begona').status, 0);
  },
);

test('BE-130 TC3: import toza env ni to‘ldiradi, qiymat ekranga chiqmaydi', (t) => {
  const { path, env, run } = setup(t);
  const keys = {
    SELF_EMPLOYED_SECRET_KEY: random(),
    INTEGRATION_CREDENTIAL_SECRET: `${random()}-_.:,@%^!`,
  };
  env('new.env', { DB_NAME: 'x', SELF_EMPLOYED_SECRET_KEY: '' });
  const done = run('new.env', ['import'], copyOf(keys));
  assert.equal(done.status, 0, done.stderr);
  for (const [key, value] of Object.entries(keys)) {
    assert.equal(valueIn(path('new.env'), key), value);
    assert.ok(!(done.stdout + done.stderr).includes(value));
  }
  assert.equal(valueIn(path('new.env'), 'DB_NAME'), 'x');
  assert.equal(run('new.env', ['check'], copyOf(keys)).status, 0);

  const before = readFileSync(path('new.env'));
  const again = run('new.env', ['import'], copyOf(keys));
  assert.equal(again.status, 0);
  assert.deepEqual(readFileSync(path('new.env')), before);
});

test('BE-130 TC3: boshqa kalit, bo‘sh yoki uzilgan nusxa env ni o‘zgartirmaydi', (t) => {
  const { path, env, run } = setup(t);
  const keys = {
    SELF_EMPLOYED_SECRET_KEY: random(),
    TWO_FACTOR_SECRET_KEY: random(),
  };
  env('new.env', { TWO_FACTOR_SECRET_KEY: random() });
  const before = readFileSync(path('new.env'));
  const copy = copyOf(keys);
  // to'liq (boshqa kalit), bo'sh, qator chegarasida uzilgan, qiymat o'rtasida uzilgan
  for (const input of [copy, '', copy.slice(0, -9), copy.slice(0, -20)]) {
    const result = run('new.env', ['import'], input);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /hech narsa o‘zgarmadi/);
    assert.deepEqual(readFileSync(path('new.env')), before);
  }
  const checked = run('new.env', ['check'], copy);
  assert.notEqual(checked.status, 0);
  assert.match(checked.stdout, /FARQ: TWO_FACTOR_SECRET_KEY/);
});

test('BE-130: check — env dagi yangi kalit nusxada bo‘lmasa aytadi', (t) => {
  const { env, run } = setup(t);
  const key = random();
  env('server.env', {
    SELF_EMPLOYED_SECRET_KEY: key,
    PAYOUT_SECRET_KEY: random(),
  });
  const result = run(
    'server.env',
    ['check'],
    copyOf({ SELF_EMPLOYED_SECRET_KEY: key }),
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /NUSXADA YO‘Q: PAYOUT_SECRET_KEY/);
});

test('BE-130: nusxadagi buyruq env faylga yozilmaydi (deploy uni `. ./.env.production` bilan o‘qiydi)', (t) => {
  const { path, env, run } = setup(t);
  env('new.env', { DB_NAME: 'x' });
  const before = readFileSync(path('new.env'));
  for (const value of ['x; touch PWNED', '$(touch PWNED)', '`id`', "a'b"]) {
    const result = run(
      'new.env',
      ['import'],
      copyOf({ SELF_EMPLOYED_SECRET_KEY: value }),
    );
    assert.notEqual(result.status, 0, value);
    assert.match(result.stderr, /ruxsat etilmagan belgi/);
    assert.deepEqual(readFileSync(path('new.env')), before);
  }
});

test('BE-130: `export KEY=` yoki bo‘shliqli qator jim tushib qolmaydi', (t) => {
  const { path, run } = setup(t);
  const other = random();
  for (const line of [
    'export SELF_EMPLOYED_SECRET_KEY=',
    '  SELF_EMPLOYED_SECRET_KEY=',
    'SELF_EMPLOYED_SECRET_KEY =',
  ]) {
    writeFileSync(path('server.env'), `${line}${random()}\n`);
    const before = readFileSync(path('server.env'));
    for (const args of [['export', 'two.txt', 'copy.age'], ['import']]) {
      const result = run(
        'server.env',
        args,
        copyOf({ SELF_EMPLOYED_SECRET_KEY: other }),
      );
      assert.notEqual(result.status, 0, line);
      assert.match(result.stderr, /SELF_EMPLOYED_SECRET_KEY qatori/);
    }
    assert.deepEqual(readFileSync(path('server.env')), before);
  }
});
