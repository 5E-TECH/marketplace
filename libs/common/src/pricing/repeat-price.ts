/**
 * BE-110 (TZ 6.11 SAYT-5): takroriy xarid narxi — BE-09 kalkulyatorining «takroriy» rejimi.
 *
 * Mijoz avval sotuvchi sahifasidan olgan (yetkazilgan) bo‘lsa, asosiy saytdagi keyingi xaridida narx reklama va sotuvchi
 * haqisiz bo‘ladi; o‘rniga mijozni olib kelgan sotuvchiga EQ-29 ulushi (narxning %) yoziladi. Hisob [taklif]:
 *
 *   takroriy narx = ⌈(tasdiqlangan − sotuvchi haqi) / (1 − ulush%)⌉, 1 000 ga yuqoriga;
 *   ulush        = ⌊takroriy narx × ulush%⌋ (butun so‘m, pastga — `split.ts` ustama ulushi kabi).
 *
 * Shunda platforma, optovik, qo‘ng‘iroq markazi va yashirilgan yetkazish qatorlari tasdiqlangan narxdagidek qoladi
 * (qoldiq faqat yaxlitlashdan oshadi), sotuvchi haqi o‘rnini ulush egallaydi. Reklama xarajati yo‘q — sotuvchi zarari
 * qoidasi (to‘q sariq) bu rejimda qo‘llanmaydi (`adCost = 0`). Qizil holat qoidasi saqlanadi: takroriy narx qizil
 * bo‘lsa (masalan tarif oshib, eski tasdiqlangan narx zararga tushgan) — taklif yo‘q (null), buyurtma odatiy narxda.
 * Takroriy narx tasdiqlangan narxdan past bo‘lmasa ham (haq juda kichik) — taklif yo‘q.
 *
 * Aniq butun arifmetika (BigInt) — `price-calculator.ts` kabi; foiz — bazis punkt (×10 000).
 */
import {
  calculatePrice,
  ElchiTariff,
  evaluatePrice,
  PriceStatus,
  PricingParams,
} from './price-calculator';

const BP = 10_000n;

/** Ulush foizi: 0 (o‘chiq) … 100 dan kichik, 2 xonagacha kasr. Noto‘g‘ri qiymat — 0 (rejim o‘chiq). */
export function repeatSharePercentOf(value: unknown): number {
  if (value === undefined || value === null || value === '') return 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n >= 100) return 0;
  return Math.round(n * 100) / 100;
}

/** Ulush summasi: narx × foiz, butun so‘mga pastga (TC1: 200 000 × 3% = 6 000). */
export function repeatShareAmount(price: number, sharePercent: number): number {
  const percent = repeatSharePercentOf(sharePercent);
  if (!percent || !Number.isSafeInteger(price) || price <= 0) return 0;
  const bps = BigInt(Math.round(percent * 100));
  return Number((BigInt(price) * bps) / BP);
}

export interface RepeatPriceQuote {
  /** Takroriy narx, bir dona (mijoz to‘laydi; yashirilgan yetkazish ichida). */
  price: number;
  /** Odatiy tasdiqlangan narx (shu rejimda) — taqqoslash uchun. */
  normalPrice: number;
  /** Asl sotuvchi ulushi, bir dona. */
  share: number;
  sharePercent: number;
  /** Takroriy narxdagi platforma xizmati (qoldiq), bir dona. */
  platformService: number;
  /** Takroriy narx holati (qizil bo‘lmaydi — qizilda taklif yo‘q). */
  status: PriceStatus;
}

/**
 * Takroriy narx taklifi; ulush o‘chiq (0), narx tasdiqlanmagan, tasdiqlangandan past emas yoki qizil — null.
 * `params` — mahsulot rejimidagi parametrlar (BE-09 `orderPricing` bilan bir xil).
 */
export function repeatPurchasePrice(
  params: PricingParams,
  tariff: ElchiTariff,
  input: {
    basePrice: number;
    /** Odatiy sotuvchi haqi (bir dona) — takroriy narxdan chiqariladi. */
    affiliateFee: number;
    weightGrams: number;
    /** Tasdiqlangan narx shu rejimda; null — tasdiqlanmagan. */
    approvedPrice: number | null;
  },
  sharePercent: number,
): RepeatPriceQuote | null {
  const percent = repeatSharePercentOf(sharePercent);
  const approved = input.approvedPrice;
  if (!percent || approved == null || !Number.isSafeInteger(approved))
    return null;
  const bps = BigInt(Math.round(percent * 100));
  const net = BigInt(approved - input.affiliateFee);
  if (net <= 0n) return null;
  const raw = (net * BP + (BP - bps) - 1n) / (BP - bps);
  const price = Number(((raw + 999n) / 1000n) * 1000n);
  if (price >= approved) return null;
  const share = repeatShareAmount(price, percent);
  // Reklama xarajati yo‘q: sotuvchi natijasi = ulush (to‘q sariq qoidasi qo‘llanmaydi)
  const repeatParams: PricingParams = { ...params, adCost: 0 };
  const calc = calculatePrice(repeatParams, tariff, {
    basePrice: input.basePrice,
    affiliateFee: share,
    weightGrams: input.weightGrams,
  });
  const evaluation = evaluatePrice(repeatParams, calc, price);
  if (evaluation.status === PriceStatus.RED) return null;
  if (evaluation.split.platformService < 0) return null;
  return {
    price,
    normalPrice: approved,
    share,
    sharePercent: percent,
    platformService: evaluation.split.platformService,
    status: evaluation.status,
  };
}
