import {
  ORDER_SPLIT_WEIGHT_ENV,
  parcelLabel,
  planParcelSplit,
  splitParcelMoney,
  splitWeightLimit,
} from './parcel-split';

describe('BE-95 og‘ir buyurtmani bo‘lish rejasi', () => {
  it('sozlama bo‘sh, yo‘q yoki noto‘g‘ri — chegara yo‘q (bo‘linmaydi)', () => {
    expect(splitWeightLimit({})).toBeNull();
    expect(splitWeightLimit({ [ORDER_SPLIT_WEIGHT_ENV]: '' })).toBeNull();
    expect(splitWeightLimit({ [ORDER_SPLIT_WEIGHT_ENV]: ' ' })).toBeNull();
    expect(splitWeightLimit({ [ORDER_SPLIT_WEIGHT_ENV]: '0' })).toBeNull();
    expect(splitWeightLimit({ [ORDER_SPLIT_WEIGHT_ENV]: '-5' })).toBeNull();
    expect(splitWeightLimit({ [ORDER_SPLIT_WEIGHT_ENV]: '2.5' })).toBeNull();
    expect(splitWeightLimit({ [ORDER_SPLIT_WEIGHT_ENV]: '20000' })).toBe(
      20_000,
    );
  });

  it('chegara yo‘q yoki og‘irlik chegaradan oshmasa — bo‘linmaydi', () => {
    const lines = [{ weightGrams: 6_000, quantity: 3 }];
    expect(planParcelSplit(lines, null)).toBeNull();
    expect(planParcelSplit(lines, 18_000)).toBeNull();
    expect(planParcelSplit(lines, 30_000)).toBeNull();
  });

  it('bitta dona — chegaradan og‘ir bo‘lsa ham bo‘linmaydi', () => {
    expect(
      planParcelSplit([{ weightGrams: 40_000, quantity: 1 }], 20_000),
    ).toBeNull();
  });

  it('bitta qatorning donalari ikki posilkaga teng taqsimlanadi', () => {
    expect(
      planParcelSplit([{ weightGrams: 6_000, quantity: 5 }], 20_000),
    ).toEqual([[{ index: 0, quantity: 3 }], [{ index: 0, quantity: 2 }]]);
  });

  it('og‘ir tovar avval, har dona yengil posilkaga; qatorlar buyurtma tartibida', () => {
    const plan = planParcelSplit(
      [
        { weightGrams: 1_000, quantity: 2 },
        { weightGrams: 15_000, quantity: 1 },
        { weightGrams: 9_000, quantity: 1 },
      ],
      20_000,
    );
    // 15 kg → 1; 9 kg → 2; 1 kg → 2 (10 < 15); 1 kg → 2 (11 < 15)
    expect(plan).toEqual([
      [{ index: 1, quantity: 1 }],
      [
        { index: 0, quantity: 2 },
        { index: 2, quantity: 1 },
      ],
    ]);
  });

  it('og‘irliksiz tovar donasi soni bo‘yicha taqsimlanadi, ikkala posilka bo‘sh emas', () => {
    const plan = planParcelSplit(
      [
        { weightGrams: 30_000, quantity: 1 },
        { weightGrams: 0, quantity: 2 },
      ],
      20_000,
    );
    expect(plan).toEqual([
      [{ index: 0, quantity: 1 }],
      [{ index: 1, quantity: 2 }],
    ]);
  });

  it('pul: yetkazish 1-posilkada, COD jami buyurtma COD iga teng', () => {
    expect(splitParcelMoney([828_000, 552_000], 30_000, 1_410_000)).toEqual([
      { subtotal: 828_000, deliveryFee: 30_000, cod: 858_000 },
      { subtotal: 552_000, deliveryFee: 0, cod: 552_000 },
    ]);
    // farq (masalan, yaxlitlash) — 1-posilkaga
    expect(splitParcelMoney([100, 50], 10, 165)[0].cod).toBe(115);
  });

  it('yorliqdagi tartib raqami', () => {
    expect(parcelLabel(1, 2)).toBe('1/2');
    expect(parcelLabel(2, 2)).toBe('2/2');
    expect(parcelLabel(1, 1)).toBeNull();
  });
});
