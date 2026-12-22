// BE-129: staging compose prod bilan bitta serverda to'qnashmasin, app servislari esa prod bilan bir xil bo'lsin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const composeReady =
  spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status ===
  0;
const skip = composeReady ? false : 'docker compose yo‘q';

/** `docker compose config` — o'zgaruvchilar namuna env fayldan (daemon kerak emas). */
function loadCompose(t, name, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), `be129-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(
    `docker-compose.${name === 'staging' ? 'staging' : 'prod'}.yml`,
    join(dir, 'compose.yml'),
  );
  copyFileSync(`.env.${name}.example`, join(dir, `.env.${name}`));
  // Chaqiruvchi muhitidagi qiymatlar env fayldan ustun turadi — aralashmasin
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, ...extraEnv };
  const result = spawnSync(
    'docker',
    [
      'compose',
      '--env-file',
      `.env.${name}`,
      '-f',
      'compose.yml',
      '--profile',
      '*',
      'config',
      '--format',
      'json',
    ],
    { cwd: dir, env, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const names = (section) => Object.values(section).map((item) => item.name);
const ports = (config) =>
  Object.entries(config.services).flatMap(([service, { ports: list }]) =>
    (list ?? []).map((port) => ({ service, ...port })),
  );
const common = (left, right) => left.filter((item) => right.includes(item));

test(
  'staging: loyiha, image, tarmoq, volume va portlar prodniki bilan kesishmaydi',
  { skip },
  (t) => {
    const staging = loadCompose(t, 'staging');
    const prod = loadCompose(t, 'production');

    assert.equal(staging.name, 'elchi-staging');
    // Prod deploy `<hash>_marketplace-…` konteynerlarini o'chiradi (ci.yml) — staging nomi unga tushmasin
    assert.doesNotMatch(staging.name, /^marketplace/);
    assert.deepEqual(common(names(staging.networks), names(prod.networks)), []);
    assert.deepEqual(common(names(staging.volumes), names(prod.volumes)), []);
    for (const [service, { image }] of Object.entries(staging.services))
      assert.notEqual(image, 'elchi-marketplace:latest', service);

    const published = ports(staging);
    // 8080, 8081 — prod kabinet va sayt (C5-DOMEN-HTTPS-RUNBOOK)
    const taken = [
      ...ports(prod).map((port) => port.published),
      '8080',
      '8081',
    ];
    assert.deepEqual(
      common(
        published.map((port) => port.published),
        taken,
      ),
      [],
    );
    for (const port of published) {
      assert.equal(port.service, 'caddy', 'port faqat darvoza orqali ochiladi');
      assert.equal(port.host_ip, '127.0.0.1');
    }
  },
);

test(
  'staging: app servislari prod compose bilan bir xil (yangi servis unutilmasin)',
  { skip },
  (t) => {
    const appServices = (config, image) =>
      Object.fromEntries(
        Object.entries(config.services)
          .filter(
            ([name, service]) =>
              service.image === image &&
              // prod monitori stagingda ataylab yo'q; stub va vositalar faqat stagingda
              !['monitor', 'provider-stub', 'tools'].includes(name),
          )
          .map(([name, { command, healthcheck }]) => [
            name,
            { command, healthcheck },
          ]),
      );
    const prod = appServices(
      loadCompose(t, 'production'),
      'elchi-marketplace:latest',
    );
    assert.ok('api-gateway' in prod && 'lead-service' in prod);
    assert.deepEqual(
      appServices(
        loadCompose(t, 'staging'),
        'elchi-marketplace-staging:latest',
      ),
      prod,
    );
  },
);

test(
  'staging: APP_ENV=staging compose faylida qat’iy — env fayldagi qiymat almashtira olmaydi',
  { skip },
  (t) => {
    const { services } = loadCompose(t, 'staging', { APP_ENV: 'production' });
    for (const [name, service] of Object.entries(services))
      if (service.image === 'elchi-marketplace-staging:latest')
        assert.equal(service.environment.APP_ENV, 'staging', name);
  },
);

test('stub va staging skriptlari prod image va prod compose’da yo‘q', () => {
  const sources = [
    ...readFileSync('Dockerfile', 'utf8').matchAll(/^(?:COPY|ADD) (.+)$/gm),
  ].flatMap(([, args]) =>
    args
      .split(/\s+/)
      .filter((arg) => !arg.startsWith('--'))
      .slice(0, -1),
  );
  assert.ok(sources.includes('scripts/migrate.mjs'));
  for (const source of sources)
    assert.doesNotMatch(source, /^(\.\/)?(scripts\/?|scripts\/staging.*)?$/);
  assert.doesNotMatch(
    readFileSync('docker-compose.prod.yml', 'utf8'),
    /provider-stub|scripts\/staging|APP_ENV['"]?\s*[:=]\s*['"]?staging/,
  );
});

test(
  'cloudflared faqat Caddy ko‘rinadigan tarmoqda — hostname adashsa ham parolsiz yo‘l yo‘q',
  { skip },
  (t) => {
    const { services } = loadCompose(t, 'staging');
    const inTunnel = Object.entries(services)
      .filter(([, service]) => 'tunnel' in (service.networks ?? {}))
      .map(([name]) => name);
    assert.deepEqual(inTunnel.sort(), ['caddy', 'cloudflared']);
    assert.deepEqual(Object.keys(services.cloudflared.networks), ['tunnel']);
  },
);

test(
  'BE-73: har servisda log chegarasi; servis belgisi yo‘q — staging loglari prod servisi bo‘lib yig‘ilmaydi',
  { skip },
  (t) => {
    const prod = loadCompose(t, 'production').services['api-gateway'].logging;
    const { labels: _labels, ...limits } = prod.options;
    assert.ok(limits['max-size'] && limits['max-file']);
    for (const [name, { logging }] of Object.entries(
      loadCompose(t, 'staging').services,
    ))
      assert.deepEqual(logging, { driver: prod.driver, options: limits }, name);
  },
);

test('.env.staging.example: hamma provayder stubga qaragan, kalit qiymatlari yo‘q', () => {
  const env = Object.fromEntries(
    readFileSync('.env.staging.example', 'utf8')
      .split('\n')
      .map((line) => /^([A-Z_]+)=(.*)$/.exec(line))
      .filter(Boolean)
      .map(([, key, value]) => [key, value]),
  );
  for (const key of [
    'ELCHI_PARTNER_API_URL',
    'SMS_WEBHOOK_URL',
    'TELEPHONY_API_URL',
    'PAYOUT_API_URL',
  ])
    assert.match(env[key], /^http:\/\/provider-stub:4010\//, key);
  for (const [key, value] of Object.entries(env))
    if (/PASSWORD$|SECRET$|SECRET_KEY$|ACCESS_KEY$|_API_KEY$/.test(key))
      assert.match(value, /^REPLACE_WITH/, key);
});
