// Prod deploy tekshiruvi (ci.yml, `deploy-production`): workflow qadamlarining o'zi soxta ssh, docker va curl bilan yuradi.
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

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
const services = readFileSync('docker-compose.prod.yml', 'utf8')
  .split(/^services:$/m)[1]
  .split(/^volumes:$/m)[0]
  .match(/^ {2}[\w-]+(?=:$)/gm)
  .map((name) => name.trim());
const queues = [
  ...readFileSync('libs/common/src/messaging/rmq.util.ts', 'utf8').matchAll(
    /'(\w+_queue_v2)'/g,
  ),
].map(([, name]) => name);

/** Qadamning `run: |` matni. */
function step(name) {
  const block = workflow.split(`\n      - name: ${name}\n`)[1];
  assert.ok(block, `qadam topilmadi: ${name}`);
  const lines = block.split('run: |\n')[1].split('\n');
  const end = lines.findIndex(
    (line) => line && !line.startsWith(' '.repeat(10)),
  );
  return lines
    .slice(0, end === -1 ? undefined : end)
    .map((line) => line.slice(10))
    .join('\n');
}

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-prod-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const server = join(dir, 'server');
  cpSync('scripts', join(server, 'scripts'), { recursive: true });
  // o'z testi bor (production-env.test.mjs) — bu yerda faqat chaqirilishi kerak
  writeFileSync(
    join(server, 'scripts/validate-production-env.sh'),
    'echo ENV-OK\n',
  );
  writeFileSync(
    join(server, '.env.production'),
    'DOMAIN=http://api.example.com\nDB_USERNAME=u\nDB_NAME=d\nJWT_SECRET=maxfiy-qiymat\n',
  );
  writeFileSync(join(dir, 'services'), `${services.join('\n')}\n`);
  const setQueues = (silent = []) =>
    writeFileSync(
      join(dir, 'queues'),
      // eski navbat ham serverda turibdi — u «tayyor emas» deb chiqmasligi kerak
      `name\tmessages\tconsumers\nsearch_queue_v2\t0\t0\n${queues
        .map((name) => `${name}\t0\t${silent.includes(name) ? 0 : 1}\n`)
        .join('')}`,
    );
  setQueues();
  // Gateway javoblari navbat bilan, oxirgisi takrorlanadi: HTTP kodi, `refused` yoki `hang`
  const setReady = (...answers) =>
    writeFileSync(join(dir, 'ready'), answers.join(' '));
  setReady('200');
  // Probe'ning o'zi haqiqiy node'da yuradi, faqat fetch almashtirilgan
  writeFileSync(
    join(dir, 'fetch.cjs'),
    `const fs = require('node:fs');
globalThis.fetch = async (url, { signal } = {}) => {
  if (url !== 'http://127.0.0.1:3000/api/v1/health/readiness') process.exit(9);
  const [answer, ...rest] = fs.readFileSync('${dir}/ready', 'utf8').split(' ');
  if (rest.length) fs.writeFileSync('${dir}/ready', rest.join(' '));
  if (answer === 'refused') throw new TypeError('fetch failed');
  if (answer === 'hang') {
    if (!(signal instanceof AbortSignal)) process.exit(9);
    throw new DOMException('', 'TimeoutError');
  }
  return { status: Number(answer), ok: answer === '200' };
};
`,
  );
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const tool = (name, body) =>
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}`, { mode: 0o755 });
  // Haqiqiy ssh kabi: qolgan argumentlar masofadagi shellga bitta satr bo'lib boradi, stdin — quvur
  // SSH_SILENT — skript yurmadi, lekin kod 0
  tool(
    'ssh',
    `[ -z "\${SSH_SILENT:-}" ] || exit 0
while [ "$1" != user@host ]; do shift; done
shift
printf 'ssh %s\\n' "$*" >> "${dir}/calls"
sed 's#/srv/marketplace#${server}#g' | sh -c "$(printf '%s' "$*" | sed 's#/srv/marketplace#${server}#g')"
`,
  );
  // Haqiqiy \`docker compose exec -T\` kabi stdin ni oxirigacha o'qiydi. FAIL — shu matnli buyruq yiqiladi
  tool(
    'docker',
    `printf 'docker %s\\n' "$*" | tr '\\n' ' ' >> "${dir}/calls"; echo >> "${dir}/calls"
case "$*" in *' exec '*|*' -i '*) cat > /dev/null ;; esac
if [ -n "\${FAIL:-}" ]; then case "$*" in *"$FAIL"*) echo maxfiy-qiymat >&2; exit 1 ;; esac; fi
case "$*" in
  *health/readiness*) for probe in "$@"; do :; done; exec node -r "${dir}/fetch.cjs" -e "$probe" ;;
  *list_queues*) cat "${dir}/queues" ;;
  *'config --services') cat "${dir}/services" ;;
  *pg_dump*) printf 'dump' ;;
esac
`,
  );
  tool('sleep', 'exec /bin/sleep 0.05\n');
  tool(
    'curl',
    `printf 'curl %s\\n' "$*" >> "${dir}/calls"
out=/dev/stdout
while [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; url=$1; shift; done
echo "$url" > "${dir}/url"
if [ -n "\${SMOKE_REFUSED:-}" ]; then printf 000; exit 7; fi
printf '%s' "$SMOKE_BODY" > "$out"
[ "$out" = /dev/stdout ] || printf '%s' "\${SMOKE_CODE:-200}"
`,
  );
  const run = (name, env = {}) => {
    rmSync(join(dir, 'calls'), { force: true });
    // GitHub: `run` — fayl, `bash -e` bilan (pipefail sukutda yo'q)
    writeFileSync(join(dir, 'step.sh'), step(name));
    const result = spawnSync('bash', ['-e', join(dir, 'step.sh')], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: dir,
        RUNNER_TEMP: dir,
        GITHUB_OUTPUT: join(dir, 'output'),
        DEPLOY_USER: 'user',
        DEPLOY_HOST: 'host',
        DEPLOY_DOMAIN: '',
        DEPLOY_READY_TIMEOUT: '1',
        ...env,
      },
    });
    const calls = existsSync(join(dir, 'calls'))
      ? readFileSync(join(dir, 'calls'), 'utf8').split('\n')
      : [];
    const log = `${result.stdout}\n${result.stderr}`;
    return { ...result, calls, log };
  };
  return { dir, server, run, setQueues, setReady };
}

const deploy = 'Docker stackni yangilash';
const position = (calls, text) =>
  calls.findIndex((call) => call.includes(text));
const notReady = (log) =>
  [...log.matchAll(/^TAYYOR EMAS: ([\w-]+)/gm)].map(([, name]) => name);

test('deploy: readiness dan keyingi qadamlar ham yuradi (stdin ichki buyruqqa ketmaydi), oxirida DEPLOY_TUGADI', (t) => {
  const { run } = workspace(t);
  const result = run(deploy);
  assert.equal(result.status, 0, result.log);
  const order = [
    'caddy validate',
    ' build',
    ' up -d --remove-orphans',
    'health/readiness',
    'pg_dump',
    'pg_restore',
    'image prune -f',
    'docker-compose.prod.yml ps',
  ].map((text) => position(result.calls, text));
  assert.ok(!order.includes(-1), result.calls.join('\n'));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
  for (const line of [
    /^ENV-OK$/m,
    /^Hamma servis tayyor/m,
    /^Backup tayyor/m,
    /^Restore testi muvaffaqiyatli/m,
    /^DEPLOY_TUGADI$/m,
  ])
    assert.match(result.stdout, line);
});

test('deploy: servis tayyor bo‘lmasa — muddat ichida qizil, servis nomi ko‘rinadi, loglar chiqmaydi', (t) => {
  const { run, setQueues, setReady } = workspace(t);
  setQueues(['lead_queue_v2', 'integration_queue_v2']);
  setReady('hang');
  const result = run(deploy);
  assert.notEqual(result.status, 0, result.log);
  assert.deepEqual(notReady(result.stdout), [
    'elchi-integration',
    'lead-service',
  ]);
  assert.equal(position(result.calls, 'pg_dump'), -1);
  assert.doesNotMatch(result.stdout, /DEPLOY_TUGADI/);
  assert.match(result.stdout, /javob yo‘q \(15 s\)/);
  // repo ochiq — Actions logini hamma o'qiydi
  assert.equal(position(result.calls, ' logs '), -1);
  assert.doesNotMatch(result.log, /maxfiy-qiymat/);
});

test('deploy: har servis o‘z navbati bilan tekshiriladi; hammasi tinglayotgan bo‘lsa — baza yoki osilib qolgan servis', (t) => {
  const { run, setQueues, setReady } = workspace(t);
  setReady('503');
  setQueues(queues);
  const all = notReady(run(deploy).stdout);
  assert.equal(queues.length, 10);
  assert.deepEqual(
    all,
    services.filter((name) => /-service$|^elchi-/.test(name)).sort(),
  );
  assert.equal(all.length, queues.length);

  setQueues();
  const listening = run(deploy);
  assert.notEqual(listening.status, 0);
  assert.deepEqual(notReady(listening.stdout), []);
  assert.match(
    listening.stdout,
    /HTTP 503[^]*bazaga ulana olmayotgani yoki osilib/,
  );
});

test('deploy: sekin ko‘tarilgan servisni kutadi; gateway yoki RabbitMQ ning o‘zi yiqilsa — shuni aytadi', (t) => {
  const { run, setReady } = workspace(t);
  setReady('refused', 'hang', '503', '200');
  const slow = run(deploy, { DEPLOY_READY_TIMEOUT: '30' });
  assert.equal(slow.status, 0, slow.log);
  assert.equal(slow.stdout.match(/^Hali tayyor emas/gm).length, 3);

  setReady('refused');
  assert.deepEqual(notReady(run(deploy).stdout), ['api-gateway']);
  setReady('200');
  for (const [FAIL, name] of [
    ['exec -T api-gateway', 'api-gateway'], // konteyner to'xtagan
    ['exec -T rabbitmq', 'rabbitmq'],
  ]) {
    if (name === 'rabbitmq') setReady('503');
    const result = run(deploy, { FAIL });
    assert.notEqual(result.status, 0, name);
    assert.deepEqual(notReady(result.stdout), [name]);
    assert.doesNotMatch(result.stdout, /bazaga ulana olmayotgani/);
    assert.doesNotMatch(result.log, /maxfiy-qiymat/);
  }
});

test('deploy: skript yurmay 0 bilan tugasa, zaxira yoki tiklash sinovi yiqilsa — qizil', (t) => {
  const { run } = workspace(t);
  const silent = run(deploy, { SSH_SILENT: '1' });
  assert.notEqual(silent.status, 0);
  assert.match(silent.stdout, /::error::.*DEPLOY_TUGADI/);
  for (const FAIL of [' build', ' up -d', 'pg_dump', 'pg_restore']) {
    const result = run(deploy, { FAIL });
    assert.notEqual(result.status, 0, FAIL);
    assert.doesNotMatch(result.stdout, /DEPLOY_TUGADI$/m, FAIL);
  }
});

test('public smoke manzili: domen bo‘lsa doim https; domensiz (`:80`) — deploy ham, manzil ham HTTP da ishlaydi', (t) => {
  const { dir, server, run } = workspace(t);
  const url = (env) => {
    rmSync(join(dir, 'output'), { force: true });
    const result = run('Public smoke manzilini aniqlash', env);
    assert.equal(result.status, 0, result.log);
    return readFileSync(join(dir, 'output'), 'utf8').trim();
  };
  const path = '/api/v1/health/readiness';
  // serverdagi .env.production: tunnel rejimi (http://api.example.com)
  assert.equal(url(), `url=https://api.example.com${path}`);
  for (const DEPLOY_DOMAIN of [
    'a.example.com',
    'http://a.example.com/',
    'https://a.example.com',
  ])
    assert.equal(url({ DEPLOY_DOMAIN }), `url=https://a.example.com${path}`);

  writeFileSync(
    join(server, '.env.production'),
    'DOMAIN=:80\nDB_USERNAME=u\nDB_NAME=d\n',
  );
  assert.equal(url(), `url=http://host${path}`);
  assert.equal(run(deploy).status, 0);
});

test('public smoke: faqat 200 va readiness tanasi; 301, Cloudflare sahifasi va 503 — qizil', (t) => {
  const { dir, run } = workspace(t);
  const SMOKE_URL = 'https://api.example.com/api/v1/health/readiness';
  const smoke = (SMOKE_CODE, SMOKE_BODY) =>
    run('Public smoke', { SMOKE_URL, SMOKE_CODE, SMOKE_BODY });
  const ready = JSON.stringify({
    statusCode: 200,
    message: 'OK',
    data: { status: 'ready', services: {} },
  });
  const ok = smoke('200', ready);
  assert.equal(ok.status, 0, ok.log);
  assert.equal(readFileSync(join(dir, 'url'), 'utf8').trim(), SMOKE_URL);
  for (const [code, body] of [
    ['301', '<title>301 Moved Permanently</title>'],
    ['301', ready],
    ['200', '<title>Just a moment...</title>'],
    ['503', '{"statusCode":503}'],
  ]) {
    const result = smoke(code, body);
    assert.notEqual(result.status, 0, `${code} ${body}`);
    assert.match(result.stdout, new RegExp(`::error::.*${code}`));
    assert.equal(result.calls.filter(Boolean).length, 12);
  }
  const refused = run('Public smoke', { SMOKE_URL, SMOKE_REFUSED: '1' });
  assert.notEqual(refused.status, 0);
  assert.equal(refused.calls.filter(Boolean).length, 12, 'qayta urinadi');
});

test('concurrency: `main` deployi bekor bo‘lmaydi va bitta guruhda; PR bekor bo‘ladi; `dev` — har commit alohida', () => {
  const [, block] = /^concurrency:\n((?: .*\n)+)/m.exec(workflow);
  assert.match(
    block,
    /^ {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m,
  );
  assert.match(
    block,
    /^ {2}group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}\$\{\{ github\.ref == 'refs\/heads\/dev' && format\('-\{0\}', github\.sha\) \|\| '' \}\}$/m,
  );
  // osilgan ish navbatdagi deployni to'smasin: har job muddatli
  const jobs = workflow
    .split(/^jobs:$/m)[1]
    .split(/^ {2}(?=[\w-]+:$)/m)
    .slice(1);
  assert.equal(jobs.length, 3);
  for (const text of jobs) assert.match(text, /^ {4}timeout-minutes: \d+/m);
  const job = jobs.find((text) => text.startsWith('deploy-production:'));
  assert.match(
    job,
    /if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/,
  );
});
