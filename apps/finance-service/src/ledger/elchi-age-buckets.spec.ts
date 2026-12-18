import { ELCHI_AGE_BUCKETS, ElchiAgeBucket } from '@app/common';
import {
  LATE_AFTER_DAYS,
  lateCandidatesSql,
  lateSql,
  TASHKENT_DATE,
} from './remittance.service';

/**
 * BE-62 (Elchi hisobi): «Elchi’dan kutilayotgan» — sverkaning `/late` mexanizmi, faqat yosh sharti olib tashlangan
 * (`lateCandidatesSql(today, true)`). `/late` matni bayt-bayt o‘zgarmasligi shart (FE-19 o‘lchovlari shu matnda).
 */
const LATE_CANDIDATES_LINES = [
  `SELECT cj.order_id FROM finance.journal cj`,
  `        WHERE cj.kind = 'ORDER_DELIVERED'`,
  `          AND cj.occurred_at < ($3::date - 2)::timestamp AT TIME ZONE 'Asia/Tashkent'`,
  `          AND NOT EXISTS (SELECT 1 FROM finance.ledger_entry ce`,
  `                           WHERE ce.journal_id = cj.id AND ce.available_at IS NOT NULL)`,
  `          AND NOT EXISTS (SELECT 1 FROM finance.journal cr`,
  `                           WHERE cr.order_id = cj.order_id AND cr.kind = 'ORDER_REVERSAL')`,
];
/** BE-62 gacha bo‘lgan `lateCandidatesSql('$3')` natijasi (aynan). */
const LATE_CANDIDATES = LATE_CANDIDATES_LINES.join('\n');

describe('lateCandidatesSql (BE-62: anyAge)', () => {
  it('default — /late matni o‘zgarmagan (bayt-bayt)', () => {
    expect(lateCandidatesSql('$3')).toBe(LATE_CANDIDATES);
    expect(lateCandidatesSql('$3', false)).toBe(LATE_CANDIDATES);
    expect(lateSql()).toContain(LATE_CANDIDATES);
  });

  it('anyAge — faqat occurred_at (yosh) qatori olib tashlanadi', () => {
    expect(lateCandidatesSql('$3', true)).toBe(
      LATE_CANDIDATES_LINES.filter(
        (line) => !line.includes('occurred_at'),
      ).join('\n'),
    );
    expect(lateCandidatesSql('$3', true)).not.toContain('$3');
  });

  it('TASHKENT_DATE eksport qilingan, matni o‘sha', () => {
    expect(TASHKENT_DATE('b.finished_at')).toBe(
      `(b.finished_at AT TIME ZONE 'Asia/Tashkent')::date`,
    );
  });
});

describe('ELCHI_AGE_BUCKETS ↔ LATE_AFTER_DAYS', () => {
  it('D0_2 — kechikmagan, D3_7 kechikkanlardan boshlanadi', () => {
    expect(ELCHI_AGE_BUCKETS[0]).toEqual({
      bucket: ElchiAgeBucket.D0_2,
      minDays: 0,
      maxDays: LATE_AFTER_DAYS,
    });
    expect(ELCHI_AGE_BUCKETS[1].bucket).toBe(ElchiAgeBucket.D3_7);
    expect(ELCHI_AGE_BUCKETS[1].minDays).toBe(LATE_AFTER_DAYS + 1);
  });
});
