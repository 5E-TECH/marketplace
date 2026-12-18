import { BadRequestException, StreamableFile } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import {
  csvCell,
  PDF_FONT,
  registerPdfFonts,
  ReportExportFormat,
} from '@app/common';

/** Katak: matn, son yoki bo‘sh (null — ko‘rsatkich shu kesimda yo‘q yoki maxraj 0). */
export type ReportCell = string | number | null;

export interface ReportColumn {
  title: string;
  /** Son ustuni — CSV da xom son (formula himoyasisiz), PDF da o‘ngga tekislangan. */
  numeric?: boolean;
  /** PDF dagi nisbiy kenglik (sukut 1). */
  weight?: number;
}

/** Hisobot jadvali: ekrandagi qatorlar va oxirida jami (bo‘lsa). */
export interface ReportTable {
  /** Fayl nomi (kengaytmasiz, faqat ASCII). */
  fileName: string;
  /** PDF sarlavhasi va pastki yozuvi. */
  title: string;
  /** PDF dagi izoh qatorlari: davr, kesim, tayyorlangan vaqt. */
  notes: string[];
  columns: ReportColumn[];
  rows: ReportCell[][];
  total?: ReportCell[];
}

/** UTF-8 BOM: Excel faylni UTF-8 deb ochadi (lotin va kirill harflari buzilmaydi). */
const BOM = '\uFEFF';

/** PDF qatorlari chegarasi (sverka eksporti bilan bir xil [taklif]): oshsa — 400, CSV tanlanadi. */
export const REPORT_PDF_MAX_ROWS = 1_000;

/** Son: butun — o‘zicha, kasr — vergul bilan (o‘zbek/rus Excel; nuqta bilan sana bo‘lib ochilardi). */
function numberText(value: number): string {
  return Number.isInteger(value)
    ? String(value)
    : String(value).replace('.', ',');
}

function csvValue(value: ReportCell, numeric: boolean): string {
  if (value === null || value === undefined) return '';
  if (numeric && typeof value === 'number') return numberText(value);
  return csvCell(String(value));
}

/** CSV: UTF-8 BOM, «;», CRLF; birinchi qator — sarlavha, keyin qatorlar, oxirida jami. */
export function reportCsv(table: ReportTable): Buffer {
  const line = (cells: ReportCell[]) =>
    cells
      .map((cell, i) => csvValue(cell, !!table.columns[i]?.numeric))
      .join(';');
  const lines = [
    table.columns.map((c) => csvCell(c.title)).join(';'),
    ...table.rows.map(line),
    ...(table.total ? [line(table.total)] : []),
  ];
  return Buffer.from(`${BOM}${lines.join('\r\n')}\r\n`, 'utf8');
}

/** PDF dagi son: mingliklar bo‘sh joy bilan; yo‘q — «—». */
function pdfValue(value: ReportCell, numeric: boolean): string {
  if (value === null || value === undefined || value === '') return '—';
  if (numeric && typeof value === 'number')
    return Number.isInteger(value)
      ? String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
      : numberText(value);
  // matn bitta qatorga: qator ko‘chishi va boshqaruv belgilari — probel (sverka PDF dagi `pdfText` qoidasi)
  // eslint-disable-next-line no-control-regex
  return String(value).replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ');
}

/** Katakka sig‘maydigan matn «…» bilan qisqartiriladi (PDF da qator bir balandlikda qoladi). */
function fit(doc: PDFKit.PDFDocument, text: string, width: number): string {
  if (doc.widthOfString(text) <= width) return text;
  let end = text.length;
  while (end > 0 && doc.widthOfString(`${text.slice(0, end)}…`) > width) end--;
  return `${text.slice(0, end)}…`;
}

/** PDF: A4 albom, har betda ustun sarlavhasi, pastida «sarlavha · sahifa k/n». */
export function reportPdf(table: ReportTable): Promise<Buffer> {
  if (table.rows.length > REPORT_PDF_MAX_ROWS)
    throw new BadRequestException(
      `PDF uchun qatorlar ko‘p (${table.rows.length} > ${REPORT_PDF_MAX_ROWS}) — CSV ni tanlang yoki davrni qisqartiring`,
    );
  const doc = registerPdfFonts(
    new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 28,
      bufferPages: true,
    }),
  );
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const totalWeight = table.columns.reduce((s, c) => s + (c.weight ?? 1), 0);
  const widths = table.columns.map(
    (c) => (width * (c.weight ?? 1)) / totalWeight,
  );
  const PAD = 2;
  const ROW = 11;
  const bottom = () => doc.page.height - doc.page.margins.bottom - 4;

  doc.font(PDF_FONT.bold).fontSize(13).text(table.title, left, doc.y);
  doc.font(PDF_FONT.regular).fontSize(8.5).moveDown(0.3);
  for (const note of table.notes) doc.text(note);
  doc.moveDown(0.5);

  const header = () => {
    doc.font(PDF_FONT.bold).fontSize(6.5);
    const height =
      Math.max(
        ...table.columns.map((c, i) =>
          doc.heightOfString(c.title, { width: widths[i] - 2 * PAD }),
        ),
      ) +
      2 * PAD;
    const y = doc.y;
    let x = left;
    table.columns.forEach((c, i) => {
      doc.text(c.title, x + PAD, y + PAD, {
        width: widths[i] - 2 * PAD,
        align: c.numeric ? 'right' : 'left',
      });
      x += widths[i];
    });
    doc
      .moveTo(left, y + height)
      .lineTo(left + width, y + height)
      .lineWidth(0.5)
      .stroke();
    doc.y = y + height + 1;
  };
  const row = (cells: ReportCell[], bold = false) => {
    if (doc.y + ROW > bottom()) {
      doc.addPage();
      header();
    }
    doc.font(bold ? PDF_FONT.bold : PDF_FONT.regular).fontSize(7);
    const y = doc.y;
    let x = left;
    table.columns.forEach((c, i) => {
      const inner = widths[i] - 2 * PAD;
      doc.text(
        fit(doc, pdfValue(cells[i] ?? null, !!c.numeric), inner),
        x + PAD,
        y + 2,
        {
          width: inner,
          align: c.numeric ? 'right' : 'left',
          lineBreak: false,
        },
      );
      x += widths[i];
    });
    doc.y = y + ROW;
  };

  header();
  if (!table.rows.length) {
    doc
      .font(PDF_FONT.regular)
      .fontSize(8)
      .text('Ma’lumot yo‘q', left, doc.y + 2);
    doc.moveDown(0.5);
  }
  for (const cells of table.rows) row(cells);
  if (table.total) row(table.total, true);

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const margin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .font(PDF_FONT.regular)
      .fontSize(7.5)
      .text(
        `${table.title} · sahifa ${i - range.start + 1}/${range.count}`,
        left,
        doc.page.height - margin + 8,
        { width, lineBreak: false },
      );
    doc.page.margins.bottom = margin;
  }
  doc.end();
  return done;
}

/** Fayl javobi: CSV yoki PDF (biriktirma, keshlanmaydi — chaqiruvchi `Cache-Control` qo‘yadi). */
export async function reportFile(
  table: ReportTable,
  format: ReportExportFormat = ReportExportFormat.CSV,
): Promise<StreamableFile> {
  const pdf = format === ReportExportFormat.PDF;
  const buffer = pdf ? await reportPdf(table) : reportCsv(table);
  return new StreamableFile(buffer, {
    type: pdf ? 'application/pdf' : 'text/csv; charset=utf-8',
    disposition: `attachment; filename="${table.fileName}.${pdf ? 'pdf' : 'csv'}"`,
    length: buffer.length,
  });
}
