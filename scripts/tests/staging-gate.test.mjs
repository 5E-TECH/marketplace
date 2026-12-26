// BE-129 TC3: staging Caddy — parolsiz hech narsa ochilmaydi. Haqiqiy caddy:2.10-alpine soxta backend bilan
// (caddyfile-swagger.test.mjs dagi kabi); Docker yoki image bo'lmasa o'tkazib yuboriladi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { siteTarget } from '../staging/check-gate.mjs';

const IMAGE = 'caddy:2.10-alpine';
const PASSWORD = 'sinov-paroli-0123456789';
const HOSTS = {
  DOMAIN: 'api.test',
  APP_DOMAIN: 'kabinet.test',
  SITE_DOMAIN: 'sayt.test',
  LANDING_DOMAIN: 'sahifa.test',
  STUB_DOMAIN: 'stub.test',
};
const docker = (args) => spawnSync('docker', args, { encoding: 'utf8' });
const skip =
  docker(['version', '--format', '{{.Server.Version}}']).status !== 0
    ? 'docker yo‘q'
    : docker(['image', 'inspect', IMAGE]).status !== 0
      ? `${IMAGE} image yo‘q`
      : false;

const gateArgs = (over = {}) =>
  Object.entries({
    STAGING_BASIC_AUTH_USER: 'qa',
    STAGING_BASIC_AUTH_PASSWORD: PASSWORD,
    LANDING_UPSTREAM: 'landing:3002',
    TLS_EMAIL: 'ops@be129.test',
    ...Object.fromEntries(
      Object.entries(HOSTS).map(([key, host]) => [key, `http://${host}`]),
    ),
    ...over,
  })
    .flatMap(([key, value]) => ['-e', `${key}=${value}`])
    .concat(
      '-v',
      `${resolve('deploy/staging/Caddyfile')}:/etc/caddy/Caddyfile:ro`,
      '-v',
      `${resolve('deploy/staging/caddy-entrypoint.sh')}:/etc/caddy/entrypoint.sh:ro`,
      '--entrypoint',
      'sh',
      IMAGE,
      '/etc/caddy/entrypoint.sh',
    );

let gates = 0;
async function startGate(t, over) {
  const dir = mkdtempSync(join(tmpdir(), 'be129-gate-'));
  const id = `be129-gate-${process.pid}-${(gates += 1)}`;
  t.after(() => {
    docker(['rm', '-f', `${id}-gate`, `${id}-stub`]);
    docker(['network', 'rm', id]);
    rmSync(dir, { recursive: true, force: true });
  });
  // Backendga nima yetgani javobda qaytadi
  writeFileSync(
    join(dir, 'Caddyfile'),
    `{
	admin off
	auto_https off
}
:3000, :9000, :8080, :3001, :3002, :4010 {
	respond "BACKEND {method} {uri} auth=[{header.Authorization}]" 200
}
`,
  );
  assert.equal(docker(['network', 'create', id]).status, 0);
  const stub = docker([
    'run',
    '-d',
    '--name',
    `${id}-stub`,
    '--network',
    id,
    ...[
      'api-gateway',
      'minio',
      'frontend',
      'storefront',
      'landing',
      'provider-stub',
    ].flatMap((alias) => ['--network-alias', alias]),
    '-v',
    `${join(dir, 'Caddyfile')}:/etc/caddy/Caddyfile:ro`,
    IMAGE,
  ]);
  assert.equal(stub.status, 0, stub.stderr);
  const gate = docker([
    'run',
    '-d',
    '--name',
    `${id}-gate`,
    '--network',
    id,
    '-p',
    '127.0.0.1::80',
    ...gateArgs(over),
    'run',
  ]);
  assert.equal(gate.status, 0, gate.stderr);
  const port = Number(
    docker(['port', `${id}-gate`, '80/tcp'])
      .stdout.trim()
      .split(':')
      .pop(),
  );
  const get = (host, path = '/', headers = {}, method = 'GET') =>
    new Promise((done, reject) => {
      http
        .request(
          {
            host: '127.0.0.1',
            port,
            path,
            method,
            headers: { host, ...headers },
          },
          (response) => {
            let body = '';
            response.on('data', (chunk) => (body += chunk));
            response.on('end', () =>
              done({
                status: response.statusCode,
                cookie: String(response.headers['set-cookie'] ?? ''),
                headers: response.headers,
                body,
              }),
            );
          },
        )
        .on('error', reject)
        .end();
    });
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await get(HOSTS.DOMAIN)).status)
        return { port, get, logs: () => docker(['logs', `${id}-gate`]) };
    } catch {
      // Caddy hali ko'tarilmagan
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(
    `Caddy ko'tarilmadi:\n${docker(['logs', `${id}-gate`]).stderr}`,
  );
}

const basic = (user, password) =>
  `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;

function rawStatus(port, target, host) {
  return new Promise((done, reject) => {
    const socket = connect(port, '127.0.0.1');
    let data = '';
    socket.on('connect', () =>
      socket.write(
        `GET ${target} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`,
      ),
    );
    socket.on('data', (chunk) => (data += chunk));
    socket.on('error', reject);
    socket.on('end', () => done({ status: Number(data.split(' ')[1]), data }));
  });
}

test(
  'TC3: hech bir hostda hech bir yo‘l parolsiz ochilmaydi, darvoza cookie’si ham berilmaydi',
  { skip },
  async (t) => {
    const { port, get } = await startGate(t);
    const token = 'a'.repeat(64);
    for (const host of Object.values(HOSTS)) {
      for (const path of ['/', '/api/v1/health', '/media/a.png', '/api/docs'])
        for (const method of ['GET', 'HEAD', 'POST', 'OPTIONS']) {
          const res = await get(host, path, {}, method);
          assert.equal(res.status, 401, `${method} ${host}${path}`);
          assert.equal(res.cookie, '');
        }
      for (const headers of [
        { authorization: basic('qa', 'notogri-parol-0123456789') },
        { authorization: 'Bearer eyJ.x.y' },
        { cookie: 'staging_gate=' },
        { cookie: `staging_gate=${token}` },
        // mijoz o'zi yozgan IP ro'yxat bo'sh bo'lsa ham, ichki bo'lsa ham o'tkazmaydi
        { 'x-forwarded-for': '203.0.113.9' },
        { 'x-forwarded-for': '127.0.0.1' },
      ]) {
        const res = await get(host, '/', headers);
        assert.equal(res.status, 401, JSON.stringify(headers));
        assert.equal(res.cookie, '');
      }
      for (const target of [
        '//a@x/api/v1/health',
        `http://${host}/api/v1/health`,
        '/api/v1/../v1/health',
        '/%61pi/v1/health',
      ]) {
        const res = await rawStatus(port, target, host);
        assert.equal(res.status, 401, target);
        assert.ok(!res.data.includes('BACKEND'), target);
      }
    }
  },
);

test(
  'parol bilan kirilgach cookie yetadi: Bearer backendga boradi, darvoza paroli — yo‘q',
  { skip },
  async (t) => {
    const { get } = await startGate(t, {
      STAGING_COOKIE_DOMAIN: 'be129.test',
    });
    const first = await get(HOSTS.APP_DOMAIN, '/api/v1/auth/me', {
      authorization: basic('qa', PASSWORD),
    });
    assert.equal(first.status, 200);
    assert.equal(first.body, 'BACKEND GET /api/v1/auth/me auth=[]');
    assert.match(
      first.cookie,
      /^staging_gate=[0-9a-f]{64}; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax; Domain=be129\.test$/,
    );
    assert.equal(first.headers['x-robots-tag'], 'noindex, nofollow');

    const cookie = `accessToken=x; ${first.cookie.split(';')[0]}`;
    for (const [host, path, expected] of [
      [HOSTS.DOMAIN, '/api/v1/leads', '/api/v1/leads'],
      [HOSTS.DOMAIN, '/media/b/a.png', '/b/a.png'],
      [HOSTS.APP_DOMAIN, '/kirish', '/kirish'],
      [HOSTS.SITE_DOMAIN, '/', '/'],
      [HOSTS.LANDING_DOMAIN, '/k7Qm2x', '/k7Qm2x'],
      [HOSTS.STUB_DOMAIN, '/control/sms', '/control/sms'],
    ]) {
      const res = await get(host, path, {
        cookie,
        authorization: 'Bearer eyJ.x.y',
      });
      assert.equal(res.status, 200, `${host}${path}`);
      assert.equal(res.body, `BACKEND GET ${expected} auth=[Bearer eyJ.x.y]`);
      assert.equal(res.cookie, '');
    }
  },
);

test(
  'IP ro‘yxati: tunnel bilan haqiqiy mijoz IP si (o‘ngdagi), tunnelsiz X-Forwarded-For umuman hisobga olinmaydi',
  { skip },
  async (t) => {
    const STAGING_ALLOWED_IPS = '203.0.113.0/24 2001:db8:5::/48';
    const statusOf =
      ({ get }) =>
      async (xff) =>
        (await get(HOSTS.DOMAIN, '/api/v1/health', { 'x-forwarded-for': xff }))
          .status;
    const tunnel = statusOf(
      await startGate(t, { STAGING_ALLOWED_IPS, STAGING_TUNNEL: 'on' }),
    );
    assert.equal(await tunnel('203.0.113.9'), 200);
    assert.equal(await tunnel('198.51.100.7, 203.0.113.9'), 200);
    assert.equal(await tunnel('2001:db8:5::1'), 200);
    assert.equal(await tunnel('203.0.113.9, 198.51.100.7'), 401);
    assert.equal(await tunnel('198.51.100.7'), 401);

    // Bu yerda so'rov Docker shlyuzidan (ichki manzil) keladi — tunnelsiz sarlavhani mijozning o'zi yozgan bo'lardi
    const direct = statusOf(await startGate(t, { STAGING_ALLOWED_IPS }));
    assert.equal(await direct('203.0.113.9'), 401);
  },
);

test('noto‘g‘ri sozlama bilan Caddy ko‘tarilmaydi', { skip }, () => {
  const validate = (over) =>
    docker(['run', '--rm', ...gateArgs(over), 'validate']);
  const ok = validate({ STAGING_ALLOWED_IPS: '203.0.113.7' });
  assert.equal(ok.status, 0, ok.stderr);
  for (const over of [
    { STAGING_BASIC_AUTH_PASSWORD: '' },
    { STAGING_BASIC_AUTH_PASSWORD: 'qisqa' },
    { STAGING_BASIC_AUTH_USER: '' },
    { STAGING_ALLOWED_IPS: '0.0.0.0/0' },
    { STAGING_ALLOWED_IPS: '203.0.0.0/8' },
    { STAGING_ALLOWED_IPS: '::/0' },
    { STAGING_ALLOWED_IPS: '2001::/16' },
    { STAGING_ALLOWED_IPS: '203.0.113.7 172.18.0.1' },
    { STAGING_ALLOWED_IPS: 'private_ranges' },
    { STAGING_COOKIE_DOMAIN: 'x.test; Path=/' },
  ]) {
    const result = validate(over);
    assert.notEqual(result.status, 0, JSON.stringify(over));
    assert.match(result.stderr, /Staging darvozasi/);
  }
});

test('BE-73: jurnal filtri prod Caddyfile bilan bir xil', () => {
  const snippet = (file) => {
    const text = readFileSync(file, 'utf8');
    const start = text.indexOf('(log_redacted) {');
    const end = text.indexOf('\n}\n', text.indexOf('(log_redacted_url) {'));
    assert.ok(start >= 0 && end > start, file);
    return text.slice(start, end);
  };
  assert.equal(
    snippet('deploy/staging/Caddyfile'),
    snippet('deploy/Caddyfile'),
  );
});

test(
  'BE-73: telefon, token va darvoza paroli jurnalga tushmaydi',
  { skip },
  async (t) => {
    const { get, logs } = await startGate(t);
    const authorization = basic('qa', PASSWORD);
    const { cookie } = await get(
      HOSTS.STUB_DOMAIN,
      '/control/sms?phone=%2B998901234567&token=maxfiy-token',
      { authorization },
    );
    await get(HOSTS.DOMAIN, '/api/v1/signed-files/maxfiy-havola', {
      cookie: cookie.split(';')[0],
      'x-elchi-signature': 'maxfiy-imzo',
    });
    const { stdout, stderr } = logs();
    const text = stdout + stderr;
    assert.match(text, /\/control\/sms/);
    assert.match(text, /yashirildi/);
    for (const secret of [
      '901234567',
      'maxfiy-',
      PASSWORD,
      authorization.split(' ')[1],
      cookie.split(/[=;]/)[1],
    ])
      assert.ok(!text.includes(secret), secret.slice(0, 12));
  },
);

test('check-gate: sayt manzilidan sxema va host', () => {
  assert.deepEqual(siteTarget('http://api.test'), {
    tls: false,
    host: 'api.test',
  });
  for (const address of ['api.test', 'https://api.test/'])
    assert.deepEqual(siteTarget(address), { tls: true, host: 'api.test' });
});
