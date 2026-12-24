import { OperatorShiftStatus, OperatorWorkState } from '@app/common';

/**
 * BE-88 (TZ OPR-9): smena hisobi — sof qism (bazaga tegmaydi).
 *
 * - Kelish — smena kunidagi (Toshkent kuni 00:00 dan smena oxirigacha) birinchi «Ishda» (ONLINE) lahzasi. Oyna boshi —
 *   kun boshi yoki shu operatorning oldingi smenasi tugashi (qaysi kech bo‘lsa): tungi smenadan qolgan ONLINE keyingi
 *   smenaga «kelish» bo‘lib o‘tmasin. Oyna boshida allaqachon ONLINE bo‘lsa — oyna boshi [taklif].
 * - Kechikish = kelish − smena boshi (butun daqiqa, pastga). Faqat chegaradan OSHSA hisoblanadi (aynan chegara —
 *   kechikish emas) [taklif]; oshsa — to‘liq farq (TC1: 09:00 / 09:12, chegara 10 → 12).
 * - Tanaffus — smena oralig‘i [boshi, oxiri] ichidagi BREAK oraliqlari (chetlari kesiladi); tugamagan tanaffus
 *   «hozir» gacha. Jami daqiqa — yig‘indi millisekunddan yaxlitlanadi (TC2: 15 + 20 → 35).
 * - Ish vaqti (onlineMinutes) — shu oraliqdagi ONLINE vaqti.
 */

export interface StateEvent {
  state: OperatorWorkState;
  at: Date;
}

export interface ShiftWindow {
  /** Kelish oynasi boshi: smena kuni boshi (Toshkent 00:00) yoki oldingi smena tugashi — qaysi kech bo‘lsa. */
  arrivalFrom: Date;
  startsAt: Date;
  endsAt: Date;
}

export interface ShiftCalc {
  status: OperatorShiftStatus;
  arrivedAt: Date | null;
  lateMinutes: number;
  late: boolean;
  absent: boolean;
  breakCount: number;
  breakMinutes: number;
  onlineMinutes: number;
}

const MINUTE = 60_000;

interface Segment {
  state: OperatorWorkState;
  from: number;
  to: number;
}

/** Holat oraliqlari: har voqeadan keyingisigacha (oxirgisi — `now` gacha). Birinchi voqeagacha — OFFLINE. */
export function stateSegments(
  events: readonly StateEvent[],
  now: Date,
): Segment[] {
  const sorted = [...events].sort((a, b) => a.at.getTime() - b.at.getTime());
  const result: Segment[] = [];
  sorted.forEach((event, i) => {
    const from = event.at.getTime();
    const to = Math.min(
      sorted[i + 1]?.at.getTime() ?? now.getTime(),
      now.getTime(),
    );
    if (to <= from) return;
    const last = result[result.length - 1];
    // bir xil holat ketma-ket kelsa (takror yozuv) — bitta oraliq
    if (last && last.state === event.state && last.to === from) last.to = to;
    else result.push({ state: event.state, from, to });
  });
  return result;
}

function overlap(segment: Segment, from: number, to: number): number {
  return Math.max(0, Math.min(segment.to, to) - Math.max(segment.from, from));
}

export function calcShift(
  window: ShiftWindow,
  events: readonly StateEvent[],
  thresholdMinutes: number,
  now: Date,
): ShiftCalc {
  const start = window.startsAt.getTime();
  const end = window.endsAt.getTime();
  const status =
    now.getTime() < start
      ? OperatorShiftStatus.PLANNED
      : now.getTime() < end
        ? OperatorShiftStatus.ACTIVE
        : OperatorShiftStatus.FINISHED;
  const segments = stateSegments(events, now);

  const from = window.arrivalFrom.getTime();
  const arrival = segments.find(
    (s) => s.state === OperatorWorkState.ONLINE && overlap(s, from, end) > 0,
  );
  const arrivedAt = arrival ? new Date(Math.max(arrival.from, from)) : null;

  const diff = arrivedAt
    ? Math.floor((arrivedAt.getTime() - start) / MINUTE)
    : 0;
  const late = arrivedAt !== null && diff > thresholdMinutes;

  const within = (state: OperatorWorkState) =>
    segments
      .filter((s) => s.state === state)
      .map((s) => overlap(s, start, end))
      .filter((ms) => ms > 0);
  const breaks = within(OperatorWorkState.BREAK);
  const sum = (list: number[]) =>
    Math.round(list.reduce((a, b) => a + b, 0) / MINUTE);

  return {
    status,
    arrivedAt,
    lateMinutes: late ? diff : 0,
    late,
    absent: status === OperatorShiftStatus.FINISHED && arrivedAt === null,
    breakCount: breaks.length,
    breakMinutes: sum(breaks),
    onlineMinutes: sum(within(OperatorWorkState.ONLINE)),
  };
}
