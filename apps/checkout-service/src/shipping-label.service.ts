import { PDF_FONT, registerPdfFonts } from '@app/common';
import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

export interface ShippingLabelData {
  sellerOrderId: string;
  salesOrderId: string;
  shipmentId: string;
  qrCodeToken: string;
  /** Jo'natuvchi do'kon nomi. */
  senderName: string;
  buyerName: string;
  buyerPhone: string;
  regionName?: string | null;
  districtName?: string | null;
  deliveryAddress: string;
  codAmount: number;
  items: Array<{ productName: string; quantity: number }>;
  /** BE-95: bo‘lingan buyurtmada posilka tartib raqami va soni — yorliqda «1/2»; bo‘linmaganda yo‘q. */
  parcelSeq?: number;
  parcelCount?: number;
}

/** BE-19: topshirish akti PDF ma’lumoti. */
export interface HandoverActPdfData {
  id: string;
  /** Toshkent vaqti, matn. */
  createdAt: string;
  /** Aktni tuzgan omborchi: «Jasur T., omborchi»; bo‘lmasa — bo‘sh chiziq. */
  createdByLabel?: string | null;
  items: Array<{
    orderNumber: string;
    shipmentId: string;
    qrCodeToken: string;
  }>;
}

/**
 * BE-25 (FE-23 §9): topshirish aktidan optovik ko‘chirmasi — faqat shu optovik qatorlari (buyurtma, Elchi posilkasi,
 * mahsulot, soni); QR (skan tokeni) va boshqa optovik tovari yo‘q.
 */
export interface HandoverExtractPdfData {
  /** `T-0042`. */
  number: string;
  /** Toshkent vaqti, matn. */
  createdAt: string;
  createdByLabel?: string | null;
  lines: Array<{
    orderNumber: string;
    shipmentId: string;
    productName: string;
    sku: string | null;
    quantity: number;
  }>;
}

/** Partiyada chiqmay qolgan yorliq va sababi — butun PDF yiqilmaydi. */
export interface SkippedShippingLabel {
  orderId: string;
  sellerOrderId?: string;
  reason: string;
}

export interface ShippingLabelDocument {
  fileName: string;
  contentType: 'application/pdf';
  base64: string;
  /** Partiyada chiqmay qolganlar (gateway `X-Labels-Skipped` ga yozadi). */
  skipped?: SkippedShippingLabel[];
}

/**
 * 100x60 mm ga sig'adigan mahsulot satrlari. Qolganlari "+ yana N ta" bo'lib
 * chiqadi — to'liq tarkib Elchi tizimida va buyurtma tafsilotida bor.
 */
export const LABEL_MAX_ITEMS = 4;

/** C1.45 — Gainscha GS-2408D uchun 100x60 mm Elchi shipment yorlig‘i. */
@Injectable()
export class ShippingLabelService {
  async generate(data: ShippingLabelData): Promise<ShippingLabelDocument> {
    const pdf = await this.renderBatch([data]);
    return {
      fileName: `shipment-${data.shipmentId}.pdf`,
      contentType: 'application/pdf',
      base64: pdf.toString('base64'),
    };
  }

  async generateBatch(
    labels: ShippingLabelData[],
    skipped: SkippedShippingLabel[] = [],
  ): Promise<ShippingLabelDocument> {
    if (labels.length === 0) {
      throw new Error('Kamida bitta yorliq kerak');
    }
    const pdf = await this.renderBatch(labels);
    return {
      fileName: `shipments-${labels.length}.pdf`,
      contentType: 'application/pdf',
      base64: pdf.toString('base64'),
      ...(skipped.length ? { skipped } : {}),
    };
  }

  /**
   * BE-19 (OMB-5): Elchi’ga topshirish akti — A4: raqam, sana, posilkalar soni va ro‘yxati, imzo joylari.
   * Aktdagi son = ro‘yxatdagi posilkalar (TC4).
   */
  async generateHandoverAct(
    act: HandoverActPdfData,
  ): Promise<ShippingLabelDocument> {
    const doc = registerPdfFonts(
      new PDFDocument({
        size: 'A4',
        margin: 40,
        compress: false,
        info: { Title: `Elchi topshirish akti #${act.id}` },
      }),
    );
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    const completed = new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    doc
      .font(PDF_FONT.bold)
      .fontSize(14)
      .text(`Elchi Pochtaga topshirish akti No ${act.id}`);
    doc
      .font(PDF_FONT.regular)
      .fontSize(10)
      .text(`Sana: ${act.createdAt}`)
      .text(`Posilkalar soni: ${act.items.length}`)
      .moveDown();
    doc
      .font(PDF_FONT.bold)
      .fontSize(9)
      .text('No   Buyurtma   Elchi posilka   QR');
    doc.font(PDF_FONT.regular).fontSize(9);
    act.items.forEach((item, index) => {
      doc.text(
        `${index + 1}.   ${item.orderNumber}   ${item.shipmentId}   ${item.qrCodeToken}`,
      );
    });
    doc
      .moveDown(2)
      .text(
        `Topshirdi (ombor): ${act.createdByLabel ? `${act.createdByLabel}   ` : ''}____________________`,
      )
      .moveDown()
      .text('Qabul qildi (Elchi kuryeri): ____________________');
    doc.end();
    const pdf = await completed;
    return {
      fileName: `handover-act-${act.id}.pdf`,
      contentType: 'application/pdf',
      base64: pdf.toString('base64'),
    };
  }

  /**
   * BE-25 (FE-23 §9): optovik kabinetidagi `T-…` — topshirish aktining shu optovikka tegishli qismi (akt bilan bir xil
   * A4 ko‘rinish va shrift). Imzo joyi yo‘q: imzolangan asl akt omborda.
   */
  async generateHandoverExtract(
    data: HandoverExtractPdfData,
  ): Promise<ShippingLabelDocument> {
    const doc = registerPdfFonts(
      new PDFDocument({
        size: 'A4',
        margin: 40,
        compress: false,
        info: { Title: `Elchi topshirish akti ${data.number} — ko‘chirma` },
      }),
    );
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    const completed = new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    const parcels = new Set(data.lines.map((line) => line.orderNumber)).size;
    const quantity = data.lines.reduce(
      (total, line) => total + line.quantity,
      0,
    );
    doc
      .font(PDF_FONT.bold)
      .fontSize(14)
      .text(`Elchi Pochtaga topshirish akti ${data.number} — ko‘chirma`);
    doc
      .font(PDF_FONT.regular)
      .fontSize(10)
      .text(`Sana: ${data.createdAt}`)
      .text(`Posilkalar: ${parcels} · Tovar: ${quantity} dona`)
      .text('Aktdagi faqat sizning tovaringiz ko‘rsatilgan.')
      .moveDown();
    doc
      .font(PDF_FONT.bold)
      .fontSize(9)
      .text('No   Buyurtma   Elchi posilka   Mahsulot | SKU | Soni');
    doc.font(PDF_FONT.regular).fontSize(9);
    data.lines.forEach((line, index) => {
      doc.text(
        `${index + 1}.   ${line.orderNumber}   ${line.shipmentId}   ${line.productName} | ${line.sku ?? '—'} | ${line.quantity}`,
      );
    });
    doc
      .moveDown(2)
      .text(`Topshirdi (ombor): ${data.createdByLabel ?? '—'}`)
      .text('Qabul qildi: Elchi kuryeri');
    doc.end();
    const pdf = await completed;
    return {
      fileName: `topshirish-akti_${data.number}.pdf`,
      contentType: 'application/pdf',
      base64: pdf.toString('base64'),
    };
  }

  private async renderBatch(labels: ShippingLabelData[]): Promise<Buffer> {
    // 1 mm = 2.83465 pt; Elchi termal printer standarti 100x60 mm landscape.
    const width = 283.465;
    const height = 170.079;
    const margin = 6;
    const qrCodes = await Promise.all(
      labels.map((data) =>
        QRCode.toBuffer(data.qrCodeToken, {
          type: 'png',
          errorCorrectionLevel: 'M',
          margin: 1,
          width: 220,
        }),
      ),
    );
    const doc = registerPdfFonts(
      new PDFDocument({
        size: [width, height],
        margin,
        compress: false,
        info: {
          Title: `Elchi shipment labels (${labels.length})`,
          Subject: 'Marketplace seller order labels',
        },
      }),
    );
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    const completed = new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });

    labels.forEach((data, index) => {
      if (index > 0) doc.addPage({ size: [width, height], margin });
      this.drawPage(doc, data, qrCodes[index], width, height, margin);
    });

    doc.end();
    return completed;
  }

  private drawPage(
    doc: PDFKit.PDFDocument,
    data: ShippingLabelData,
    qr: Buffer,
    width: number,
    height: number,
    margin: number,
  ): void {
    const leftWidth = 80;
    const rightX = margin + leftWidth + 5;
    const rightWidth = width - rightX - margin;

    doc
      .lineWidth(0.7)
      .rect(3, 3, width - 6, height - 6)
      .stroke();
    doc
      .moveTo(rightX - 3, margin)
      .lineTo(rightX - 3, height - margin)
      .stroke();

    // Chap panel: brend, skanerlanadigan QR va identifikatorlar.
    doc.font(PDF_FONT.bold).fontSize(13).text('ELCHI', margin, 7, {
      width: leftWidth,
      align: 'center',
      lineBreak: false,
    });
    doc.image(qr, margin + 9, 24, { width: 62, height: 62 });
    doc
      .font(PDF_FONT.bold)
      .fontSize(6.5)
      .text(`Shipment: ${data.shipmentId}`, margin, 90, {
        width: leftWidth,
        align: 'center',
        height: 9,
        ellipsis: true,
        lineBreak: false,
      })
      .text(`Order: ${data.salesOrderId}/${data.sellerOrderId}`, margin, 101, {
        width: leftWidth,
        align: 'center',
        height: 9,
        ellipsis: true,
        lineBreak: false,
      });
    doc
      .font(PDF_FONT.regular)
      .fontSize(4.5)
      .text(data.qrCodeToken, margin, 113, {
        width: leftWidth,
        height: 20,
        align: 'center',
        ellipsis: true,
      });
    doc.font(PDF_FONT.bold).fontSize(5).text("JO'NATUVCHI", margin, 137, {
      width: leftWidth,
      align: 'center',
      lineBreak: false,
    });
    doc.fontSize(7).text(data.senderName || '-', margin, 145, {
      width: leftWidth,
      height: 17,
      align: 'center',
      ellipsis: true,
    });

    // O‘ng panel: qabul qiluvchi va manzil.
    doc.font(PDF_FONT.bold).fontSize(6).text('QABUL QILUVCHI', rightX, 7, {
      lineBreak: false,
    });
    // BE-95: bo‘lingan buyurtma — «POSILKA 1/2» (buyurtma raqami ikkala yorliqda bir xil)
    if ((data.parcelCount ?? 1) > 1)
      doc
        .fontSize(9)
        .text(`POSILKA ${data.parcelSeq ?? 1}/${data.parcelCount}`, rightX, 5, {
          width: rightWidth,
          align: 'right',
          lineBreak: false,
        });
    doc.fontSize(10).text(data.buyerName || 'Mijoz', rightX, 16, {
      width: rightWidth,
      height: 13,
      ellipsis: true,
      lineBreak: false,
    });
    doc
      .font(PDF_FONT.regular)
      .fontSize(8)
      .text(data.buyerPhone || '-', rightX, 31, {
        width: rightWidth,
        height: 10,
        ellipsis: true,
        lineBreak: false,
      });
    const area = [data.regionName, data.districtName]
      .filter(Boolean)
      .join(', ');
    doc
      .font(PDF_FONT.bold)
      .fontSize(7)
      .text(area || '-', rightX, 42, {
        width: rightWidth,
        height: 9,
        ellipsis: true,
        lineBreak: false,
      });
    doc
      .font(PDF_FONT.regular)
      .fontSize(6)
      .text(data.deliveryAddress || '-', rightX, 51, {
        width: rightWidth,
        height: 14,
        ellipsis: true,
      });

    doc
      .moveTo(rightX, 66)
      .lineTo(width - margin, 66)
      .stroke();
    doc.font(PDF_FONT.bold).fontSize(6).text('MAHSULOTLAR', rightX, 70, {
      lineBreak: false,
    });
    const visibleItems = data.items.slice(0, LABEL_MAX_ITEMS);
    let itemY = 80;
    for (const item of visibleItems) {
      doc
        .font(PDF_FONT.regular)
        .fontSize(6.5)
        .text(`${item.quantity} x ${item.productName}`, rightX, itemY, {
          width: rightWidth,
          height: 9,
          ellipsis: true,
          lineBreak: false,
        });
      itemY += 10;
    }
    if (data.items.length > visibleItems.length) {
      doc
        .fontSize(6)
        .text(
          `+ yana ${data.items.length - visibleItems.length} ta pozitsiya`,
          rightX,
          120,
          { width: rightWidth, height: 8, lineBreak: false },
        );
    }

    doc
      .moveTo(rightX, 131)
      .lineTo(width - margin, 131)
      .stroke();
    doc
      .font(PDF_FONT.bold)
      .fontSize(7)
      .text('OLINADIGAN SUMMA (COD)', rightX, 135, {
        width: rightWidth,
        height: 9,
        lineBreak: false,
      });
    doc.fontSize(12).text(this.money(data.codAmount), rightX, 147, {
      width: rightWidth,
      align: 'right',
      height: 15,
      lineBreak: false,
    });
  }

  private money(amount: number): string {
    return `${new Intl.NumberFormat('uz-UZ', {
      maximumFractionDigits: 0,
    }).format(amount)} UZS`;
  }
}
