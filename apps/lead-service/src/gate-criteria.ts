import {
  GATE_REQUIRED_WEEKS,
  GateCriterionDto,
  GateCriterionStatus,
  GateDto,
  GateMetric,
  GateWeekDto,
  GateWeekValues,
} from '@app/common';

/**
 * BE-123: darvoza mezonlari — TZ 10-bo‘lim (01:511, :520, :521). Mezon qiymatlari kodda faqat shu yerda (qabul mezoni 1).
 * «Hissa» va «foyda» xarajat kiritilmaguncha (EQ-21) — «ma’lumot yo‘q» (ega qarori 2026-12-22).
 */
export interface GateCriterion {
  key: string;
  gate: 'A' | 'B';
  metric: GateMetric;
  title: string;
  operator: '>=' | '<=' | '>';
  threshold: number;
  unit: string;
}

export const GATE_CRITERIA: readonly GateCriterion[] = Object.freeze([
  // A darvoza
  {
    key: 'A_SALES_PER_DAY',
    gate: 'A',
    metric: 'salesPerDay',
    title: 'Sotuv/kun (haftalik o‘rtacha)',
    operator: '>=',
    threshold: 300,
    unit: 'sotuv/kun',
  },
  {
    key: 'A_APPROVE_RATE',
    gate: 'A',
    metric: 'approveRate',
    title: 'Tasdiq foizi',
    operator: '>=',
    threshold: 45,
    unit: '%',
  },
  {
    key: 'A_SALE_RATE',
    gate: 'A',
    metric: 'saleRate',
    title: 'Sotilish foizi',
    operator: '>=',
    threshold: 70,
    unit: '%',
  },
  {
    key: 'A_CONTRIBUTION',
    gate: 'A',
    metric: 'contribution',
    title: 'Hissa (contribution margin)',
    operator: '>',
    threshold: 0,
    unit: 'so‘m',
  },
  {
    key: 'A_ACTIVE_AFFILIATES',
    gate: 'A',
    metric: 'activeAffiliateShare',
    title: 'Faol sotuvchilar ulushi (4 haftadan keyin)',
    operator: '>=',
    threshold: 40,
    unit: '%',
  },
  // B darvoza
  {
    key: 'B_SALES_PER_DAY',
    gate: 'B',
    metric: 'salesPerDay',
    title: 'Sotuv/kun (haftalik o‘rtacha)',
    operator: '>=',
    threshold: 2500,
    unit: 'sotuv/kun',
  },
  {
    // TZ 01:521 «Sotilish ≥ 74%» — sotilish foizi (QA 2026-12-26: avval xato bilan tasdiq foizi edi)
    key: 'B_SALE_RATE',
    gate: 'B',
    metric: 'saleRate',
    title: 'Sotilish foizi',
    operator: '>=',
    threshold: 74,
    unit: '%',
  },
  {
    key: 'B_FIRST_CALL',
    gate: 'B',
    metric: 'firstCallMedianMinutes',
    title: 'Birinchi qo‘ng‘iroq, median',
    operator: '<=',
    threshold: 5,
    unit: 'daq',
  },
  {
    key: 'B_REPEAT_PURCHASE',
    gate: 'B',
    metric: 'repeatPurchaseShare',
    title: 'Takroriy xarid ulushi',
    operator: '>=',
    threshold: 10,
    unit: '%',
  },
  {
    key: 'B_OPERATING_PROFIT',
    gate: 'B',
    metric: 'operatingProfit',
    title: 'Oylik operatsion foyda',
    operator: '>',
    threshold: 0,
    unit: 'so‘m',
  },
] as GateCriterion[]);

export function criterionStatus(
  c: Pick<GateCriterion, 'operator' | 'threshold'>,
  value: number | null,
): GateCriterionStatus {
  if (value === null || value === undefined || Number.isNaN(value))
    return GateCriterionStatus.NO_DATA;
  const ok =
    c.operator === '>='
      ? value >= c.threshold
      : c.operator === '<='
        ? value <= c.threshold
        : value > c.threshold;
  return ok ? GateCriterionStatus.MET : GateCriterionStatus.NOT_MET;
}

/**
 * Oxirgi haftadan orqaga ketma-ketlik [taklif]: MET +1, NOT_MET — to‘xtaydi, NO_DATA — sanalmaydi va buzmaydi.
 */
function streak(statuses: GateCriterionStatus[]): number {
  let n = 0;
  for (let i = statuses.length - 1; i >= 0; i--) {
    if (statuses[i] === GateCriterionStatus.NOT_MET) break;
    if (statuses[i] === GateCriterionStatus.MET) n++;
  }
  return n;
}

/** Haftalik qiymatlardan (eskidan yangiga) A va B darvozalar holati. */
export function evaluateGates(
  weeks: GateWeekDto[],
  values: GateWeekValues[],
): GateDto[] {
  return (['A', 'B'] as const).map((gate) => {
    const criteria: GateCriterionDto[] = GATE_CRITERIA.filter(
      (c) => c.gate === gate,
    ).map((c) => {
      const history = weeks.map((w, i) => {
        const value = values[i]?.[c.metric] ?? null;
        return { week: w.from, value, status: criterionStatus(c, value) };
      });
      const last = history[history.length - 1];
      return {
        key: c.key,
        metric: c.metric,
        title: c.title,
        operator: c.operator,
        threshold: c.threshold,
        unit: c.unit,
        value: last?.value ?? null,
        status: last?.status ?? GateCriterionStatus.NO_DATA,
        consecutiveWeeks: streak(history.map((h) => h.status)),
        history,
      };
    });
    // Darvoza haftasi: hech bir mezon NOT_MET emas va kamida bittasi MET → MET; NOT_MET bo‘lsa → NOT_MET; aks holda NO_DATA
    const weekly = weeks.map((_, i) => {
      const s = criteria.map((c) => c.history[i].status);
      if (s.includes(GateCriterionStatus.NOT_MET))
        return GateCriterionStatus.NOT_MET;
      return s.includes(GateCriterionStatus.MET)
        ? GateCriterionStatus.MET
        : GateCriterionStatus.NO_DATA;
    });
    const consecutiveWeeks = streak(weekly);
    const missingData = criteria
      .filter((c) => c.status === GateCriterionStatus.NO_DATA)
      .map((c) => c.key);
    return {
      gate,
      consecutiveWeeks,
      requiredWeeks: GATE_REQUIRED_WEEKS,
      passed:
        consecutiveWeeks >= GATE_REQUIRED_WEEKS && missingData.length === 0,
      missingData,
      criteria,
    };
  });
}
