import { smsQuietUntil } from './sms-quiet-hours';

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
