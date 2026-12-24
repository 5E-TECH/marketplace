import { BadRequestException } from '@nestjs/common';
import { PlatformLeadMetricsRowDto } from '@app/common';
import { percent } from './offer-math';

// BE-46 admin ko‘rsatkichlari qatori (BE-55 da platform-stats.service.ts dan ko‘chirildi — o‘zgarishsiz).

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export type Counts = Record<
  | 'clicks'
  | 'leads'
  | 'invalid'
  | 'duplicates'
  | 'validLeads'
  | 'noContact'
  | 'attempts'
  | 'worked'
  | 'confirmed'
  | 'delivered'
  | 'refused'
  | 'upsold'
  | 'goodsTotal'
  | 'income',
  number
> & { firstCall: number | null };

export const empty = (): Counts => ({
  clicks: 0,
  leads: 0,
  invalid: 0,
  duplicates: 0,
  validLeads: 0,
  noContact: 0,
  attempts: 0,
  worked: 0,
  confirmed: 0,
  delivered: 0,
  refused: 0,
  upsold: 0,
  goodsTotal: 0,
  income: 0,
  firstCall: null,
});

export function validDay(value: unknown, field: string): string {
  const s = String(value ?? '');
  const d = new Date(`${s}T00:00:00Z`);
  if (
    !DAY.test(s) ||
    Number.isNaN(d.getTime()) ||
    d.toISOString().slice(0, 10) !== s
  )
    throw new BadRequestException(`${field}: YYYY-MM-DD sana kerak`);
  return s;
}

/**
 * Bitta qator. `operator` — operator formulalari (urinishlar, ishlagan yaroqli lidlar); `incomeKnown` = false —
 * daromad so‘ralmagan (BE-55: sotuvchi filtri yoki `income: 'skip'`), sotuvchi daromadi va EPC null.
 */
export function row(
  key: string,
  c: Counts,
  operator: boolean,
  incomeKnown: boolean,
): PlatformLeadMetricsRowDto {
  return {
    key,
    clicks: operator ? null : c.clicks,
    leads: operator ? null : c.leads,
    invalid: operator ? null : c.invalid,
    duplicates: operator ? null : c.duplicates,
    validLeads: operator ? null : c.validLeads,
    noContact: operator ? null : c.noContact,
    attempts: operator ? c.attempts : null,
    worked: operator ? c.worked : null,
    confirmed: c.confirmed,
    delivered: c.delivered,
    refused: c.refused,
    // (barcha − yaroqsiz − dublikat − tekshiruvdagi) / barcha — BE-28 «yaroqli» bilan bir xil (TZ 01:489)
    validLeadRate: operator ? null : percent(c.validLeads, c.leads),
    approveRate: operator
      ? percent(c.confirmed, c.worked)
      : percent(c.confirmed, c.validLeads),
    saleRate: percent(c.delivered, c.delivered + c.refused),
    lostLeadRate: operator ? null : percent(c.noContact, c.validLeads),
    firstCallMedianMinutes: c.firstCall,
    averageCheck:
      operator || !c.delivered ? null : Math.round(c.goodsTotal / c.delivered),
    // BE-106: qo‘shimcha tovarli tasdiqlangan buyurtmalar / tasdiqlanganlar (operator kesimida — o‘zi tasdiqlaganlari)
    upsellRate: percent(c.upsold, c.confirmed),
    affiliateIncome: operator || !incomeKnown ? null : c.income,
    epc:
      operator || !incomeKnown || !c.clicks
        ? null
        : Math.round(c.income / c.clicks),
  };
}
