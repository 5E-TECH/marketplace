import {
  calculatePrice,
  DeliveryDisplayMode,
  evaluatePrice,
  pricingModes,
  TZ_DEFAULT_ELCHI_TARIFF,
  TZ_DEFAULT_PRICING,
} from './price-calculator';
import { policyPreviewItem } from './policy-preview';

/** BE-25 (FE-14 §2): ta’sir hisobi qatori — BE-09 kalkulyatori natijasining yig‘indisi (formula takrorlanmaydi). */
describe('policyPreviewItem (FE-14 ta’sir hisobi)', () => {
  it('nazorat qatori (B = 140 000, A = 65 000, 3 kg, alohida) — kalkulyator bilan bir xil', () => {
    const input = {
      basePrice: 140_000,
      affiliateFee: 65_000,
      weightGrams: 3_000,
    };
    const params = {
      ...TZ_DEFAULT_PRICING,
      deliveryMode: DeliveryDisplayMode.SEPARATE,
    };
    const item = policyPreviewItem(
      TZ_DEFAULT_PRICING,
      TZ_DEFAULT_ELCHI_TARIFF,
      {
        ...input,
        deliveryMode: DeliveryDisplayMode.SEPARATE,
      },
    );
    const calc = calculatePrice(params, TZ_DEFAULT_ELCHI_TARIFF, input);
    const evaluation = evaluatePrice(params, calc, calc.recommended);
    expect(item).toEqual({
      ...input,
      deliveryMode: DeliveryDisplayMode.SEPARATE,
      calculation: {
        recommended: 251_000,
        recommendedBase: 251_000,
        breakevenBase: 240_561,
        hardFloorBase: 225_206,
        platformSharePercent: calc.platformSharePercent,
        delivery: calc.delivery,
        maxSalePrice: 276_000,
      },
      evaluation: {
        split: evaluation.split,
        platformResult70: evaluation.platformResult70,
        platformResult100: evaluation.platformResult100,
      },
      modes: pricingModes(params, TZ_DEFAULT_ELCHI_TARIFF, input),
    });
  });

  it('haq, og‘irlik va rejim berilmasa — tavsiya haq (65 000), tarifning bazaviy og‘irligi, sozlamadagi rejim (qisman 262 000 → 287 000)', () => {
    const item = policyPreviewItem(
      TZ_DEFAULT_PRICING,
      TZ_DEFAULT_ELCHI_TARIFF,
      {
        basePrice: 140_000,
      },
    );
    expect(item).toMatchObject({
      affiliateFee: 65_000,
      weightGrams: 3_000,
      deliveryMode: DeliveryDisplayMode.PARTIAL,
      calculation: {
        recommended: 262_000,
        maxSalePrice: 287_000,
        delivery: { visibleCenter: 30_000, hiddenPriceAdd: 11_000 },
      },
    });
  });

  it('namuna rejimi tavsiya haqini ham o‘z rejimi bilan hisoblaydi; bepul rejimda ko‘rinadigan yetkazish 0', () => {
    const item = policyPreviewItem(
      { ...TZ_DEFAULT_PRICING, adCost: 60_000 },
      TZ_DEFAULT_ELCHI_TARIFF,
      { basePrice: 100_000, deliveryMode: DeliveryDisplayMode.FREE },
    );
    expect(item.affiliateFee).toBe(77_000);
    expect(item.calculation.delivery).toMatchObject({
      visibleCenter: 0,
      visibleAddress: 0,
    });
  });
});
