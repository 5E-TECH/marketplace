import PDFDocument from 'pdfkit';
import { PDF_FONT, plainText, registerPdfFonts } from '@app/common';

export interface SheetColumn {
  title: string;
  /** Kenglik ulushi (yig‘indisi 1). */
  w: number;
  right?: boolean;
}

/** Tashqi matn (nom, rekvizit) bir qatorda; bo‘sh — «—». */
export function pdfCell(text: string | null | undefined, max = 120): string {
  return plainText(text ?? '', max) || '—';
}

/** `2026-12-14` → `14.12.2026`; bo‘sh — «—». */
export function pdfDay(day: string | null | undefined): string {
  return day ? day.split('-').reverse().join('.') : '—';
}

/** Son: mingliklar bo‘sh joy bilan, manfiy — «−». */
export function pdfMoney(value: number): string {
  const abs = String(Math.abs(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return value < 0 ? `−${abs}` : abs;
}

const ROW = 15;

/**
 * BE-125: hujjat varag‘i (A4) — sarlavha, «nomi: qiymati» qatorlari, sahifalarga bo‘linadigan jadval, izoh. Shrift
 * DejaVu (boshqa PDF lar kabi). Yurist shakli kelgach faqat shu varaqni chaqiradigan shablonlar almashadi.
 */
export class PdfSheet {
  private readonly doc: PDFKit.PDFDocument;
  private readonly done: Promise<Buffer>;

  constructor(title: string) {
    this.doc = registerPdfFonts(
      new PDFDocument({ size: 'A4', margin: 40, info: { Title: title } }),
    );
    const chunks: Buffer[] = [];
    this.doc.on('data', (c: Buffer) => chunks.push(c));
    this.done = new Promise<Buffer>((resolve, reject) => {
      this.doc.on('end', () => resolve(Buffer.concat(chunks)));
      this.doc.on('error', reject);
    });
  }

  private get left(): number {
    return this.doc.page.margins.left;
  }

  private get width(): number {
    return this.doc.page.width - this.left - this.doc.page.margins.right;
  }

  /** Qolgan joy yetmasa — yangi sahifa. */
  private room(height: number): void {
    if (this.doc.y + height > this.doc.page.height - 40) this.doc.addPage();
    this.doc.x = this.left;
  }

  heading(text: string, notes: string[]): this {
    this.doc
      .font(PDF_FONT.bold)
      .fontSize(14)
      .text(text, this.left, this.doc.y, { width: this.width, align: 'center' })
      .font(PDF_FONT.regular)
      .fontSize(9);
    for (const note of notes)
      this.doc.text(note, { width: this.width, align: 'center' });
    this.doc.moveDown(0.7);
    return this;
  }

  section(text: string): this {
    // sarlavha jadvalning birinchi qatorlari bilan bir sahifada qolsin
    this.room(ROW * 5);
    this.doc
      .moveDown(0.5)
      .font(PDF_FONT.bold)
      .fontSize(10.5)
      .text(text, this.left, this.doc.y, { width: this.width })
      .moveDown(0.3);
    return this;
  }

  field(label: string, value: string, bold = true): this {
    this.room(ROW);
    this.doc
      .font(PDF_FONT.regular)
      .fontSize(9.5)
      .text(`${label}: `, this.left, this.doc.y, {
        width: this.width,
        continued: true,
      })
      .font(bold ? PDF_FONT.bold : PDF_FONT.regular)
      .text(value);
    return this;
  }

  /** Ko‘zga tashlanadigan ogohlantirish (vaqtinchalik, to‘liq emas, farq). */
  warning(text: string): this {
    this.room(ROW * 2);
    this.doc
      .font(PDF_FONT.bold)
      .fontSize(9)
      .fillColor('#b00020')
      .text(text, this.left, this.doc.y, { width: this.width })
      .fillColor('#000000')
      .moveDown(0.3);
    return this;
  }

  note(text: string): this {
    this.room(ROW * 2);
    this.doc
      .font(PDF_FONT.regular)
      .fontSize(8)
      .fillColor('#555555')
      .text(text, this.left, this.doc.y, { width: this.width })
      .fillColor('#000000')
      .moveDown(0.3);
    return this;
  }

  table(columns: SheetColumn[], rows: string[][], total?: string[]): this {
    const line = (cells: string[], bold: boolean) => {
      this.doc.font(bold ? PDF_FONT.bold : PDF_FONT.regular).fontSize(8.5);
      const y = this.doc.y;
      let x = this.left;
      columns.forEach((c, i) => {
        this.doc.text(cells[i] ?? '', x + 2, y, {
          width: this.width * c.w - 4,
          height: 11,
          align: c.right ? 'right' : 'left',
          lineBreak: false,
          ellipsis: true,
        });
        x += this.width * c.w;
      });
      this.doc.y = y + ROW;
      this.doc.x = this.left;
    };
    const rule = () =>
      this.doc
        .moveTo(this.left, this.doc.y - 3)
        .lineTo(this.left + this.width, this.doc.y - 3)
        .lineWidth(0.5)
        .stroke();
    const header = () => {
      line(
        columns.map((c) => c.title),
        true,
      );
      rule();
    };
    this.room(ROW * 3);
    header();
    /** Joy yetmasa — yangi sahifa, ustun sarlavhasi bilan. */
    const roomWithHeader = (height: number) => {
      const page = this.doc.page;
      this.room(height);
      if (this.doc.page !== page) header();
    };
    for (const row of rows) {
      roomWithHeader(ROW);
      line(row, false);
    }
    if (total) {
      roomWithHeader(ROW * 2);
      rule();
      line(total, true);
    }
    this.doc.moveDown(0.3);
    return this;
  }

  signatures(parties: string[]): this {
    this.room(ROW * 2 * parties.length + ROW);
    this.doc.moveDown(1.5).font(PDF_FONT.regular).fontSize(9.5);
    for (const party of parties)
      this.doc
        .text(`${party}: ____________________   M.O‘.`, this.left, this.doc.y, {
          width: this.width,
        })
        .moveDown();
    return this;
  }

  end(): Promise<Buffer> {
    this.doc.end();
    return this.done;
  }
}
