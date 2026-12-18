/**
 * Navbat qoidalari raqamlari (BE-13; TZ 5-bo‘lim, 1–8-qoidalar «Qabul qilindi», 2026-10-19). Vaqtlar — Toshkent kuni
 * boshidan daqiqa. «Raqamlar admin panelda o‘zgartiriladi» — BE-48: superadmin sozlamasi (`lead.lead_rule_setting`,
 * `LeadRuleSettingsService`) kuchga kirgan qiymatni beradi; `QUEUE_RULES` — sukut (sozlama qatori bo‘lmasa).
 */
export interface QueueRules {
  /** 1-qoida: javob bermasa — 15 daq → 1 soat → 3 soat → ertasi kuni 10:00 → keyin kuniga bir marta. */
  retryMinutes: readonly number[];
  nextDayMinute: number;
  /** 2-qoida: «Aloqa bo‘lmadi» — 6 urinish yoki 3 kun (kun — `LEAD_RULES.contactWindowDays`), qaysi biri oldin kelsa. */
  maxAttempts: number;
  /** 3-qoida: qo‘ng‘iroq vaqti 09:00–21:00 (Toshkent; oxiri oynaga kirmaydi); tashqarisi ertasi kuni 09:00 ga. */
  windowStartMinute: number;
  windowEndMinute: number;
  /** 4-qoida: rejalashtirilgan qo‘ng‘iroq operatorda qoladi; vaqtidan 15 daq o‘tsa navbatga. */
  callbackGraceMinutes: number;
  /** 5-qoida: bron 10 daqiqa. */
  bookingMinutes: number;
  /** 6-qoida: bir operatorda bir vaqtda ko‘pi bilan 5 ta yangi lid (rejalashtirilganlar kirmaydi). */
  maxNewBookings: number;
  /** 8-qoida: rejalashtirilgan qo‘ng‘iroqdan 5 daq oldin eslatma. */
  reminderMinutes: number;
}

export const QUEUE_RULES: Readonly<QueueRules> = Object.freeze({
  retryMinutes: Object.freeze([15, 60, 180]),
  nextDayMinute: 10 * 60,
  maxAttempts: 6,
  windowStartMinute: 9 * 60,
  windowEndMinute: 21 * 60,
  callbackGraceMinutes: 15,
  bookingMinutes: 10,
  maxNewBookings: 5,
  reminderMinutes: 5,
});

const TIME_ZONE = 'Asia/Tashkent';
const MINUTE = 60 * 1000;

type LocalParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

/** Toshkent vaqtidagi sana va soat (namuna: finance-service `payout-schedule.util.ts`). */
export function tashkentParts(at: Date): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(at);
  const n = (t: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === t)!.value);
  return {
    year: n('year'),
    month: n('month'),
    day: n('day'),
    hour: n('hour'),
    minute: n('minute'),
  };
}

/** Toshkent mahalliy vaqtidan UTC lahzaga (soat farqi Intl dan, kodga yozilmagan). */
export function fromTashkent(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute = 0,
): Date {
  const guess = new Date(Date.UTC(year, month - 1, day, hour, minute));
  const p = tashkentParts(guess);
  const asLocal = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return new Date(guess.getTime() - (asLocal - guess.getTime()));
}

/** `at` ning Toshkent kunidan `dayOffset` kun keyingi kunning `minuteOfDay` daqiqasi. */
function localDayAt(at: Date, dayOffset: number, minuteOfDay: number): Date {
  const p = tashkentParts(at);
  const base = new Date(Date.UTC(p.year, p.month - 1, p.day + dayOffset));
  return fromTashkent(
    base.getUTCFullYear(),
    base.getUTCMonth() + 1,
    base.getUTCDate(),
    Math.floor(minuteOfDay / 60),
    minuteOfDay % 60,
  );
}

/** 3-qoida: 09:00 dan oldin → shu kuni 09:00; 21:00 va keyin → ertasi kuni 09:00 (oyna — `rules` dan). */
export function clampToCallWindow(
  at: Date,
  rules: Pick<
    QueueRules,
    'windowStartMinute' | 'windowEndMinute'
  > = QUEUE_RULES,
): Date {
  const { hour, minute } = tashkentParts(at);
  const minuteOfDay = hour * 60 + minute;
  if (minuteOfDay < rules.windowStartMinute)
    return localDayAt(at, 0, rules.windowStartMinute);
  if (minuteOfDay >= rules.windowEndMinute)
    return localDayAt(at, 1, rules.windowStartMinute);
  return at;
}

/**
 * 1-qoida: `missed` — shu bilan nechanchi «javob bermadi/band/o‘chiq». 1→15 daq, 2→1 soat, 3→3 soat,
 * 4 va keyingilari → ertasi kuni 10:00 («keyin kuniga bir marta» — har safar ertasi 10:00 [taklif: soat qoidada yo‘q]).
 * Natija 3-qoida oynasiga suriladi (BE-13 TC3: 20:50 → ertasi 09:00).
 */
export function retryAt(
  missed: number,
  now: Date,
  rules: QueueRules = QUEUE_RULES,
): Date {
  const ladder = rules.retryMinutes;
  const raw =
    missed >= 1 && missed <= ladder.length
      ? new Date(now.getTime() + ladder[missed - 1] * MINUTE)
      : localDayAt(now, 1, rules.nextDayMinute);
  return clampToCallWindow(raw, rules);
}

/** TZ 5-bo‘lim natijalar jadvali: «O‘ylab ko‘radi» — vaqt tanlanmasa ertasi kuni (soati 1-qoidadagi 10:00 [taklif]). */
export function nextDayAt(now: Date, rules: QueueRules = QUEUE_RULES): Date {
  return clampToCallWindow(localDayAt(now, 1, rules.nextDayMinute), rules);
}

/** 2-qoida: 6 urinish yoki muddat (yaratilgandan 3 kun, `expires_at`) tugagan. */
export function isContactExhausted(
  attempts: number,
  expiresAt: Date | null,
  now: Date,
  rules: Pick<QueueRules, 'maxAttempts'> = QUEUE_RULES,
): boolean {
  return (
    attempts >= rules.maxAttempts ||
    (!!expiresAt && now.getTime() >= expiresAt.getTime())
  );
}

export const bookingUntil = (
  now: Date,
  rules: Pick<QueueRules, 'bookingMinutes'> = QUEUE_RULES,
) => new Date(now.getTime() + rules.bookingMinutes * MINUTE);
export const callbackGraceStart = (
  now: Date,
  rules: Pick<QueueRules, 'callbackGraceMinutes'> = QUEUE_RULES,
) => new Date(now.getTime() - rules.callbackGraceMinutes * MINUTE);
export const reminderHorizon = (
  now: Date,
  rules: Pick<QueueRules, 'reminderMinutes'> = QUEUE_RULES,
) => new Date(now.getTime() + rules.reminderMinutes * MINUTE);

/** «YYYY-MM-DD» Toshkent sanasining boshlanishi (UTC lahza); `addDays` — shuncha kun keyingisi. */
export function tashkentDayStart(date: string, addDays = 0): Date {
  const [y, m, d] = date.split('-').map(Number);
  const base = new Date(Date.UTC(y, m - 1, d + addDays));
  return fromTashkent(
    base.getUTCFullYear(),
    base.getUTCMonth() + 1,
    base.getUTCDate(),
    0,
  );
}
