#!/usr/bin/env node
/**
 * BE-74 (TZ T8 «Ishonchlilik» 99.9%): tashqi uptime tekshiruvi. ASOSIY SERVERDA EMAS — zaxira serverida ishlaydi,
 * shuning uchun asosiy server butunlay o'chsa ham navbatchiga xabar ketadi. O'rnatish: docs/BE-74-METRIKALAR.md.
 *
 *   UPTIME_LEAD_URL      lid qabul: https://<API>/api/v1/landing/<doimiy sahifa kodi>
 *   UPTIME_LANDING_URL   sotuvchi sahifasi (Storefront)
 *   UPTIME_DATA_DIR      jurnal katalogi (uptime-YYYY-MM.jsonl; hisobot — uptime-report.mjs)
 *   ALERT_WEBHOOK_URL    ogohlantirish kanali; o'zi asosiy serverda turmasin
 *   UPTIME_INTERVAL_MS   60000 [taklif]; UPTIME_FAILURE_THRESHOLD — ketma-ket nechta xatodan keyin xabar, 2 [taklif]
 */
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { notify, positiveInt, tashkentMonth } from './ops-notify.mjs';

const TIMEOUT_MS = 10_000;
const intervalMs = positiveInt(process.env.UPTIME_INTERVAL_MS, 60_000);
const threshold = positiveInt(process.env.UPTIME_FAILURE_THRESHOLD, 2);
const dataDir = process.env.UPTIME_DATA_DIR ?? 'uptime-data';
const targets = [
  { id: 'lead', title: 'Lid qabul', url: process.env.UPTIME_LEAD_URL },
  {
    id: 'landing',
    title: 'Sotuvchi sahifasi',
    url: process.env.UPTIME_LANDING_URL,
  },
]
  .filter((target) => target.url)
  .map((target) => ({ ...target, failures: 0, since: null, open: false }));

async function probe(url) {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'user-agent': 'elchi-uptime-check' },
    });
    // javob tanasi ham to'liq kelishi kerak (ulanish yarmida uzilsa — xato)
    await response.arrayBuffer();
    return response.ok ? null : `HTTP ${response.status}`;
  } catch (error) {
    return error.name === 'TimeoutError'
      ? `${TIMEOUT_MS / 1000} s da javob yo‘q`
      : (error.cause?.code ?? error.message);
  }
}

async function check(target) {
  const at = new Date();
  const error = await probe(target.url);
  try {
    await mkdir(dataDir, { recursive: true });
    await appendFile(
      join(dataDir, `uptime-${tashkentMonth(at)}.jsonl`),
      `${JSON.stringify({ at: at.toISOString(), target: target.id, ok: !error, ...(error && { error }) })}\n`,
    );
  } catch (writeError) {
    // disk to'lgan bo'lsa ham ogohlantirish ishlayveradi — faqat hisobotda bo'shliq qoladi
    console.error(
      JSON.stringify({ status: 'log_failed', detail: writeError.message }),
    );
  }
  if (error) {
    target.failures += 1;
    target.since ??= at.toISOString();
    // yetkazilmasa keyingi tekshiruvda qayta uriniladi
    if (target.failures >= threshold && !target.open)
      target.open = await notify(
        `uptime_${target.id}_firing`,
        `${target.title} tashqaridan ishlamayapti (${target.since} dan, ${target.failures} marta): ${error}`,
      );
    return;
  }
  if (
    target.open &&
    !(await notify(
      `uptime_${target.id}_resolved`,
      `${target.title} tiklandi (${target.since} dan ishlamagan)`,
    ))
  )
    return;
  Object.assign(target, { failures: 0, since: null, open: false });
}

export async function tick() {
  await Promise.all(targets.map(check));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  // noto'g'ri manzil (masalan qo'shtirnoq bilan — `docker --env-file` ularni olib tashlamaydi) jim o'tib ketmasin
  const { ALERT_WEBHOOK_URL: webhook } = process.env;
  if (
    targets.length < 2 ||
    ![...targets.map((target) => target.url), webhook || 'http://yoq'].every(
      (url) => URL.canParse(url),
    )
  ) {
    console.error(
      'UPTIME_LEAD_URL, UPTIME_LANDING_URL va ALERT_WEBHOOK_URL to‘g‘ri manzil bo‘lishi kerak (qo‘shtirnoqsiz)',
    );
    process.exit(2);
  }
  if (!webhook)
    console.error(
      'OGOHLANTIRISH: ALERT_WEBHOOK_URL yo‘q — xabar yuborilmaydi, faqat jurnal',
    );
  while (true) {
    const startedAt = Date.now();
    await tick();
    await sleep(Math.max(0, intervalMs - (Date.now() - startedAt)));
  }
}
