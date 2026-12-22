import { PDF_FONT, registerPdfFonts } from '@app/common';
import PDFDocument from 'pdfkit';
import { encodeCode128 } from './code128';

export interface SkuLabelData {
  /** Shtrix-kodga yoziladigan kod (yig‘ish skaneri taniydigan: shtrix-kod, bo‘lmasa SKU). */
  scanCode: string;
  sku: string;
  productName: string;
  variantName: string | null;
  cell: string | null;
}

export interface SkuLabelOptions {
  widthMm: number;
  heightMm: number;
  copies: number;
}

const PT_PER_MM = 72 / 25.4;
/** Termo printer nuqtasi (203 dpi) — modul kengligi shunga karrali, chiziqlar xira chiqmasin. */
const DOT_MM = 25.4 / 203;
/** Code128 sokin zonasi — har tomondan 10 modul. */
const QUIET_MODULES = 10;

/**
 * BE-59 (OMB-2): o‘zimizning SKU yorlig‘i — posilka yorlig‘i (C1.45) uslubida: ramka, DejaVu shrift, termo o‘lcham
 * (sukut 100×60 mm, ega qarori). Tepada — nom, o‘rtada — Code128 va uning matni, pastda — SKU va yacheyka.
 * Har nusxa — alohida bet.
 */
export async function renderSkuLabel(
  data: SkuLabelData,
  options: SkuLabelOptions,
): Promise<Buffer> {
  const width = options.widthMm * PT_PER_MM;
  const height = options.heightMm * PT_PER_MM;
  const margin = 2.5 * PT_PER_MM;
  const barcode = encodeCode128(data.scanCode);
  const doc = registerPdfFonts(
    new PDFDocument({
      size: [width, height],
      margin: 0,
      autoFirstPage: false,
      compress: false,
      info: { Title: `SKU yorlig‘i ${data.sku}` },
    }),
  );
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const completed = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const inner = width - margin * 2;
  // modul kengligi: sig‘adigan eng katta, printer nuqtasiga karrali (kamida bitta nuqta)
  const fit = inner / PT_PER_MM / (barcode.modules + QUIET_MODULES * 2);
  const moduleMm = Math.max(DOT_MM, Math.floor(fit / DOT_MM) * DOT_MM);
  const module = moduleMm * PT_PER_MM;
  const barsWidth = barcode.modules * module;
  const name = [data.productName, data.variantName].filter(Boolean).join(' · ');

  const header = Math.min(height * 0.26, 16 * PT_PER_MM);
  const footer = Math.min(height * 0.22, 12 * PT_PER_MM);
  const barTop = margin + header;
  const barHeight = Math.max(6 * PT_PER_MM, height - barTop - footer - 12);

  for (let copy = 0; copy < options.copies; copy++) {
    doc.addPage({ size: [width, height], margin: 0 });
    doc
      .lineWidth(0.7)
      .rect(3, 3, width - 6, height - 6)
      .stroke();
    doc
      .font(PDF_FONT.bold)
      .fontSize(Math.min(10, header / 2.6))
      .text(name || '—', margin + 2, margin + 1, {
        width: inner - 4,
        height: header - 2,
        ellipsis: true,
      });

    let x = margin + (inner - barsWidth) / 2;
    barcode.widths.forEach((bar, index) => {
      if (index % 2 === 0) doc.rect(x, barTop, bar * module, barHeight);
      x += bar * module;
    });
    doc.fill('black');
    doc
      .font(PDF_FONT.regular)
      .fontSize(8)
      .text(data.scanCode, margin, barTop + barHeight + 1.5, {
        width: inner,
        align: 'center',
        height: 10,
        lineBreak: false,
        ellipsis: true,
      });

    const footerTop = height - margin - footer;
    doc
      .moveTo(margin, footerTop)
      .lineTo(width - margin, footerTop)
      .stroke();
    const half = inner / 2;
    doc
      .font(PDF_FONT.bold)
      .fontSize(5.5)
      .text('SKU', margin + 2, footerTop + 2, { lineBreak: false })
      .text('YACHEYKA', margin + half, footerTop + 2, {
        width: half - 2,
        align: 'right',
        lineBreak: false,
      });
    const valueSize = Math.min(14, footer / 2.2);
    doc
      .font(PDF_FONT.bold)
      .fontSize(Math.min(9, valueSize))
      .text(data.sku, margin + 2, footerTop + 10, {
        width: half - 4,
        height: valueSize + 2,
        lineBreak: false,
        ellipsis: true,
      });
    doc
      .fontSize(valueSize)
      .text(data.cell ?? '—', margin + half, footerTop + 8, {
        width: half - 2,
        align: 'right',
        height: valueSize + 2,
        lineBreak: false,
        ellipsis: true,
      });
  }
  doc.end();
  return completed;
}
