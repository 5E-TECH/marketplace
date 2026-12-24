import PDFDocument from 'pdfkit';
import {
  csvCell,
  openPinfl,
  PDF_FONT,
  registerPdfFonts,
  TaxIncomeStatementResult,
  TaxWithholdingRegistryDto,
  TaxWithholdingRegistryResult,
  TaxWithholdingRow,
  WithdrawalOwnerType,
} from '@app/common';
import { xlsx, XlsxCell } from '../exports/xlsx';

/** Ushlanadigan soliq foizi — BE-23 `WITHDRAWAL_TAX_PERCENT` (moliya) bilan bir xil. */
export const TAX_PERCENT = 1;
/** JShShIR ochilmadi (shifr kaliti almashgan) — katakdagi belgi. */
export const PINFL_UNREADABLE = 'ochilmadi';

/** `**********1234` — oxirgi 4 raqam. */
export function maskPinfl(last4: string | null): string | null {
  return last4 ? `${'*'.repeat(10)}${last4}` : null;
}

/** JSON javob: shifr chiqmaydi, faqat niqob. */
export function registryDto(
  r: TaxWithholdingRegistryResult,
): TaxWithholdingRegistryDto {
  return {
    month: r.month,
    rows: r.rows.map((row) => ({
      ownerType: row.ownerType,
      affiliateId: row.affiliateId,
      applicationId: row.applicationId,
      fullName: row.fullName,
      pinflMasked: maskPinfl(row.pinflLast4),
      tin: row.tin,
      payments: row.payments,
      gross: row.gross,
      tax: row.tax,
      net: row.net,
      paidDates: row.paidDates,
      withdrawalIds: row.withdrawalIds,
    })),
    totals: r.totals,
    ledger: r.ledger,
    payerName: r.payerName,
    payerTin: r.payerTin,
  };
}

/** `2026-12-14` → `14.12.2026`. */
export function dmy(date: string): string {
  const [y, m, d] = date.split('-');
  return `${d}.${m}.${y}`;
}

/** To‘liq JShShIR (kalit bilan); shifr yo‘q — bo‘sh, ochilmasa — `ochilmadi`. */
function pinflOf(row: TaxWithholdingRow, key: string): string {
  if (!row.pinflSealed) return '';
  return openPinfl(row.pinflSealed, key) ?? PINFL_UNREADABLE;
}

export const REGISTRY_COLUMNS = [
  '№',
  'Sotuvchi ID',
  'F.I.Sh.',
  'JShShIR',
  'To‘lovlar soni',
  'To‘langan summa (so‘m)',
  `Ushlangan soliq ${TAX_PERCENT}% (so‘m)`,
  'Kartaga o‘tkazilgan (so‘m)',
  'To‘lov sanalari',
  // BE-81: eski ustunlar joyida qoldi; operatorda JShShIR o‘rniga STIR
  'Kim',
  'STIR (YaTT)',
];

export interface RegistryTable {
  rows: XlsxCell[][];
  total: XlsxCell[];
  /** To‘liq ochilgan JShShIR lar soni (audit uchun). */
  revealed: number;
  unreadable: number;
}

export function registryTable(
  r: TaxWithholdingRegistryResult,
  key: string,
): RegistryTable {
  let revealed = 0;
  let unreadable = 0;
  const rows = r.rows.map((row, i) => {
    const pinfl = pinflOf(row, key);
    if (pinfl === PINFL_UNREADABLE) unreadable++;
    else if (pinfl) revealed++;
    return [
      i + 1,
      row.affiliateId,
      row.fullName ?? '',
      pinfl,
      row.payments,
      row.gross,
      row.tax,
      row.net,
      row.paidDates.map(dmy).join(', '),
      row.ownerType === WithdrawalOwnerType.OPERATOR
        ? 'YaTT operator'
        : 'Sotuvchi',
      row.tin ?? '',
    ];
  });
  const total = [
    'Jami',
    '',
    '',
    '',
    r.totals.payments,
    r.totals.gross,
    r.totals.tax,
    r.totals.net,
    '',
    '',
    '',
  ];
  return { rows, total, revealed, unreadable };
}

const NUMERIC = new Set([0, 4, 5, 6, 7]);
const BOM = '\uFEFF';

/** CSV: UTF-8 BOM, «;», CRLF (repo eksportlari bilan bir xil); sarlavha, qatorlar, oxirida «Jami». */
export function registryCsv(t: RegistryTable): Buffer {
  const line = (cells: XlsxCell[]) =>
    cells
      .map((c, i) =>
        c === null || c === undefined
          ? ''
          : NUMERIC.has(i) && typeof c === 'number'
            ? String(c)
            : csvCell(String(c)),
      )
      .join(';');
  const lines = [
    REGISTRY_COLUMNS.map((c) => csvCell(c)).join(';'),
    ...t.rows.map(line),
    line(t.total),
  ];
  return Buffer.from(`${BOM}${lines.join('\r\n')}\r\n`, 'utf8');
}

/** XLSX: tepada reestr nomi, oy, soliq agenti va ledger solishtiruvi; keyin jadval va «Jami». */
export function registryXlsx(
  r: TaxWithholdingRegistryResult,
  t: RegistryTable,
  generatedAt: string,
): Buffer {
  const head: XlsxCell[][] = [
    [`Soliq agenti reestri: ${TAX_PERCENT}% ushlangan soliq — ${r.month}`],
    [
      `Soliq agenti: ${r.payerName ?? '—'}${r.payerTin ? `, STIR ${r.payerTin}` : ''}`,
    ],
    [
      `Ledger (TAX hisobi, oy yozuvlari): ${r.ledger.taxEntriesSum} so‘m — ${r.ledger.ok ? 'reestr bilan teng' : `FARQ ${r.ledger.diff} so‘m`}`,
    ],
    [`Tayyorlandi: ${generatedAt} (Toshkent vaqti)`],
    [],
  ];
  const headerRow = head.length;
  return xlsx({
    name: `Reestr ${r.month}`,
    rows: [...head, REGISTRY_COLUMNS, ...t.rows, t.total],
    boldRows: [0, headerRow, headerRow + t.rows.length + 1],
    widths: [6, 12, 34, 18, 10, 18, 18, 18, 40, 16, 14],
  });
}

/** Toshkent vaqti: «22.12.2026 14:37». */
export function tashkentNow(now = new Date()): string {
  const d = new Date(now.getTime() + 5 * 3_600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export const MONTHS = [
  'Yanvar',
  'Fevral',
  'Mart',
  'Aprel',
  'May',
  'Iyun',
  'Iyul',
  'Avgust',
  'Sentabr',
  'Oktabr',
  'Noyabr',
  'Dekabr',
];

/** Summa: mingliklar bo‘sh joy bilan. */
export function som(value: number): string {
  return `${String(Math.trunc(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} so‘m`;
}

/** Tashqi matn bir qatorda. */
function line(text: string | null | undefined, max = 120): string {
  const clean = String(text ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\s]+/g, ' ')
    .trim();
  if (!clean) return '—';
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/**
 * Sotuvchi daromad ma’lumotnomasi (A4) [taklif tarkib]: soliq agenti (platforma rekvizitlari), sotuvchi F.I.Sh. va
 * JShShIR, yil bo‘yicha oylik jadval (to‘lovlar soni, to‘langan, ushlangan 1%, kartaga), jami. Imzo va muhrsiz —
 * elektron ma’lumotnoma.
 */
export function statementPdf(
  s: TaxIncomeStatementResult,
  pinfl: string | null,
  generatedAt: string,
): Promise<Buffer> {
  const doc = registerPdfFonts(
    new PDFDocument({
      size: 'A4',
      margin: 48,
      info: {
        Title: `Daromad ma’lumotnomasi ${s.year}`,
        Author: line(s.payerName),
      },
    }),
  );
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const row = (label: string, value: string) =>
    doc
      .font(PDF_FONT.regular)
      .text(`${label}: `, { continued: true })
      .font(PDF_FONT.bold)
      .text(value);

  doc
    .font(PDF_FONT.bold)
    .fontSize(14)
    .text('DAROMAD VA USHLANGAN SOLIQ HAQIDA MA’LUMOTNOMA', {
      align: 'center',
    });
  doc
    .font(PDF_FONT.regular)
    .fontSize(10)
    .text(`${s.year}-yil · tayyorlandi ${generatedAt} (Toshkent vaqti)`, {
      align: 'center',
    });
  doc.moveDown().fontSize(10);
  row(
    'Soliq agenti (to‘lovchi)',
    `${line(s.payerName)}${s.payerTin ? `, STIR ${line(s.payerTin, 20)}` : ''}`,
  );
  row('Daromad oluvchi', `${line(s.fullName)} (sotuvchi ID ${s.affiliateId})`);
  row(
    'JShShIR',
    pinfl ?? (s.pinflLast4 ? `**********${line(s.pinflLast4, 4)}` : '—'),
  );
  row('Soliq stavkasi', `${TAX_PERCENT}% (o‘zini o‘zi band qilgan shaxs)`);
  doc.moveDown();

  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const cols = [
    { title: 'Oy', w: 0.22, right: false },
    { title: 'To‘lovlar', w: 0.12, right: true },
    { title: 'To‘langan', w: 0.22, right: true },
    { title: `Ushlangan ${TAX_PERCENT}%`, w: 0.22, right: true },
    { title: 'Kartaga', w: 0.22, right: true },
  ];
  const cells = (values: string[], bold = false) => {
    doc.font(bold ? PDF_FONT.bold : PDF_FONT.regular).fontSize(9.5);
    const y = doc.y;
    let x = left;
    cols.forEach((c, i) => {
      doc.text(values[i], x + 2, y, {
        width: width * c.w - 4,
        align: c.right ? 'right' : 'left',
        lineBreak: false,
      });
      x += width * c.w;
    });
    doc.y = y + 16;
    doc.x = left;
  };
  const rule = () => {
    doc
      .moveTo(left, doc.y - 3)
      .lineTo(left + width, doc.y - 3)
      .lineWidth(0.5)
      .stroke();
  };
  cells(
    cols.map((c) => c.title),
    true,
  );
  rule();
  if (!s.months.length) {
    doc
      .font(PDF_FONT.regular)
      .text(`${s.year}-yilda to‘lov bo‘lmagan.`, left, doc.y);
    doc.moveDown();
  }
  for (const m of s.months) {
    const [y, mo] = m.month.split('-');
    cells([
      `${MONTHS[Number(mo) - 1]} ${y}`,
      String(m.payments),
      som(m.gross),
      som(m.tax),
      som(m.net),
    ]);
  }
  rule();
  cells(
    [
      'Jami',
      String(s.totals.payments),
      som(s.totals.gross),
      som(s.totals.tax),
      som(s.totals.net),
    ],
    true,
  );
  doc
    .moveDown(2)
    .font(PDF_FONT.regular)
    .fontSize(8)
    .fillColor('#555555')
    .text(
      `Faqat «To‘landi» holatidagi pul yechish so‘rovlari; rad etilgan va qaytgan to‘lovlar kirmaydi. ` +
        `Soliq ${TAX_PERCENT}% to‘lov paytida ushlangan va soliq agenti tomonidan to‘lanadi. ` +
        `Elektron ma’lumotnoma — imzo va muhr talab qilinmaydi.`,
      left,
      doc.y,
      { width },
    );
  doc.end();
  return done;
}
