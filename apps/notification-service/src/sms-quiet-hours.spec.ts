import { CUSTOMER_MARKETING_NOTIFICATION_TYPE } from '@app/common';
import {
  SMS_QUIET_HOURS,
  SMS_QUIET_WINDOWS,
  smsQuietUntil,
} from './sms-quiet-hours';

/** Toshkent (UTC+5) vaqti → UTC lahza. */
const tashkent = (iso: string) => new Date(`${iso}+05:00`);

describe('BE-87: ommaviy SMS tinch oynasi 18:00–09:00 (Toshkent)', () => {
  it.each([
    ['2026-12-19T09:00:00', null],
    ['2026-12-19T12:30:00', null],
    ['2026-12-19T17:59:59', null],
  ])('%s — kunduzi, SMS darhol', (at, expected) => {
    expect(smsQuietUntil(tashkent(at))).toBe(expected);
  });

  it.each([
    // TC3: 19:00 → ertasi 09:00
    ['2026-12-19T19:00:00', '2026-12-20T09:00:00'],
    ['2026-12-19T18:00:00', '2026-12-20T09:00:00'],
    ['2026-12-19T23:59:59', '2026-12-20T09:00:00'],
    ['2026-12-20T00:00:00', '2026-12-20T09:00:00'],
    ['2026-12-20T08:59:59', '2026-12-20T09:00:00'],
    // oy va yil chegarasi
    ['2026-12-31T20:00:00', '2027-01-01T09:00:00'],
  ])('%s — tinch oyna, SMS %s ga suriladi', (at, until) => {
    expect(smsQuietUntil(tashkent(at))?.toISOString()).toBe(
      tashkent(until).toISOString(),
    );
  });
});

describe('BE-108: mijozga reklama SMS i ham 18:00–09:00 oynasida', () => {
  it('customer_marketing turi tinch oynalar ro‘yxatida, ommaviy xabar oynasi bilan bir xil', () => {
    expect(SMS_QUIET_WINDOWS.get(CUSTOMER_MARKETING_NOTIFICATION_TYPE)).toBe(
      SMS_QUIET_HOURS,
    );
    // TC3: 18:30 → ertasi 09:00
    expect(
      smsQuietUntil(
        tashkent('2026-12-22T18:30:00'),
        SMS_QUIET_WINDOWS.get(CUSTOMER_MARKETING_NOTIFICATION_TYPE),
      )?.toISOString(),
    ).toBe(tashkent('2026-12-23T09:00:00').toISOString());
  });
});
