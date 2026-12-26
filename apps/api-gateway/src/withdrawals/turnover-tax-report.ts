import {
  LedgerLineKind,
  TurnoverTaxCheckDto,
  TurnoverTaxReportDto,
  TurnoverYearStatus,
} from '@app/common';
import { xlsx, XlsxCell } from '../exports/xlsx';
import { MONTHS, TAX_PERCENT } from './tax-withholding-report';

interface TurnoverRow {
  label: string;
  accrued?: number;
  reversed?: number;
  amount: number;
  note?: string;
  bold?: boolean;
}

/**
 * Aylanma solig‘i jadvali ustunlari [taklif]: buxgalter shakli (EQ-31) kelganda nom, tartib va ustunlar shu yerda, qatorlar
 * `turnoverRows` da moslanadi.
 */
export const TURNOVER_COLUMNS: Array<{
  title: string;
  value: (row: TurnoverRow) => XlsxCell;
}> = [
  { title: 'Ko‘rsatkich', value: (r) => r.label },
  { title: 'Hisoblangan (so‘m)', value: (r) => r.accrued },
  { title: 'Qaytarilgan (so‘m)', value: (r) => r.reversed },
  { title: 'Jami (so‘m)', value: (r) => r.amount },
  { title: 'Izoh', value: (r) => r.note },
];
const WIDTHS = [62, 24, 24, 24, 70];

const LINE_LABEL: Partial<Record<LedgerLineKind, string>> = {
  [LedgerLineKind.PLATFORM_SERVICE]: 'Platforma xizmati',
  [LedgerLineKind.PLATFORM_MARKUP]: 'Ustamadan platforma ulushi',
  [LedgerLineKind.AFFILIATE_FEE]:
    'Asosiy sayt sotuvi: platformada qolgan sotuvchi haqi',
  [LedgerLineKind.AFFILIATE_MARKUP]:
    'Asosiy sayt sotuvi: platformada qolgan ustama',
  [LedgerLineKind.DELIVERY_ROUNDING]: 'Yetkazish yaxlitlash qoldig‘i',
  [LedgerLineKind.STORAGE_FEE]: 'Saqlash xizmati (optoviklardan)',
  [LedgerLineKind.EARLY_PAYMENT_FEE]: 'Erta to‘lov foizi (optoviklardan)',
};

const STATUS_LABEL: Record<TurnoverYearStatus, string> = {
  [TurnoverYearStatus.OK]: 'Ogohlantirish chegarasidan past',
  [TurnoverYearStatus.WARNING]: 'OGOHLANTIRISH: QQS chegarasiga yaqin',
  [TurnoverYearStatus.EXCEEDED]: 'CHEGARADAN OSHDI — QQS kerak',
};

/** `2026-12` → `Dekabr 2026`. */
function monthLabel(month: string): string {
  const [year, m] = month.split('-');
  return `${MONTHS[Number(m) - 1]} ${year}`;
}

function turnoverRows(r: TurnoverTaxReportDto): TurnoverRow[] {
  return [
    ...r.lines.map((l) => ({
      label: LINE_LABEL[l.lineKind] ?? l.lineKind,
      accrued: l.accrued,
      reversed: l.reversed,
      amount: l.amount,
    })),
    {
      label: 'Soliq bazasi (platforma ulushi)',
      accrued: r.lines.reduce((s, l) => s + l.accrued, 0),
      reversed: r.lines.reduce((s, l) => s + l.reversed, 0),
      amount: r.base,
      note: '«Yetkazildi» holati yozilgan oyda tan olinadi; qaytarish — qaytarilgan oyda ayiriladi; saqlash xizmati — saqlangan kuni, erta to‘lov foizi — pul o‘tkazilgan kuni bo‘yicha',
      bold: true,
    },
    {
      label: `Aylanma solig‘i ${r.ratePercent}%`,
      amount: r.tax,
      note:
        r.base < 0
          ? 'Baza manfiy (qaytarish ko‘p) — soliq 0'
          : 'Butun so‘mgacha yuqoriga yaxlitlangan',
      bold: true,
    },
    {
      label: 'Bazaga kirmagan: rad etilgan posilka uchun Elchi’ga to‘lov',
      amount: r.excluded.refusalFee,
      note: 'Xarajat — bazani kamaytirmaydi',
    },
    {
      label: 'Bazaga kirmagan: qo‘ng‘iroq markazi haqi',
      amount: r.excluded.callCenter,
      note: 'Alohida hisob (CALL_CENTER) — platforma ulushi emas',
    },
    {
      label: 'shundan YaTT operatorlarga haq',
      amount: r.excluded.operatorFee,
      note: 'Operatorlar hisobi (OPERATOR)',
    },
  ];
}

function checkRow(label: string, c: TurnoverTaxCheckDto): XlsxCell[] {
  const state = c.ok
    ? 'mos'
    : c.diff
      ? `FARQ ${c.diff} so‘m`
      : 'MOS EMAS: hisob balansi yoki to‘langan summa yozuvlarga teng emas';
  return [label, c.report, c.ledger, c.diff, state];
}

/**
 * BE-104: oylik soliq hisoboti (XLSX, vaqtinchalik shakl) — aylanma solig‘i, sotuvchidan ushlangan 1% (alohida soliq),
 * ledger solishtiruvi, yillik tushum.
 */
export function turnoverXlsx(
  r: TurnoverTaxReportDto,
  generatedAt: string,
): Buffer {
  const rows: XlsxCell[][] = [];
  const boldRows: number[] = [];
  const add = (cells: XlsxCell[], bold = false) => {
    if (bold) boldRows.push(rows.length);
    rows.push(cells);
  };

  add([`Aylanma solig‘i hisoboti — ${monthLabel(r.month)}`], true);
  add([
    `Soliq to‘lovchi: ${r.payerName ?? '—'}${r.payerTin ? `, STIR ${r.payerTin}` : ''}`,
  ]);
  add([`Tayyorlandi: ${generatedAt} (Toshkent vaqti)`]);
  add(['VAQTINCHALIK SHAKL — buxgalter namunasi kelgach moslanadi']);
  if (!r.closed) add(['OY TUGAMAGAN — raqamlar yakuniy emas'], true);
  if (r.lateEntries.count)
    add([
      `Oy tugagandan keyin yozilgan qatorlar: ${r.lateEntries.count} ta, ${r.lateEntries.amount} so‘m — oldin yuklangan fayldan farq shundan`,
    ]);
  add([]);

  add(['1. Aylanma solig‘i'], true);
  add(
    TURNOVER_COLUMNS.map((c) => c.title),
    true,
  );
  for (const row of turnoverRows(r))
    add(
      TURNOVER_COLUMNS.map((c) => c.value(row)),
      row.bold,
    );
  add([]);

  add(
    [
      `2. Sotuvchidan ushlangan ${TAX_PERCENT}% — alohida soliq, aylanma solig‘iga qo‘shilmaydi`,
    ],
    true,
  );
  add(
    [
      'Ko‘rsatkich',
      'To‘lovlar soni',
      'To‘langan (so‘m)',
      'Ushlangan (so‘m)',
      'Izoh',
    ],
    true,
  );
  add([
    `Ushlangan soliq ${TAX_PERCENT}% (TAX hisobi)`,
    r.withholding.payments,
    r.withholding.gross,
    r.withholding.tax,
    'Sotuvchilar bo‘yicha — soliq reestri faylida',
  ]);
  add([]);

  add(['3. Ledger bilan solishtiruv'], true);
  add(
    ['Hisob', 'Hisobot (so‘m)', 'Ledger (so‘m)', 'Farq (so‘m)', 'Holat'],
    true,
  );
  add(checkRow(`TAX — ushlangan ${TAX_PERCENT}%`, r.reconciliation.tax));
  add(
    checkRow(
      'PLATFORM_SERVICE — soliq bazasi va rad to‘lovi',
      r.reconciliation.platform,
    ),
  );
  if (r.reconciliation.failedOrders)
    add(
      [
        `BAZA TO‘LIQ EMAS: ledgerga yozilmay qolgan buyurtmalar — ${r.reconciliation.failedOrders} ta`,
      ],
      true,
    );
  add([]);

  add([`4. Yillik tushum — ${r.year.year}`], true);
  add(
    [
      'Oy',
      'Platforma ulushi (so‘m)',
      'Aylanma solig‘i (so‘m)',
      'Yil boshidan (so‘m)',
      'Izoh',
    ],
    true,
  );
  let total = 0;
  for (const m of r.year.months) {
    total += m.base;
    add([
      monthLabel(m.month),
      m.base,
      m.tax,
      total,
      `Stavka ${m.ratePercent}%`,
    ]);
  }
  add([
    'QQS chegarasi',
    '',
    '',
    r.year.limit,
    `Tushum chegaraning ${r.year.usedPercent}% i; ogohlantirish — ${r.year.warningAmount} so‘m dan (${r.year.warningPercent}%)`,
  ]);
  add(
    [
      STATUS_LABEL[r.year.status],
      '',
      '',
      '',
      r.year.exceededMonth
        ? `Oshgan oy: ${monthLabel(r.year.exceededMonth)}. QQS hisobi bu faylda yo‘q — buxgalter shakli kutilmoqda`
        : '',
    ],
    true,
  );

  return xlsx({
    name: `Aylanma ${r.month}`,
    rows,
    boldRows,
    widths: WIDTHS,
  });
}
