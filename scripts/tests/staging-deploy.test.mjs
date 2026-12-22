// BE-129: staging deploy prodga tegmasin — deploy.sh, env tekshiruvi, workflow va seed to'siqlari.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertStaging } from '../staging/client.mjs';
import { checkDatabase } from '../staging/seed.mjs';

const example = readFileSync('.env.staging.example', 'utf8');
let counter = 0;
const filled = example
  .replace(/REPLACE_WITH_SAME_RABBITMQ_PASSWORD/, 'rabbit')
  .replace(/REPLACE_WITH_LOGIN/, 'qa')
  .replace(/REPLACE_WITH_\w+/g, () => `sinov-qiymat-${++counter}-0123456789ab`)
  .replace(/example\.com/g, 'be129.test');
const withValue = (key, value) =>
  filled.replace(new RegExp(`^(# )?${key}=.*$`, 'm'), `${key}=${value}`);

function workspace(t, env = filled) {
  const dir = mkdtempSync(join(tmpdir(), 'be129-deploy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts'));
  cpSync('scripts/staging', join(dir, 'scripts/staging'), { recursive: true });
  if (env !== null) writeFileSync(join(dir, '.env.staging'), env);
  mkdirSync(join(dir, 'bin'));
  writeFileSync(
    join(dir, 'bin/docker'),
    `#!/bin/sh
env | sed 's/^/env /' >> "${dir}/env"
printf '%s\\n' "$*" >> "${dir}/calls"
if [ -f "${dir}/fail" ]; then
  while read -r code pattern; do case "$*" in *"$pattern"*) exit "$code" ;; esac; done < "${dir}/fail"
fi
`,
    { mode: 0o755 },
  );
  return dir;
}

function run(dir, script, args = [], env = {}) {
  const calls = join(dir, 'calls');
  const result = spawnSync('sh', [join(dir, script), ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      PROD_ENV_FILE: join(dir, 'prod.env'),
      STAGING_READY_ATTEMPTS: '1',
      ...env,
    },
  });
  return {
    ...result,
    calls: existsSync(calls)
      ? readFileSync(calls, 'utf8').trim().split('\n')
      : [],
  };
}
const deploy = (dir, env) => run(dir, 'scripts/staging/deploy.sh', [], env);
/** Berilgan docker buyrug'i xato kodi bilan tugaydi. */
const deployFailing = (t, pattern, code = 1) => {
  const dir = workspace(t);
  writeFileSync(join(dir, 'fail'), `${code} ${pattern}\n`);
  return deploy(dir);
};

test('deploy.sh: har docker buyrug‘i faqat elchi-staging loyihasida, tartib to‘g‘ri', (t) => {
  // Prod sozlamasi yuklangan terminaldan ishga tushsa ham hech biri docker compose'ga yetmaydi
  const dir = workspace(t);
  const result = deploy(dir, {
    COMPOSE_PROJECT_NAME: 'marketplace',
    COMPOSE_FILE: 'docker-compose.prod.yml',
    TUNNEL_TOKEN: 'prod-tunnel',
    DB_NAME: 'elchi_marketplace',
  });
  const leaked = readFileSync(join(dir, 'env'), 'utf8').match(
    /prod-tunnel|docker-compose\.prod|=marketplace$/gm,
  );
  assert.equal(leaked?.length ?? 0, 3, 'faqat oxirgi `docker image prune` da');
  assert.equal(result.status, 0, result.stderr);
  const prefix =
    'compose -p elchi-staging --env-file .env.staging -f docker-compose.staging.yml ';
  const [prune, ...rest] = result.calls.filter(
    (call) => !call.startsWith(prefix),
  );
  assert.equal(
    prune,
    'image prune -f --filter label=uz.elchi.env=staging',
    'tozalash faqat staging image’lariga',
  );
  assert.deepEqual(rest, []);
  const steps = result.calls
    .filter((call) => call.startsWith(prefix))
    .map((call) => call.slice(prefix.length));
  const order = [
    'config --quiet',
    'run --rm --no-deps -T caddy validate',
    'build',
    'run --rm -T tools node scripts/staging/seed.mjs --check',
    'up -d --remove-orphans',
    'up -d --no-deps --force-recreate caddy provider-stub',
    'exec -T api-gateway',
    'run --rm --no-deps -T tools node scripts/staging/seed.mjs',
    'run --rm --no-deps -T tools node scripts/staging/check-gate.mjs',
  ].map((step) => steps.findIndex((call) => call.startsWith(step)));
  assert.ok(!order.includes(-1), steps.join('\n'));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
});

test('deploy.sh: prod katalogida yoki .env.staging siz — docker umuman chaqirilmaydi', (t) => {
  const prod = workspace(t);
  writeFileSync(join(prod, '.env.production'), 'DB_NAME=elchi_marketplace\n');
  const refused = deploy(prod);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /prod katalogi/);
  assert.deepEqual(refused.calls, []);

  const empty = deploy(workspace(t, null));
  assert.notEqual(empty.status, 0);
  assert.deepEqual(empty.calls, []);
});

test('deploy.sh: darvoza sozlamasi xato bo‘lsa stackka tegilmaydi; seed yoki darvoza tekshiruvi yiqilsa — deploy qizil', (t) => {
  const started = ({ calls }) => calls.some((call) => / up /.test(call));
  const gate = deployFailing(t, 'caddy validate');
  assert.notEqual(gate.status, 0);
  assert.ok(!started(gate) && !gate.calls.some((call) => / build$/.test(call)));

  // begona baza (kod 3): servislar ko'tarilmaydi, ishlab turgani to'xtatiladi; boshqa xatoda — tegilmaydi
  const foreign = deployFailing(t, 'seed.mjs --check', 3);
  assert.notEqual(foreign.status, 0);
  assert.ok(!started(foreign));
  assert.ok(foreign.calls.at(-1).endsWith(' stop'));
  const broken = deployFailing(t, 'seed.mjs --check', 1);
  assert.notEqual(broken.status, 0);
  assert.ok(!started(broken));
  assert.ok(!broken.calls.some((call) => call.endsWith(' stop')));

  for (const pattern of ['up -d --remove', 'exec -T']) {
    const result = deployFailing(t, pattern);
    assert.notEqual(result.status, 0);
    assert.ok(
      result.calls.some((call) => call.includes('logs --tail')),
      'sababi ko‘rinsin',
    );
  }
  assert.notEqual(deployFailing(t, 'check-gate.mjs').status, 0);
});

test('validate-env.sh: to‘ldirilgan fayl o‘tadi, xavflilari — yo‘q; qiymat chiqarilmaydi', (t) => {
  const check = (env, prodEnv) => {
    const dir = workspace(t, env);
    if (prodEnv) writeFileSync(join(dir, 'prod.env'), prodEnv);
    return run(dir, 'scripts/staging/validate-env.sh', [
      join(dir, '.env.staging'),
    ]);
  };
  assert.equal(check(filled).status, 0, check(filled).stderr);

  for (const [env, message] of [
    [example, /to‘ldirilmagan qiymat/],
    [withValue('APP_ENV', 'production'), /APP_ENV=staging/],
    [withValue('DB_NAME', 'elchi_marketplace'), /DB_NAME/],
    [withValue('DB_PASSWORD', ''), /DB_PASSWORD/],
    [withValue('STAGING_BASIC_AUTH_PASSWORD', ''), /BASIC_AUTH_PASSWORD/],
    [withValue('SEED_ADMIN_PASSWORD', 'qisqa'), /SEED_ADMIN_PASSWORD/],
    [`${filled}\nCOMPOSE_PROJECT_NAME=marketplace\n`, /COMPOSE_PROJECT_NAME/],
    [
      `${withValue('STAGING_HTTP_BIND', '0.0.0.0:80')}\nTUNNEL_TOKEN=x\n`,
      /STAGING_HTTP_BIND/,
    ],
    [`${filled}\nBACKUP_REMOTE=a@b:/c\n`, /BACKUP_REMOTE/],
    [`${filled}\nBACKUP_AGE_RECIPIENT=age1x\n`, /BACKUP_AGE_RECIPIENT/],
    [`${filled}\nALERT_WEBHOOK_URL=https://x.uz\n`, /ALERT_WEBHOOK_URL/],
  ]) {
    const result = check(env);
    assert.notEqual(result.status, 0, String(message));
    assert.match(result.stderr, message);
  }

  for (const line of [
    'export TUNNEL_TOKEN=x',
    ' TUNNEL_TOKEN=x',
    'TUNNEL_TOKEN= x',
    'TUNNEL_TOKEN=x # izoh',
    'TUNNEL_TOKEN=$PROD',
  ]) {
    const result = check(`${filled}\n${line}\n`);
    assert.notEqual(result.status, 0, line);
    assert.match(result.stderr, /KALIT=qiymat|TUNNEL_TOKEN/);
  }

  // prod fayli o'qilmasa — jim emas
  const unread = check(filled);
  assert.match(unread.stderr, /TEKSHIRILMADI/);

  // prod bilan bir xil kalit — tunnel tokeni ham (aks holda prod trafik stagingga kelardi)
  for (const key of ['JWT_SECRET', 'TUNNEL_TOKEN', 'OTP_HASH_SECRET']) {
    const result = check(
      `${filled}\n${key}=umumiy-qiymat\n`,
      `${key}="umumiy-qiymat"\n`,
    );
    assert.notEqual(result.status, 0, key);
    assert.match(result.stderr, new RegExp(`${key} prod bilan bir xil`));
    assert.doesNotMatch(result.stderr, /umumiy-qiymat/);
  }
});

test('BE-75: prod zaxira skriptlari staging katalogida ishlamaydi', (t) => {
  const dir = workspace(t);
  cpSync('scripts', join(dir, 'scripts'), { recursive: true });
  for (const script of ['db-backup.sh', 'minio-backup.sh']) {
    const result = spawnSync('sh', [`scripts/${script}`], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, HOME: dir },
    });
    assert.notEqual(result.status, 0, script);
  }
  // .env.production yo'q — docker'gacha ham, zaxira serverigacha ham yetmaydi
  assert.ok(!existsSync(join(dir, 'calls')));
});

test('workflow: faqat dev, alohida secret nomlari va katalog; yoqilmaguncha job yo‘q', () => {
  const workflow = readFileSync('.github/workflows/deploy-staging.yml', 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
  assert.match(workflow, /push:\n\s+branches: \[dev\]\n/);
  assert.match(
    workflow,
    /if: github\.ref == 'refs\/heads\/dev' && vars\.STAGING_DEPLOY_ENABLED == 'on'/,
  );
  assert.match(workflow, /environment: staging\n/);
  const secrets = [...workflow.matchAll(/secrets\.([A-Z_]+)/g)].map(
    ([, name]) => name,
  );
  assert.equal(secrets.length, 4);
  // DEPLOY_HOST kabi prod nomi repo darajasida bo'lsa, GitHub o'shani bergan bo'lardi
  for (const name of secrets) assert.match(name, /^STAGING_DEPLOY_/);
  for (const [path] of workflow.matchAll(/\/srv\/[\w-]+/g))
    assert.equal(path, '/srv/marketplace-staging');
  // Har qadam (birinchisidan keyin) secret'lar borligiga bog'liq
  const steps = workflow.split(/\n {6}- /).slice(1);
  for (const step of steps.slice(1))
    assert.match(step, /if: steps\.secrets\.outputs\.ready == 'true'/);
});

test('seed: faqat staging bayroqlari bilan; belgisiz to‘la baza (prod nusxasi) — rad (TC4)', async () => {
  const env = {
    APP_ENV: 'staging',
    STAGING_SEED: 'on',
    DB_NAME: 'elchi_marketplace_staging',
    STAGING_API_URL: 'http://x',
    STAGING_STUB_URL: 'http://x',
    SEED_ADMIN_PHONE: '+998900000001',
    SEED_ADMIN_PASSWORD: 'x',
  };
  assert.doesNotThrow(() => assertStaging(env));
  for (const over of [
    { APP_ENV: 'production' },
    { STAGING_SEED: undefined },
    { DB_NAME: 'elchi_marketplace' },
    { SEED_ADMIN_PASSWORD: '' },
  ])
    assert.throws(() => assertStaging({ ...env, ...over }));

  const schema = ['identity.users', 'catalog.shop', 'lead.lead'];
  const db = ({ tables = schema, marker = [], counts = {} } = {}) => ({
    query: async (sql) => {
      if (sql.includes('information_schema'))
        return {
          rows: tables.map((table) => ({ table, names: ['contract_number'] })),
        };
      if (sql.includes('contract_number')) return { rows: marker };
      const table = /FROM (\S+)/.exec(sql)[1];
      return { rows: [{ n: counts[table] ?? 0 }] };
    },
  });
  assert.equal(await checkDatabase(db({ tables: [] }), ''), null);
  assert.equal(await checkDatabase(db(), ''), null);
  assert.equal(await checkDatabase(db({ marker: [{ id: 4 }] }), ''), '4');
  await assert.rejects(
    checkDatabase(
      db({ counts: { 'identity.users': 12, 'lead.lead': 340 } }),
      '',
    ),
    (error) =>
      error.exitCode === 3 && /users: 12, lead\.lead: 340/.test(error.message),
  );
});
