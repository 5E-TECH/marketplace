// BE-40: viloyat va tumanlarni eski bazadan tiklash (scripts/restore-geo.sh) va Elchi hisobot qatorlari (lib/prod-db.sh).
// SQL — haqiqiy Postgres'da (CI da TEST_DATABASE_URL), docker soxta: `psql` o'sha bazaga, gateway va Elchi so'rovlari haqiqiy
// node'da, faqat fetch almashtirilgan.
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

const database = process.env.TEST_DATABASE_URL;
const skip =
  !database || spawnSync('psql', ['--version']).status !== 0
    ? 'TEST_DATABASE_URL yoki psql yo‘q'
    : false;
const url = database && new URL(database);
const pg = url && {
  PGHOST: url.hostname,
  PGPORT: url.port || '5432',
  PGUSER: url.username,
  PGPASSWORD: decodeURIComponent(url.password),
};
const psql = (db, sql) => {
  const result = spawnSync(
    'psql',
    ['-X', '-q', '-tA', '-v', 'ON_ERROR_STOP=1', '-d', db, '-c', sql],
    { encoding: 'utf8', env: { ...process.env, ...pg } },
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};

/** Elchi javoblari: [viloyatlar, tumanlar]; satr — HTTP xatosi yoki ulanish xatosi kodi. */
const REGION = { id: 1, name: 'maxfiy-elchi-nomi', sato_code: '1703' };
const DISTRICT = { ...REGION, region_id: 1 };
const FETCH = `const fs = require('node:fs');
globalThis.fetch = async (url, init = {}) => {
  if (!(init.signal instanceof AbortSignal)) process.exit(9);
  const partner = process.env.ELCHI_PARTNER_API_URL?.replace(/\\/+$/, '') + '/partner/';
  if (url.startsWith(partner)) {
    if (init.headers['x-api-key'] !== process.env.ELCHI_PARTNER_API_KEY) process.exit(9);
    const reply = JSON.parse(process.env.ELCHI)[['regions', 'districts'].indexOf(url.slice(partner.length))];
    if (reply === 'TIMEOUT') throw new DOMException('maxfiy', 'TimeoutError');
    if (/^[A-Z_]+$/.test(reply)) throw Object.assign(new TypeError('maxfiy'), { cause: { code: reply } });
    if (/^\\d+$/.test(reply)) return { status: Number(reply), ok: false, text: async () => 'maxfiy-elchi-javobi' };
    return { status: 200, ok: true, text: async () => (typeof reply === 'string' ? reply : JSON.stringify(reply)) };
  }
  const reply = (status, data) => ({ status, ok: status < 300, json: async () => ({ statusCode: status, data }) });
  if (url.endsWith('/health/readiness')) return reply(process.env.NOT_READY && fs.existsSync(process.env.FAKE_DIR + '/up') ? 503 : 200);
  const rows = JSON.parse(process.env.GEO || '[]');
  // haqiqiy servis kabi: SOATO kodi yo'q faol qator uchrasa Elchi'ga boradi, Elchi rad etadi — 500 (daraxtdan tashqari)
  const active = (kind) => rows.filter((row) => row.kind === kind && !row.is_deleted);
  const list = (items, map) => (items.length && items.every((row) => row.sato_code) ? reply(200, items.map(map)) : reply(500));
  const of = (id) => active('district').filter((row) => String(row.elchi_region_id) === String(id));
  if (url.endsWith('/regions')) return list(active('region'), (row) => ({ id: String(row.elchi_id) }));
  if (url.endsWith('/regions/tree'))
    return active('region').length ? reply(200, active('region').filter((row) => row.sato_code)
      .map((row) => ({ districts: of(row.elchi_id).filter((one) => one.sato_code) }))) : reply(500);
  const districts = of(/regions\\/(\\d+)\\/districts$/.exec(url)[1]);
  return districts.length ? list(districts, (row) => row) : reply(200, []);
};
`;
const DOCKER = `W="$FAKE_DIR"
printf '%s\\n' "$*" | tr '\\n' ' ' >> "$W/calls"; echo >> "$W/calls"
echo 'maxfiy-docker-xatosi 10.20.30.40' >&2
if [ -n "\${FAIL:-}" ] && [ ! -e "$W/failed" ]; then case "$*" in *"$FAIL"*) : > "$W/failed"; exit 1 ;; esac; fi
env_of() { sed -n "s/^$1=//p" .env.production | tail -n 1; }
for last in "$@"; do :; done
case "$*" in
  *psql*)
    while [ "$1" != psql ]; do case "$1" in PGOPTIONS=*) export "$1" ;; esac; shift; done
    shift; exec psql "$@" ;;
  *' up -d '*) : > "$W/up" ;;
  *list_queues*) printf 'name\\tmessages\\tconsumers\\n' ;;
  *'config --services') echo lead-service ;;
  *'exec -T elchi-integration'*)
    export ELCHI_PARTNER_API_URL="$(env_of ELCHI_PARTNER_API_URL)" ELCHI_PARTNER_API_KEY="$(env_of ELCHI_PARTNER_API_KEY)"
    exec node -r "$W/fetch.cjs" -e "$last" ;;
  *'exec -T api-gateway'*)
    case "$last" in *regions*)
      export GEO="$(psql -XqtA -d "$(env_of DB_NAME)" -c "SELECT coalesce(json_agg(g ORDER BY elchi_id), '[]') FROM integration.geo_cache g")" ;;
    esac
    exec node -r "$W/fetch.cjs" -e "$last" ;;
esac
`;

let counter = 0;
/** Eski va yangi baza: `integration.geo_cache` migratsiyadagi shaklda; eskisida `rows`. */
function workspace(t, { landing = '', rows, withDb = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'be40-geo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const id = `${process.pid}_${++counter}`;
  const [oldDb, newDb] = [`be40_eski_${id}`, `be40_yangi_${id}`];
  const env = `DB_HOST=postgres
DB_USERNAME=${url?.username ?? 'bazachi'}
DB_PASSWORD=maxfiy-baza-paroli
DB_NAME=${newDb}
RABBITMQ_PASSWORD=maxfiy-navbat-paroli
RABBITMQ_URL=amqp://navbatchi:maxfiy-navbat-paroli@rabbitmq:5672
MINIO_ACCESS_KEY=maxfiy-minio-nomi
MINIO_SECRET_KEY=maxfiy-minio-kaliti
CORS_ORIGINS=https://kabinet.maxfiy.uz
JWT_SECRET=maxfiy-jwt-0123456789
JWT_REFRESH_SECRET=maxfiy-refresh-0123456789
INTEGRATION_CREDENTIAL_SECRET=maxfiy-integratsiya-0123456789
ELCHI_PARTNER_API_URL=https://elchi.maxfiy.uz/
ELCHI_PARTNER_API_KEY=maxfiy-elchi-kaliti
${landing}`;
  const server = join(dir, 'server');
  mkdirSync(join(dir, 'bin'), { recursive: true });
  mkdirSync(server);
  const envPath = join(server, '.env.production');
  writeFileSync(envPath, env, { mode: 0o640 });
  // o'tishdan oldingi nusxalar: eng yangisidagi baza — eski baza; orqaga qaytgan urinishnikidan ham
  writeFileSync(`${envPath}.oldin-20261224000000`, 'DB_NAME=yoq_baza\n');
  writeFileSync(`${envPath}.oldin-20261225000000`, `DB_NAME=${oldDb}\n`);
  writeFileSync(`${envPath}.oldin-20261225010000`, `DB_NAME=${newDb}\n`);
  writeFileSync(
    join(server, 'docker-compose.prod.yml'),
    readFileSync('docker-compose.prod.yml'),
  );
  writeFileSync(join(dir, 'fetch.cjs'), FETCH);
  writeFileSync(join(dir, 'bin/docker'), `#!/bin/sh\n${DOCKER}`, {
    mode: 0o755,
  });
  writeFileSync(join(dir, 'bin/sleep'), '#!/bin/sh\nexec /bin/sleep 0.02\n', {
    mode: 0o755,
  });
  if (withDb) {
    const admin = url.pathname.slice(1);
    for (const db of [oldDb, newDb]) {
      psql(admin, `CREATE DATABASE ${db}`);
      t.after(() => psql(admin, `DROP DATABASE ${db} WITH (FORCE)`));
      psql(
        db,
        `CREATE SCHEMA integration; CREATE TABLE integration.geo_cache (
          id bigserial PRIMARY KEY, kind varchar(10) NOT NULL CHECK (kind IN ('region', 'district')), elchi_id bigint NOT NULL,
          name varchar(255) NOT NULL, elchi_region_id bigint, created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now(), is_deleted boolean NOT NULL DEFAULT false, sato_code varchar(20),
          UNIQUE (kind, elchi_id));
        CREATE TABLE integration.boshqa (id int); INSERT INTO integration.boshqa VALUES (${db === oldDb ? 1 : 2})`,
      );
    }
    psql(
      oldDb,
      `INSERT INTO integration.geo_cache (kind, elchi_id, name, elchi_region_id, sato_code, is_deleted) VALUES ${
        rows ??
        `('region', 7, 'maxfiy viloyat', NULL, '1703', false),
         ('region', 8, 'maxfiy O''zi \\ "tab	li"', NULL, '1706', false),
         ('district', 70, 'maxfiy tuman', 7, '1703401', false),
         ('region', 9, 'SOATO siz', NULL, '', false),
         ('district', 71, 'SOATO siz', 7, NULL, false),
         ('district', 72, 'yopilgan', 7, '1703402', true)`
      }`,
    );
  }
  const geo = (db) =>
    psql(
      db,
      `SELECT kind, elchi_id, name, elchi_region_id, sato_code, is_deleted FROM integration.geo_cache ORDER BY kind, elchi_id`,
    );
  const run = async (args = [], extra = {}, script = null) => {
    for (const name of ['calls', 'failed', 'up'])
      rmSync(join(dir, name), { force: true });
    const child = spawn(
      'sh',
      script ?? [join(process.cwd(), 'scripts/restore-geo.sh'), ...args],
      {
        cwd: server,
        env: {
          PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
          HOME: dir,
          FAKE_DIR: dir,
          DEPLOY_READY_TIMEOUT: '1',
          ELCHI: JSON.stringify(['401', '401']),
          ...pg,
          ...extra,
        },
      },
    );
    child.stdin.end();
    let log = '';
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (part) => {
      stdout += part;
      log += part;
    });
    child.stderr.setEncoding('utf8').on('data', (part) => (log += part));
    const [status] = await once(child, 'close');
    // repo ochiq: qiymat, kalit, manzil, baza nomi, hudud nomi, Elchi javobi chiqmaydi
    assert.doesNotMatch(
      log,
      /maxfiy|10\.20\.30\.40|amqp:|https?:|be40_(eski|yangi)_|1703/,
    );
    const calls = existsSync(join(dir, 'calls'))
      ? readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean)
      : [];
    assert.doesNotMatch(calls.join('\n'), /DROP|DELETE|TRUNCATE|CREATE|ALTER/);
    return { status, stdout, log, calls };
  };
  return { dir, server, env, envPath, oldDb, newDb, geo, run };
}
const files = (dir) => readdirSync(dir).sort();

test(
  'geo hisobot (--apply siz): sonlar, Elchi holati va xulosa; hech narsa o‘zgarmaydi',
  { skip },
  async (t) => {
    const w = workspace(t);
    const before = files(w.server);
    const result = await w.run();
    assert.equal(result.status, 0, result.log);
    for (const line of [
      'Hozirgi baza: viloyat 0 (SOATO bor: 0), tuman 0 (SOATO bor: 0), o‘chirilgan 0',
      'Eski baza: viloyat 3 (SOATO bor: 2), tuman 2 (SOATO bor: 1), o‘chirilgan 1',
      'Elchi GET /partner/regions → HTTP 401',
      'Elchi GET /partner/districts → HTTP 401',
      'LEAD_LANDING_BASE_URL: yo‘q',
      'geo_cache: eski bazadan 4 qator ko‘chiriladi; SOATO kodi yo‘q 2 faol qator qoldiriladi',
      'Natija: to‘siq yo‘q, --apply mumkin',
      'Hech narsa o‘zgarmadi',
      'OTISH_TUGADI',
    ])
      assert.ok(
        result.stdout.split('\n').includes(line),
        `${line}\n${result.log}`,
      );
    assert.match(result.stdout, /Xulosa: kesh bo‘sh va Elchi’dan olib/);
    assert.equal(w.geo(w.newDb), '');
    assert.deepEqual(files(w.server), before);
    assert.equal(readFileSync(w.envPath, 'utf8'), w.env);
    assert.doesNotMatch(result.calls.join('\n'), / up |LOCK|BEGIN/);
    // Elchi to'liq javob bersa, sabab bizda — alohida aytiladi
    const ours = await w.run([], {
      ELCHI: JSON.stringify([{ data: [REGION] }, [DISTRICT]]),
    });
    assert.match(ours.stdout, /Xulosa: .*sabab bizning kodda/);
  },
);

test(
  'geo --apply: ro‘yxat aynan ko‘chadi, manzil qo‘yiladi, faqat lead-service qayta ko‘tariladi; takror — o‘zgarishsiz',
  { skip },
  async (t) => {
    const w = workspace(t);
    const old = w.geo(w.oldDb);
    // SOATO kodi yo'q faol qatordan boshqa hammasi aynan ko'chadi: u bilan GET /regions yana 500 bo'lardi
    const copied = old
      .split('\n')
      .filter((line) => !line.includes('SOATO siz'))
      .join('\n');
    const result = await w.run(['--apply']);
    assert.equal(result.status, 0, result.log);
    assert.equal(w.geo(w.newDb), copied);
    assert.equal(w.geo(w.oldDb), old);
    for (const [db, value] of [
      [w.oldDb, '1'],
      [w.newDb, '2'],
    ])
      assert.equal(psql(db, 'SELECT id FROM integration.boshqa'), value);
    // eski bazaga so'rovlar — faqat o'qish rejimida
    for (const call of result.calls.filter((c) => c.includes(w.oldDb)))
      assert.match(call, /default_transaction_read_only=on/);
    assert.match(
      result.stdout,
      /geo_cache: 4 qator ko‘chirildi[^]*GET \/regions → HTTP 200, 2 ta\nGET \/regions\/tree → HTTP 200, 2 ta, tuman 1\nGET \/regions\/\{id\}\/districts → 2 viloyatdan 2 tasida HTTP 200, 1 tuman\nQARZ: [^\n]*\nOTISH_TUGADI\n$/,
    );
    assert.equal(
      readFileSync(w.envPath, 'utf8'),
      `${w.env}LEAD_LANDING_BASE_URL=https://shop.elchimarket.uz\n`,
    );
    assert.equal(statSync(w.envPath).mode & 0o777, 0o640);
    const [copy, ...rest] = files(w.server).filter((name) =>
      name.includes('.geo-oldin-'),
    );
    assert.deepEqual(rest, []);
    assert.equal(readFileSync(join(w.server, copy), 'utf8'), w.env);
    assert.equal(statSync(join(w.server, copy)).mode & 0o777, 0o600);
    assert.deepEqual(
      result.calls.filter((call) => / up | stop | run /.test(call)),
      [
        'compose --env-file .env.production -f docker-compose.prod.yml up -d --no-deps lead-service ',
      ],
    );

    const env = readFileSync(w.envPath, 'utf8');
    const before = files(w.server);
    const again = await w.run(['--apply']);
    assert.equal(again.status, 0, again.log);
    assert.match(again.stdout, /geo_cache: bo‘sh emas — tegilmaydi/);
    assert.equal(w.geo(w.newDb), copied);
    assert.equal(readFileSync(w.envPath, 'utf8'), env);
    assert.deepEqual(files(w.server), before);
    assert.doesNotMatch(again.calls.join('\n'), / up /);
  },
);

test(
  'geo --apply: bor ro‘yxat va bor manzil o‘zgarmaydi; bo‘sh qator (`NOM=`) to‘ldiriladi',
  { skip },
  async (t) => {
    const w = workspace(t, {
      landing: 'LEAD_LANDING_BASE_URL=https://boshqa.maxfiy.uz\n',
    });
    psql(
      w.newDb,
      `INSERT INTO integration.geo_cache (kind, elchi_id, name, elchi_region_id, sato_code)
       VALUES ('region', 9, 'yangi', NULL, '1710'), ('district', 90, 'yangi', 9, '1710401')`,
    );
    const before = w.geo(w.newDb);
    const result = await w.run(['--apply']);
    assert.equal(result.status, 0, result.log);
    assert.equal(w.geo(w.newDb), before);
    assert.equal(readFileSync(w.envPath, 'utf8'), w.env);
    assert.doesNotMatch(result.calls.join('\n'), / up |COPY|LOCK/);

    const empty = workspace(t, { landing: 'LEAD_LANDING_BASE_URL=\n' });
    assert.equal((await empty.run(['--apply'])).status, 0);
    assert.match(
      readFileSync(empty.envPath, 'utf8'),
      /\nLEAD_LANDING_BASE_URL=https:\/\/shop\.elchimarket\.uz\n$/,
    );
  },
);

test(
  'geo --apply: shu orada servis yozib qo‘ysa yoki ko‘chirish yarmida uzilsa — hech narsa yozilmaydi',
  { skip },
  async (t) => {
    // yozuv ko'chirishdan bir lahza oldin tushadi: tekshiruv tranzaksiya ichida
    const race = workspace(t);
    const docker = join(race.dir, 'bin/docker');
    writeFileSync(
      docker,
      readFileSync(docker, 'utf8').replace(
        'shift; exec psql "$@" ;;',
        `case "$*" in *' -q '*) psql -Xq -d ${race.newDb} -c "INSERT INTO integration.geo_cache (kind, elchi_id, name) VALUES ('region', 1, 'x')" ;; esac
    shift; exec psql "$@" ;;`,
      ),
    );
    const raced = await race.run(['--apply']);
    assert.equal(raced.status, 1);
    assert.match(raced.stdout, /XATO: ro‘yxat ko‘chirilmadi/);
    assert.match(race.geo(race.newDb), /^region\|1\|x\|\|\|f$/);
    assert.equal(readFileSync(race.envPath, 'utf8'), race.env);

    // soni kutilgandan kam (oqim uzilgan) — qaytadi
    const cut = workspace(t);
    const fake = join(cut.dir, 'bin/docker');
    writeFileSync(
      fake,
      readFileSync(fake, 'utf8').replace(
        'shift; exec psql "$@" ;;',
        `case "$*" in *' -q '*) shift; sed '/^region.8/d' | psql "$@"; exit $? ;; esac
    shift; exec psql "$@" ;;`,
      ),
    );
    const short = await cut.run(['--apply']);
    assert.equal(short.status, 1);
    assert.equal(cut.geo(cut.newDb), '');
  },
);

test(
  'geo: eski baza yoki undagi ro‘yxat yaroqsiz bo‘lsa to‘xtaydi; lead-service ko‘tarilmasa sozlama qaytadi, ro‘yxat qoladi',
  { skip },
  async (t) => {
    const lost = workspace(t);
    for (const name of files(lost.server).filter((n) => n.includes('.oldin-')))
      rmSync(join(lost.server, name));
    const empty = workspace(t, {
      rows: `('region', 7, 'maxfiy', NULL, NULL, false)`,
    });
    // validator ko'chirishdan oldin: aks holda ro'yxat ko'chib, ish yarmida qolardi
    const invalid = workspace(t, { landing: 'ELCHI_WEBHOOK_SECRET=\n' });
    for (const w of [lost, empty, invalid]) {
      const report = await w.run();
      assert.equal(report.status, 0);
      assert.match(report.stdout, /TO‘SIQ: [^]*--apply to‘xtaydi/);
      const result = await w.run(['--apply']);
      assert.equal(result.status, 1);
      assert.equal(w.geo(w.newDb), '');
      assert.equal(readFileSync(w.envPath, 'utf8'), w.env);
      assert.doesNotMatch(result.stdout, /OTISH_TUGADI/);
    }

    for (const extra of [{ FAIL: ' up -d ' }, { NOT_READY: '1' }]) {
      const w = workspace(t);
      const result = await w.run(['--apply'], extra);
      assert.equal(result.status, 1, result.log);
      assert.match(result.stdout, /Eski sozlama qaytarildi/);
      assert.equal(readFileSync(w.envPath, 'utf8'), w.env);
      assert.equal(w.geo(w.newDb).split('\n').length, 4);
      assert.match(
        result.calls.filter((call) => call.includes(' up ')).at(-1),
        / up -d --no-deps lead-service /,
      );
    }
  },
);

test(
  'geo --apply: bir viloyatning tumanlari ochilmasa — «tayyor» emas',
  { skip },
  async (t) => {
    const w = workspace(t);
    psql(
      w.newDb,
      `INSERT INTO integration.geo_cache (kind, elchi_id, name, elchi_region_id, sato_code) VALUES
       ('region', 7, 'x', NULL, '1703'), ('district', 70, 'x', 7, '1703401'),
       ('region', 8, 'x', NULL, '1706'), ('district', 80, 'x', 8, NULL)`,
    );
    const result = await w.run(['--apply']);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /2 viloyatdan 1 tasida HTTP 200, 1 tuman/);
    assert.doesNotMatch(result.stdout, /OTISH_TUGADI/);
  },
);

test('Elchi hisobot qatorlari: faqat HTTP kodi, xato turi va sonlar', async (t) => {
  const w = workspace(t, { withDb: false });
  const script = [
    '-c',
    `script_dir='${process.cwd()}/scripts'; . "$script_dir/lib/prod-db.sh"; if say_elchi_geo; then echo TOLA; else echo CHALA; fi`,
  ];
  const { sato_code: _, ...bare } = DISTRICT;
  for (const [regions, districts, lines, verdict] of [
    [
      [REGION],
      { data: { data: [DISTRICT] } },
      ['HTTP 200, 1 qator', 'HTTP 200, 1 qator'],
      'TOLA',
    ],
    [
      { data: [REGION] },
      [DISTRICT, bare, bare],
      ['HTTP 200, 1 qator', 'HTTP 200, 3 qator, SOATO yo‘q: 2'],
      'CHALA',
    ],
    ['401', '403', ['HTTP 401', 'HTTP 403'], 'CHALA'],
    ['<html>', [], ['HTTP 200, JSON emas', 'HTTP 200, 0 qator'], 'CHALA'],
    ['TIMEOUT', 'ENOTFOUND', ['timeout (15 s)', 'DNS'], 'CHALA'],
    [
      'ECONNREFUSED',
      'CERT_HAS_EXPIRED',
      ['ulanish rad etildi', 'TLS'],
      'CHALA',
    ],
    ['BOSHQA', [DISTRICT], ['ulanish xatosi', 'HTTP 200, 1 qator'], 'CHALA'],
  ]) {
    const result = await w.run(
      [],
      { ELCHI: JSON.stringify([regions, districts]) },
      script,
    );
    assert.deepEqual(result.stdout.trim().split('\n'), [
      `Elchi GET /partner/regions → ${lines[0]}`,
      `Elchi GET /partner/districts → ${lines[1]}`,
      verdict,
    ]);
  }
  const down = await w.run([], { FAIL: 'elchi-integration' }, script);
  assert.equal(down.stdout, 'elchi-integration ishlamayapti\nCHALA\n');
});

test('restore-geo: noto‘g‘ri argument yoki boshqa o‘tish yurayotganda hech narsaga tegmaydi', async (t) => {
  const w = workspace(t, { withDb: false });
  for (const args of [['elchi_marketplace_v3'], ['--aply'], ['--apply', 'x']]) {
    const result = await w.run(args);
    assert.equal(result.status, 2);
    assert.deepEqual(result.calls, []);
  }
  const holder = spawn(
    'flock',
    [`${w.envPath}.lock`, 'sh', '-c', 'echo; exec cat'],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  t.after(() => holder.kill());
  await once(holder.stdout, 'data');
  const busy = await w.run(['--apply']);
  assert.equal(busy.status, 1);
  assert.match(busy.stdout, /XATO: boshqa o‘tish yuryapti/);
  assert.deepEqual(busy.calls, []);
});
