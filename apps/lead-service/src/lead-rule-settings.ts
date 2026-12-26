import { BadRequestException } from '@nestjs/common';
import { LeadRuleSettingKey, LeadRuleSettingUnit } from '@app/common';
import { LEAD_RULES } from './lead-rules';
import { QUEUE_RULES, QueueRules } from './lead-schedule';

/**
 * BE-48 (TZ 5-bo‘lim «Raqamlar admin panelda o‘zgartiriladi»; ADM-2): lid qoidalari sozlamalarining sof qismi —
 * kalitlar, chegaralar, vaqt chizig‘i (qaysi paytda qaysi qiymat amalda) va tekshiruvlar. Bazaga tegmaydi.
 */

const K = LeadRuleSettingKey;
/** BE-88: kechikish chegarasi sukuti, daqiqa [taklif]. */
export const LATE_THRESHOLD_DEFAULT_MINUTES = 10;
const U = LeadRuleSettingUnit;
const MINUTE = 60_000;
const DAY_MS = 24 * 60 * MINUTE;

/**
 * Kuchga kirgan qoidalar: navbat (1–6, 8-qoidalar), aloqa oynasi kuni (2-qoida), 9-qoidaning yakunlangan buyurtma
 * tarmog‘i (BE-50) va 13-qoida SMS i (BE-49).
 */
export interface LeadRules extends QueueRules {
  contactWindowDays: number;
  finishedOrderNewLead: boolean;
  noAnswerSms: boolean;
}

export const DEFAULT_LEAD_RULES: Readonly<LeadRules> = Object.freeze({
  ...QUEUE_RULES,
  contactWindowDays: LEAD_RULES.contactWindowDays,
  finishedOrderNewLead: LEAD_RULES.finishedOrderNewLead,
  noAnswerSms: LEAD_RULES.noAnswerSms,
});

export interface LeadRuleSettingDef {
  key: LeadRuleSettingKey;
  /** TZ 5-bo‘lim qoidasi raqami. */
  rule: number;
  unit: LeadRuleSettingUnit;
  min: number;
  max: number;
  /** Kod sukuti — sozlama qatori bo‘lmasa (va migratsiyadagi boshlang‘ich qiymat). */
  defaultValue: number;
}

/**
 * Kalitlar va chegaralar. Chegaralar [taklif] — TZ da yo‘q: FE-14 taklifi jadvalidan, bron — BE-48 kartasidan (1–60).
 * Tartib — FE-14 ekranidagi tartib.
 */
export const LEAD_RULE_SETTINGS: readonly LeadRuleSettingDef[] = Object.freeze([
  {
    key: K.RETRY_1_MINUTES,
    rule: 1,
    unit: U.MINUTES,
    min: 1,
    max: 1440,
    defaultValue: QUEUE_RULES.retryMinutes[0],
  },
  {
    key: K.RETRY_2_HOURS,
    rule: 1,
    unit: U.HOURS,
    min: 1,
    max: 24,
    defaultValue: QUEUE_RULES.retryMinutes[1] / 60,
  },
  {
    key: K.RETRY_3_HOURS,
    rule: 1,
    unit: U.HOURS,
    min: 1,
    max: 24,
    defaultValue: QUEUE_RULES.retryMinutes[2] / 60,
  },
  {
    key: K.RETRY_NEXT_DAY_AT,
    rule: 1,
    unit: U.MINUTE_OF_DAY,
    min: 0,
    max: 1439,
    defaultValue: QUEUE_RULES.nextDayMinute,
  },
  {
    key: K.MAX_ATTEMPTS,
    rule: 2,
    unit: U.COUNT,
    min: 1,
    max: 50,
    defaultValue: QUEUE_RULES.maxAttempts,
  },
  {
    key: K.CONTACT_WINDOW_DAYS,
    rule: 2,
    unit: U.DAYS,
    min: 1,
    max: 30,
    defaultValue: LEAD_RULES.contactWindowDays,
  },
  {
    key: K.CALL_WINDOW_START,
    rule: 3,
    unit: U.MINUTE_OF_DAY,
    min: 0,
    max: 1439,
    defaultValue: QUEUE_RULES.windowStartMinute,
  },
  {
    // oxiri oynaga kirmaydi: 1440 — yarim tungacha
    key: K.CALL_WINDOW_END,
    rule: 3,
    unit: U.MINUTE_OF_DAY,
    min: 1,
    max: 1440,
    defaultValue: QUEUE_RULES.windowEndMinute,
  },
  {
    key: K.CALLBACK_GRACE_MINUTES,
    rule: 4,
    unit: U.MINUTES,
    min: 1,
    max: 240,
    defaultValue: QUEUE_RULES.callbackGraceMinutes,
  },
  {
    key: K.BOOKING_MINUTES,
    rule: 5,
    unit: U.MINUTES,
    min: 1,
    max: 60,
    defaultValue: QUEUE_RULES.bookingMinutes,
  },
  {
    key: K.MAX_NEW_BOOKINGS,
    rule: 6,
    unit: U.COUNT,
    min: 1,
    max: 50,
    defaultValue: QUEUE_RULES.maxNewBookings,
  },
  {
    key: K.REMINDER_MINUTES,
    rule: 8,
    unit: U.MINUTES,
    min: 1,
    max: 120,
    defaultValue: QUEUE_RULES.reminderMinutes,
  },
  {
    // BE-50 (EQ-04 [taklif]): 1 — yakunlangan buyurtmadan keyingi ariza yangi lid; 0 — avvalgi lidga qo‘shiladi
    key: K.FINISHED_ORDER_NEW_LEAD,
    rule: 9,
    unit: U.FLAG,
    min: 0,
    max: 1,
    defaultValue: LEAD_RULES.finishedOrderNewLead ? 1 : 0,
  },
  {
    // BE-49 (13-qoida): 1 — ikkinchi muvaffaqiyatsiz urinishdan keyin mijozga SMS; 0 — yo‘q (sukut, ega qarori)
    key: K.NO_ANSWER_SMS,
    rule: 13,
    unit: U.FLAG,
    min: 0,
    max: 1,
    defaultValue: LEAD_RULES.noAnswerSms ? 1 : 0,
  },
  {
    // BE-88 (OPR-9): smena kechikish chegarasi — navbat qoidasi emas (`rule: 0`), smena hisobotida o‘qiladi
    key: K.LATE_THRESHOLD_MINUTES,
    rule: 0,
    unit: U.MINUTES,
    min: 0,
    max: 120,
    defaultValue: LATE_THRESHOLD_DEFAULT_MINUTES,
  },
]);

const DEFS = new Map(LEAD_RULE_SETTINGS.map((def) => [def.key, def]));

const UNIT_LABEL: Record<LeadRuleSettingUnit, string> = {
  [U.MINUTES]: 'daqiqa',
  [U.HOURS]: 'soat',
  [U.DAYS]: 'kun',
  [U.COUNT]: 'ta',
  [U.MINUTE_OF_DAY]: 'kun boshidan daqiqa',
  [U.FLAG]: '(0 — o‘chiq, 1 — yoqiq)',
};

/** Maydon xatosi: xabar kalit nomi bilan boshlanadi — gateway `details[].field` ga kalit tushadi (TC5). */
export function fieldError(field: string, text: string): BadRequestException {
  const message = `${field} ${text}`;
  return new BadRequestException({
    message: [message],
    details: [{ field, error: message }],
  });
}

export function settingDef(key: unknown): LeadRuleSettingDef {
  const def = DEFS.get(String(key ?? '') as LeadRuleSettingKey);
  if (!def) throw fieldError('key', `noma’lum sozlama: ${String(key ?? '')}`);
  return def;
}

/** Kalit chegarasi (TC5: bron 0 daqiqa → 400 «booking_minutes 1–60 daqiqa oralig‘ida …»). */
export function checkSettingValue(
  def: LeadRuleSettingDef,
  raw: unknown,
): number {
  // faqat son yoki sonli matn: null, '' va true `Number` da 0/1 bo‘lib o‘tib ketmasin (BE-50: 0 — qoidani o‘chiradi;
  // BE-65 `checkFraudSettingValue` bilan bir xil)
  const value =
    typeof raw === 'number' ||
    (typeof raw === 'string' && /^-?\d{1,9}$/.test(raw.trim()))
      ? Number(raw)
      : NaN;
  if (!Number.isSafeInteger(value) || value < def.min || value > def.max)
    throw fieldError(
      def.key,
      `${def.min}–${def.max} ${UNIT_LABEL[def.unit]} oralig‘ida butun son bo‘lishi kerak (yuborildi: ${String(raw)})`,
    );
  return value;
}

/** Kuchga kirish vaqti. Faqat sana (`2026-12-22`) — Toshkent kuni boshi (moliya sozlamalari bilan bir xil). */
export function effectiveTime(value: string | undefined, now: Date): Date {
  if (!value) return now;
  const text = String(value).trim();
  const at = new Date(
    /^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00+05:00` : text,
  );
  if (!Number.isFinite(at.getTime()))
    throw fieldError('effectiveFrom', 'kuchga kirish vaqti noto‘g‘ri');
  return at;
}

export const hhmm = (minuteOfDay: number) =>
  `${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(minuteOfDay % 60).padStart(2, '0')}`;

export interface LeadRuleRow {
  key: LeadRuleSettingKey;
  value: number;
  effectiveFrom: Date;
  /** Foydalanuvchi ID si; null — boshlang‘ich qiymat (migratsiya). */
  changedBy: string | null;
  comment: string | null;
  createdAt: Date;
}

/** Bir kalitning bir qiymati amal qiladigan oraliq: `[from, to)`; `from = null` — sukut (birinchi qatorgacha). */
export interface LeadRuleSegment {
  from: Date | null;
  to: Date | null;
  value: number;
}

/**
 * Sozlamalar vaqt chizig‘i: har kalit uchun qatorlar kuchga kirish vaqti bo‘yicha. Qiymat — `at` paytigacha kuchga
 * kirgan eng so‘nggi qator, bo‘lmasa kod sukuti. Kelajakdagi (rejalashtirilgan) qatorlar ham shu yerda — ular kesh
 * yangilanishini kutmasdan o‘z vaqtida kuchga kiradi.
 */
export class LeadRuleTimeline {
  private readonly byKey = new Map<LeadRuleSettingKey, LeadRuleRow[]>();

  constructor(readonly rows: readonly LeadRuleRow[] = []) {
    for (const row of [...rows].sort(
      (a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime(),
    )) {
      if (!DEFS.has(row.key)) continue; // eski yoki noma’lum kalit — e’tiborsiz
      const list = this.byKey.get(row.key) ?? [];
      list.push(row);
      this.byKey.set(row.key, list);
    }
  }

  rowsOf(key: LeadRuleSettingKey): readonly LeadRuleRow[] {
    return this.byKey.get(key) ?? [];
  }

  /** `at` paytida kuchga kirgan qator (sukut bo‘lsa — null). */
  rowAt(key: LeadRuleSettingKey, at: Date): LeadRuleRow | null {
    const list = this.rowsOf(key);
    for (let i = list.length - 1; i >= 0; i--)
      if (list[i].effectiveFrom.getTime() <= at.getTime()) return list[i];
    return null;
  }

  valueAt(key: LeadRuleSettingKey, at: Date): number {
    return this.rowAt(key, at)?.value ?? DEFS.get(key)!.defaultValue;
  }

  /** `at` paytida amaldagi qoidalar. */
  at(at: Date): LeadRules {
    const v = (key: LeadRuleSettingKey) => this.valueAt(key, at);
    return {
      retryMinutes: [
        v(K.RETRY_1_MINUTES),
        v(K.RETRY_2_HOURS) * 60,
        v(K.RETRY_3_HOURS) * 60,
      ],
      nextDayMinute: v(K.RETRY_NEXT_DAY_AT),
      maxAttempts: v(K.MAX_ATTEMPTS),
      contactWindowDays: v(K.CONTACT_WINDOW_DAYS),
      windowStartMinute: v(K.CALL_WINDOW_START),
      windowEndMinute: v(K.CALL_WINDOW_END),
      callbackGraceMinutes: v(K.CALLBACK_GRACE_MINUTES),
      bookingMinutes: v(K.BOOKING_MINUTES),
      maxNewBookings: v(K.MAX_NEW_BOOKINGS),
      reminderMinutes: v(K.REMINDER_MINUTES),
      finishedOrderNewLead: v(K.FINISHED_ORDER_NEW_LEAD) === 1,
      noAnswerSms: v(K.NO_ANSWER_SMS) === 1,
    };
  }

  /** Kalit qiymatlari oraliqlari, eskisi birinchi. */
  segments(key: LeadRuleSettingKey): LeadRuleSegment[] {
    const list = this.rowsOf(key);
    const result: LeadRuleSegment[] = [
      {
        from: null,
        to: list[0]?.effectiveFrom ?? null,
        value: DEFS.get(key)!.defaultValue,
      },
    ];
    list.forEach((row, i) =>
      result.push({
        from: row.effectiveFrom,
        to: list[i + 1]?.effectiveFrom ?? null,
        value: row.value,
      }),
    );
    return result;
  }

  /**
   * Saqlangan tugash vaqtidan boshlanishni tiklash: bron `booked_until = boshlanish + booking_minutes`, aloqa oynasi
   * `expires_at = boshlanish + contact_window_days`. Qiymat boshlanish paytidagisi edi — shu shartga mos oraliq
   * izlanadi (eski bron o‘z muddati bilan hisoblanadi, TC1). O‘zgarish chegarasidagi kamyob holatda ikki yechim
   * bo‘lishi mumkin — erta boshlanish olinadi (shu bron qo‘ng‘iroqlari tushib qolmasin).
   */
  startOf(key: LeadRuleSettingKey, end: Date, unitMs: number): Date {
    let start: number | null = null;
    for (const segment of this.segments(key)) {
      const candidate = end.getTime() - segment.value * unitMs;
      if (
        (segment.from === null || candidate >= segment.from.getTime()) &&
        (segment.to === null || candidate < segment.to.getTime()) &&
        (start === null || candidate < start)
      )
        start = candidate;
    }
    return new Date(start ?? end.getTime() - this.valueAt(key, end) * unitMs);
  }

  /** Yangi qator qo‘shilgandagi chizig‘ (tekshiruv uchun; saqlanmaydi). */
  with(row: LeadRuleRow): LeadRuleTimeline {
    return new LeadRuleTimeline([...this.rows, row]);
  }

  without(key: LeadRuleSettingKey, effectiveFrom: Date): LeadRuleTimeline {
    return new LeadRuleTimeline(
      this.rows.filter(
        (row) =>
          row.key !== key ||
          row.effectiveFrom.getTime() !== effectiveFrom.getTime(),
      ),
    );
  }

  /**
   * 3-qoida oynasi: `from` paytidan boshlab har o‘zgarish nuqtasida boshi oxiridan oldin bo‘lsin. Buzilsa — birinchi
   * buzilgan nuqta.
   */
  windowConflict(from: Date): { at: Date; start: number; end: number } | null {
    const points = [
      from,
      ...[K.CALL_WINDOW_START, K.CALL_WINDOW_END].flatMap((key) =>
        this.rowsOf(key)
          .map((row) => row.effectiveFrom)
          .filter((at) => at.getTime() > from.getTime()),
      ),
    ].sort((a, b) => a.getTime() - b.getTime());
    for (const at of points) {
      const start = this.valueAt(K.CALL_WINDOW_START, at);
      const end = this.valueAt(K.CALL_WINDOW_END, at);
      if (start >= end) return { at, start, end };
    }
    return null;
  }
}

/** Sozlama servisi ulanmagan joy (alohida testlar) — faqat kod sukuti. */
export const DEFAULT_RULE_TIMELINE = new LeadRuleTimeline();

export const ruleUnits = { MINUTE, DAY_MS } as const;
