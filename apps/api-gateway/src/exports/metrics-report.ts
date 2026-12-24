import {
  OperatorStatsDto,
  PlatformFinanceMetricsRowDto,
  PlatformLeadMetricsRowDto,
  PlatformMetricsDto,
  PlatformMetricsGroupBy,
} from '@app/common';
import { ReportCell, ReportColumn, ReportTable } from './report-file';

type LeadMetric = Exclude<keyof PlatformLeadMetricsRowDto, 'key'>;
type FinanceMetric = Exclude<keyof PlatformFinanceMetricsRowDto, 'key'>;

/** Ustun nomlari — admin paneli (FE-22) atamalari. */
const LEAD_TITLES: Record<LeadMetric, string> = {
  clicks: 'Kliklar',
  leads: 'Lidlar',
  invalid: 'Yaroqsiz',
  duplicates: 'Dublikat',
  validLeads: 'Yaroqli lidlar',
  noContact: 'Aloqa bo‘lmadi',
  attempts: 'Urinishlar',
  worked: 'Ishlagan yaroqli lidlar',
  confirmed: 'Tasdiqlangan',
  delivered: 'Sotuv (mijoz oldi)',
  refused: 'Rad etilgan',
  validLeadRate: 'Yaroqli lid, %',
  approveRate: 'Tasdiq, %',
  saleRate: 'Sotilish, %',
  lostLeadRate: 'Yo‘qotilgan lid, %',
  firstCallMedianMinutes: 'Birinchi qo‘ng‘iroq (median), daq',
  averageCheck: 'O‘rtacha chek, so‘m',
  upsellRate: 'Upsell, %',
  affiliateIncome: 'Sotuvchi daromadi, so‘m',
  epc: 'EPC, so‘m',
};

const FINANCE_TITLES: Record<FinanceMetric, string> = {
  contributionPerSale: 'Hissa bitta sotuvdan, so‘m',
  platformShare: 'Platforma ulushi, so‘m',
  reconciliationDiff: 'Sverka farqi, so‘m',
  withdrawalMedianHours: 'Pul yechish (median), soat',
};

/** Voronka kesimlari (kun, sotuvchi, offer): operator formulasi ustunlari (urinishlar, ishlagan) — null, kirmaydi. */
const FUNNEL: LeadMetric[] = [
  'clicks',
  'leads',
  'invalid',
  'duplicates',
  'validLeads',
  'noContact',
  'confirmed',
  'delivered',
  'refused',
  'validLeadRate',
  'approveRate',
  'saleRate',
  'lostLeadRate',
  'firstCallMedianMinutes',
  'averageCheck',
  'upsellRate',
  'affiliateIncome',
  'epc',
];
/** Operator kesimi (BE-28 operator qoidalari): voronka ustunlari null — kirmaydi. */
const OPERATOR: LeadMetric[] = [
  'attempts',
  'worked',
  'confirmed',
  'delivered',
  'refused',
  'approveRate',
  'saleRate',
  'firstCallMedianMinutes',
];
const FINANCE: FinanceMetric[] = [
  'contributionPerSale',
  'platformShare',
  'reconciliationDiff',
  'withdrawalMedianHours',
];

const KEY_TITLES: Record<PlatformMetricsGroupBy, [string, string | null]> = {
  [PlatformMetricsGroupBy.DAY]: ['Kun', null],
  [PlatformMetricsGroupBy.AFFILIATE]: ['Sotuvchi ID si', 'Sotuvchi'],
  [PlatformMetricsGroupBy.OPERATOR]: ['Operator ID si', 'Operator'],
  [PlatformMetricsGroupBy.OFFER]: ['Mahsulot ID si', 'Mahsulot'],
};

const GROUP_LABELS: Record<PlatformMetricsGroupBy, string> = {
  [PlatformMetricsGroupBy.DAY]: 'kun',
  [PlatformMetricsGroupBy.AFFILIATE]: 'sotuvchi',
  [PlatformMetricsGroupBy.OPERATOR]: 'operator',
  [PlatformMetricsGroupBy.OFFER]: 'offer',
};

/** Kalit nomi: ism yoki mahsulot nomi; topilmasa — `#ID` (fayl nom topilmagani uchun yiqilmaydi). */
export type KeyNames = Map<string, string>;

const nameOf = (names: KeyNames, key: string) => names.get(key) ?? `#${key}`;

/** «Tayyorlandi» vaqti — Toshkent. */
function stamp(now: Date): string {
  return now
    .toLocaleString('sv-SE', { timeZone: 'Asia/Tashkent' })
    .slice(0, 16);
}

const metricColumns = (metrics: LeadMetric[]): ReportColumn[] =>
  metrics.map((m) => ({ title: LEAD_TITLES[m], numeric: true }));

/**
 * BE-79 (ADM-5, TZ 9): rahbariyat paneli jadvali — `GET /admin/metrics` javobining o‘zi (qatorlar va jami), shu
 * kesimda null bo‘lgan ustunlarsiz; kun kesimida moliya ustunlari shu kun qatoriga qo‘shiladi.
 */
export function metricsTable(
  metrics: PlatformMetricsDto,
  names: KeyNames,
  now = new Date(),
): ReportTable {
  const groupBy = metrics.groupBy;
  const leadMetrics =
    groupBy === PlatformMetricsGroupBy.OPERATOR ? OPERATOR : FUNNEL;
  const finance =
    groupBy === PlatformMetricsGroupBy.DAY && metrics.finance
      ? metrics.finance
      : null;
  const financeByKey = new Map(
    (finance?.rows ?? []).map((r) => [String(r.key), r]),
  );
  const [keyTitle, nameTitle] = KEY_TITLES[groupBy];
  const columns: ReportColumn[] = [
    { title: keyTitle, weight: 1.3 },
    ...(nameTitle ? [{ title: nameTitle, weight: 2.4 }] : []),
    ...metricColumns(leadMetrics),
    ...(finance
      ? FINANCE.map((m) => ({ title: FINANCE_TITLES[m], numeric: true }))
      : []),
  ];
  const cells = (
    row: PlatformLeadMetricsRowDto,
    financeRow: PlatformFinanceMetricsRowDto | undefined,
    label: ReportCell[],
  ): ReportCell[] => [
    ...label,
    ...leadMetrics.map((m) => (row[m] ?? null) as ReportCell),
    ...(finance ? FINANCE.map((m) => financeRow?.[m] ?? null) : []),
  ];
  const key = (row: PlatformLeadMetricsRowDto) => String(row.key);
  return {
    fileName: `panel_${metrics.from}_${metrics.to}_${GROUP_LABELS[groupBy]}`,
    title: 'Rahbariyat paneli — platforma ko‘rsatkichlari',
    notes: [
      `Davr: ${metrics.from} — ${metrics.to} (Toshkent kunlari)`,
      `Kesim: ${GROUP_LABELS[groupBy]}`,
      `Tayyorlandi: ${stamp(now)}`,
    ],
    columns,
    rows: metrics.leads.rows.map((row) =>
      cells(
        row,
        financeByKey.get(key(row)),
        nameTitle ? [key(row), nameOf(names, key(row))] : [key(row)],
      ),
    ),
    total: cells(
      metrics.leads.totals,
      finance?.totals,
      nameTitle ? ['Jami', ''] : ['Jami'],
    ),
  };
}

/** Operator KPI: OPR-7 «Mening statistikam» upsell ko‘rsatkichlari (operatorning o‘z ekrani bilan bir RPC). */
export type OperatorUpsell = Pick<
  OperatorStatsDto,
  'upsellRate' | 'upsellBonus' | 'upsellBonusCount'
>;

/**
 * BE-79 (OPR-7): operatorlar KPI — admin panelining operator kesimi (`GET /admin/metrics?groupBy=OPERATOR` qatorlari
 * va jami) + har operatorning upsell foizi va bonusi (operator «Mening statistikam» ekrani bilan bir hisob).
 * Davomat (ish vaqti, kechikish) — 2-bosqich, ustuni yo‘q.
 */
export function operatorKpiTable(
  metrics: PlatformMetricsDto,
  names: KeyNames,
  upsell: Map<string, OperatorUpsell>,
  now = new Date(),
): ReportTable {
  const columns: ReportColumn[] = [
    { title: 'Operator ID si', weight: 1.2 },
    { title: 'Operator', weight: 2.6 },
    ...metricColumns(OPERATOR),
    { title: 'Upsell, %', numeric: true },
    { title: 'Upsell bonusi, so‘m', numeric: true },
    { title: 'Upsell bonusi, dona', numeric: true },
  ];
  const base = (row: PlatformLeadMetricsRowDto): ReportCell[] =>
    OPERATOR.map((m) => (row[m] ?? null) as ReportCell);
  const rows = metrics.leads.rows.map((row) => {
    const key = String(row.key);
    const u = upsell.get(key);
    return [
      key,
      nameOf(names, key),
      ...base(row),
      u?.upsellRate ?? null,
      u?.upsellBonus ?? null,
      u?.upsellBonusCount ?? null,
    ];
  });
  const sum = (field: 'upsellBonus' | 'upsellBonusCount') =>
    metrics.leads.rows.reduce(
      (s, row) => s + (upsell.get(String(row.key))?.[field] ?? 0),
      0,
    );
  return {
    fileName: `operatorlar-kpi_${metrics.from}_${metrics.to}`,
    title: 'Operatorlar KPI',
    notes: [
      `Davr: ${metrics.from} — ${metrics.to} (Toshkent kunlari)`,
      'Davomat (ish vaqti) — 2-bosqichda',
      `Tayyorlandi: ${stamp(now)}`,
    ],
    columns,
    rows,
    // jami upsell foizi operator foizlaridan chiqarilmaydi (maxrajlar har xil) — bo‘sh
    total: [
      'Jami',
      '',
      ...base(metrics.leads.totals),
      null,
      sum('upsellBonus'),
      sum('upsellBonusCount'),
    ],
  };
}
