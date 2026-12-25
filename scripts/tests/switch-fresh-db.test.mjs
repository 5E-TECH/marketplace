// BE-40: prodni yangi bo'sh bazaga o'tkazish — scripts/switch-fresh-db.sh va launch-fresh-db.yml. Skriptlar haqiqiy, docker va
// ssh soxta: bazalar va navbatlar — fayllarda, gateway so'rovlari haqiqiy node'da (faqat fetch almashtirilgan).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';

/** Holatlar yonma-yon yuradi: har birida o'nlab qisqa jarayon bor. */
const each = (cases, check) => Promise.all(cases.map(check));
async function exec(command, args, options) {
  const child = spawn(command, args, options);
  child.stdin.end();
  const output = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr'])
    child[name].setEncoding('utf8').on('data', (part) => {
      output[name] += part;
    });
  const [status] = await once(child, 'close');
  return { status, ...output };
}

const NEW_DB = 'elchi_marketplace_v2';
const PHONE = '+998901234567';
const compose = readFileSync('docker-compose.prod.yml', 'utf8');
const services = compose
  .split(/^services:$/m)[1]
  .split(/^volumes:$/m)[0]
  .split(/^ {2}(?=[\w-]+:$)/m)
  .slice(1)
  .map((text) => ({
    name: text.slice(0, text.indexOf(':')),
    app: text.includes('<<: *app'),
  }));
const ENV = `# izoh qoladi
DB_HOST=postgres
DB_USERNAME=bazachi
DB_PASSWORD=maxfiy-baza-paroli
DB_NAME=eski_baza_nomi
RABBITMQ_USER=navbatchi
RABBITMQ_PASSWORD=maxfiy-navbat-paroli
RABBITMQ_URL=amqp://navbatchi:maxfiy-navbat-paroli@rabbitmq:5672
MINIO_ACCESS_KEY=maxfiy-minio-nomi
MINIO_SECRET_KEY=maxfiy-minio-kaliti
CORS_ORIGINS=https://kabinet.maxfiy.uz
JWT_SECRET=maxfiy-eski-jwt-0123456789
JWT_REFRESH_SECRET=maxfiy-eski-refresh-0123456789
INTEGRATION_CREDENTIAL_SECRET=maxfiy-integratsiya-0123456789
ELCHI_PARTNER_API_URL=https://elchi.maxfiy.uz
ELCHI_PARTNER_API_KEY=maxfiy-elchi-kaliti
ELCHI_OUTBOX_RELAY=off
SITE_ORDER_CONFIRM_URL=https://sayt.maxfiy.uz/tasdiq
SMS_LOGIN=on
LEAD_LANDING_BASE_URL=
`;

/** FAIL — shu matnli birinchi buyruq yiqiladi, DEAD — har safar. */
const DOCKER = `W="$FAKE_DIR"
printf '%s\\n' "$*" | tr '\\n' ' ' >> "$W/calls"; echo >> "$W/calls"
echo "maxfiy-docker-xatosi 10.20.30.40 ${PHONE}" >&2
if [ -n "\${DEAD:-}" ]; then case "$*" in *"$DEAD"*) exit 1 ;; esac; fi
if [ -n "\${FAIL:-}" ] && [ ! -e "$W/failed" ]; then case "$*" in *"$FAIL"*) : > "$W/failed"; exit 1 ;; esac; fi
if [ -n "\${STUCK:-}" ] && [ -e "$W/up" ]; then case "$*" in *' stop '*) exit 1 ;; esac; fi
env_of() { sed -n "s/^$1=//p" .env.production | tail -n 1; }
db=''; sql=''; prev=''
for a in "$@"; do [ "$prev" = -d ] && db=$a; prev=$a; sql=$a; done
quoted=$(printf '%s' "$sql" | sed -n "s/.*datname = '\\([^']*\\)'.*/\\1/p")
case "$*" in
  *pg_dump*) printf 'dump' ;;
  *'FROM pg_database WHERE'*) if [ -e "$W/db/$quoted" ]; then echo 1; else echo 0; fi ;;
  *'FROM pg_class'*) cat "$W/db/$db" ;;
  *'CREATE DATABASE'*) echo 0 > "$W/db/$(printf '%s' "$sql" | cut -d'"' -f2)" ;;
  *'ALTER DATABASE'*) mv "$W/db/$(printf '%s' "$sql" | cut -d'"' -f2)" "$W/db/$(printf '%s' "$sql" | cut -d'"' -f4)" ;;
  *to_regclass*) echo identity.users ;;
  *'SELECT role, count'*) printf 'BUYER|7\\nSELLER|2\\nSUPERADMIN|1\\n' ;;
  *'SELECT phone'*) echo "\${OLD_ADMIN-${PHONE}}" ;;
  *"column_name = 'source'"*) echo 1 ;;
  *'WHERE source IS NOT NULL'*) echo 0 ;;
  *pg_database_size*) echo 42 ;;
  *"role = 'SUPERADMIN'"*) echo "\${ADMINS:-1}" ;;
  *'SELECT 1') echo 1 ;;
  *list_queues*) printf 'name\\tmessages\\tconsumers\\n'; cat "$W/queues" ;;
  *' monitor node '*)
    cat > "$W/mover.mjs"
    while [ "$1" != - ]; do shift; done; shift
    for pair in "$@"; do
      awk -v from="\${pair%%=*}" -v to="\${pair#*=}" 'BEGIN { OFS = "\\t" }
        $1 == from { n = $2; $2 = 0 } $1 == to { seen = 1; base = $2; next }
        { print } END { print to, n + base, 0 }' "$W/queues" | awk '$2 > 0 || $1 !~ /-[0-9]+$/' > "$W/queues.new"
      mv "$W/queues.new" "$W/queues"
    done
    # .retry dagi xabar shu orada asosiy navbatga qaytdi
    if [ -n "\${RETRY_BACK:-}" ] && [ ! -e "$W/retried" ]; then
      : > "$W/retried"; printf 'checkout_queue_v2\\t4\\t0\\n' >> "$W/queues"
    fi ;;
  *'config --services') cat "$W/services" ;;
  *'FROM integration.geo_cache'*) echo 'viloyat 14 (SOATO bor: 14), tuman 200 (SOATO bor: 200), o‘chirilgan 1' ;;
  *'exec -T elchi-integration'*)
    export ELCHI_PARTNER_API_URL="$(env_of ELCHI_PARTNER_API_URL)" ELCHI_PARTNER_API_KEY="$(env_of ELCHI_PARTNER_API_KEY)"
    exec node -r "$W/fetch.cjs" -e "$sql" ;;
  *' logs '*) echo "identity.users da eski rollar bor (BUYER: 7) maxfiy-xom-log ${PHONE}" ;;
  *' up -d '*)
    if [ -n "\${TERM_AT_UP:-}" ] && [ ! -e "$W/failed" ]; then
      : > "$W/failed"; kill -TERM "$(ps -o ppid= -p $PPID)"
    fi
    : > "$W/up"
    if [ "$(env_of DB_NAME)" = ${NEW_DB} ]; then
      echo 120 > "$W/db/${NEW_DB}"
      [ -z "\${NEW_MESSAGES:-}" ] || printf 'lead_queue_v2\\t2\\t1\\n' >> "$W/queues"
    fi ;;
  *'exec -T api-gateway'*)
    export SEED_ADMIN_PHONE="$(env_of SEED_ADMIN_PHONE)" SEED_ADMIN_PASSWORD="$(env_of SEED_ADMIN_PASSWORD)"
    export FAKE_DB="$(env_of DB_NAME)" FAKE_JWT="$(env_of JWT_SECRET)"
    exec node -r "$W/fetch.cjs" -e "$sql" ;;
esac
`;
/** Eski bazada identity yotibdi: readiness 503, login-methods 504. */
const FETCH = `const fs = require('node:fs');
globalThis.fetch = async (url, init = {}) => {
  if (!(init.signal instanceof AbortSignal)) process.exit(9);
  if (url.startsWith(process.env.ELCHI_PARTNER_API_URL + '/partner/'))
    return { status: 401, ok: false, text: async () => 'maxfiy-elchi-javobi' };
  const fresh = process.env.FAKE_DB === '${NEW_DB}';
  const reply = (status, data) => ({ status, ok: status < 300, json: async () => ({ statusCode: status, message: 'OK', data }) });
  if (url.endsWith('/health/readiness')) return reply(fresh && !process.env.NOT_READY ? 200 : 503);
  const stopped = process.env.STOPPED && !fs.existsSync(process.env.FAKE_DIR + '/up');
  if (url.endsWith('/auth/login-methods')) return fresh && !stopped ? reply(200, { smsLogin: process.env.SMS_ON === '1' }) : reply(504);
  if (url.endsWith('/auth/login')) {
    fs.writeFileSync(process.env.FAKE_DIR + '/login.json', init.body);
    return reply(Number(process.env.LOGIN || 201));
  }
  process.exit(9);
};
`;

function workspace(t, env = ENV) {
  const dir = mkdtempSync(join(tmpdir(), 'be40-switch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const server = join(dir, 'server');
  mkdirSync(join(dir, 'db'), { recursive: true });
  mkdirSync(join(dir, 'bin'));
  mkdirSync(server);
  const envPath = join(server, '.env.production');
  writeFileSync(envPath, env, { mode: 0o640 });
  writeFileSync(join(server, 'docker-compose.prod.yml'), compose);
  writeFileSync(join(dir, 'db/eski_baza_nomi'), '300\n');
  writeFileSync(
    join(dir, 'services'),
    services.map(({ name }) => `${name}\n`).join(''),
  );
  const queues = [
    ['identity_queue_v2', 11, 0],
    ['identity_queue_v2.dlq', 0, 0],
    ['finance_queue_v2', 0, 1],
    ['finance_queue_v2.dlq', 3, 0],
  ];
  writeFileSync(
    join(dir, 'queues'),
    queues.map((row) => `${row.join('\t')}\n`).join(''),
  );
  writeFileSync(join(dir, 'fetch.cjs'), FETCH);
  const tool = (name, body) =>
    writeFileSync(join(dir, 'bin', name), `#!/bin/sh\n${body}`, {
      mode: 0o755,
    });
  tool('docker', DOCKER);
  tool('sleep', 'exec /bin/sleep 0.02\n');
  tool('curl', 'exit 0\n');
  // haqiqiy ssh kabi: buyruq masofadagi shellda, stdin — quvur
  tool(
    'ssh',
    `while [ "$1" != user@10.20.30.40 ]; do shift; done; shift
echo 'Warning: 10.20.30.40' >&2
if [ -n "\${SSH_SILENT:-}" ]; then cat > /dev/null; exit 0; fi
exec sh -c "$(printf '%s' "$*" | sed 's#/srv/marketplace#${server}#g')"
`,
  );
  const options = (extra) => ({
    cwd: server,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      HOME: dir,
      FAKE_DIR: dir,
      DEPLOY_READY_TIMEOUT: '1',
      ...extra,
    },
  });
  const read = (path) => readFileSync(join(dir, path), 'utf8');
  const calls = () =>
    existsSync(join(dir, 'calls'))
      ? read('calls').split('\n').filter(Boolean)
      : [];
  /** Env fayllaridagi hamma qiymat (bayroq va bo'shdan tashqari) — ekranga chiqmasligi kerak. */
  const secrets = () =>
    readdirSync(server)
      .filter((name) => name.startsWith('.env.production'))
      .flatMap((name) => readFileSync(join(server, name), 'utf8').split('\n'))
      .filter((line) => /^[A-Z]/.test(line) && !line.startsWith('DB_HOST='))
      .map((line) => line.slice(line.indexOf('=') + 1))
      .filter(
        (value) => value && !['on', 'off', 'false', NEW_DB].includes(value),
      )
      .concat(PHONE, PHONE.slice(4), '10.20.30.40', 'maxfiy');
  const clean = (log) => {
    for (const secret of secrets())
      assert.ok(!log.includes(secret), `logga chiqdi: ${secret}\n${log}`);
  };
  const run = async (args = [], extra = {}) => {
    for (const name of ['calls', 'failed', 'login.json', 'up', 'retried'])
      rmSync(join(dir, name), { force: true });
    const script = join(process.cwd(), 'scripts/switch-fresh-db.sh');
    const result = await exec('sh', [script, ...args], options(extra));
    const log = `${result.stdout}\n${result.stderr}`;
    clean(log);
    // hech bir yo'lda baza ham, navbat ham o'chirilmaydi
    assert.doesNotMatch(
      calls().join('\n'),
      /DROP|dropdb|delete_queue|purge|down|volume/i,
    );
    assert.ok(existsSync(join(dir, 'db/eski_baza_nomi')));
    return { ...result, log, calls: calls() };
  };
  const envFile = (path = envPath) =>
    Object.fromEntries(
      readFileSync(path, 'utf8')
        .split('\n')
        .filter((line) => /^[A-Z]/.test(line))
        .map((line) => [
          line.slice(0, line.indexOf('=')),
          line.slice(line.indexOf('=') + 1),
        ]),
    );
  return {
    dir,
    server,
    run,
    read,
    calls,
    clean,
    options,
    envFile,
    envPath,
    queues,
  };
}
/** Hech narsani o'zgartirmaydigan chaqiruvlar. */
const mutating = (calls) =>
  calls.filter((call) => /CREATE|ALTER|pg_dump| stop | up -d| run /.test(call));
const files = (dir) => readdirSync(dir).sort();

test('hisobot (--apply siz): faqat o‘qiydi; servis, sabab, rollar, navbat va sozlama holati ko‘rinadi, qiymatlar yo‘q', async (t) => {
  const { run, server, read, envPath } = workspace(t);
  const before = [files(server), readFileSync(envPath, 'utf8'), read('queues')];
  const result = await run([NEW_DB]);
  assert.equal(result.status, 0, result.log);
  assert.deepEqual(mutating(result.calls), []);
  assert.deepEqual(before, [
    files(server),
    readFileSync(envPath, 'utf8'),
    read('queues'),
  ]);
  for (const line of [
    'TAYYOR EMAS: identity-service — navbatini hech kim tinglamayapti',
    'GET /auth/login-methods → HTTP 504',
    'identity-service logida «eski rollar bor»: ha',
    'identity-service logida «Config validation error»: yo‘q',
    'identity.users BUYER: 7',
    'identity.users SUPERADMIN: 1',
    'Hozirgi baza: viloyat 14 (SOATO bor: 14), tuman 200 (SOATO bor: 200), o‘chirilgan 1',
    'Elchi GET /partner/regions → HTTP 401',
    'identity_queue_v2: 11',
    'finance_queue_v2.dlq: 3',
    'BACKUP_REMOTE: yo‘q',
    'LEAD_LANDING_BASE_URL: bo‘sh',
    'ELCHI_PARTNER_API_KEY: bor',
    'ELCHI_OUTBOX_RELAY: bor (o‘chiq)',
    'SMS_LOGIN: bor (yoqilgan)',
    `Yangi baza ${NEW_DB}: yo‘q`,
    'Superadmin raqami: eski bazadagi eng eski faol SUPERADMIN',
    'Natija: to‘siq yo‘q, --apply mumkin',
    'Hech narsa o‘zgarmadi',
  ])
    assert.ok(
      result.stdout.split('\n').includes(line),
      `${line}\n${result.log}`,
    );
  // yangi bazada ro'yxat bo'sh qolishi oldindan ko'rinadi
  assert.match(result.stdout, /DIQQAT: yangi bazada[^\n]*restore-geo\.sh/);
  assert.match(
    result.stdout,
    /Hajmi: 42 MB; diskda bo‘sh joy: \d+ MB\n[^]*OTISH_TUGADI\n$/,
  );
});

test('--apply: zaxira → bo‘sh baza → servislar to‘xtaydi → xabarlar chetga → yangi sozlama → tekshiruv', async (t) => {
  const w = workspace(t);
  const result = await w.run([NEW_DB, '--apply']);
  assert.equal(result.status, 0, result.log);
  assert.match(result.stdout, /\nOTISH_TUGADI\n$/);
  assert.match(result.stdout, /Superadmin bilan kirish: HTTP 201/);
  assert.match(result.stdout, /QARZ: .*T8, TC4/);
  assert.deepEqual(
    mutating(result.calls).map(
      (call) =>
        /CREATE|pg_dump| stop | up -d| run /.exec(call)[0].trim().split(' ')[0],
    ),
    ['pg_dump', 'CREATE', 'stop', 'run', 'up'],
  );
  assert.match(
    result.calls.find((call) => call.includes('SELECT phone')),
    /role = 'SUPERADMIN' AND is_active AND NOT is_blocked\s+AND NOT is_deleted ORDER BY created_at, id LIMIT 1/,
  );
  // tinglovchilar to'xtagan paytda ko'chadi: `run` ularni qayta ko'tarmasin
  assert.match(
    result.calls.find((call) => call.includes(' run ')),
    / run --rm -T --no-deps monitor /,
  );
  // faqat .env.production ni o'qiydigan servislar: Caddy domeni GitHub secret'ida bo'lishi mumkin
  const apps = services.filter(({ app }) => app).map(({ name }) => name);
  assert.equal(apps.length, 12);
  for (const name of [' stop ', ' up -d '])
    assert.deepEqual(
      result.calls
        .find((call) => call.includes(name))
        .split(name)[1]
        .trim()
        .split(' '),
      apps,
    );

  const old = readdirSync(w.server).filter((name) => name.includes('.oldin-'));
  assert.equal(old.length, 1);
  assert.equal(readFileSync(join(w.server, old[0]), 'utf8'), ENV);
  assert.equal(statSync(join(w.server, old[0])).mode & 0o777, 0o600);
  assert.equal(statSync(w.envPath).mode & 0o777, 0o640, 'huquqlar o‘zgarmaydi');
  assert.deepEqual(files(w.server), [
    '.env.production',
    '.env.production.lock',
    old[0],
    'backups',
    'docker-compose.prod.yml',
  ]);

  const env = w.envFile();
  const { JWT_SECRET, JWT_REFRESH_SECRET, SEED_ADMIN_PASSWORD, ...rest } = env;
  assert.match(JWT_SECRET, /^[0-9a-f]{64}$/);
  assert.match(JWT_REFRESH_SECRET, /^[0-9a-f]{64}$/);
  assert.notEqual(JWT_SECRET, JWT_REFRESH_SECRET);
  assert.match(SEED_ADMIN_PASSWORD, /^[0-9a-f]{24}$/);
  const expected = {
    ...w.envFile(join(w.server, old[0])),
    DB_NAME: NEW_DB,
    SMS_LOGIN: 'off',
    OPERATOR_PHONE_REVEAL: 'on',
    LEAD_OUTBOX_RELAY: 'on',
    SEED_ADMIN_PHONE: PHONE,
  };
  for (const key of [
    'JWT_SECRET',
    'JWT_REFRESH_SECRET',
    'SITE_ORDER_CONFIRM_URL',
  ])
    delete expected[key];
  assert.deepEqual(rest, expected, 'boshqa qator, Elchi ham — o‘zgarmaydi');
  assert.match(readFileSync(w.envPath, 'utf8'), /^# izoh qoladi\n/);
  assert.deepEqual(JSON.parse(w.read('login.json')), {
    phone: PHONE,
    password: SEED_ADMIN_PASSWORD,
  });

  // xabarlar o'chmadi: soni hisobotda, navbat nomida vaqt
  const stamp = old[0].split('-').at(-1);
  for (const line of [
    `identity_queue_v2.eski-${stamp}: 11`,
    `finance_queue_v2.dlq.eski-${stamp}: 3`,
  ])
    assert.ok(result.stdout.includes(line), result.stdout);
  assert.match(w.read('queues'), /^identity_queue_v2\t0\t/m);
  assert.equal(
    w.read('mover.mjs'),
    readFileSync('scripts/rmq-move.mjs', 'utf8'),
  );
  // xom chiqish — serverda, faqat egasi o'qiydi
  const log = files(join(w.server, 'backups')).find((name) =>
    name.startsWith('switch-fresh-db-'),
  );
  assert.equal(statSync(join(w.server, 'backups', log)).mode & 0o777, 0o600);
  assert.match(w.read(`server/backups/${log}`), /maxfiy-docker-xatosi/);
  assert.ok(
    files(join(w.server, 'backups')).some((name) =>
      /^elchi-arxiv-.*\.dump$/.test(name),
    ),
  );
});

test('takror yurgizish: prod allaqachon yangi bazada — hech narsa o‘zgarmaydi', async (t) => {
  const w = workspace(t);
  assert.equal((await w.run([NEW_DB, '--apply'])).status, 0);
  const before = [
    files(w.server),
    readFileSync(w.envPath, 'utf8'),
    w.read('queues'),
  ];
  for (const args of [[NEW_DB, '--apply'], [NEW_DB]]) {
    const again = await w.run(args);
    assert.equal(again.status, 0, again.log);
    assert.deepEqual(mutating(again.calls), []);
    assert.match(
      again.stdout,
      /allaqachon elchi_marketplace_v2 bazasida — sozlama va bazaga tegilmaydi[^]*SUPERADMIN: 1\nOTISH_TUGADI/,
    );
    assert.equal(existsSync(join(w.dir, 'login.json')), false);
  }
  assert.deepEqual(before, [
    files(w.server),
    readFileSync(w.envPath, 'utf8'),
    w.read('queues'),
  ]);
  // server o'tish o'rtasida o'chgan: sozlama yangi, servislar to'xtagan — hisobot aytadi, --apply ko'taradi
  const report = await w.run([NEW_DB], { STOPPED: '1' });
  assert.equal(report.status, 1);
  assert.deepEqual(mutating(report.calls), []);
  const resumed = await w.run([NEW_DB, '--apply'], { STOPPED: '1' });
  assert.equal(resumed.status, 0, resumed.log);
  assert.match(
    mutating(resumed.calls).join('\n'),
    /^[^\n]* up -d api-gateway [^\n]*$/,
  );
  assert.equal(readFileSync(w.envPath, 'utf8'), before[1]);
  // yangi baza bor, lekin tekshiruvdan o'tmaydi — jim «tayyor» emas
  const broken = await w.run([NEW_DB, '--apply'], { ADMINS: '0' });
  assert.equal(broken.status, 1);
  assert.doesNotMatch(broken.stdout, /OTISH_TUGADI/);
});

test('superadmin: ikkala SEED_ADMIN_* bor bo‘lsa o‘zgarmaydi; bittasi yo‘q bo‘lsa faqat o‘shasi to‘ldiriladi', async (t) => {
  const cases = [
    [
      "SEED_ADMIN_PHONE=+998935556677\nSEED_ADMIN_PASSWORD='maxfiy parol # 1'\n",
      '+998935556677',
      /^'maxfiy parol # 1'$/,
    ],
    ['SEED_ADMIN_PHONE=+998935556677\n', '+998935556677', /^[0-9a-f]{24}$/],
    ['SEED_ADMIN_PASSWORD=maxfiy-parol\n', PHONE, /^maxfiy-parol$/],
  ];
  await each(cases, async ([lines, phone, password]) => {
    const w = workspace(t, ENV + lines);
    const result = await w.run([NEW_DB, '--apply']);
    assert.equal(result.status, 0, result.log);
    assert.equal(w.envFile().SEED_ADMIN_PHONE, phone);
    assert.match(w.envFile().SEED_ADMIN_PASSWORD, password);
  });
});

test('to‘xtash: shart bajarilmasa sozlama ham, servislar ham tegilmaydi', async (t) => {
  const cases = [
    ['zaxira olinmadi', /zaxira olinmadi/, { extra: { FAIL: 'pg_dump' } }],
    ['yangi baza bo‘sh emas', /TO‘SIQ: .*bo‘sh emas/, { busy: true }],
    [
      'superadmin yo‘q',
      /TO‘SIQ: superadmin raqami/,
      { extra: { OLD_ADMIN: '' } },
    ],
    [
      'superadmin raqami yaroqsiz',
      /TO‘SIQ: superadmin raqami/,
      { extra: { OLD_ADMIN: '998901234567' } },
    ],
    [
      'migratsiya o‘chiq',
      /TO‘SIQ: DB_AUTO_MIGRATE/,
      { env: `${ENV}DB_AUTO_MIGRATE=false\n` },
    ],
    [
      'servis DB rollari',
      /TO‘SIQ: servis DB rollari/,
      { env: `${ENV}DB_USERNAME_IDENTITY=mkt_identity\n` },
    ],
    [
      'baza boshqa serverda',
      /TO‘SIQ: DB_HOST/,
      { env: ENV.replace('DB_HOST=postgres', 'DB_HOST=db.maxfiy.uz') },
    ],
    [
      'baza yaratilmadi',
      /yangi baza yaratilmadi/,
      { extra: { FAIL: 'CREATE DATABASE' } },
    ],
    [
      'sozlama yaroqsiz',
      /sozlama tekshiruvdan o‘tmadi .*: MONITOR_TOKEN kamida 16 belgi/,
      { env: `${ENV}MONITOR_TOKEN=maxfiy\n` },
    ],
    [
      'Postgres yo‘q',
      /Postgres javob bermadi/,
      { extra: { FAIL: 'SELECT 1' } },
    ],
    [
      'RabbitMQ yo‘q',
      /RabbitMQ navbatlari/,
      { extra: { DEAD: 'list_queues' } },
    ],
  ];
  await each(
    cases,
    async ([name, reason, { env = ENV, extra = {}, busy = false }]) => {
      const w = workspace(t, env);
      if (busy) writeFileSync(join(w.dir, `db/${NEW_DB}`), '5\n');
      const result = await w.run([NEW_DB, '--apply'], extra);
      assert.equal(result.status, 1, `${name}\n${result.log}`);
      assert.match(result.stdout, reason, name);
      assert.doesNotMatch(result.stdout, /OTISH_TUGADI|ORQAGA/, name);
      assert.equal(readFileSync(w.envPath, 'utf8'), env, name);
      assert.deepEqual(
        files(w.server).filter((file) => file.startsWith('.env')),
        ['.env.production', '.env.production.lock'],
        name,
      );
      assert.deepEqual(
        result.calls.filter((call) => / stop | up -d| run /.test(call)),
        [],
        name,
      );
      // hisobot ham shu to'siqni aytadi, lekin xato emas
      if (/TO‘SIQ/.test(reason.source)) {
        const dry = await w.run([NEW_DB], extra);
        assert.equal(dry.status, 0, name);
        assert.match(dry.stdout, reason, name);
        assert.match(dry.stdout, /--apply to‘xtaydi/, name);
      }
    },
  );
  const w = workspace(t);
  for (const args of [
    [],
    ['Yomon-Nom'],
    ['postgres'],
    ['template1'],
    ['1baza'],
    ['a'.repeat(41)],
    [NEW_DB, '--aply'],
  ]) {
    const result = await w.run(args);
    assert.equal(result.status, 2, args.join(' '));
    assert.deepEqual(result.calls, []);
  }
});

test('orqaga: o‘tish boshlangach istalgan xatoda eski sozlama, eski baza va xabarlar joyiga qaytadi, kod 1', async (t) => {
  const cases = [
    ['servis to‘xtamadi', /servislar to‘xtamadi/, { FAIL: ' stop ' }],
    ['xabarlar ko‘chmadi', /chetga olinmadi/, { FAIL: ' monitor node ' }],
    ['up yiqildi', /ko‘tarilmadi/, { FAIL: ' up -d ' }],
    ['readiness', /hamma servis tayyor bo‘lmadi/, { NOT_READY: '1' }],
    ['SMS yoqiq qoldi', /tekshiruvdan o‘tmadi/, { SMS_ON: '1' }],
    ['superadmin yo‘q', /tekshiruvdan o‘tmadi/, { ADMINS: '0' }],
    ['superadmin ikkita', /tekshiruvdan o‘tmadi/, { ADMINS: '2' }],
    ['signal', /ORQAGA/, { TERM_AT_UP: '1' }],
  ];
  await each(cases, async ([name, reason, extra]) => {
    const w = workspace(t);
    const result = await w.run([NEW_DB, '--apply'], extra);
    assert.equal(result.status, 1, `${name}\n${result.log}`);
    assert.match(result.stdout, reason, name);
    assert.match(result.stdout, /Eski holat qaytarildi/, name);
    assert.doesNotMatch(result.stdout, /OTISH_TUGADI|DIQQAT, qo‘lda/, name);
    assert.equal(readFileSync(w.envPath, 'utf8'), ENV, name);
    assert.equal(statSync(w.envPath).mode & 0o777, 0o640, name);
    // oxirgi o'zgarish — eski sozlama bilan qayta ko'tarish
    assert.match(mutating(result.calls).at(-1), / up -d api-gateway /, name);
    assert.deepEqual(
      w.read('queues').trim().split('\n').sort(),
      w.queues.map((row) => [row[0], row[1], row[2]].join('\t')).sort(),
      name,
    );
    // chala baza o'chmaydi, faqat nomi bo'shaydi — o'sha nom bilan qayta urinish mumkin
    assert.deepEqual(
      files(join(w.dir, 'db')).map((file) => file.replace(/\d{14}$/, '…')),
      /to‘xtamadi|chetga|ko‘tarilmadi/.test(reason.source)
        ? [NEW_DB, 'eski_baza_nomi']
        : [`${NEW_DB}_xato_…`, 'eski_baza_nomi'],
      name,
    );
    if (name !== 'readiness') return;
    const retry = await w.run([NEW_DB, '--apply']);
    assert.equal(retry.status, 0, `${name}\n${retry.log}`);
  });
});

test('orqaga: yangi baza bilan yozilgan xabar eski bazaga tushmaydi — chetda, soni logda', async (t) => {
  const w = workspace(t);
  const result = await w.run([NEW_DB, '--apply'], {
    NOT_READY: '1',
    NEW_MESSAGES: '1',
  });
  assert.equal(result.status, 1);
  const queues = w.read('queues');
  assert.match(queues, /^identity_queue_v2\t11\t/m);
  assert.match(queues, /^lead_queue_v2\t0\t/m);
  assert.match(queues, /^lead_queue_v2\.yangi-\d+\t2\t/m);
  assert.match(
    result.stdout,
    /Yangi bazadan qolgan xabarlar chetda[^\n]*\n {3}lead_queue_v2\.yangi-\d+: 2\n/,
  );
  // xabarlar ko'chayotganda servislar to'xtagan bo'ladi
  assert.deepEqual(
    mutating(result.calls)
      .slice(-5)
      .map((call) => / stop | up -d| run |ALTER/.exec(call)[0].trim()),
    ['stop', 'run', 'run', 'ALTER', 'up -d'],
  );
});

test('orqaga: servislar to‘xtamasa eski xabarlar chetda qoladi (yangi bazadagi servis olib ketmasin)', async (t) => {
  const w = workspace(t);
  const result = await w.run([NEW_DB, '--apply'], {
    NOT_READY: '1',
    STUCK: '1',
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /DIQQAT, qo‘lda tuzatiladi:.*\.eski-\d+/);
  assert.match(w.read('queues'), /^identity_queue_v2\.eski-\d+\t11\t/m);
  assert.match(w.read('queues'), /^identity_queue_v2\t0\t/m);
  assert.doesNotMatch(result.calls.join('\n'), /ALTER/);
  assert.equal(readFileSync(w.envPath, 'utf8'), ENV);
  assert.match(mutating(result.calls).at(-1), / up -d /);
});

test('--apply: shu orada `.retry` dan qaytgan xabar ham chetga olinadi; superadmin kira olmasa — ogohlantirish', async (t) => {
  const w = workspace(t);
  const result = await w.run([NEW_DB, '--apply'], {
    RETRY_BACK: '1',
    LOGIN: '401',
  });
  assert.equal(result.status, 0, result.log);
  assert.match(result.stdout, /checkout_queue_v2\.eski-\d+: 4/);
  assert.match(w.read('queues'), /^checkout_queue_v2\t0\t/m);
  assert.match(result.stdout, /HTTP 401\nDIQQAT: superadmin kira olmadi/);
});

test('bir vaqtda ikkita o‘tish yurmaydi: ikkinchisi hech narsaga tegmaydi, hisobot buni aytadi', async (t) => {
  const w = workspace(t);
  const lock = `${w.envPath}.lock`;
  const holder = spawn('flock', [lock, 'sh', '-c', 'echo; exec cat'], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(() => holder.kill());
  await once(holder.stdout, 'data');
  const second = await w.run([NEW_DB, '--apply']);
  assert.equal(second.status, 1);
  assert.match(second.stdout, /XATO: boshqa o‘tish yuryapti/);
  assert.deepEqual(second.calls, []);
  const report = await w.run([NEW_DB]);
  assert.equal(report.status, 0);
  assert.match(report.stdout, /DIQQAT: hozir o‘tish yuryapti/);
  holder.stdin.end();
  await once(holder, 'close');
  assert.equal((await w.run([NEW_DB, '--apply'])).status, 0);
});

test('orqaga: qaytarishning o‘zi chala qolsa — nima qilinmagani aytiladi', async (t) => {
  const w = workspace(t);
  const result = await w.run([NEW_DB, '--apply'], { DEAD: ' up -d ' });
  assert.equal(result.status, 1);
  assert.match(
    result.stdout,
    /DIQQAT, qo‘lda tuzatiladi: servislarni ko‘tarish;\nEski sozlama nusxasi: \.env\.production\.oldin-\d+/,
  );
  assert.equal(readFileSync(w.envPath, 'utf8'), ENV);
});

test('SSH o‘rtada uzilsa (stdout yopiq) — o‘tish serverda oxirigacha boradi', (t) => {
  const w = workspace(t);
  const script = join(process.cwd(), 'scripts/switch-fresh-db.sh');
  const result = spawnSync(
    'sh',
    ['-c', `sh '${script}' ${NEW_DB} --apply | grep -m1 'O‘tish —'; sleep 1`],
    w.options({}),
  );
  assert.match(result.stdout, /O‘tish/);
  const log = () =>
    files(join(w.server, 'backups')).find((name) => name.endsWith('.log'));
  const deadline = Date.now() + 30_000;
  while (
    Date.now() < deadline &&
    !(log() && w.read(`server/backups/${log()}`).includes('OTISH_TUGADI'))
  )
    spawnSync('/bin/sleep', ['0.1']);
  assert.match(w.read(`server/backups/${log()}`), /OTISH_TUGADI\n$/);
  assert.equal(w.envFile().DB_NAME, NEW_DB);
});

// ── Xabarlarni ko'chirish: haqiqiy RabbitMQ (CI da TEST_RABBITMQ_URL) ──
const rabbit = process.env.TEST_RABBITMQ_URL;
test(
  'rmq-move: xabarlar sarlavhasi va tartibi bilan ko‘chadi va qaytadi; yo‘q navbatga yuborilmaydi',
  { skip: !rabbit && 'TEST_RABBITMQ_URL yo‘q' },
  async (t) => {
    const { default: amqp } = await import('amqplib');
    const connection = await amqp.connect(rabbit);
    const channel = await connection.createChannel();
    const queue = `be40_move_${process.pid}`;
    const aside = `${queue}.eski-20261224000000`;
    t.after(async () => {
      for (const name of [queue, aside]) await channel.deleteQueue(name);
      await connection.close();
    });
    await channel.assertQueue(queue, { durable: true });
    for (let i = 0; i < 450; i++)
      channel.sendToQueue(queue, Buffer.from(`{"n":${i}}`), {
        persistent: true,
        correlationId: `c${i}`,
        replyTo: 'amq.rabbitmq.reply-to.g1h2AA5yZXBseUA.eski==',
        headers: { 'x-elchi-attempt': 2 },
      });
    const count = async (name) => (await channel.checkQueue(name)).messageCount;
    while ((await count(queue)) < 450);
    const move = (...pairs) =>
      spawnSync('node', ['scripts/rmq-move.mjs', ...pairs], {
        encoding: 'utf8',
        env: { ...process.env, RABBITMQ_URL: rabbit },
      });

    // manzil yo'q — hech narsa yo'qolmaydi, xatoda ulanish manzili yo'q
    const missing = move(`${queue}=${queue}_yoq`);
    assert.equal(missing.status, 1);
    assert.doesNotMatch(missing.stderr, /amqp:|@/);
    assert.equal(await count(queue), 450);

    const out = move(`${queue}=${aside}`);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout.trim(), `${queue} → ${aside}: 450`);
    assert.deepEqual([await count(queue), await count(aside)], [0, 450]);

    assert.equal(move(`${aside}=${queue}`).status, 0);
    assert.equal(await count(queue), 450);
    for (const i of [0, 1]) {
      const message = await channel.get(queue, { noAck: true });
      assert.equal(message.content.toString(), `{"n":${i}}`);
      assert.equal(message.properties.correlationId, `c${i}`);
      assert.equal(message.properties.headers['x-elchi-attempt'], 2);
      assert.equal(message.properties.deliveryMode, 2);
    }
  },
);

// ── Workflow ──
const workflow = readFileSync('.github/workflows/launch-fresh-db.yml', 'utf8');
function step(name) {
  const lines = workflow
    .split(`\n      - name: ${name}\n`)[1]
    .split('run: |\n')[1]
    .split('\n');
  const end = lines.findIndex(
    (line) => line && !line.startsWith(' '.repeat(10)),
  );
  return lines
    .slice(0, end === -1 ? undefined : end)
    .map((line) => line.slice(10))
    .join('\n');
}

test('workflow: faqat qo‘lda va faqat main, sukut — hisobot, eng kam huquq, deploy bilan bitta guruhda', () => {
  const on = workflow.split(/^on:$/m)[1].split(/^permissions:$/m)[0];
  assert.deepEqual(
    [...on.matchAll(/^ {2}(\w+):/gm)].map(([, name]) => name),
    ['workflow_dispatch'],
  );
  assert.deepEqual(
    [...on.matchAll(/^ {6}(\w+):/gm)].map(([, name]) => name),
    ['vazifa', 'apply'],
  );
  assert.match(on, /type: boolean\n {8}default: false\n/);
  // sukut — bazani almashtirmaydigan vazifa
  assert.match(on, /options: \[geo, yangi-baza\]\n {8}default: geo\n/);
  assert.match(workflow, /^permissions:\n {2}contents: read\n\n/m);
  assert.equal(workflow.match(/permissions:/g).length, 1);
  const jobs = workflow
    .split(/^jobs:$/m)[1]
    .split(/^ {2}(?=[\w-]+:$)/m)
    .slice(1);
  assert.equal(jobs.length, 2);
  // SSH uzilsa skript serverda davom etadi — ish (va guruh) u tugaguncha ochiq turadi
  assert.match(
    jobs[1],
    /if: failure\(\) \|\| cancelled\(\)\n[^]*flock -w 1800 \.env\.production\.lock true/,
  );
  for (const job of jobs) {
    assert.match(job, /^ {4}if: github\.ref == 'refs\/heads\/main'$/m);
    assert.match(job, /^ {4}timeout-minutes: \d+$/m);
  }
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  const name = /^name: (.+)$/m.exec(ci)[1];
  assert.match(
    ci,
    /group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}/,
  );
  assert.match(
    jobs[1],
    new RegExp(
      `needs: deploy-tugagan\n[^]*concurrency:\n {6}group: ${name}-refs/heads/main\n {6}cancel-in-progress: false\n {4}environment: production\n`,
    ),
  );
});

test('workflow: skript checkout’dan boradi, apply belgilanmasa hisobot; yarmida tugasa qizil; server manzili logda yo‘q', (t) => {
  const w = workspace(t);
  const run = (extra) => {
    rmSync(join(w.dir, 'calls'), { force: true });
    writeFileSync(join(w.dir, 'step.sh'), step('Skriptni serverda yurgizish'));
    const result = spawnSync('bash', ['-e', join(w.dir, 'step.sh')], {
      ...w.options({
        RUNNER_TEMP: w.dir,
        DEPLOY_USER: 'user',
        DEPLOY_HOST: '10.20.30.40',
        TMPDIR: w.dir,
        VAZIFA: 'yangi-baza',
        ...extra,
      }),
      cwd: process.cwd(),
    });
    const log = `${result.stdout}\n${result.stderr}`;
    w.clean(log);
    assert.deepEqual(
      readdirSync(w.dir).filter((name) => name.startsWith('tmp.')),
      [],
      'vaqtinchalik papka qolmaydi',
    );
    return { ...result, log };
  };
  // serverda scripts/ umuman yo'q — hammasi checkout'dan
  assert.equal(existsSync(join(w.server, 'scripts')), false);
  const dry = run({ APPLY: 'false' });
  assert.equal(dry.status, 0, dry.log);
  assert.match(dry.stdout, /Hech narsa o‘zgarmadi\nOTISH_TUGADI/);
  assert.deepEqual(mutating(w.calls()), []);

  const silent = run({ APPLY: 'true', SSH_SILENT: '1' });
  assert.equal(silent.status, 1);
  assert.match(silent.stdout, /::error::/);
  const failed = run({ APPLY: 'true', ADMINS: '0' });
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /Eski holat qaytarildi[^]*::error::.*kod 1/);

  const apply = run({ APPLY: 'true' });
  assert.equal(apply.status, 0, apply.log);
  assert.match(apply.stdout, /TAYYOR: prod/);
  assert.equal(w.envFile().DB_NAME, NEW_DB);
});

test('workflow: main da deploy yurayotgan yoki kutayotgan bo‘lsa boshlanmaydi (kutayotgan deploy bekor bo‘lmasin)', (t) => {
  const { dir } = workspace(t);
  const run = (body) => {
    writeFileSync(join(dir, 'bin/gh'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    writeFileSync(
      join(dir, 'step.sh'),
      step('main da deploy yurmayotganini tekshirish'),
    );
    return spawnSync('bash', ['-e', join(dir, 'step.sh')], {
      encoding: 'utf8',
      env: {
        PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
        GITHUB_REPOSITORY: 'x/y',
      },
    });
  };
  assert.equal(run('echo 0').status, 0);
  const busy = run('echo 1');
  assert.equal(busy.status, 1);
  assert.match(busy.stdout, /::error::/);
  // API o'qilmasa shoshilinch ish to'silmaydi — guruh baribir himoya qiladi
  const unknown = run('exit 1');
  assert.equal(unknown.status, 0);
  assert.match(unknown.stdout, /::warning::/);
});
