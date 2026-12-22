import {
  PriceStatus,
  TZ_DEFAULT_ELCHI_TARIFF as TARIFF,
  TZ_DEFAULT_PRICING,
} from './price-calculator';
import {
  repeatPurchasePrice,
  repeatShareAmount,
  repeatSharePercentOf,
} from './repeat-price';

/** EQ-29 hali tanlanmagan (2 yoki 3) — testlarda sinov qiymati 3%. */
const SHARE = 3;
const input = (approvedPrice: number | null) => ({
  basePrice: 140_000,
  affiliateFee: 65_000,
  weightGrams: 1_000,
  approvedPrice,
});

describe('BE-110 takroriy xarid narxi (SAYT-5)', () => {
  it('TC1: ulush 3% — 200 000 → 6 000 (butun so‘mga pastga)', () => {
    expect(repeatShareAmount(200_000, SHARE)).toBe(6_000);
    expect(repeatShareAmount(204_000, SHARE)).toBe(6_120);
    expect(repeatShareAmount(100_033, SHARE)).toBe(3_000); // 3 000,99 → 3 000
    expect(repeatShareAmount(200_000, 0)).toBe(0);
  });

  it('sozlama: 0, bo‘sh, noto‘g‘ri yoki ≥ 100 — o‘chiq', () => {
    expect(repeatSharePercentOf(undefined)).toBe(0);
    expect(repeatSharePercentOf('')).toBe(0);
    expect(repeatSharePercentOf('0')).toBe(0);
    expect(repeatSharePercentOf('abc')).toBe(0);
    expect(repeatSharePercentOf(-1)).toBe(0);
    expect(repeatSharePercentOf(100)).toBe(0);
    expect(repeatSharePercentOf('3')).toBe(3);
    expect(repeatSharePercentOf('2.5')).toBe(2.5);
  });

  it('qabul 2: takroriy narx tasdiqlangandan past — haq va reklamasiz, ulush bilan', () => {
    // qisman rejim, tasdiqlangan = tavsiya 262 000: (262 000 − 65 000) / 0.97 = 203 092,8 → 204 000
    const quote = repeatPurchasePrice(
      TZ_DEFAULT_PRICING,
      TARIFF,
      input(262_000),
      SHARE,
    );
    expect(quote).toEqual({
      price: 204_000,
      normalPrice: 262_000,
      share: 6_120,
      sharePercent: 3,
      // 204 000 − 140 000 − 6 120 − 12 000 − 11 000 (odatiyda 34 000 — qoldiq faqat yaxlitlashdan oshadi)
      platformService: 34_880,
      status: expect.any(String),
    });
    expect(quote!.price).toBeLessThan(quote!.normalPrice);
    expect(quote!.status).not.toBe(PriceStatus.RED);
  });

  it('sozlama 0 (sukut) — taklif yo‘q, eski xatti-harakat', () => {
    expect(
      repeatPurchasePrice(TZ_DEFAULT_PRICING, TARIFF, input(262_000), 0),
    ).toBeNull();
  });

  it('narx tasdiqlanmagan — taklif yo‘q', () => {
    expect(
      repeatPurchasePrice(TZ_DEFAULT_PRICING, TARIFF, input(null), SHARE),
    ).toBeNull();
  });

  it('TC3: takroriy narx qizil holatga tushsa — taklif yuborilmaydi', () => {
    // eski tasdiqlangan 230 000 joriy sozlamada zarar (K₁₀₀ bilan ham): takroriy 171 000 ham qizil
    expect(
      repeatPurchasePrice(TZ_DEFAULT_PRICING, TARIFF, input(230_000), SHARE),
    ).toBeNull();
  });

  it('haq juda kichik — takroriy narx past bo‘lmaydi, taklif yo‘q', () => {
    expect(
      repeatPurchasePrice(
        TZ_DEFAULT_PRICING,
        TARIFF,
        { ...input(262_000), affiliateFee: 1_000 },
        SHARE,
      ),
    ).toBeNull();
  });
});
