#!/usr/bin/env node
/**
 * BE-74 TC5: oylik uptime hisoboti — uptime-check.mjs jurnalidan (zaxira serverida).
 *
 *   node uptime-report.mjs [YYYY-MM] [--send]     oy berilmasa — o'tgan oy; --send — ALERT_WEBHOOK_URL ga ham
 *
 * Foiz = muvaffaqiyatli / hamma tekshiruv. «Qamrov» — kutilgan tekshiruvlarning qanchasi bajarilgan: past bo'lsa
 * (tekshiruvchi server o'zi o'chgan) foizga ishonib bo'lmaydi.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { notify, positiveInt, tashkentMonth } from './ops-notify.mjs';

/** TZ T8 «Ishonchlilik». */
const TARGET_PERCENT = 99.9;
/** Shundan kam qamrovda foizga ishonib bo'lmaydi — «bajarildi» deyilmaydi [taklif]. */
const MIN_COVERAGE_PERCENT = 95;
const MAX_INCIDENTS = 10;
const TITLES = { lead: 'Lid qabul', landing: 'Sotuvchi sahifasi' };

const args = process.argv.slice(2);
const send = args.includes('--send');
const month = args.find((arg) => arg !== '--send') ?? previousMonth(new Date());
if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
  console.error('Oy YYYY-MM bo‘lishi kerak');
  process.exit(2);
}
const intervalMs = positiveInt(process.env.UPTIME_INTERVAL_MS, 60_000);

function previousMonth(now) {
  const [year, index] = tashkentMonth(now).split('-').map(Number);
  return new Date(Date.UTC(year, index - 2, 1)).toISOString().slice(0, 7);
}

/** Yaxlitlash pastga: 99.8996 «99.900» bo'lib maqsadga yetgandek ko'rinmasin. */
const percent = (value) => (Math.floor(value * 1000) / 1000).toFixed(3);
const local = (at) =>
  new Date(Date.parse(at) + 5 * 3_600_000)
    .toISOString()
    .slice(0, 16)
    .replace('T', ' ');

async function readChecks() {
  const path = join(
    process.env.UPTIME_DATA_DIR ?? 'uptime-data',
    `uptime-${month}.jsonl`,
  );
  let text = '';
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return text
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return []; // yarim yozilgan qator (server o'chgan payt)
      }
    });
}

/** Oy boshidan (Toshkent) shu paytgacha — tugagan oy uchun butun oy. */
function expectedChecks() {
  const start = Date.parse(`${month}-01T00:00:00+05:00`);
  const [year, index] = month.split('-').map(Number);
  const end = Date.UTC(year, index, 1) - 5 * 3_600_000;
  return Math.max(0, Math.min(end, Date.now()) - start) / intervalMs;
}

function describe(id, checks) {
  const failed = checks.filter((check) => !check.ok);
  if (!checks.length)
    return { met: false, lines: [`${TITLES[id]}: ma’lumot yo‘q`] };
  const uptime = ((checks.length - failed.length) / checks.length) * 100;
  const incidents = [];
  let current = null;
  for (const check of checks) {
    if (check.ok) current = null;
    else if (current) {
      current.to = check.at;
      current.count += 1;
    } else
      incidents.push(
        (current = {
          from: check.at,
          to: check.at,
          count: 1,
          error: check.error,
        }),
      );
  }
  const minutes = (count) => Math.ceil((count * intervalMs) / 60_000);
  const coverage = Math.min(100, (checks.length / expectedChecks()) * 100);
  const enough = coverage >= MIN_COVERAGE_PERCENT;
  const met = uptime >= TARGET_PERCENT && enough;
  const verdict = met
    ? 'bajarildi'
    : uptime < TARGET_PERCENT
      ? 'BAJARILMADI'
      : 'ANIQLANMADI, qamrov past';
  return {
    met,
    lines: [
      `${TITLES[id]}: ${percent(uptime)}% (maqsad ${TARGET_PERCENT}% — ${verdict}); ` +
        `uzilish ~${minutes(failed.length)} daqiqa, ${incidents.length} marta; ` +
        `tekshiruvlar ${checks.length}, qamrov ${percent(coverage)}%`,
      ...incidents
        .sort((a, b) => b.count - a.count)
        .slice(0, MAX_INCIDENTS)
        .map(
          (i) => `  ${local(i.from)} — ~${minutes(i.count)} daqiqa: ${i.error}`,
        ),
    ],
  };
}

const checks = await readChecks();
const results = Object.keys(TITLES).map((id) =>
  describe(
    id,
    checks.filter((check) => check.target === id),
  ),
);
const text = [
  `Uptime hisoboti ${month} (Toshkent vaqti)`,
  ...results.flatMap((result) => result.lines),
].join('\n');
console.log(text);
if (send) {
  const status = results.every((result) => result.met)
    ? 'uptime_report'
    : 'uptime_report_below_target';
  if (!(await notify(status, text))) process.exitCode = 1;
}
