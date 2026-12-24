import PDFDocument from 'pdfkit';
import {
  PDF_FONT,
  registerPdfFonts,
  ReturnReceiptDto,
  ReturnReceiptStatus,
} from '@app/common';
import { ShippingLabelDocument } from './shipping-label.service';

/** Toshkent vaqti hujjat ko‘rinishida: `DD.MM.YYYY, HH:MM`. */
function tashkentDateTime(value: string): string {
  const [day, time] = new Date(value)
    .toLocaleString('sv-SE', { timeZone: 'Asia/Tashkent' })
    .slice(0, 16)
    .split(' ');
  return `${day.split('-').reverse().join('.')}, ${time}`;
}

const STATUS_LABEL: Record<ReturnReceiptStatus, string> = {
  [ReturnReceiptStatus.OPEN]: 'Ochiq (qabul davom etmoqda)',
  [ReturnReceiptStatus.DONE]: 'Yakunlandi',
  [ReturnReceiptStatus.SHORT]: 'Yakunlandi — yetishmovchilik bilan',
  [ReturnReceiptStatus.CANCELLED]: 'Bekor qilingan',
};

/**
 * BE-25 (FE-18 §4, `hujjat-qaytgan-qabul`): qaytgan posilkalarni qabul qilish akti — 2 nusxa (ombor va Elchi kuryeri),
 * har nusxa yangi betda, ikki imzo joyi bilan.
 */
export async function returnReceiptPdf(
  receipt: ReturnReceiptDto,
): Promise<ShippingLabelDocument> {
  const doc = registerPdfFonts(
    new PDFDocument({
      size: 'A4',
      margin: 40,
      compress: false,
      info: { Title: `Qaytgan posilkalarni qabul qilish akti ${receipt.id}` },
    }),
  );
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const completed = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  ['1-nusxa — ombor uchun', '2-nusxa — Elchi kuryeri uchun'].forEach(
    (copy, index) => {
      if (index) doc.addPage();
      doc
        .font(PDF_FONT.bold)
        .fontSize(14)
        .text(`Qaytgan posilkalarni qabul qilish akti ${receipt.id}`);
      doc
        .font(PDF_FONT.regular)
        .fontSize(10)
        .text(copy)
        .text(`Kuryer keldi: ${tashkentDateTime(receipt.arrivedAt)}`)
        .text(`Elchi ro‘yxati: ${receipt.elchiListNo ?? '—'}`)
        .text(`Holat: ${STATUS_LABEL[receipt.status]}`)
        .text(
          `Qabul qilindi: ${receipt.lines.length} ta posilka${
            receipt.expectedCount !== null
              ? ` (kuryer ro‘yxatida ${receipt.expectedCount} ta)`
              : ''
          }`,
        )
        .moveDown();
      doc
        .font(PDF_FONT.bold)
        .fontSize(9)
        .text('No   Buyurtma   Elchi posilka   Mahsulot   Qabul vaqti');
      doc.font(PDF_FONT.regular).fontSize(9);
      receipt.lines.forEach((line, row) => {
        doc.text(
          `${row + 1}.   L-${line.orderId}   ${line.shipmentId ?? '—'}   ${line.productName}   ${tashkentDateTime(line.scannedAt)}`,
        );
      });
      if (receipt.courierNote)
        doc.moveDown().text(`Kuryer izohi: ${receipt.courierNote}`);
      doc
        .moveDown(2)
        .text(
          `Qabul qildi (ombor): ${receipt.createdBy ? `${receipt.createdBy}   ` : ''}____________________`,
        )
        .moveDown()
        .text('Topshirdi (Elchi kuryeri, F.I.Sh.): ____________________');
    },
  );
  doc.end();
  const pdf = await completed;
  return {
    fileName: `qaytgan-qabul-akti_${receipt.id}.pdf`,
    contentType: 'application/pdf',
    base64: pdf.toString('base64'),
  };
}
