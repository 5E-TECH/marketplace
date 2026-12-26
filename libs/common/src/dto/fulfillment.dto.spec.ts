import { pickDateFor, tashkentDate } from './fulfillment.dto';

/** Toshkent UTC+5 (yozgi vaqt yo‘q): 16:30 Toshkent = 11:30 UTC. */
describe('yig‘ish kuni (BE-19, BE-60, OMB-4: soat chegarasi yo‘q)', () => {
  it.each([
    ['TC2: 09:00', '2026-12-15T04:00:00Z'],
    ['13:59:59', '2026-12-15T08:59:59Z'],
    ['14:00 (eski chegara)', '2026-12-15T09:00:00Z'],
    ['TC1: 16:30', '2026-12-15T11:30:00Z'],
    ['kun boshi 00:00', '2026-12-14T19:00:00Z'],
    ['kun oxiri 23:59:59.999', '2026-12-15T18:59:59.999Z'],
  ])('%s da tasdiqlangan — o‘sha kun', (_, at) => {
    expect(pickDateFor(new Date(at))).toBe('2026-12-15');
  });

  it('kun Toshkent yarim tunida almashadi (UTC da emas); oy va yil oxiri', () => {
    expect(pickDateFor(new Date('2026-12-15T18:59:59Z'))).toBe('2026-12-15');
    expect(pickDateFor(new Date('2026-12-15T19:00:00Z'))).toBe('2026-12-16');
    // 2026-12-14 20:30 UTC = 15-dekabr 01:30 Toshkent
    expect(tashkentDate(new Date('2026-12-14T20:30:00Z'))).toBe('2026-12-15');
    expect(pickDateFor(new Date('2026-12-31T10:00:00Z'))).toBe('2026-12-31');
    expect(pickDateFor(new Date('2026-12-31T19:00:00Z'))).toBe('2027-01-01');
    expect(pickDateFor(new Date('2026-11-30T12:00:00Z'))).toBe('2026-11-30');
  });
});
