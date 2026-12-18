import { ELCHI_AGE_BUCKETS, ElchiAgeBucketRange } from '@app/common';
import { LATE_AFTER_DAYS } from './remittance.service';

/**
 * BE-62: posilka yosh guruhi (SQL ifodasi) — sverka taxtasining `late_days` ustuni bo‘yicha, `ELCHI_AGE_BUCKETS`
 * dan yasaladi: `CASE WHEN <col> IS NULL THEN 'D0_2' WHEN <col> <= 7 THEN 'D3_7' ELSE 'D8_PLUS' END`.
 * Yosh emas, aynan `late_days` olinadi: u `remaining > 0` va yosh > `LATE_AFTER_DAYS` bo‘lganda (= yosh) to‘ladi,
 * aks holda null. Shuning uchun `remaining > 0` qatorlar ichida D3_7 ∪ D8_PLUS — `/late` qatorlari to‘plamining
 * o‘zi (sverka bilan bir xil «kechikkan» qoidasi, alohida yosh hisobi yo‘q). Manfiy yosh (soat farqi) — D0_2.
 * Guruhlar chegarasi `LATE_AFTER_DAYS` bilan mos kelmasa yoki uzilgan bo‘lsa — xato (har chaqiruvda tekshiriladi).
 */
export function ageBucketSql(
  lateDaysCol: string,
  buckets: readonly ElchiAgeBucketRange[] = ELCHI_AGE_BUCKETS,
): string {
  checkBuckets(buckets);
  const [first, ...rest] = buckets;
  const last = rest[rest.length - 1];
  const middle = rest.slice(0, -1);
  return `CASE WHEN ${lateDaysCol} IS NULL THEN '${first.bucket}'${middle
    .map((b) => ` WHEN ${lateDaysCol} <= ${b.maxDays} THEN '${b.bucket}'`)
    .join('')} ELSE '${last.bucket}' END`;
}

/**
 * Guruhlar: birinchisi 0..LATE_AFTER_DAYS (kechikmagan — `late_days` null), keyingilari uzluksiz (min = oldingi
 * max + 1), oxirgisining yuqori chegarasi yo‘q.
 */
function checkBuckets(buckets: readonly ElchiAgeBucketRange[]): void {
  const fail = (why: string) => {
    throw new Error(`ELCHI_AGE_BUCKETS: ${why}`);
  };
  if (buckets.length < 2) fail('kamida 2 guruh kerak');
  if (buckets[0].minDays !== 0 || buckets[0].maxDays !== LATE_AFTER_DAYS)
    fail(`birinchi guruh 0..${LATE_AFTER_DAYS} bo‘lishi kerak`);
  buckets.forEach((b, i) => {
    if (i > 0 && b.minDays !== Number(buckets[i - 1].maxDays) + 1)
      fail(`${b.bucket} oldingi guruhdan uzilgan`);
    const lastOne = i === buckets.length - 1;
    if (lastOne !== (b.maxDays === null))
      fail('faqat oxirgi guruhning yuqori chegarasi yo‘q');
    if (b.maxDays !== null && !(b.maxDays >= b.minDays))
      fail(`${b.bucket} chegarasi noto‘g‘ri`);
  });
}
