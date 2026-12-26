import { BadRequestException } from '@nestjs/common';
import {
  addDays,
  normalizeCriteria,
  scoreReview,
  tashkentDayStart,
  tashkentWeekStart,
  weekOfDay,
} from './call-review-score';

const criteria = [
  { key: 'greeting', title: 'Salomlashish', weight: 20, maxScore: 5 },
  { key: 'script', title: 'Skript bo‘yicha', weight: 50, maxScore: 10 },
  { key: 'closing', title: 'Yakunlash', weight: 30, maxScore: 5 },
];

describe('BE-89 baholash varaqasi: sof hisob', () => {
  describe('Toshkent haftasi (dushanba–yakshanba, UTC+5)', () => {
    it('dushanba 00:00 Toshkent — yangi hafta, yakshanba 23:59 — eski hafta', () => {
      // 2026-12-21 — dushanba
      expect(tashkentWeekStart(new Date('2026-12-20T19:00:00Z'))).toBe(
        '2026-12-21',
      ); // dushanba 00:00 (+05)
      expect(tashkentWeekStart(new Date('2026-12-20T18:59:59Z'))).toBe(
        '2026-12-14',
      ); // yakshanba 23:59:59 (+05)
      expect(tashkentWeekStart(new Date('2026-12-27T18:59:59Z'))).toBe(
        '2026-12-21',
      );
      // UTC bo‘yicha hali yakshanba, Toshkentda dushanba
      expect(tashkentWeekStart(new Date('2026-12-27T20:00:00Z'))).toBe(
        '2026-12-28',
      );
    });

    it('yil chegarasi va kun → hafta', () => {
      expect(tashkentWeekStart(new Date('2027-01-01T06:00:00Z'))).toBe(
        '2026-12-28',
      );
      expect(weekOfDay('2026-12-27')).toBe('2026-12-21');
      expect(weekOfDay('2026-12-21')).toBe('2026-12-21');
      expect(weekOfDay('2027-01-03')).toBe('2026-12-28');
      expect(() => weekOfDay('2026-02-30')).toThrow(BadRequestException);
      expect(() => weekOfDay('21.12.2026')).toThrow(BadRequestException);
      expect(addDays('2026-12-28', 6)).toBe('2027-01-03');
      expect(tashkentDayStart('2026-12-21').toISOString()).toBe(
        '2026-12-20T19:00:00.000Z',
      );
    });
  });

  describe('varaqa shabloni', () => {
    it('mezonlar tozalanadi; takror kalit, noto‘g‘ri og‘irlik va ball — 400', () => {
      expect(
        normalizeCriteria([
          {
            key: 'greeting',
            title: '  Salomlashish ',
            weight: 1,
            maxScore: 10,
          },
        ]),
      ).toEqual([
        { key: 'greeting', title: 'Salomlashish', weight: 1, maxScore: 10 },
      ]);
      expect(() => normalizeCriteria([])).toThrow(BadRequestException);
      expect(() =>
        normalizeCriteria([criteria[0], { ...criteria[1], key: 'greeting' }]),
      ).toThrow(/takrorlangan/);
      expect(() => normalizeCriteria([{ ...criteria[0], weight: 0 }])).toThrow(
        /og‘irligi/,
      );
      expect(() =>
        normalizeCriteria([{ ...criteria[0], maxScore: 11 }]),
      ).toThrow(/eng yuqori/);
      expect(() =>
        normalizeCriteria([{ ...criteria[0], key: 'Salom' }]),
      ).toThrow(/kaliti/);
      expect(() =>
        normalizeCriteria(
          Array.from({ length: 21 }, (_, i) => ({
            ...criteria[0],
            key: `k${i}`,
          })),
        ),
      ).toThrow(BadRequestException);
    });
  });

  describe('umumiy ball [taklif]: Σ(ball/max × og‘irlik) / Σ og‘irlik × 100', () => {
    it('og‘irlik bilan hisoblanadi, shablon tartibida mezon nomi bilan qaytadi', () => {
      const result = scoreReview(criteria, [
        { key: 'closing', score: 5 },
        { key: 'greeting', score: 4 },
        { key: 'script', score: 7 },
      ]);
      // 0.8×20 + 0.7×50 + 1×30 = 16 + 35 + 30 = 81
      expect(result.total).toBe(81);
      expect(result.scores.map((s) => [s.key, s.score, s.weight])).toEqual([
        ['greeting', 4, 20],
        ['script', 7, 50],
        ['closing', 5, 30],
      ]);
    });

    it('chegaralar va yaxlitlash: hammasi 0 — 0, hammasi max — 100, 2 xona', () => {
      expect(
        scoreReview(
          criteria,
          criteria.map((c) => ({ key: c.key, score: 0 })),
        ).total,
      ).toBe(0);
      expect(
        scoreReview(
          criteria,
          criteria.map((c) => ({ key: c.key, score: c.maxScore })),
        ).total,
      ).toBe(100);
      const third = [{ key: 'a', title: 'Aaa', weight: 1, maxScore: 3 }];
      expect(scoreReview(third, [{ key: 'a', score: 1 }]).total).toBe(33.33);
    });

    it('yetishmagan, ortiqcha, takror va chegaradan tashqari ball — 400', () => {
      const all = criteria.map((c) => ({ key: c.key, score: 1 }));
      expect(() => scoreReview(criteria, all.slice(1))).toThrow(
        /ball qo‘yilmagan/,
      );
      expect(() =>
        scoreReview(criteria, [...all, { key: 'extra', score: 1 }]),
      ).toThrow(/bunday mezon yo‘q/);
      expect(() =>
        scoreReview(criteria, [...all, { key: 'greeting', score: 2 }]),
      ).toThrow(/takrorlangan/);
      expect(() =>
        scoreReview(criteria, [{ key: 'greeting', score: 6 }, ...all.slice(1)]),
      ).toThrow(/0–5/);
      expect(() =>
        scoreReview(criteria, [
          { key: 'greeting', score: 1.5 },
          ...all.slice(1),
        ]),
      ).toThrow(BadRequestException);
      expect(() => scoreReview(criteria, undefined)).toThrow(
        BadRequestException,
      );
    });
  });
});
