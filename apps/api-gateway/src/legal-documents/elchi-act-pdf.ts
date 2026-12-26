import { ElchiActDto, ElchiActLineDto } from '@app/common';
import { pdfCell, pdfDay, pdfMoney, PdfSheet } from './pdf-sheet';

const LINE_LABELS: Record<string, string> = {
  'ORDER_DELIVERED|HIDDEN_DELIVERY':
    'Yashirin yetkazish — hisoblandi (yetkazilgan buyurtma)',
  'ORDER_REFUSED|REFUSAL_FEE': 'Rad to‘lovi — hisoblandi',
  'ELCHI_SETTLEMENT|ELCHI_KEPT':
    'Yashirin yetkazish — Elchi o‘tkazmadan ushladi',
  'ELCHI_SETTLEMENT|REFUSAL_FEE': 'Rad to‘lovi — Elchi ushladi',
  'ORDER_REVERSAL|HIDDEN_DELIVERY':
    'Yashirin yetkazish — qaytarish bilan bekor qilindi',
};
const label = (l: ElchiActLineDto) =>
  LINE_LABELS[`${l.journalKind}|${l.lineKind}`] ??
  `${l.journalKind} / ${l.lineKind}`;

/** Qoldiq kimning qarzi — ishora o‘rniga so‘z bilan. */
function balance(value: number): string {
  if (value === 0) return '0 so‘m';
  return `${pdfMoney(Math.abs(value))} so‘m — ${value > 0 ? 'platforma Elchi’ga qarzdor' : 'Elchi ortiqcha ushlagan'}`;
}

/**
 * BE-125 (ELC-4, ELC-5, №325 [taklif]): Elchi bilan oylik akt-sverka — ELCHI hisobining oy ichidagi harakati (TC1).
 * Vaqtinchalik shakl: yurist shakli kelganda faqat shu fayl almashadi.
 */
export function elchiActPdf(
  a: ElchiActDto,
  generatedAt: string,
): Promise<Buffer> {
  const sheet = new PdfSheet(`Elchi bilan akt-sverka ${a.month}`).heading(
    'ELCHI BILAN OYLIK AKT-SVERKA',
    [
      `Oy: ${a.month} (${pdfDay(a.from)} – ${pdfDay(a.to)}) · ${a.closed ? 'oy yopilgan' : 'oy hali tugamagan'}`,
      `Tayyorlandi: ${generatedAt} (Toshkent vaqti) · VAQTINCHALIK SHAKL`,
    ],
  );
  if (!a.closed)
    sheet.warning('Oy hali tugamagan — raqamlar o‘zgaradi, imzolanmaydi.');
  if (!a.ledger.ok)
    sheet.warning(
      `LEDGER FARQI: hisob keshi ${pdfMoney(a.ledger.accountBalance)}, yozuvlar yig‘indisi ${pdfMoney(a.ledger.entriesSum)} so‘m — imzolashdan oldin moliya tekshiradi.`,
    );
  sheet
    .field(
      'Platforma',
      `${pdfCell(a.payerName)}, STIR ${pdfCell(a.payerTin, 20)}`,
    )
    .field('Elchi (yetkazib berish)', '____________________, STIR ____________')
    .section('Hisob harakati')
    .field('Oy boshidagi qoldiq', balance(a.opening))
    .field(
      'Hisoblandi (yashirin yetkazish, rad to‘lovi)',
      `${pdfMoney(a.accrued)} so‘m`,
    )
    .field('Elchi o‘tkazmalardan ushlab qoldi', `${pdfMoney(a.withheld)} so‘m`)
    .field(
      'Qaytarilgan buyurtmalar bo‘yicha bekor qilindi',
      `${pdfMoney(a.cancelled)} so‘m`,
    )
    .field('Oy oxiridagi qoldiq', balance(a.closing))
    .field(
      'Oylik aylanma',
      `kredit ${pdfMoney(a.creditTurnover)} so‘m, debet ${pdfMoney(a.debitTurnover)} so‘m`,
    );
  if (a.returnedKept.amount)
    sheet.note(
      `Yakuniy qoldiqda ${a.returnedKept.orders} ta qaytarilgan buyurtma bo‘yicha Elchi ushlab qolgan ${pdfMoney(a.returnedKept.amount)} so‘m bor. ` +
        'Bu summani qaysi tomon qoplashi hali kelishilmagan.',
    );
  sheet.section('Harakat turlari bo‘yicha');
  if (a.lines.length)
    sheet.table(
      [
        { title: 'Harakat', w: 0.62 },
        { title: 'Buyurtma', w: 0.14, right: true },
        { title: 'Summa, so‘m', w: 0.24, right: true },
      ],
      a.lines.map((l) => [label(l), String(l.orders), pdfMoney(l.amount)]),
      ['Oy ichidagi o‘zgarish', '', pdfMoney(a.closing - a.opening)],
    );
  else sheet.note('Bu oyda Elchi hisobiga yozuv tushmagan.');
  if (a.days.length)
    sheet.section('Kunlar bo‘yicha').table(
      [
        { title: 'Kun', w: 0.25 },
        { title: 'Hisoblandi', w: 0.25, right: true },
        { title: 'Ushlandi', w: 0.25, right: true },
        { title: 'Bekor qilindi', w: 0.25, right: true },
      ],
      a.days.map((d) => [
        pdfDay(d.day),
        pdfMoney(d.accrued),
        pdfMoney(d.withheld),
        pdfMoney(d.cancelled),
      ]),
      [
        'Jami',
        pdfMoney(a.accrued),
        pdfMoney(a.withheld),
        pdfMoney(a.cancelled),
      ],
    );
  return sheet
    .note(
      'Akt platforma ledgeridagi ELCHI hisobini ko‘rsatadi: narx ichiga yashirilgan yetkazish va rad to‘lovi. Mijoz alohida ' +
        'to‘lagan yetkazish bu hisobga yozilmaydi va aktga kirmaydi, shuning uchun jami Elchi tariflari yig‘indisiga teng emas. ' +
        'Oy — yozuv ledgerga tushgan kun bo‘yicha.' +
        (a.deliveryRounding
          ? ` Yetkazish yaxlitlash qoldig‘i (${pdfMoney(a.deliveryRounding)} so‘m) platforma hisobida, aktga kirmagan.`
          : ''),
    )
    .signatures(['Platforma', 'Elchi'])
    .end();
}
