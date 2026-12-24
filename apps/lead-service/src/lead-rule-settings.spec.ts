import { BadRequestException } from '@nestjs/common';
import { LeadRuleSettingKey as K, LeadRuleSettingUnit } from '@app/common';
import {
  checkSettingValue,
  DEFAULT_LEAD_RULES,
  DEFAULT_RULE_TIMELINE,
  effectiveTime,
  LEAD_RULE_SETTINGS,
  LeadRuleRow,
  LeadRuleTimeline,
  settingDef,
} from './lead-rule-settings';
import {
  bookingUntil,
  fromTashkent,
  QUEUE_RULES,
  retryAt,
  tashkentParts,
} from './lead-schedule';
import { contactDeadline, LEAD_RULES } from './lead-rules';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const at = (d: number, h: number, m = 0) => fromTashkent(2026, 12, d, h, m);
const local = (date: Date) => {
  const p = tashkentParts(date);
  return `${p.day}.${p.month} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};
const row = (
  key: K,
  value: number,
  effectiveFrom: Date,
  changedBy: string | null = '1',
): LeadRuleRow => ({
  key,
  value,
  effectiveFrom,
  changedBy,
  comment: 'test',
  createdAt: effectiveFrom,
});
const fieldOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    const res = (error as BadRequestException).getResponse() as {
      message: string[];
      details: Array<{ field: string }>;
    };
    return { message: res.message[0], field: res.details[0].field };
  }
  throw new Error('xato kutilgan edi');
};

describe('BE-48: lid qoidalari sozlamalari — sof qism', () => {
  it('kalitlar FE-14 taklifidagi tartibda, sukutlar TZ 5-bo‘lim (kod) qiymatlari', () => {
    expect(
      LEAD_RULE_SETTINGS.map((d) => [d.key, d.rule, d.defaultValue]),
    ).toEqual([
      [K.RETRY_1_MINUTES, 1, 15],
      [K.RETRY_2_HOURS, 1, 1],
      [K.RETRY_3_HOURS, 1, 3],
      [K.RETRY_NEXT_DAY_AT, 1, 600],
      [K.MAX_ATTEMPTS, 2, 6],
      [K.CONTACT_WINDOW_DAYS, 2, 3],
      [K.CALL_WINDOW_START, 3, 540],
      [K.CALL_WINDOW_END, 3, 1260],
      [K.CALLBACK_GRACE_MINUTES, 4, 15],
      [K.BOOKING_MINUTES, 5, 10],
      [K.MAX_NEW_BOOKINGS, 6, 5],
      [K.REMINDER_MINUTES, 8, 5],
      [K.FINISHED_ORDER_NEW_LEAD, 9, 1],
      [K.NO_ANSWER_SMS, 13, 0],
      [K.LATE_THRESHOLD_MINUTES, 0, 10], // BE-88 (OPR-9)
    ]);
    // har kalit enumda bor va aksincha (10, 14–16-qoidalar — EQ-04 kutilmoqda, yo‘q; 9-qoidadan faqat BE-50 kaliti,
    // 13-qoida — BE-49 SMS bayrog‘i)
    expect(LEAD_RULE_SETTINGS.map((d) => d.key).sort()).toEqual(
      Object.values(K).sort(),
    );
    expect(settingDef(K.BOOKING_MINUTES)).toMatchObject({
      unit: LeadRuleSettingUnit.MINUTES,
      min: 1,
      max: 60,
    });
  });

  it('qator yo‘q — kod sukuti (QUEUE_RULES, LEAD_RULES)', () => {
    expect(DEFAULT_RULE_TIMELINE.at(new Date())).toEqual({
      ...QUEUE_RULES,
      retryMinutes: [...QUEUE_RULES.retryMinutes],
      contactWindowDays: LEAD_RULES.contactWindowDays,
      finishedOrderNewLead: true,
      noAnswerSms: false,
    });
    expect(DEFAULT_LEAD_RULES.bookingMinutes).toBe(10);
    expect(DEFAULT_LEAD_RULES.finishedOrderNewLead).toBe(true);
    expect(DEFAULT_LEAD_RULES.noAnswerSms).toBe(false);
  });

  it('TC5: bron 0 daqiqa → 400, xabar va `details[].field` — kalit nomi', () => {
    const def = settingDef(K.BOOKING_MINUTES);
    const zero = fieldOf(() => checkSettingValue(def, 0));
    expect(zero.field).toBe('booking_minutes');
    expect(zero.message).toMatch(/^booking_minutes 1–60 daqiqa oralig‘ida/);
    expect(fieldOf(() => checkSettingValue(def, 61)).field).toBe(
      'booking_minutes',
    );
    expect(fieldOf(() => checkSettingValue(def, 12.5)).field).toBe(
      'booking_minutes',
    );
    expect(checkSettingValue(def, 15)).toBe(15);
    expect(checkSettingValue(def, 60)).toBe(60);
    // oyna boshi 0 (yarim tun) mumkin, oxiri 1440 gacha
    expect(checkSettingValue(settingDef(K.CALL_WINDOW_START), 0)).toBe(0);
    expect(checkSettingValue(settingDef(K.CALL_WINDOW_END), 1440)).toBe(1440);
    expect(fieldOf(() => settingDef('duplicate_window_days')).field).toBe(
      'key',
    );
  });

  it('BE-50: `finished_order_new_lead` — 0 yoki 1 (FLAG); boshqa qiymat, null, bo‘sh satr va true — 400', () => {
    const def = settingDef(K.FINISHED_ORDER_NEW_LEAD);
    expect(def).toMatchObject({
      rule: 9,
      unit: LeadRuleSettingUnit.FLAG,
      min: 0,
      max: 1,
      defaultValue: 1,
    });
    expect(checkSettingValue(def, 0)).toBe(0);
    expect(checkSettingValue(def, 1)).toBe(1);
    expect(checkSettingValue(def, '1')).toBe(1);
    const two = fieldOf(() => checkSettingValue(def, 2));
    expect(two.field).toBe('finished_order_new_lead');
    expect(two.message).toBe(
      'finished_order_new_lead 0–1 (0 — o‘chiq, 1 — yoqiq) oralig‘ida butun son bo‘lishi kerak (yuborildi: 2)',
    );
    // `Number(null)`, `Number('')` = 0 va `Number(true)` = 1 — qoida jimgina o‘chib/yoqilib qolmasin
    for (const bad of [null, undefined, '', '  ', true, false, '1.0', [1]])
      expect(fieldOf(() => checkSettingValue(def, bad)).field).toBe(
        'finished_order_new_lead',
      );
    // boshqa kalitlarda ham (oyna boshi 0 — null bilan emas)
    expect(
      fieldOf(() => checkSettingValue(settingDef(K.CALL_WINDOW_START), null))
        .field,
    ).toBe('call_window_start');
  });

  it('BE-50: qoida vaqt chizig‘ida — o‘chirilgan paytdan keyin eski tartib, sukut — yoqiq', () => {
    const timeline = new LeadRuleTimeline([
      row(K.FINISHED_ORDER_NEW_LEAD, 0, at(20, 0)),
    ]);
    expect(timeline.at(at(19, 23, 59)).finishedOrderNewLead).toBe(true);
    expect(timeline.at(at(20, 0)).finishedOrderNewLead).toBe(false);
  });

  it('BE-49: `no_answer_sms` — FLAG, sukut o‘chiq; yoqilgan paytdan keyin yoqiq; 2 — 400', () => {
    const def = settingDef(K.NO_ANSWER_SMS);
    expect(def).toMatchObject({
      rule: 13,
      unit: LeadRuleSettingUnit.FLAG,
      min: 0,
      max: 1,
      defaultValue: 0,
    });
    expect(checkSettingValue(def, 1)).toBe(1);
    expect(fieldOf(() => checkSettingValue(def, 2)).field).toBe(
      'no_answer_sms',
    );
    const timeline = new LeadRuleTimeline([row(K.NO_ANSWER_SMS, 1, at(20, 0))]);
    expect(timeline.at(at(19, 23, 59)).noAnswerSms).toBe(false);
    expect(timeline.at(at(20, 0)).noAnswerSms).toBe(true);
  });

  it('kuchga kirish: faqat sana — Toshkent kuni boshi; noto‘g‘ri — 400 (effectiveFrom)', () => {
    const now = at(19, 12);
    expect(effectiveTime(undefined, now)).toBe(now);
    expect(effectiveTime('2026-12-22', now).toISOString()).toBe(
      '2026-12-21T19:00:00.000Z',
    );
    expect(fieldOf(() => effectiveTime('ertaga', now)).field).toBe(
      'effectiveFrom',
    );
  });

  it('TC4: ertangi sanadan o‘zgartirish — bugun eski qiymat, ertadan yangi', () => {
    const timeline = new LeadRuleTimeline([
      row(K.BOOKING_MINUTES, 10, at(1, 0), null),
      row(K.BOOKING_MINUTES, 15, at(20, 0)),
    ]);
    expect(timeline.at(at(19, 23, 59)).bookingMinutes).toBe(10);
    expect(timeline.at(at(20, 0)).bookingMinutes).toBe(15);
    const now = at(19, 15);
    expect(bookingUntil(now, timeline.at(now)).getTime() - now.getTime()).toBe(
      10 * MINUTE,
    );
  });

  it('1-qoida zinapoyasi: soatlar daqiqaga, ertasi kun vaqti sozlamadan', () => {
    const timeline = new LeadRuleTimeline([
      row(K.RETRY_1_MINUTES, 20, at(1, 0)),
      row(K.RETRY_2_HOURS, 2, at(1, 0)),
      row(K.RETRY_3_HOURS, 4, at(1, 0)),
      row(K.RETRY_NEXT_DAY_AT, 11 * 60 + 30, at(1, 0)),
    ]);
    const rules = timeline.at(at(10, 9));
    expect(rules.retryMinutes).toEqual([20, 120, 240]);
    expect(local(retryAt(1, at(10, 11), rules))).toBe('10.12 11:20');
    expect(local(retryAt(2, at(10, 11), rules))).toBe('10.12 13:00');
    expect(local(retryAt(4, at(10, 11), rules))).toBe('11.12 11:30');
  });

  it('TC2: oyna 10:00–20:00 → 20:30 dagi «javob bermadi» ertasi 10:00 ga (sukutda 20:45 bo‘lardi)', () => {
    const timeline = new LeadRuleTimeline([
      row(K.CALL_WINDOW_START, 600, at(10, 8)),
      row(K.CALL_WINDOW_END, 1200, at(10, 8)),
    ]);
    const missedAt = at(10, 20, 30);
    expect(local(retryAt(1, missedAt, timeline.at(missedAt)))).toBe(
      '11.12 10:00',
    );
    expect(local(retryAt(1, missedAt))).toBe('10.12 20:45');
    // 09:15 — eski oyna (09:00 dan) ichida edi, yangisi 10:00 dan: shu kuni 10:00 ga suriladi
    expect(local(retryAt(1, at(10, 9), timeline.at(at(10, 9))))).toBe(
      '10.12 10:00',
    );
    expect(local(retryAt(1, at(10, 9)))).toBe('10.12 09:15');
  });

  it('TC1: bron boshlanishi o‘sha paytdagi daqiqa bilan tiklanadi (eski bron 10, yangisi 15)', () => {
    const change = at(19, 12);
    const timeline = new LeadRuleTimeline([
      row(K.BOOKING_MINUTES, 10, at(1, 0), null),
      row(K.BOOKING_MINUTES, 15, change),
    ]);
    const oldStart = new Date(change.getTime() - 3 * MINUTE);
    const oldUntil = bookingUntil(oldStart, timeline.at(oldStart));
    expect(oldUntil.getTime() - oldStart.getTime()).toBe(10 * MINUTE);
    expect(timeline.startOf(K.BOOKING_MINUTES, oldUntil, MINUTE)).toEqual(
      oldStart,
    );
    const newStart = new Date(change.getTime() + 2 * MINUTE);
    const newUntil = bookingUntil(newStart, timeline.at(newStart));
    expect(newUntil.getTime() - newStart.getTime()).toBe(15 * MINUTE);
    expect(timeline.startOf(K.BOOKING_MINUTES, newUntil, MINUTE)).toEqual(
      newStart,
    );
    // sozlama yo‘q — avvalgidek `booked_until − 10`
    expect(
      DEFAULT_RULE_TIMELINE.startOf(K.BOOKING_MINUTES, newUntil, MINUTE),
    ).toEqual(new Date(newUntil.getTime() - 10 * MINUTE));
  });

  it('kamayganda chegarada ikki yechim — erta boshlanish (shu bron qo‘ng‘iroqlari tushmasin)', () => {
    const change = at(19, 12);
    const timeline = new LeadRuleTimeline([
      row(K.BOOKING_MINUTES, 15, at(1, 0)),
      row(K.BOOKING_MINUTES, 10, change),
    ]);
    // 11:58 da 15 daqiqaga olingan bron 12:13 da tugaydi; 12:03 da 10 daqiqaga olingani ham 12:13 da
    const until = new Date(change.getTime() + 13 * MINUTE);
    expect(local(timeline.startOf(K.BOOKING_MINUTES, until, MINUTE))).toBe(
      '19.12 11:58',
    );
  });

  it('2-qoida: aloqa oynasi boshi — oyna ochilgan paytdagi kun soni bilan', () => {
    const change = at(15, 0);
    const timeline = new LeadRuleTimeline([
      row(K.CONTACT_WINDOW_DAYS, 3, at(1, 0), null),
      row(K.CONTACT_WINDOW_DAYS, 5, change),
    ]);
    const opened = at(14, 10);
    const expires = contactDeadline(
      opened,
      timeline.at(opened).contactWindowDays,
    );
    expect(expires.getTime() - opened.getTime()).toBe(3 * DAY);
    expect(timeline.startOf(K.CONTACT_WINDOW_DAYS, expires, DAY)).toEqual(
      opened,
    );
    const later = at(16, 10);
    expect(
      timeline.startOf(
        K.CONTACT_WINDOW_DAYS,
        contactDeadline(later, timeline.at(later).contactWindowDays),
        DAY,
      ),
    ).toEqual(later);
  });

  it('3-qoida: oyna boshi oxiridan oldin — o‘zgarish vaqtidan va keyingi rejalashtirilganlarda', () => {
    const base = new LeadRuleTimeline([
      row(K.CALL_WINDOW_START, 540, at(1, 0), null),
      row(K.CALL_WINDOW_END, 1260, at(1, 0), null),
    ]);
    // boshi 22:00 — oxiri 21:00 dan keyin emas
    expect(
      base
        .with(row(K.CALL_WINDOW_START, 1320, at(20, 0)))
        .windowConflict(at(20, 0)),
    ).toEqual({ at: at(20, 0), start: 1320, end: 1260 });
    // ertaga oxiri 20:00 rejalashtirilgan; bugundan boshi 20:30 — ertaga buziladi
    const scheduled = base.with(row(K.CALL_WINDOW_END, 1200, at(21, 0)));
    expect(
      scheduled
        .with(row(K.CALL_WINDOW_START, 1230, at(20, 0)))
        .windowConflict(at(20, 0)),
    ).toEqual({ at: at(21, 0), start: 1230, end: 1200 });
    expect(
      scheduled
        .with(row(K.CALL_WINDOW_START, 600, at(20, 0)))
        .windowConflict(at(20, 0)),
    ).toBeNull();
    // bekor qilish ham tekshiriladi: oxiri 22:00 ga surilgani bekor qilinsa, boshi 21:30 qolmaydi
    const pair = base
      .with(row(K.CALL_WINDOW_END, 1320, at(21, 0)))
      .with(row(K.CALL_WINDOW_START, 1290, at(22, 0)));
    expect(pair.windowConflict(at(21, 0))).toBeNull();
    expect(
      pair.without(K.CALL_WINDOW_END, at(21, 0)).windowConflict(at(21, 0)),
    ).toEqual({ at: at(22, 0), start: 1290, end: 1260 });
  });
});
