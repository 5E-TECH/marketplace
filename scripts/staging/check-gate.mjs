#!/usr/bin/env node
/**
 * BE-129 TC3: staging hostlari parolsiz ochilmaydi. Har deploy oxirida yuradi (ichki tarmoqdan, Caddy'ning o'ziga).
 * Har host: parolsiz va noto'g'ri parol bilan — 401 va darvoza cookie'si berilmaydi; to'g'ri parol bilan — o'tkazadi.
 */
import http from 'node:http';
import https from 'node:https';
import { pathToFileURL } from 'node:url';
import { runMain, StagingError, waitFor } from './client.mjs';

const HOST_KEYS = [
  'DOMAIN',
  'APP_DOMAIN',
  'SITE_DOMAIN',
  'LANDING_DOMAIN',
  'STUB_DOMAIN',
];

/** Caddy sayt manzili: `http://host` — HTTP (tunnel), sxemasiz yoki `https://` — TLS. */
export function siteTarget(address) {
  const tls = !address.startsWith('http://');
  return { tls, host: address.replace(/^https?:\/\//, '').replace(/\/+$/, '') };
}

function probe({ tls, host }, gate, authorization) {
  return new Promise((resolve, reject) => {
    const request = (tls ? https : http).request(
      {
        host: gate.host,
        port: tls ? gate.httpsPort : gate.httpPort,
        path: '/api/v1/health',
        headers: { host, ...(authorization ? { authorization } : {}) },
        // Sertifikat emas, darvoza tekshiriladi: ulanish ichki tarmoqda, `caddy` nomiga
        ...(tls ? { servername: host, rejectUnauthorized: false } : {}),
        timeout: 15_000,
      },
      (response) => {
        response.resume();
        resolve({
          status: response.statusCode,
          cookie: String(response.headers['set-cookie'] ?? ''),
        });
      },
    );
    request.on('timeout', () => request.destroy(new Error('vaqt tugadi')));
    request.on('error', reject);
    request.end();
  });
}

export async function main(env) {
  const gate = {
    host: env.STAGING_GATE_HOST ?? 'caddy',
    httpPort: Number(env.STAGING_GATE_HTTP_PORT ?? 80),
    httpsPort: Number(env.STAGING_GATE_HTTPS_PORT ?? 443),
  };
  const basic = (user, password) =>
    `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  const good = basic(
    env.STAGING_BASIC_AUTH_USER,
    env.STAGING_BASIC_AUTH_PASSWORD,
  );
  const bad = basic(env.STAGING_BASIC_AUTH_USER, 'notogri-parol');
  const problems = [];
  let checked = 0;
  for (const key of HOST_KEYS) {
    if (!env[key]) continue;
    checked += 1;
    const site = siteTarget(env[key]);
    try {
      // Birinchi deployda (tunnelsiz) sertifikat hali olinmagan bo'lishi mumkin — ulanish xatosida kutamiz
      await waitFor(
        'Caddy javobi',
        () => probe(site, gate).catch(() => null),
        Number(env.STAGING_GATE_WAIT_MS ?? 90_000),
      );
      for (const authorization of [undefined, bad]) {
        const denied = await probe(site, gate, authorization);
        if (denied.status !== 401 || denied.cookie.includes('staging_gate'))
          problems.push(
            `${key}: ${authorization ? 'noto‘g‘ri parol' : 'parolsiz'} → HTTP ${denied.status}`,
          );
      }
      const allowed = await probe(site, gate, good);
      if (allowed.status === 401 || !allowed.cookie.includes('staging_gate='))
        problems.push(
          `${key}: to‘g‘ri parol qabul qilinmadi (${allowed.status})`,
        );
    } catch (error) {
      problems.push(`${key}: ${error.message}`);
    }
  }
  if (!checked) problems.push('birorta host berilmagan');
  if (problems.length)
    throw new StagingError(`Kirish darvozasi: ${problems.join('; ')}`);
  console.log(`Kirish darvozasi: ${checked} ta host parolsiz ochilmaydi`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await runMain(main);
