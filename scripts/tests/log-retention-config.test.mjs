// BE-73: loglar diskni to'ldirmaydi (TC2) va muddatidan eskisi o'chadi (TC5) —
// konfiguratsiya darajasida. Yakuniy compose `docker compose config` dan olinadi
// (anchor va profillar ochilgan), shuning uchun keyin qo'shilgan servis ham,
// profildagi (redis, tunnel) ham tekshiriladi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const LOGS_COMPOSE = 'deploy/logging/docker-compose.logs.yml';
/** Bitta konteyner loglari diskda egallashi mumkin bo'lgan eng ko'p joy [taklif]. */
const MAX_CONTAINER_MB = 100;

const compose = (...args) =>
  spawnSync('docker', ['compose', ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, APP_ENV_FILE: '.env.production.example' },
  });
const skip = compose('version').status === 0 ? false : 'docker compose yo‘q';

function services(file) {
  const result = compose(
    ...['--env-file', '.env.production.example', '--profile', '*'],
    ...['-f', file, 'config', '--format', 'json'],
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).services;
}

function megabytes(size) {
  const [, value, unit] = /^(\d+)([kmg])$/.exec(size) ?? [];
  return Number(value) * { k: 1 / 1024, m: 1, g: 1024 }[unit];
}

for (const file of ['docker-compose.prod.yml', LOGS_COMPOSE])
  test(`BE-73 TC2: ${file} — har servisda log chegarasi`, { skip }, () => {
    const entries = Object.entries(services(file));
    assert.ok(entries.length > 0);
    for (const [name, { logging }] of entries) {
      assert.equal(logging?.driver, 'json-file', `${name}: logging yo‘q`);
      const { 'max-size': size, 'max-file': files, labels } = logging.options;
      const total = megabytes(size) * Number(files);
      assert.ok(
        total > 0 && total <= MAX_CONTAINER_MB,
        `${name}: ${size} × ${files}`,
      );
      // Alloy servis nomini shu belgidan oladi (config.alloy)
      assert.equal(labels, 'com.docker.compose.service', name);
    }
  });

test('BE-73 TC5: Loki muddati o‘tgan loglarni o‘chiradi', () => {
  const config = readFileSync('deploy/logging/loki.yaml', 'utf8');
  const value = (key) =>
    new RegExp(`^\\s+${key}: (\\S+)`, 'm').exec(config)?.[1];
  // compactor yoqilmasa retention_period hech narsani o'chirmaydi
  assert.equal(value('retention_enabled'), 'true');
  assert.equal(value('delete_request_store'), 'filesystem');
  assert.equal(value('retention_period'), '720h');
  assert.equal(value('max_query_lookback'), value('retention_period'));
});

test('BE-73: loglar tashqariga ochilmaydi', { skip }, () => {
  const { loki, alloy, grafana } = services(LOGS_COMPOSE);
  assert.equal(loki.ports, undefined);
  assert.equal(alloy.ports, undefined);
  assert.deepEqual(
    grafana.ports.map((port) => port.host_ip),
    ['127.0.0.1'],
  );
  assert.ok(
    !JSON.stringify(alloy.volumes).includes('docker.sock'),
    'Docker soketi root huquqi bilan teng',
  );
});

test('BE-73: gateway niqobidagi har havola yo‘li Alloy da ham bor', () => {
  const source = readFileSync('libs/common/src/security/redact-url.ts', 'utf8');
  const paths = /const SIGNED =\s*\/\(\\\/\(\?:([^)]+)\)/.exec(source)?.[1];
  assert.ok(paths, 'redact-url.ts dagi SIGNED topilmadi');
  const rules = readFileSync('deploy/logging/config.alloy', 'utf8');
  for (const path of paths.replaceAll('\\/', '/').split('|'))
    assert.ok(rules.includes(path), `${path} — config.alloy da yo‘q`);
});
