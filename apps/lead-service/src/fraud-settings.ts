import {
  FraudSettingGroup,
  FraudSettingKey,
  FraudSettingUnit,
} from '@app/common';
import { fieldError } from './lead-rule-settings';
import { LEAD_RULES } from './lead-rules';

/**
 * BE-65 (TZ 7-bo‘lim, ADM-4; EQ-17 [taklif]): firibgarlik qoidalari sozlamalarining sof qismi — kalitlar, chegaralar,
 * sukutlar va vaqt chizig‘i (qaysi paytda qaysi qiymat amalda). Bazaga tegmaydi. Naqsh — BE-48 `lead-rule-settings.ts`.
 */

const K = FraudSettingKey;
const U = FraudSettingUnit;
const G = FraudSettingGroup;

/** Kuchga kirgan firibgarlik qoidalari — detektorlar, lid qabuli va sotuvchi sifati shu yerdan oladi. */
export interface FraudRules {
  /** TZ 7: «Oqimda yaroqli lid < 60% yoki tasdiq < 25% (kamida 50 lidda)». */
  qualityMinValidPercent: number;
  qualityMinConfirmPercent: number;
  qualityMinLeads: number;
  /** [taklif] Sifat davri 7 kun — dizayn E-Admin-Firibgarlik («7 kunda»). */
  qualityWindowDays: number;
  /** BE-83: sotuvchi reytingida sotilish % kamida; 0 — chegara yo‘q (sukut, ega qarori 2026-12-22). */
  qualityMinSalePercent: number;
  /** [taklif] Avtomatik tekshiruv oralig‘i: 1 soat (cron har soat, statistika ham soatbay — SOT-2). */
  checkIntervalHours: number;
  /** [taklif] «Sotuvchining o‘z raqami» oxirgi 24 soat lidlarini ko‘radi. */
  selfOrderLookbackHours: number;
  /** [taklif] Bir manzil: 7 kunda bir sotuvchidan 3 xil raqam. */
  sameAddressMinLeads: number;
  sameAddressWindowDays: number;
  /** [taklif] Bir qurilma (IP + brauzer): 24 soatda bir sotuvchiga 3 xil raqam. */
  sameDeviceMinLeads: number;
  sameDeviceWindowHours: number;
  /** Dizayn: «Haqni ushlab turish, ko‘pi bilan 30 kun». */
  feeHoldMaxDays: number;
  /** [taklif] Muddat o‘tsa — avtomatik qo‘yib yuborilmaydi, adminga eslatma («o‘zi qaytmaydi — admin qaror qiladi»). */
  feeHoldAutoRelease: boolean;
  /** BE-12: bir IP dan 10 daqiqada 5 tadan ortiq → tekshiruvga. */
  spamIpMaxLeads: number;
  spamIpWindowMinutes: number;
  /** BE-53 (LID-5) [taklif, EQ-17]: bir qurilmadan (`deviceId`) 10 daqiqada 5 tadan ortiq → tekshiruvga (IP bilan bir xil). */
  spamDeviceMaxLeads: number;
  spamDeviceWindowMinutes: number;
  /** TZ 7 «Ketma-ket rad etuvchi mijoz»: bir raqam 2 marta rad etgan → qora ro‘yxat. */
  blacklistRejections: number;
  /** [taklif] Soxta tasdiq: 30 kunda kamida 20 natijali buyurtma, rad foizi o‘rtachaning ≥ 150% va ≥ +10 punkt. */
  fakeConfirmWindowDays: number;
  fakeConfirmMinOrders: number;
  fakeConfirmRatioPercent: number;
  fakeConfirmMinGapPoints: number;
}

export interface FraudSettingDef {
  key: FraudSettingKey;
  group: FraudSettingGroup;
  unit: FraudSettingUnit;
  min: number;
  max: number;
  /** Kod sukuti — sozlama qatori bo‘lmasa (va migratsiyadagi boshlang‘ich qiymat). */
  defaultValue: number;
  /** `FraudRules` maydoni. */
  field: keyof FraudRules;
}

/**
 * Kalitlar va chegaralar. FE-21 taklifidagi 9 tasining chegarasi — `fe-21-sozlamalar.md` §2 jadvalidan; qolgani
 * BE-65 va BE-53 [taklif]. Tartib — FE-21 ekranidagi guruhlar tartibi.
 */
export const FRAUD_SETTINGS: readonly FraudSettingDef[] = Object.freeze([
  {
    key: K.QUALITY_MIN_VALID_PERCENT,
    group: G.QUALITY,
    unit: U.PERCENT,
    min: 0,
    max: 100,
    defaultValue: 60,
    field: 'qualityMinValidPercent',
  },
  {
    key: K.QUALITY_MIN_CONFIRM_PERCENT,
    group: G.QUALITY,
    unit: U.PERCENT,
    min: 0,
    max: 100,
    defaultValue: 25,
    field: 'qualityMinConfirmPercent',
  },
  {
    key: K.QUALITY_MIN_LEADS,
    group: G.QUALITY,
    unit: U.COUNT,
    min: 1,
    max: 10_000,
    defaultValue: 50,
    field: 'qualityMinLeads',
  },
  {
    key: K.QUALITY_WINDOW_DAYS,
    group: G.QUALITY,
    unit: U.DAYS,
    min: 1,
    max: 90,
    defaultValue: 7,
    field: 'qualityWindowDays',
  },
  // BE-83: sotilish % chegarasi — sukut 0 (bo‘sh): superadmin kiritmaguncha reytingga ta’sir qilmaydi
  {
    key: K.QUALITY_MIN_SALE_PERCENT,
    group: G.QUALITY,
    unit: U.PERCENT,
    min: 0,
    max: 100,
    defaultValue: 0,
    field: 'qualityMinSalePercent',
  },
  {
    key: K.CHECK_INTERVAL_HOURS,
    group: G.QUALITY,
    unit: U.HOURS,
    min: 1,
    max: 24,
    defaultValue: 1,
    field: 'checkIntervalHours',
  },
  {
    key: K.SELF_ORDER_LOOKBACK_HOURS,
    group: G.SELF_ORDER,
    unit: U.HOURS,
    min: 1,
    max: 168,
    defaultValue: 24,
    field: 'selfOrderLookbackHours',
  },
  {
    key: K.SAME_ADDRESS_MIN_LEADS,
    group: G.SELF_ORDER,
    unit: U.COUNT,
    min: 2,
    max: 100,
    defaultValue: 3,
    field: 'sameAddressMinLeads',
  },
  {
    key: K.SAME_ADDRESS_WINDOW_DAYS,
    group: G.SELF_ORDER,
    unit: U.DAYS,
    min: 1,
    max: 90,
    defaultValue: 7,
    field: 'sameAddressWindowDays',
  },
  {
    key: K.SAME_DEVICE_MIN_LEADS,
    group: G.SELF_ORDER,
    unit: U.COUNT,
    min: 2,
    max: 100,
    defaultValue: 3,
    field: 'sameDeviceMinLeads',
  },
  {
    key: K.SAME_DEVICE_WINDOW_HOURS,
    group: G.SELF_ORDER,
    unit: U.HOURS,
    min: 1,
    max: 720,
    defaultValue: 24,
    field: 'sameDeviceWindowHours',
  },
  {
    key: K.FEE_HOLD_MAX_DAYS,
    group: G.FEE_HOLD,
    unit: U.DAYS,
    min: 1,
    max: 365,
    defaultValue: 30,
    field: 'feeHoldMaxDays',
  },
  {
    key: K.FEE_HOLD_AUTO_RELEASE,
    group: G.FEE_HOLD,
    unit: U.FLAG,
    min: 0,
    max: 1,
    defaultValue: 0,
    field: 'feeHoldAutoRelease',
  },
  {
    key: K.SPAM_IP_MAX_LEADS,
    group: G.SPAM_IP,
    unit: U.COUNT,
    min: 1,
    max: 1000,
    defaultValue: LEAD_RULES.ipMaxLeads,
    field: 'spamIpMaxLeads',
  },
  {
    key: K.SPAM_IP_WINDOW_MINUTES,
    group: G.SPAM_IP,
    unit: U.MINUTES,
    min: 1,
    max: 1440,
    defaultValue: LEAD_RULES.ipWindowMinutes,
    field: 'spamIpWindowMinutes',
  },
  // BE-53: qurilma chegarasi IP chegarasi yonida (FE-21: «Bir qurilma yoki IP dan ko‘p lid» — bitta blok)
  {
    key: K.SPAM_DEVICE_MAX_LEADS,
    group: G.SPAM_IP,
    unit: U.COUNT,
    min: 1,
    max: 1000,
    defaultValue: LEAD_RULES.deviceMaxLeads,
    field: 'spamDeviceMaxLeads',
  },
  {
    key: K.SPAM_DEVICE_WINDOW_MINUTES,
    group: G.SPAM_IP,
    unit: U.MINUTES,
    min: 1,
    max: 1440,
    defaultValue: LEAD_RULES.deviceWindowMinutes,
    field: 'spamDeviceWindowMinutes',
  },
  {
    key: K.BLACKLIST_REJECTIONS,
    group: G.BLACKLIST,
    unit: U.COUNT,
    min: 1,
    max: 20,
    defaultValue: LEAD_RULES.blacklistRejections,
    field: 'blacklistRejections',
  },
  {
    key: K.FAKE_CONFIRM_WINDOW_DAYS,
    group: G.FAKE_CONFIRM,
    unit: U.DAYS,
    min: 1,
    max: 90,
    defaultValue: 30,
    field: 'fakeConfirmWindowDays',
  },
  {
    key: K.FAKE_CONFIRM_MIN_ORDERS,
    group: G.FAKE_CONFIRM,
    unit: U.COUNT,
    min: 1,
    max: 10_000,
    defaultValue: 20,
    field: 'fakeConfirmMinOrders',
  },
  {
    key: K.FAKE_CONFIRM_RATIO_PERCENT,
    group: G.FAKE_CONFIRM,
    unit: U.PERCENT,
    min: 100,
    max: 1000,
    defaultValue: 150,
    field: 'fakeConfirmRatioPercent',
  },
  {
    key: K.FAKE_CONFIRM_MIN_GAP_POINTS,
    group: G.FAKE_CONFIRM,
    unit: U.PERCENT,
    min: 0,
    max: 100,
    defaultValue: 10,
    field: 'fakeConfirmMinGapPoints',
  },
]);

const DEFS = new Map(FRAUD_SETTINGS.map((def) => [def.key, def]));

const UNIT_LABEL: Record<FraudSettingUnit, string> = {
  [U.PERCENT]: '%',
  [U.COUNT]: 'ta',
  [U.DAYS]: 'kun',
  [U.HOURS]: 'soat',
  [U.MINUTES]: 'daqiqa',
  [U.FLAG]: '(0 yoki 1)',
};

/** Qiymatlardan qoidalar (bayroq — 1 bo‘lsa yoqiq). */
function rulesOf(value: (def: FraudSettingDef) => number): FraudRules {
  const rules = {} as Record<keyof FraudRules, number | boolean>;
  for (const def of FRAUD_SETTINGS)
    rules[def.field] = def.unit === U.FLAG ? value(def) === 1 : value(def);
  return rules as unknown as FraudRules;
}

/** Kod sukutlari (sozlama servisi ulanmagan joy va migratsiyadagi boshlang‘ich qiymatlar). */
export const DEFAULT_FRAUD_RULES: Readonly<FraudRules> = Object.freeze(
  rulesOf((def) => def.defaultValue),
);

export function fraudSettingDef(key: unknown): FraudSettingDef {
  const def = DEFS.get(String(key ?? '') as FraudSettingKey);
  if (!def) throw fieldError('key', `noma’lum sozlama: ${String(key ?? '')}`);
  return def;
}

/** Kalit chegarasi: 400, xabar kalit nomi bilan (`quality_min_valid_percent 0–100 % oralig‘ida …`). */
export function checkFraudSettingValue(
  def: FraudSettingDef,
  raw: unknown,
): number {
  // faqat son yoki sonli matn: null, '' va true `Number` da 0/1 bo‘lib o‘tib ketmasin
  const value =
    typeof raw === 'number' ||
    (typeof raw === 'string' && /^-?\d{1,9}$/.test(raw.trim()))
      ? Number(raw)
      : NaN;
  if (!Number.isSafeInteger(value) || value < def.min || value > def.max)
    throw fieldError(
      def.key,
      `${def.min}–${def.max} ${UNIT_LABEL[def.unit]} oralig‘ida butun son bo‘lishi kerak (yuborildi: ${String(raw)})`,
    );
  return value;
}

export interface FraudSettingRow {
  key: FraudSettingKey;
  value: number;
  effectiveFrom: Date;
  /** Foydalanuvchi ID si; null — boshlang‘ich qiymat (migratsiya). */
  changedBy: string | null;
  comment: string | null;
  createdAt: Date;
}

/**
 * Sozlamalar vaqt chizig‘i: har kalit uchun qatorlar kuchga kirish vaqti bo‘yicha. Qiymat — `at` paytigacha kuchga
 * kirgan eng so‘nggi qator, bo‘lmasa kod sukuti. Kelajakdagi (rejalashtirilgan) qatorlar ham shu yerda — ular kesh
 * yangilanishini kutmasdan o‘z vaqtida kuchga kiradi.
 */
export class FraudSettingTimeline {
  private readonly byKey = new Map<FraudSettingKey, FraudSettingRow[]>();

  constructor(readonly rows: readonly FraudSettingRow[] = []) {
    for (const row of [...rows].sort(
      (a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime(),
    )) {
      if (!DEFS.has(row.key)) continue; // eski yoki noma’lum kalit — e’tiborsiz
      const list = this.byKey.get(row.key) ?? [];
      list.push(row);
      this.byKey.set(row.key, list);
    }
  }

  rowsOf(key: FraudSettingKey): readonly FraudSettingRow[] {
    return this.byKey.get(key) ?? [];
  }

  valueAt(key: FraudSettingKey, at: Date): number {
    const list = this.rowsOf(key);
    for (let i = list.length - 1; i >= 0; i--)
      if (list[i].effectiveFrom.getTime() <= at.getTime()) return list[i].value;
    return DEFS.get(key)!.defaultValue;
  }

  /** `at` paytida amaldagi qoidalar. */
  at(at: Date): FraudRules {
    return rulesOf((def) => this.valueAt(def.key, at));
  }

  without(key: FraudSettingKey, effectiveFrom: Date): FraudSettingTimeline {
    return new FraudSettingTimeline(
      this.rows.filter(
        (row) =>
          row.key !== key ||
          row.effectiveFrom.getTime() !== effectiveFrom.getTime(),
      ),
    );
  }
}

/** Sozlama servisi ulanmagan joy (alohida testlar) — faqat kod sukuti. */
export const DEFAULT_FRAUD_TIMELINE = new FraudSettingTimeline();
