import {
  CommissionReportDto,
  LegalProvisionalReason,
  WholesalerSettlementStatus,
} from '@app/common';
import { pdfCell, pdfDay, pdfMoney, PdfSheet } from './pdf-sheet';

export const PROVISIONAL_TEXT: Record<LegalProvisionalReason, string> = {
  [LegalProvisionalReason.PERIOD_NOT_ENDED]: 'davr hali tugamagan',
  [LegalProvisionalReason.LAST_WEEK_OPEN]:
    'davrdagi oxirgi haftaga hali akt qo‘shilishi mumkin',
  [LegalProvisionalReason.READY_ACTS]:
    'bank fayli olinmagan akt bor — summasi va qarzi o‘zgarishi mumkin',
  [LegalProvisionalReason.RETURN_WINDOW_NOT_SET]:
    'qaytarish muddati sozlanmagan — haftalik aktlar tuzilmaydi',
};

const STATUS_TEXT: Record<WholesalerSettlementStatus, string> = {
  READY: 'Muzlatilmagan',
  EXPORTED: 'To‘lov kutilmoqda',
  PAID: 'To‘landi',
  NETTED: 'Qarzga ushlandi',
  VOID: 'Bekor qilingan',
};

const som = (value: number) => `${pdfMoney(value)} so‘m`;

/**
 * BE-125 (TZ 8 «Komissiya shartnomasi»): komissioner hisoboti — optovik va davr bo‘yicha. Vaqtinchalik shakl [taklif]:
 * yurist shakli (EQ-10, EQ-31) kelganda faqat shu fayl almashadi. Summalar komitentning bazaviy narxida; sotuv narxi va
 * farq PDF ga chiqmaydi (optovikka ochish-ochmaslik — ochiq savol), JSON va ESF ma’lumotida bor.
 */
export function commissionReportPdf(
  r: CommissionReportDto,
  generatedAt: string,
): Promise<Buffer> {
  const w = r.wholesaler;
  const t = r.totals;
  const sheet = new PdfSheet(
    `Komissioner hisoboti ${r.from} – ${r.to}`,
  ).heading('KOMISSIONER HISOBOTI', [
    `Aktlar davri: ${pdfDay(r.from)} – ${pdfDay(r.to)} (akt oxirgi kuni bo‘yicha, sotuv sanasi emas)`,
    `Tayyorlandi: ${generatedAt} (Toshkent vaqti) · VAQTINCHALIK SHAKL`,
  ]);
  if (r.provisional.length)
    sheet.warning(
      `Yakuniy emas: ${r.provisional.map((p) => PROVISIONAL_TEXT[p]).join('; ')}.`,
    );
  if (!r.ledger.ok)
    sheet.warning(
      `LEDGER FARQI: ledger yozuvlari ${som(r.ledger.entriesSum)}, akt-sverkalar jami ${som(r.ledger.actsSum)} — moliya tekshiradi.`,
    );
  sheet
    .field(
      'Komissioner (platforma)',
      `${pdfCell(r.payerName)}, STIR ${pdfCell(r.payerTin, 20)}`,
    )
    .field(
      'Komitent (optovik)',
      `${pdfCell(w.name)} (ID ${w.id}), STIR ${pdfCell(w.tin, 20)}`,
    )
    .field(
      'Asos',
      `komissiya shartnomasi № ${pdfCell(w.contractNumber, 60)}, ${pdfDay(w.contractDate)}`,
    );
  if (r.deliveredFrom)
    sheet.field(
      'Aktlardagi tovar yetkazilgan kunlar',
      `${pdfDay(r.deliveredFrom)} – ${pdfDay(r.deliveredTo)}`,
    );

  // BE-118: saqlash ustuni faqat haq bo‘lgan hisobotda — pullik saqlash o‘chiq bo‘lsa shakl avvalgidek
  const storage = t.storageAmount > 0;
  // BE-120: erta to‘lov ustuni ham shunday
  const early = t.earlyPaymentAmount > 0;
  const extra = Number(storage) + Number(early);
  sheet.section('Akt-sverkalar');
  if (r.acts.length)
    sheet.table(
      [
        { title: 'Akt', w: [0.14, 0.12, 0.11][extra] },
        { title: 'Davr', w: [0.25, 0.22, 0.19][extra] },
        { title: 'Tovarlar, so‘m', w: [0.16, 0.14, 0.13][extra], right: true },
        ...(storage
          ? [{ title: 'Saqlash', w: [0, 0.12, 0.1][extra], right: true }]
          : []),
        ...(early
          ? [{ title: 'Erta to‘lov', w: [0, 0.12, 0.12][extra], right: true }]
          : []),
        { title: 'Qarz ushlandi', w: [0.14, 0.12, 0.11][extra], right: true },
        { title: 'O‘tkaziladi', w: [0.14, 0.13, 0.12][extra], right: true },
        { title: 'Holat', w: [0.17, 0.15, 0.12][extra] },
      ],
      r.acts.map((a) => [
        a.number,
        `${pdfDay(a.periodStart)}–${pdfDay(a.periodEnd)}`,
        pdfMoney(a.totalAmount),
        ...(storage ? [pdfMoney(a.storageAmount)] : []),
        ...(early ? [pdfMoney(a.earlyPaymentAmount)] : []),
        a.debtDeducted === null ? '—' : pdfMoney(a.debtDeducted),
        a.payable === null ? '—' : pdfMoney(a.payable),
        STATUS_TEXT[a.status],
      ]),
      [
        'Jami',
        '',
        pdfMoney(t.base),
        ...(storage ? [pdfMoney(t.storageAmount)] : []),
        ...(early ? [pdfMoney(t.earlyPaymentAmount)] : []),
        pdfMoney(t.debtDeducted),
        pdfMoney(t.paid + t.awaitingPayment),
        '',
      ],
    );
  else sheet.note('Bu davrda akt-sverka tuzilmagan.');

  if (r.products.length)
    sheet.section('Sotilgan tovarlar').table(
      [
        { title: '№', w: 0.06, right: true },
        { title: 'Tovar', w: 0.58 },
        { title: 'Soni', w: 0.12, right: true },
        { title: 'Summa, so‘m', w: 0.24, right: true },
      ],
      r.products.map((p, i) => [
        String(i + 1),
        p.productName ? pdfCell(p.productName) : `Tovar #${p.productId ?? '—'}`,
        pdfMoney(p.quantity),
        pdfMoney(p.base),
      ]),
      ['', 'Jami', pdfMoney(t.quantity), pdfMoney(t.base)],
    );

  if (r.returns.length)
    sheet.section('Shu davrda qaytarilgan (oldin aktga kirgan) tovarlar').table(
      [
        { title: 'Kun', w: 0.13 },
        { title: 'Akt', w: 0.14 },
        { title: 'Buyurtma', w: 0.14 },
        { title: 'Tovar', w: 0.33 },
        { title: 'Soni', w: 0.08, right: true },
        { title: 'Summa, so‘m', w: 0.18, right: true },
      ],
      r.returns.map((x) => [
        pdfDay(x.returnedOn),
        x.actNumber,
        x.orderNumber,
        x.productName ? pdfCell(x.productName) : `Tovar #${x.productId ?? '—'}`,
        pdfMoney(x.quantity),
        pdfMoney(x.base),
      ]),
      [
        'Jami',
        '',
        '',
        '',
        pdfMoney(t.returnedQuantity),
        pdfMoney(t.returnedBase),
      ],
    );

  sheet
    .section('Yakun')
    .field('Akt-sverkalar jami (komitentga tegishli)', som(t.base))
    .field('Shu davrdagi qaytarishlar', som(t.returnedBase))
    .field(
      'Muzlatilmagan aktda, lekin qaytgan (aktdan chiqariladi, to‘lanmaydi)',
      som(t.readyReturnedBase),
    )
    .field('Qaytarishlardan keyin', som(t.netBase));
  if (storage)
    sheet.field(
      'Saqlash xizmati (90 kundan beri sotilmagan tovar)',
      som(t.storageAmount),
    );
  if (early)
    sheet.field(
      'Aktlardan ayirilgan erta to‘lovlar',
      som(t.earlyPaymentAmount),
    );
  sheet
    .field(
      r.debtIncludesStorage || r.debtIncludesEarlyPayment
        ? 'Oldingi aktlardan qolgan qarz ushlandi'
        : 'Oldingi qaytarishlar qarzi ushlandi',
      som(t.debtDeducted),
    )
    .field('To‘landi', som(t.paid))
    .field('Bank faylida, to‘lov kutilmoqda', som(t.awaitingPayment));
  if (t.readyBase) sheet.field('Hali muzlatilmagan aktlar', som(t.readyBase));
  if (r.outstandingDebt)
    sheet.field(
      r.debtIncludesEarlyPayment
        ? `Komitentning ushlanmagan qarzi — qaytarish${r.debtIncludesStorage ? ', saqlash' : ''} va erta to‘lov (hozir)`
        : r.debtIncludesStorage
          ? 'Komitentning ushlanmagan qarzi — qaytarish va saqlash (hozir)'
          : 'Komitentning ushlanmagan qaytarish qarzi (hozir)',
      som(r.outstandingDebt),
    );
  if (r.earlyPaymentsOpen)
    sheet.field(
      'Erta to‘langan, aktda hali ayirilmagan (hozir)',
      som(r.earlyPaymentsOpen),
    );
  const open = r.notInAct;
  if (open.holdItems + open.availableItems)
    sheet.field(
      'Davr oxirigacha yetkazilgan, aktga hali kirmagan',
      `${open.holdItems + open.availableItems} ta qator, ${som(open.holdAmount + open.availableAmount)}`,
    );
  return sheet
    .note(
      'Summalar komitentning bazaviy narxida, platforma ledgeridan. Sotuv narxi va komissioner haqi bu shaklda ko‘rsatilmagan — ' +
        'hujjatning yakuniy shaklini yurist va soliq maslahatchisi beradi.',
    )
    .signatures(['Komissioner', 'Komitent'])
    .end();
}
