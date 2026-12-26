import { CallStatsDto } from '@app/common';

/**
 * Qo‘ng‘iroqlar ko‘rsatkichlari (BE-93, TEL-15) — hisobot, raqamlar ro‘yxati va kunlik tekshiruv uchun bitta ta’rif.
 * `c` — `lead.call`. Javob — `answered_at` bor (BE-15 `LeadCallDto` dagidek); javob foizi maxraji — mijozgacha yetgan
 * qo‘ng‘iroqlar: operator olmagan, to‘xtatgan yoki provayder boshlamagan qo‘ng‘iroq raqam sifatini bildirmaydi [taklif].
 */
export const CALL_STATS_COLUMNS = `
  count(c.id)::int AS calls,
  count(c.id) FILTER (WHERE c.answered_at IS NOT NULL)::int AS answered,
  count(c.id) FILTER (WHERE c.answered_at IS NULL AND c.end_reason = 'NO_ANSWER')::int AS "noAnswer",
  count(c.id) FILTER (WHERE c.answered_at IS NULL AND c.end_reason = 'BUSY')::int AS busy,
  count(c.id) FILTER (WHERE c.answered_at IS NULL AND c.end_reason = 'UNREACHABLE')::int AS unreachable,
  count(c.id) FILTER (WHERE c.answered_at IS NULL AND c.end_reason IS NULL)::int AS open,
  avg(c.duration_seconds) FILTER (WHERE c.answered_at IS NOT NULL)::float8 AS "averageDuration"`;

export interface CallStatsRow {
  calls: number;
  answered: number;
  noAnswer: number;
  busy: number;
  unreachable: number;
  open: number;
  averageDuration: number | null;
}

/**
 * 0,1 aniqlikda foiz, pastga yaxlitlanadi; maxraj 0 — null. Pastga — chegaradan (butun son) past raqam ekranda ham
 * past ko‘rinsin: 29,95% «30%» bo‘lib chiqsa, spam belgisi noto‘g‘riday tuyuladi.
 */
export function percent(part: number, whole: number): number | null {
  return whole > 0 ? Math.floor((part * 1000) / whole) / 10 : null;
}

export function callStats(row: CallStatsRow): CallStatsDto {
  const { calls, answered, noAnswer, busy, unreachable, open } = row;
  const reached = answered + noAnswer + busy + unreachable;
  return {
    calls,
    reached,
    answered,
    noAnswer,
    busy,
    unreachable,
    notReached: calls - reached - open,
    open,
    answerRate: percent(answered, reached),
    averageDurationSeconds:
      row.averageDuration === null ? null : Math.round(row.averageDuration),
  };
}
