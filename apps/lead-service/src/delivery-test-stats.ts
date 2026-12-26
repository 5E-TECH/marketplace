/**
 * BE-102 (NRX-11): ikki rejim farqining statistik ishonchliligi [taklif — usul ega tasdig‘ida].
 * - Ulush (tasdiq %, sotilish %): ikki proporsiya z-testi — p-qiymat umumiy (pooled) ulush bilan, 95% ishonch
 *   oralig‘i esa farq uchun alohida (Wald) xatolik bilan.
 * - O‘rtacha (platforma natijasi bir lidga): Welch farqi, katta tanlovda normal yaqinlashuv bilan.
 * Farq «ishonchli» — p < 0.05 (ikki tomonlama); aks holda «yetarli emas» (farq yo‘q degani emas).
 */

import { DeliveryTestVerdict } from '@app/common';

export const SIGNIFICANCE_LEVEL = 0.05;
/** Ikki tomonlama 95% uchun z (Φ⁻¹(0.975)). */
const Z_95 = 1.959963984540054;

export interface DifferenceStat {
  /** A − B (ulushda — foiz punktlarda emas, 0..1 kasrda). */
  difference: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  z: number | null;
  pValue: number | null;
  verdict: DeliveryTestVerdict;
}

const EMPTY: DifferenceStat = {
  difference: null,
  ciLow: null,
  ciHigh: null,
  z: null,
  pValue: null,
  verdict: DeliveryTestVerdict.INSUFFICIENT,
};

/** Standart normal taqsimot funksiyasi Φ(x): erf ning Abramowitz–Stegun 7.1.26 yaqinlashuvi (xato < 1.5e-7). */
export function normalCdf(x: number): number {
  const t = 1 / (1 + (0.3275911 * Math.abs(x)) / Math.SQRT2);
  const poly =
    t *
    (0.254829592 +
      t *
        (-0.284496736 +
          t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

const twoSidedP = (z: number) =>
  Math.min(1, Math.max(0, 2 * (1 - normalCdf(Math.abs(z)))));

const round = (v: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

function verdictOf(
  difference: number,
  se: number,
  z: number,
  pValue: number,
  digits: number,
): DifferenceStat {
  return {
    difference: round(difference, digits),
    ciLow: round(difference - Z_95 * se, digits),
    ciHigh: round(difference + Z_95 * se, digits),
    z: round(z, 4),
    pValue: round(pValue, 6),
    verdict:
      pValue < SIGNIFICANCE_LEVEL
        ? DeliveryTestVerdict.SIGNIFICANT
        : DeliveryTestVerdict.INSUFFICIENT,
  };
}

/** Ikki proporsiya: A da `xA`/`nA`, B da `xB`/`nB`. TC2: 250/500 va 200/500 → p ≈ 0.0015 (ishonchli). */
export function compareProportions(
  xA: number,
  nA: number,
  xB: number,
  nB: number,
): DifferenceStat {
  if (nA <= 0 || nB <= 0) return EMPTY;
  const pA = xA / nA;
  const pB = xB / nB;
  const pooled = (xA + xB) / (nA + nB);
  const sePooled = Math.sqrt(pooled * (1 - pooled) * (1 / nA + 1 / nB));
  const seDiff = Math.sqrt((pA * (1 - pA)) / nA + (pB * (1 - pB)) / nB);
  const difference = pA - pB;
  if (sePooled === 0)
    // ikkala guruhda hammasi 0 yoki hammasi 1 — farq yo‘q, statistika hisoblanmaydi
    return { ...EMPTY, difference: 0, ciLow: 0, ciHigh: 0 };
  const z = difference / sePooled;
  return verdictOf(difference, seDiff, z, twoSidedP(z), 4);
}

/** Tanlov yig‘indilari: soni, qiymatlar yig‘indisi va kvadratlari yig‘indisi (bazada SUM, SUM(x²)). */
export interface SampleSums {
  n: number;
  sum: number;
  sumSquares: number;
}

const variance = ({ n, sum, sumSquares }: SampleSums) =>
  n > 1 ? Math.max(0, (sumSquares - (sum * sum) / n) / (n - 1)) : 0;

/** Ikki o‘rtacha farqi (Welch, normal yaqinlashuv); so‘mda, butun songa yaxlitlanadi. */
export function compareMeans(a: SampleSums, b: SampleSums): DifferenceStat {
  if (a.n < 2 || b.n < 2) return EMPTY;
  const difference = a.sum / a.n - b.sum / b.n;
  const se = Math.sqrt(variance(a) / a.n + variance(b) / b.n);
  if (se === 0) return { ...EMPTY, difference: round(difference, 0) };
  const z = difference / se;
  return verdictOf(difference, se, z, twoSidedP(z), 0);
}
