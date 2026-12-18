import { BadRequestException } from '@nestjs/common';
import {
  ADMIN_SELLER_RPC_LIMITS,
  isLeadBigintId,
  PlatformLeadStatsQuery,
  PlatformMetricsGroupBy,
} from '@app/common';

// BE-55: `lead.stats.platform` va admin sotuvchilar RPC ID filtrlari. Bo‘sh massiv — «hech kim», hech qachon «hamma».

const bad = (message: string) =>
  new BadRequestException({ message: [message] });

/**
 * ID ro‘yxati: berilmagan (undefined) — filtr yo‘q; aks holda massiv, har biri bigint ID, takrorlar bir marta,
 * `min`..`max` ta. `null` ham, massiv bo‘lmagan qiymat ham — 400 (filtr jimgina «hamma» ga aylanmasin).
 */
export function idFilter(
  value: unknown,
  field: string,
  max: number = ADMIN_SELLER_RPC_LIMITS.platformIds,
  min = 0,
): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw bad(`${field} ID lar massivi bo‘lsin`);
  for (const id of value)
    if (!isLeadBigintId(id)) throw bad(`${field}: noto‘g‘ri ID`);
  const ids = [...new Set(value as string[])];
  if (ids.length > max) throw bad(`${field} ${max} tadan oshmasin`);
  if (ids.length < min) throw bad(`${field} kamida ${min} ta bo‘lsin`);
  return ids;
}

/** Sotuvchi daromadi: `include` (sukut) — moliyadan so‘raladi, `skip` — so‘ralmaydi (daromad va EPC null). */
export function incomeMode(value: unknown): 'include' | 'skip' | undefined {
  if (value === undefined || value === null) return undefined;
  if (value !== 'include' && value !== 'skip')
    throw bad('income include yoki skip bo‘lsin');
  return value;
}

/**
 * `lead.stats.platform` filtrlari (BE-55): `affiliateIds` va `operatorIds` birga emas; `affiliateIds` — faqat DAY,
 * AFFILIATE, OFFER kesimida va daromadsiz (`income: 'include'` — 400); `operatorIds` — faqat OPERATOR yoki DAY.
 */
export function platformFilters(
  input: PlatformLeadStatsQuery | undefined,
  groupBy: PlatformMetricsGroupBy,
): {
  affiliateIds?: string[];
  operatorIds?: string[];
  income?: 'include' | 'skip';
} {
  const { OPERATOR, DAY } = PlatformMetricsGroupBy;
  const affiliateIds = idFilter(input?.affiliateIds, 'affiliateIds');
  const operatorIds = idFilter(input?.operatorIds, 'operatorIds');
  const income = incomeMode(input?.income);
  if (affiliateIds && operatorIds)
    throw bad('affiliateIds va operatorIds birga berilmaydi');
  if (affiliateIds && groupBy === OPERATOR)
    throw bad('affiliateIds faqat DAY, AFFILIATE yoki OFFER kesimida');
  if (affiliateIds && income === 'include')
    throw bad(
      'affiliateIds bilan sotuvchi daromadi hisoblanmaydi (income: skip)',
    );
  if (operatorIds && groupBy !== OPERATOR && groupBy !== DAY)
    throw bad('operatorIds faqat OPERATOR yoki DAY kesimida');
  return { affiliateIds, operatorIds, income };
}
