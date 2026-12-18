import { ClientProxy } from '@nestjs/microservices';
import PDFDocument from 'pdfkit';
import {
  normaliseScanCode,
  PDF_FONT,
  plainText,
  registerPdfFonts,
  sendRpc,
  UserNamesClient,
  WHOLESALER_RETURN_OBJECTION_MAX,
  WholesalerReturnActDto,
  wholesalerReturnActFileName,
  WholesalerReturnActStatus,
  wholesalerFallbackName,
  WholesalerReturnLineDto,
  WholesalerReturnLineSource,
} from '@app/common';
import { PdfFile } from './inbound.service';
import {
  dmy,
  keepTogether,
  pageFooters,
  staffLabels,
  tashkentDateTime,
} from './pdf-text';

/*
 * BE-57 (§5, R15): «Tovarni optovikka topshirish akti» (OT-…) PDF — qabul va brak aktlari uslubida (BE-17): DejaVu
 * (`registerPdfFonts`), qatorlar jadvali, jami, vakil e’tirozi, ikki imzo va har betda «k / n bet». Imzo kutayotgan
 * aktda vakil F.I.Sh. va ishonchnoma — bo‘sh chiziq (qo‘lda yoziladi), topshirilganda — yozilgani. Erkin matn
 * `plainText` dan o‘tadi (NEL va boshqaruv belgilari qator ko‘chirmaydi). Xodim — «Jasur T., omborchi», topilmasa «—»
 * (hech qachon `#ID` emas). Optovik rekvizitlari — katalogdan (`catalog.wholesaler.admin-get`); javob bo‘lmasa
 * `Optovik #<id>` va «—». Bu funksiya tranzaksiyadan TASHQARIDA chaqiriladi (RPC lar bor).
 */

const BLANK = '________________';
const PLATFORM = 'Elchi Marketplace';

const REASON: Record<WholesalerReturnLineSource, string> = {
  [WholesalerReturnLineSource.INBOUND]: 'Brak (qabul)',
  [WholesalerReturnLineSource.RETURN]: 'Brak (qaytgan)',
  [WholesalerReturnLineSource.LOT_RETURN]: 'Qaytarib olish',
};

/** Katalog: optovik rekvizitlari (qabul akti PDF i bilan bir manba). */
interface WholesalerRequisites {
  name: string | null;
  tin: string | null;
  contractNumber: string | null;
  contractDate: string | null;
}

export interface WholesalerReturnPdfDeps {
  catalog?: ClientProxy;
  names?: UserNamesClient;
}

/** Katalog javob bermasa yoki xato bersa (sinxron ham) — null (PDF baribir chiqadi). */
async function requisitesOf(
  catalog: ClientProxy | undefined,
  wholesalerId: string,
): Promise<WholesalerRequisites | null> {
  if (!catalog) return null;
  try {
    return await sendRpc<WholesalerRequisites>(
      catalog,
      { cmd: 'catalog.wholesaler.admin-get' },
      { id: wholesalerId },
    );
  } catch {
    return null;
  }
}

/** Jadvaldagi kod: shtrix-kod (skan kodi) va SKU; skan kodi SKU ning o‘zi bo‘lsa — faqat SKU. */
function codeOf(line: WholesalerReturnLineDto): string {
  const sku = plainText(line.sku, 100);
  const code = plainText(line.barcode, 100);
  if (!sku) return code || '—';
  return code && code !== normaliseScanCode(sku) ? `${code} / ${sku}` : sku;
}

/** OT-akt PDF (ombor va optovik kabineti — bir xil hujjat). */
export async function wholesalerReturnActPdf(
  act: WholesalerReturnActDto,
  deps: WholesalerReturnPdfDeps,
): Promise<PdfFile> {
  const [wholesaler, staff] = await Promise.all([
    requisitesOf(deps.catalog, act.wholesalerId),
    staffLabels(deps.names, [act.createdById, act.handedById]),
  ]);
  const creator = staff(act.createdById);
  const giver = act.handedById ? staff(act.handedById) : creator;
  const handed = act.status === WholesalerReturnActStatus.HANDED;
  const createdAt = tashkentDateTime(act.createdAt);

  const doc = registerPdfFonts(
    new PDFDocument({
      size: 'A4',
      margin: 40,
      compress: false,
      bufferPages: true,
      info: { Title: `Optovikka topshirish akti ${act.number}` },
    }),
  );
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const completed = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const name =
    plainText(wholesaler?.name ?? '', 255) ||
    wholesalerFallbackName(act.wholesalerId);
  const tin = plainText(wholesaler?.tin ?? '', 32) || '—';
  const contract = plainText(wholesaler?.contractNumber ?? '', 64) || '—';
  const contractDate = wholesaler?.contractDate
    ? dmy(plainText(wholesaler.contractDate, 32))
    : null;

  doc
    .font(PDF_FONT.bold)
    .fontSize(14)
    .text(`Tovarni optovikka topshirish akti No ${act.number}`);
  doc
    .font(PDF_FONT.regular)
    .fontSize(10)
    .text(
      handed && act.handedAt
        ? `Topshirildi: ${tashkentDateTime(act.handedAt)}`
        : 'Imzo kutilmoqda',
    )
    .moveDown(0.5)
    .text(`Optovik (komitent): ${name}, STIR ${tin}`)
    .text(`Komissioner (platforma): ${PLATFORM}`)
    .text(
      `Asos: komissiya shartnomasi № ${contract}${contractDate ? `, ${contractDate}` : ''}`,
    )
    .text(`Tuzildi: ${createdAt} · Tuzdi: ${creator.label}`)
    .text('Ikki nusxada tuziladi — biri optovikka, biri omborga.')
    .moveDown();

  doc
    .font(PDF_FONT.bold)
    .fontSize(8)
    .text('No  Mahsulot | Shtrix-kod / SKU | Partiya | Asos | Sabab | Soni');
  doc.font(PDF_FONT.regular).fontSize(8);
  act.lines.forEach((line, index) => {
    doc.text(
      `${index + 1}.  ${plainText(line.productName, 255) || '—'} | ${codeOf(line)} | ${
        line.lot ? plainText(line.lot, 100) : '—'
      } | ${plainText(line.basis, 32)} | ${REASON[line.source] ?? '—'} | ${line.quantity}`,
    );
  });
  doc
    .moveDown()
    .font(PDF_FONT.bold)
    .text(
      `Jami: ${act.totalQuantity} dona (brak ${act.defectQuantity}, qaytarib olish ${act.lotReturnQuantity})`,
    )
    .font(PDF_FONT.regular);

  const objection = act.objection
    ? plainText(act.objection, WHOLESALER_RETURN_OBJECTION_MAX)
    : '';
  if (objection)
    doc.moveDown().fontSize(10).text(`Vakil e’tirozi: ${objection}`);

  // imzolar bitta betda
  keepTogether(doc, 150);
  const representative = act.representative
    ? plainText(act.representative, 120)
    : '';
  const proxyNo = act.proxyNo ? plainText(act.proxyNo, 60) : '';
  doc
    .fontSize(10)
    .moveDown(2)
    .text(`Topshirdi — ombor: ${giver.label}   ${BLANK}   Muhr o‘rni`)
    .moveDown()
    .text(
      `Qabul qildi — optovik vakili (F.I.Sh.): ${(handed && representative) || BLANK}`,
    )
    .text(`Ishonchnoma №: ${(handed && proxyNo) || BLANK}   Imzo: ${BLANK}`);
  pageFooters(doc, (page, count) => [
    `Optovikka topshirish akti ${act.number} · ${page} / ${count} bet`,
    `Tuzildi ${createdAt} · ${creator.short}`,
  ]);
  doc.end();
  const pdf = await completed;
  return {
    fileName: wholesalerReturnActFileName(act.number),
    contentType: 'application/pdf',
    base64: pdf.toString('base64'),
  };
}
