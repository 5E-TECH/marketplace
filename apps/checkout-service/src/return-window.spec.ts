import {
  DEFAULT_RETURN_WINDOW_DAYS,
  firstDeliveredAtSql,
  isReturnWindowOver,
  returnWindowDays,
  returnWindowEnd,
} from './return-window';

const config = (value: unknown) => ({ get: () => value }) as never;

describe('BE-69: qaytarish muddati — yagona manba (EQ-10)', () => {
  it('`RETURN_WINDOW_DAYS` dan; berilmasa — 10 kun', () => {
    expect(returnWindowDays(config(14))).toBe(14);
    expect(returnWindowDays(config('7'))).toBe(7);
    expect(returnWindowDays(config(undefined))).toBe(
      DEFAULT_RETURN_WINDOW_DAYS,
    );
    expect(DEFAULT_RETURN_WINDOW_DAYS).toBe(10);
  });

  it('tugash lahzasi — aynan kun × 24 soat; shu lahzada hali muddat ichida, keyin — o‘tgan', () => {
    const delivered = new Date('2027-03-01T10:00:00.000Z');
    expect(returnWindowEnd(delivered, 10)).toEqual(
      new Date('2027-03-11T10:00:00.000Z'),
    );
    expect(
      isReturnWindowOver(delivered, 10, new Date('2027-03-11T09:59:59.999Z')),
    ).toBe(false);
    expect(
      isReturnWindowOver(delivered, 10, new Date('2027-03-11T10:00:00.000Z')),
    ).toBe(false);
    expect(
      isReturnWindowOver(delivered, 10, new Date('2027-03-11T10:00:00.001Z')),
    ).toBe(true);
  });

  it('muddat boshi — birinchi qabul qilingan DELIVERED, rad etilgan so‘rovdan qaytish emas', () => {
    const sql = firstDeliveredAtSql('$1');
    expect(sql).toContain('h.order_id = $1');
    expect(sql).toContain(`h.to_status = 'DELIVERED' AND h.accepted = TRUE`);
    expect(sql).toContain(`h.from_status IS DISTINCT FROM 'RETURN_REQUESTED'`);
    expect(sql).toMatch(/^\(SELECT min\(h\.created_at\)/);
  });
});
