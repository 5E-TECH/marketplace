import { BadRequestException } from '@nestjs/common';
import { OperatorBonusReportDto } from '@app/common';
import {
  bonusReportRow,
  emptyBonusTotals,
  monthPeriod,
  operatorBonusCsv,
} from './operator-bonus.service';

/** BE-51: oylik hisobot davri, qator formulasi va CSV — sof funksiyalar (Toshkent = UTC+5). */
describe('BE-51 oylik bonus hisoboti (sof funksiyalar)', () => {
  it('oy — Toshkent vaqti bo‘yicha [1-kun 00:00; keyingi oy 1-kun 00:00), yil oxiri va kabisa', () => {
    expect(monthPeriod('2026-12', new Date('2026-12-20T00:00:00Z'))).toEqual({
      month: '2026-12',
      from: '2026-12-01',
      to: '2026-12-31',
      start: new Date('2026-11-30T19:00:00.000Z'),
      end: new Date('2026-12-31T19:00:00.000Z'),
      closed: false,
    });
    expect(
      monthPeriod('2028-02', new Date('2028-03-01T00:00:00Z')),
    ).toMatchObject({
      to: '2028-02-29',
      end: new Date('2028-02-29T19:00:00.000Z'),
      closed: true,
    });
  });

  it.each([undefined, '', '2026-13', '2026-1', '26-12', '2026-12-01', 'x'])(
    'noto‘g‘ri oy %p — 400',
    (month) => {
      expect(() => monthPeriod(month)).toThrow(BadRequestException);
    },
  );

  it('qator: sof = yozilgan − bekor (turlar bo‘yicha), jami = sotuv + upsell; manfiy bo‘lishi mumkin', () => {
    expect(
      bonusReportRow(
        {
          ...emptyBonusTotals('61'),
          saleCount: 1,
          saleEarned: 5_000,
          saleCancelledCount: 2,
          saleCancelled: 10_000,
          upsellCount: 2,
          upsellEarned: 20_000,
          upsellCancelledCount: 1,
          upsellCancelled: 10_000,
          cancelledReturned: 15_000,
          cancelledFraud: 5_000,
        },
        'Dilnoza',
      ),
    ).toEqual({
      operatorId: '61',
      operatorName: 'Dilnoza',
      sales: 1,
      salesBonusEarned: 5_000,
      upsells: 2,
      upsellBonusEarned: 20_000,
      cancelledCount: 3,
      cancelled: 20_000,
      cancelledReturned: 15_000,
      cancelledFraud: 5_000,
      salesBonus: -5_000,
      upsellBonus: 10_000,
      total: 5_000,
    });
  });

  it('CSV: BOM, «;», sonlar xom (manfiy ham), ism formula bo‘lib ochilmaydi, oxirida «Jami»', () => {
    const row = bonusReportRow(
      {
        ...emptyBonusTotals('62'),
        saleCancelledCount: 1,
        saleCancelled: 5_000,
        cancelledReturned: 5_000,
      },
      '=HYPERLINK("x");Ali',
    );
    const report = {
      month: '2026-12',
      items: [row],
      totals: { ...row, operatorId: null, operatorName: null },
    } as OperatorBonusReportDto;
    const { fileName, content } = operatorBonusCsv(report);
    expect(fileName).toBe('operator-bonus_2026-12.csv');
    expect(content.startsWith('\ufeffOperator ID;Operator;Sotuvlar;')).toBe(
      true,
    );
    const lines = content.slice(1).split('\r\n');
    expect(lines[1]).toBe(
      `62;"'=HYPERLINK(""x"");Ali";0;0;0;0;1;5000;5000;0;-5000;0;-5000`,
    );
    expect(lines[2]).toBe(';Jami;0;0;0;0;1;5000;5000;0;-5000;0;-5000');
    expect(lines[3]).toBe('');
  });
});
