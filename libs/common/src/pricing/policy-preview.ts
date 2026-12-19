import {
  calculatePrice,
  DeliveryDisplayMode,
  DeliveryView,
  ElchiTariff,
  evaluatePrice,
  maxSalePriceFor,
  PriceEvaluation,
  PricingModeRow,
  pricingModes,
  PricingParams,
  recommendedAffiliateFee,
} from './price-calculator';

/**
 * BE-25 (FE-14 §2): narx sozlamasi ta’siri — bitta namuna (optovik narxi; sotuvchi haqi, og‘irlik va rejim ixtiyoriy).
 * Hisob — BE-09 kalkulyatori (`calculatePrice`, `evaluatePrice`, `maxSalePriceFor`, `pricingModes`): formula bu yerda
 * takrorlanmaydi, faqat FE-14 jadvali uchun yig‘iladi.
 */
export interface PolicyPreviewSample {
  basePrice: number;
  /** Berilmasa — tavsiya (reklama × koeffitsient, NRX-3). */
  affiliateFee?: number | null;
  /** Berilmasa — Elchi tarifining bazaviy og‘irligi (3 kg). */
  weightGrams?: number | null;
  /** Berilmasa — sozlamadagi rejim. */
  deliveryMode?: DeliveryDisplayMode | null;
}

export interface PolicyPreviewItem {
  basePrice: number;
  affiliateFee: number;
  weightGrams: number;
  deliveryMode: DeliveryDisplayMode;
  calculation: {
    recommended: number;
    recommendedBase: number;
    breakevenBase: number;
    hardFloorBase: number;
    platformSharePercent: number;
    delivery: DeliveryView;
    /** Ustama chegarasi bilan sahifadagi eng yuqori narx — tavsiya narxdan (NRX-4, bozor narxisiz). */
    maxSalePrice: number;
  };
  /** Tavsiya narxdagi taqsimot va platforma natijasi. */
  evaluation: Pick<
    PriceEvaluation,
    'split' | 'platformResult70' | 'platformResult100'
  >;
  /** Uch rejim solishtiruvi — shu sotuvchi haqi bilan (FE-13 dagi kabi). */
  modes: PricingModeRow[];
}

export function policyPreviewItem(
  params: PricingParams,
  tariff: ElchiTariff,
  sample: PolicyPreviewSample,
): PolicyPreviewItem {
  const own: PricingParams = {
    ...params,
    deliveryMode: sample.deliveryMode ?? params.deliveryMode,
  };
  const input = {
    basePrice: sample.basePrice,
    affiliateFee: sample.affiliateFee ?? recommendedAffiliateFee(own),
    weightGrams: sample.weightGrams ?? tariff.baseWeightGrams,
  };
  const calc = calculatePrice(own, tariff, input);
  const evaluation = evaluatePrice(own, calc, calc.recommended);
  return {
    ...input,
    deliveryMode: own.deliveryMode,
    calculation: {
      recommended: calc.recommended,
      recommendedBase: calc.recommendedBase,
      breakevenBase: calc.breakevenBase,
      hardFloorBase: calc.hardFloorBase,
      platformSharePercent: calc.platformSharePercent,
      delivery: calc.delivery,
      maxSalePrice: maxSalePriceFor(own, calc.recommended, calc.delivery),
    },
    evaluation: {
      split: evaluation.split,
      platformResult70: evaluation.platformResult70,
      platformResult100: evaluation.platformResult100,
    },
    modes: pricingModes(own, tariff, input),
  };
}
