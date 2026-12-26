import {
  compareMeans,
  compareProportions,
  normalCdf,
} from './delivery-test-stats';
import { DeliveryTestVerdict as DifferenceVerdict } from '@app/common';

describe('BE-102 statistika (z-test)', () => {
  it('Φ(x) jadval qiymatlari bilan mos', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.959964)).toBeCloseTo(0.975, 5);
    expect(normalCdf(-1.644854)).toBeCloseTo(0.05, 5);
    expect(normalCdf(3)).toBeCloseTo(0.99865, 5);
  });

  it('TC2: A 500 dan 250, B 500 dan 200 → farq ishonchli (p < 0.05)', () => {
    const s = compareProportions(250, 500, 200, 500);
    expect(s.verdict).toBe(DifferenceVerdict.SIGNIFICANT);
    expect(s.difference).toBe(0.1);
    expect(s.z).toBeCloseTo(3.1782, 3);
    expect(s.pValue!).toBeLessThan(0.05);
    expect(s.pValue!).toBeCloseTo(0.00148, 4);
    // 95% oraliq: 0.1 ± 1.96 × √(0.25/500 + 0.24/500)
    expect(s.ciLow!).toBeCloseTo(0.0386, 3);
    expect(s.ciHigh!).toBeCloseTo(0.1614, 3);
  });

  it('TC3: A 100 dan 50, B 100 dan 48 → «yetarli emas»', () => {
    const s = compareProportions(50, 100, 48, 100);
    expect(s.verdict).toBe(DifferenceVerdict.INSUFFICIENT);
    expect(s.pValue!).toBeGreaterThan(0.7);
    expect(s.ciLow!).toBeLessThan(0);
    expect(s.ciHigh!).toBeGreaterThan(0);
  });

  it('bo‘sh guruh va bir xil 0% — statistika yo‘q, «yetarli emas»', () => {
    expect(compareProportions(0, 0, 5, 10)).toMatchObject({
      difference: null,
      pValue: null,
      verdict: DifferenceVerdict.INSUFFICIENT,
    });
    expect(compareProportions(0, 50, 0, 50)).toMatchObject({
      difference: 0,
      pValue: null,
      verdict: DifferenceVerdict.INSUFFICIENT,
    });
  });

  it('o‘rtacha (platforma natijasi bir lidga): katta farq ishonchli, kichigi — yo‘q', () => {
    // A: 400 lid, 200 tasida 20 000 so‘m; B: 400 lid, 120 tasida 20 000 so‘m
    const sums = (n: number, hits: number, v: number) => ({
      n,
      sum: hits * v,
      sumSquares: hits * v * v,
    });
    const big = compareMeans(sums(400, 200, 20_000), sums(400, 120, 20_000));
    expect(big.difference).toBe(4_000);
    expect(big.verdict).toBe(DifferenceVerdict.SIGNIFICANT);
    const small = compareMeans(sums(40, 20, 20_000), sums(40, 19, 20_000));
    expect(small.verdict).toBe(DifferenceVerdict.INSUFFICIENT);
    expect(compareMeans(sums(1, 1, 5), sums(10, 1, 5)).pValue).toBeNull();
  });
});
