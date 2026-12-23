// BE-73 (TC4): Caddy jurnalida havola tokeni, kalit va telefon to'liq chiqmaydi.
// Haqiqiy caddy:2.10-alpine haqiqiy deploy/Caddyfile bilan ishga tushadi.
// Backend ataylab yo'q: 502 da so'rov ikki joyga yoziladi — kirish jurnali
// (`http.log.access`) va xato jurnali (`http.log.error`), ikkalasi tekshiriladi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const IMAGE = 'caddy:2.10-alpine';
const CADDYFILE = resolve('deploy/Caddyfile');
const docker = (args) => spawnSync('docker', args, { encoding: 'utf8' });

function skipReason() {
  if (docker(['version', '--format', '{{.Server.Version}}']).status !== 0)
    return 'docker yo‘q';
  if (docker(['image', 'inspect', IMAGE]).status !== 0)
    return `${IMAGE} image yo‘q`;
  return false;
}

function get(port, path, headers, host = 'api.test') {
  return new Promise((done, fail) => {
    request(
      { host: '127.0.0.1', port, path, headers: { host, ...headers } },
      (response) => {
        response.resume();
        response.on('end', () => done(response.statusCode));
      },
    )
      .on('error', fail)
      .end();
  });
}

test(
  'BE-73 TC4: Caddy jurnalida token, kalit va telefon yashirilgan',
  { skip: skipReason() },
  async (t) => {
    const name = `be73-caddy-${process.pid}`;
    t.after(() => docker(['rm', '-f', name]));
    const started = docker([
      'run',
      '-d',
      '--name',
      name,
      '-e',
      'DOMAIN=http://api.test',
      '-e',
      'APP_DOMAIN=http://app.test',
      '-e',
      'TLS_EMAIL=ops@example.com',
      '-e',
      'API_ORIGIN=https://api.test',
      '-p',
      '127.0.0.1::80',
      '-v',
      `${CADDYFILE}:/etc/caddy/Caddyfile:ro`,
      IMAGE,
    ]);
    assert.equal(started.status, 0, started.stderr);
    const port = Number(
      docker(['port', name, '80/tcp']).stdout.trim().split(':').pop(),
    );

    const secretHeaders = {
      authorization: 'Bearer MAXFIY-auth',
      cookie: 'access_token=MAXFIY-cookie',
      referer:
        'https://elchimarket.uz/buyurtma/tasdiq/MAXFIY-referer?token=MAXFIY-r2',
      'x-api-key': 'MAXFIY-apikey',
      'x-monitor-token': 'MAXFIY-monitor',
      'x-session-id': 'MAXFIY-session',
      // BE-84 (PR #208): Telegram webhook kaliti
      'x-telegram-bot-api-secret-token': 'MAXFIY-telegram',
      'x-elchi-signature': 'MAXFIY-elchi',
      'x-payout-signature': 'MAXFIY-payout',
      'x-sms-signature': 'MAXFIY-sms',
      'x-telephony-signature': 'MAXFIY-telephony',
    };
    const cases = [
      [
        '/api/v1/call-recordings/MAXFIY.sig?x=1',
        '/api/v1/call-recordings/[yashirildi]?x=1',
      ],
      ['/API/V1/Signed-Files/MAXFIY.sig', '/API/V1/Signed-Files/[yashirildi]'],
      [
        '/api/v1/admin/leads/exports/MAXFIY.sig',
        '/api/v1/admin/leads/exports/[yashirildi]',
      ],
      [
        '/api/v1/marketing-consent/unsubscribe/42.MAXFIY',
        '/api/v1/marketing-consent/unsubscribe/[yashirildi]',
      ],
      // BE-137: buyurtma holati tokeni
      [
        '/api/v1/storefront/order-status/7001.MAXFIY',
        '/api/v1/storefront/order-status/[yashirildi]',
      ],
      ['/buyurtma/holat/7001.MAXFIY', '/buyurtma/holat/[yashirildi]'],
      // BE-71: Eskiz callback siri
      [
        '/api/v1/webhooks/sms/eskiz/MAXFIY',
        '/api/v1/webhooks/sms/eskiz/[yashirildi]',
      ],
      [
        '/media/a.mp4?X-Amz-Credential=MAXFIY%2Fus&X-Amz-Signature=MAXFIY&partNumber=1',
        '/media/a.mp4?X-Amz-Credential=[yashirildi]&X-Amz-Signature=[yashirildi]&partNumber=1',
      ],
      [
        '/api/v1/admin/users?search=MAXFIY/b&page=2',
        '/api/v1/admin/users?search=[yashirildi]&page=2',
      ],
      ['/api/v1/x?b=%2B998901234567', '/api/v1/x?b=[yashirildi]4567'],
      [
        '/api/v1/admin/orders?status=NEW&dateFrom=2026-12-01',
        '/api/v1/admin/orders?status=NEW&dateFrom=2026-12-01',
      ],
    ];

    for (let i = 0; i < 100; i += 1) {
      const up = await get(port, '/tayyor', {}).catch(() => 0);
      if (up) break;
      await sleep(100);
    }
    for (const [path] of cases) await get(port, path, secretHeaders);
    // kabinet (SPA) bloki ham shu filtr bilan
    await get(port, '/kirish?token=MAXFIY-spa', secretHeaders, 'app.test');

    // Qator jurnalga javobdan keyin, asinxron tushadi — oxirgi so'rovning ikkala
    // yozuvi kelguncha kutiladi (kelmasa pastdagi tekshiruv xom jurnal bilan yiqiladi).
    let text = '';
    let entries = [];
    for (let i = 0; i < 100; i += 1) {
      const logs = docker(['logs', name]);
      text = logs.stdout + logs.stderr;
      entries = text
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.request);
      const last = entries.filter((entry) =>
        entry.request.uri.startsWith('/kirish'),
      );
      if (last.length >= 2) break;
      await sleep(100);
    }
    for (const kind of ['http.log.access', 'http.log.error']) {
      const uris = entries
        .filter((entry) => entry.logger.startsWith(kind))
        .map((entry) => entry.request.uri);
      for (const [path, expected] of cases)
        assert.ok(
          uris.includes(expected),
          `${kind}: ${path} → ${uris.join(' ')}\n${text.slice(-2000)}`,
        );
      assert.ok(uris.includes('/kirish?token=[yashirildi]'), kind);
    }
    assert.doesNotMatch(text, /MAXFIY/);
    assert.doesNotMatch(text, /998901234567/);
  },
);

test('BE-73: gateway niqobidagi har havola yo‘li Caddyfile da ham bor', () => {
  const source = readFileSync('libs/common/src/security/redact-url.ts', 'utf8');
  const paths = /const SIGNED =\s*\/\(\\\/\(\?:([^)]+)\)/.exec(source)?.[1];
  assert.ok(paths, 'redact-url.ts dagi SIGNED topilmadi');
  const caddyfile = readFileSync(CADDYFILE, 'utf8');
  for (const path of paths.replaceAll('\\/', '/').split('|'))
    assert.ok(
      caddyfile.includes(path),
      `${path} — deploy/Caddyfile log_redacted_url da yo‘q`,
    );
});
