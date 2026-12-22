import PDFDocument from 'pdfkit';
import {
  OperatorBonusReportDto,
  OperatorBonusReportRowDto,
  PDF_FONT,
  registerPdfFonts,
} from '@app/common';

/** Summa: mingliklar bo‘sh joy bilan, manfiy — «−» («−5 000 so‘m»). */
export function bonusSom(value: number): string {
  const n = Math.trunc(Number(value) || 0);
  const abs = String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${n < 0 ? '−' : ''}${abs} so‘m`;
}

/** Tashqi matn (operator ismi) bir qatorda, uzuni «…» bilan. */
function cell(text: string | null | undefined, max = 60): string {
  const clean = String(text ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\s]+/g, ' ')
    .trim();
  if (!clean) return '—';
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** `2026-12-01` → `01.12.2026`. */
function dmy(date: string): string {
  const [y, m, d] = String(date).split('-');
  return d && m && y ? `${d}.${m}.${y}` : String(date);
}

const COLUMNS: Array<{
  title: string;
  w: number;
  right: boolean;
  value: (r: OperatorBonusReportRowDto, i: number) => string;
}> = [
  { title: '№', w: 0.04, right: true, value: (_r, i) => String(i + 1) },
  {
    title: 'Operator',
    w: 0.24,
    right: false,
    value: (r) =>
      `${cell(r.operatorName, 30)}${r.operatorId ? ` (ID ${cell(r.operatorId, 20)})` : ''}`,
  },
  { title: 'Sotuvlar', w: 0.06, right: true, value: (r) => String(r.sales) },
  {
    title: 'Sotuv bonusi',
    w: 0.11,
    right: true,
    value: (r) => bonusSom(r.salesBonusEarned),
  },
  { title: 'Upsell', w: 0.05, right: true, value: (r) => String(r.upsells) },
  {
    title: 'Upsell bonusi',
    w: 0.11,
    right: true,
    value: (r) => bonusSom(r.upsellBonusEarned),
  },
  {
    title: 'Bekor',
    w: 0.06,
    right: true,
    value: (r) => String(r.cancelledCount),
  },
  {
    title: 'Bekor qilingan',
    w: 0.11,
    right: true,
    value: (r) => (r.cancelled ? `−${bonusSom(r.cancelled)}` : bonusSom(0)),
  },
  {
    title: 'Jami to‘lanadi',
    w: 0.12,
    right: true,
    value: (r) => bonusSom(r.total),
  },
  { title: 'Imzo', w: 0.1, right: true, value: () => '______________' },
];

/**
 * BE-124 (TZ 2.5-5, 5-bo‘lim 14-qoida, №284): operator bonus vedomosti (A4 albom) — BE-51 oylik hisobotining
 * (`GET /admin/finance/operator-bonuses`) o‘zi: qatorlar `items`, oxirgi qator `totals` (qayta hisoblanmaydi — jami API
 * jami bilan bir xil, TC2). Shrift DejaVu (boshqa PDF lar kabi). [taklif] Har qatorda «Imzo» katagi va pastda
 * tuzuvchi/tasdiqlovchi imzo joyi — qog‘ozda tarqatish uchun.
 */
export function operatorBonusPdf(
  r: OperatorBonusReportDto,
  generatedAt: string,
): Promise<Buffer> {
  const doc = registerPdfFonts(
    new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 36,
      info: { Title: `Operator bonus vedomosti ${r.month}` },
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
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const ROW = 18;

  const cells = (values: string[], bold = false) => {
    doc.font(bold ? PDF_FONT.bold : PDF_FONT.regular).fontSize(8.5);
    const y = doc.y;
    let x = left;
    COLUMNS.forEach((c, i) => {
      doc.text(values[i] ?? '', x + 2, y, {
        width: width * c.w - 4,
        align: c.right ? 'right' : 'left',
        height: 11,
        lineBreak: false,
        ellipsis: true,
      });
      x += width * c.w;
    });
    doc.y = y + ROW;
    doc.x = left;
  };
  const rule = () =>
    doc
      .moveTo(left, doc.y - 4)
      .lineTo(left + width, doc.y - 4)
      .lineWidth(0.5)
      .stroke();
  const header = () => {
    cells(
      COLUMNS.map((c) => c.title),
      true,
    );
    rule();
  };

  doc
    .font(PDF_FONT.bold)
    .fontSize(14)
    .text('OPERATORLAR BONUS VEDOMOSTI', { align: 'center' });
  doc
    .font(PDF_FONT.regular)
    .fontSize(10)
    .text(
      `${r.month} · davr ${dmy(r.from)} – ${dmy(r.to)} · ${r.closed ? 'oy yopilgan' : 'oy hali tugamagan (raqamlar o‘zgarishi mumkin)'}`,
      { align: 'center' },
    )
    .text(`Tayyorlandi: ${generatedAt} (Toshkent vaqti)`, { align: 'center' });
  doc.moveDown();
  doc.x = left;
  header();

  r.items.forEach((item, i) => {
    if (doc.y + ROW > bottom() - ROW) {
      doc.addPage();
      header();
    }
    cells(COLUMNS.map((c) => c.value(item, i)));
  });
  if (!r.items.length) {
    doc
      .font(PDF_FONT.regular)
      .fontSize(9)
      .text(`${r.month} da bonus yozilmagan.`, left, doc.y);
    doc.y += 6;
  }
  if (doc.y + ROW * 6 > bottom()) doc.addPage();
  rule();
  const totals = COLUMNS.map((c) => c.value(r.totals, 0));
  totals[0] = '';
  totals[1] = 'Jami';
  totals[COLUMNS.length - 1] = '';
  cells(totals, true);

  doc
    .moveDown()
    .font(PDF_FONT.regular)
    .fontSize(8)
    .fillColor('#555555')
    .text(
      'Sotuv bonusi — buyurtmani tasdiqlagan operatorga (14-qoida), upsell bonusi — BE-45. Bonus mijoz buyurtmani ' +
        'birinchi marta olgan oyda yoziladi; qaytarish yoki firibgarlik qarori bilan bekor qilingani — bekor qilingan ' +
        'oyda ayiriladi. Manfiy jami keyingi to‘lovdan ushlanadi.',
      left,
      doc.y,
      { width },
    )
    .fillColor('#000000');
  doc
    .moveDown(2)
    .fontSize(10)
    .text(
      'Tuzdi (moliya): ____________________        Tasdiqladi: ____________________',
      left,
      doc.y,
      { width },
    );
  doc.end();
  return done;
}
