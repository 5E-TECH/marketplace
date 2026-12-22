import {
  csvCell,
  EsfRow,
  EsfRowKind,
  EsfSummary,
  LegalPartyDto,
} from '@app/common';

/** Vaqtinchalik ESF ma’lumoti formati belgisi [taklif] — maslahatchi shakli (EQ-31) kelganda almashadi. */
export const ESF_DRAFT_FORMAT = 'elchi-esf-draft-1';

type Names = ReadonlyMap<string, string | null>;
type Parties = ReadonlyMap<string, LegalPartyDto>;

/** Ustun: `money`/`number` — xom butun son, qolgani matn (`csvCell` — formula in’yeksiyasidan himoya). */
const COLUMNS: Array<{
  title: string;
  value: (
    r: EsfRow,
    party: LegalPartyDto | undefined,
    productName: string | null,
  ) => string | number | null | undefined;
}> = [
  {
    title: 'Turi',
    value: (r) => (r.kind === EsfRowKind.SALE ? 'Sotuv' : 'Qaytarish'),
  },
  { title: 'Akt raqami', value: (r) => r.actNumber },
  { title: 'Akt davri boshi', value: (r) => r.actPeriodStart },
  { title: 'Akt davri oxiri', value: (r) => r.actPeriodEnd },
  { title: 'Buyurtma', value: (r) => r.orderNumber },
  { title: 'Yetkazilgan sana', value: (r) => r.deliveredOn },
  { title: 'Qaytarilgan sana', value: (r) => r.returnedOn },
  { title: 'Komitent ID', value: (r) => r.wholesalerId },
  { title: 'Komitent', value: (_r, p) => p?.name },
  { title: 'Komitent STIR', value: (_r, p) => p?.tin },
  { title: 'Shartnoma raqami', value: (_r, p) => p?.contractNumber },
  { title: 'Shartnoma sanasi', value: (_r, p) => p?.contractDate },
  { title: 'Tovar ID', value: (r) => r.productId },
  { title: 'Tovar', value: (_r, _p, name) => name },
  { title: 'Soni', value: (r) => r.quantity },
  { title: 'Bazaviy summa (so‘m)', value: (r) => r.base },
  { title: 'Sotuv summasi (so‘m)', value: (r) => r.sale },
  { title: 'Farq: sotuv − bazaviy (so‘m)', value: (r) => r.sale - r.base },
  { title: 'Farqdan: sotuvchi (so‘m)', value: (r) => r.split.affiliate },
  {
    title: 'Farqdan: qo‘ng‘iroq markazi (so‘m)',
    value: (r) => r.split.callCenter,
  },
  { title: 'Farqdan: Elchi yetkazish (so‘m)', value: (r) => r.split.elchi },
  { title: 'Farqdan: platforma (so‘m)', value: (r) => r.split.platform },
];

export const ESF_CSV_HEADER = COLUMNS.map((c) => csvCell(c.title)).join(';');

export function esfCsvLine(r: EsfRow, parties: Parties, names: Names): string {
  const party = parties.get(r.wholesalerId);
  const name = r.productId ? (names.get(r.productId) ?? null) : null;
  return COLUMNS.map((c) => {
    const value = c.value(r, party, name);
    if (value === null || value === undefined) return '';
    return typeof value === 'number' ? String(value) : csvCell(value);
  }).join(';');
}

/** STIR yoki shartnomasi to‘liq bo‘lmagan komitentlar — ESF ga qo‘yishdan oldin admin to‘ldiradi. */
export function requisitesMissing(ids: string[], parties: Parties): string[] {
  return ids.filter((id) => {
    const p = parties.get(id);
    return !p?.name || !p.tin || !p.contractNumber || !p.contractDate;
  });
}

export function esfJson(
  s: EsfSummary,
  rows: EsfRow[],
  parties: Parties,
  names: Names,
  generatedAt: Date,
): Buffer {
  return Buffer.from(
    JSON.stringify(
      {
        format: ESF_DRAFT_FORMAT,
        generatedAt: generatedAt.toISOString(),
        currency: 'UZS',
        from: s.from,
        to: s.to,
        wholesalerId: s.wholesalerId,
        provisional: s.provisional,
        commissioner: { name: s.payerName, tin: s.payerTin },
        wholesalers: s.wholesalerIds.map(
          (id) =>
            parties.get(id) ?? {
              id,
              name: null,
              tin: null,
              contractNumber: null,
              contractDate: null,
            },
        ),
        requisitesMissing: requisitesMissing(s.wholesalerIds, parties),
        totals: s.totals,
        sales: s.sales,
        returns: s.returns,
        notFrozenActs: s.ready,
        rows: rows.map((r) => ({
          ...r,
          productName: r.productId ? (names.get(r.productId) ?? null) : null,
          saleMinusBase: r.sale - r.base,
        })),
      },
      null,
      1,
    ),
    'utf8',
  );
}

/** Optovik filtri va to‘liq emasligi nomidan ko‘rinsin: buxgalter uni to‘liq va yakuniy deb yuklamasin. */
export function esfFileName(s: EsfSummary, extension: string): string {
  return `esf-malumot_${s.from}_${s.to}${s.wholesalerId ? `_optovik-${s.wholesalerId}` : ''}${s.provisional.length ? '_yakuniy-emas' : ''}.${extension}`;
}
