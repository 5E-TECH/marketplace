import { Injectable, NotFoundException } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { DataSource } from 'typeorm';
import {
  AdminWithdrawalReceiptFile,
  BalanceFile,
  moneyFromDb,
  PDF_FONT,
  registerPdfFonts,
  WithdrawalOwnerType,
  WithdrawalPayoutMode,
} from '@app/common';
import { affiliateOwner, PayoutOwner, validId } from './payout-gate';

const NOT_FOUND = 'Kvitansiya topilmadi';
const TASHKENT_OFFSET_MS = 5 * 3_600_000;
/** Pul yechish `reference_id` si — jurnal (withdrawal.service.ts `writePaid`). */
const reference = (id: string) => `withdrawal:${id}`;

export interface ReceiptData {
  id: string;
  ownerType: WithdrawalOwnerType;
  affiliateId: string;
  amount: number;
  taxPercent: number;
  taxAmount: number;
  netAmount: number;
  createdAt: Date;
  paidAt: Date;
  payoutMode: WithdrawalPayoutMode | null;
  cardMask: string | null;
  payoutRef: string | null;
  journalId: string | null;
  /** Qabul qiluvchi: sotuvchi arizasidagi yoki (BE-81) operator so‘roviga muhrlangan ism. */
  sellerName: string | null;
  pinflLast4: string | null;
  /** BE-81: YaTT operator STIR i. */
  tin: string | null;
  payerName: string | null;
  payerTin: string | null;
}

/** Toshkent vaqti: «14.01.2027 14:37». */
export function tashkentTime(at: Date): string {
  const d = new Date(new Date(at).getTime() + TASHKENT_OFFSET_MS);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** Summa: mingliklar bo‘sh joy bilan («1 000 000 so‘m»). */
export function som(value: number): string {
  return `${String(Math.trunc(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} so‘m`;
}

/**
 * BE-124: kvitansiyada karta faqat oxirgi 4 raqami bilan — `8600 **** **** 1234` → `**** **** **** 1234` (BIN ham
 * chiqmaydi). Saqlangan niqob formati buzilgan bo‘lsa — `—`.
 */
export function cardLast4(mask: string | null | undefined): string {
  const m = /(\d{4})\s*$/.exec(String(mask ?? ''));
  return m ? `**** **** **** ${m[1]}` : '—';
}

/** Tashqi matn PDF da bir qator bo‘lib chiqsin (boshqaruv belgilari — probel), uzuni «…» bilan. */
function line(text: string | null | undefined, max = 120): string {
  const clean = String(text ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\s]+/g, ' ')
    .trim();
  if (!clean) return '—';
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/**
 * Kvitansiya PDF (A5) — dizayn `sotuvchi-yechish-tarixi` «Kvitansiya (PDF)», tarkib [taklif]: to‘lovchi (platforma
 * rekvizitlari to‘lov sanasidagi sozlamadan, EQ-05), qabul qiluvchi (sotuvchi: o‘zini o‘zi band qilganlik arizasidagi
 * ism, JShShIR oxirgi 4 raqami), so‘rov va to‘lov vaqti, summa, 1% soliq, kartaga o‘tgani, usul (karta niqobi yoki
 * moliya qo‘lda). To‘liq karta raqami va JShShIR hech qachon yozilmaydi. BE-81: YaTT operatorda — STIR va so‘rovdagi
 * soliq stavkasi (0 — ushlanmagan).
 */
export async function receiptPdf(r: ReceiptData): Promise<Buffer> {
  const doc = registerPdfFonts(
    new PDFDocument({
      size: 'A5',
      margin: 36,
      info: { Title: `Kvitansiya ${r.id}`, Author: line(r.payerName) },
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
    .fontSize(13)
    .text('PUL O‘TKAZILGANI HAQIDA KVITANSIYA', { align: 'center' });
  doc
    .font(PDF_FONT.regular)
    .fontSize(10)
    .text(`№ ${r.id} · ${tashkentTime(r.paidAt)} (Toshkent vaqti)`, {
      align: 'center',
    });
  doc.moveDown().fontSize(9.5);
  row(
    'To‘lovchi',
    `${line(r.payerName)}${r.payerTin ? `, STIR ${line(r.payerTin, 20)}` : ''}`,
  );
  const operator = r.ownerType === WithdrawalOwnerType.OPERATOR;
  row(
    'Qabul qiluvchi',
    operator
      ? `YaTT ${line(r.sellerName)} (operator ID ${r.affiliateId}), STIR ${line(r.tin, 20)}`
      : `${line(r.sellerName)} (sotuvchi ID ${r.affiliateId})${r.pinflLast4 ? `, JShShIR ****${line(r.pinflLast4, 4)}` : ''}`,
  );
  row('So‘rov yuborilgan', tashkentTime(r.createdAt));
  row('To‘langan', tashkentTime(r.paidAt));
  row(
    'To‘lov usuli',
    r.payoutMode === WithdrawalPayoutMode.CARD
      ? `kartaga, ${cardLast4(r.cardMask)}`
      : 'moliya bo‘limi qo‘lda o‘tkazdi',
  );
  if (r.payoutRef) row('To‘lov raqami', line(r.payoutRef, 40));
  doc.moveDown(0.6);
  row('So‘ralgan summa', som(r.amount));
  if (r.taxPercent) row(`Soliq (${r.taxPercent}%)`, `−${som(r.taxAmount)}`);
  doc.fontSize(11);
  row(operator ? 'O‘tkazildi' : 'Kartaga o‘tkazildi', som(r.netAmount));
  doc
    .moveDown()
    .font(PDF_FONT.regular)
    .fontSize(8)
    .fillColor('#555555')
    .text(
      (operator
        ? r.taxPercent
          ? 'Soliq to‘lov paytida ushlangan. '
          : 'Soliq ushlanmagan — uni YaTT o‘zi to‘laydi. '
        : 'Soliq o‘zini o‘zi band qilgan shaxs daromadidan ushlangan. ') +
        'Elektron kvitansiya — imzo va muhr talab qilinmaydi.' +
        (r.journalId ? ` Hisob yozuvi № ${r.journalId}.` : ''),
    );
  doc.end();
  return done;
}

type ReceiptRow = Omit<ReceiptData, 'amount' | 'taxAmount' | 'netAmount'> & {
  amount: string;
  taxAmount: string;
  netAmount: string;
};

/**
 * BE-25 / FE-07 §5: `GET /affiliate/withdrawals/{id}/receipt` — faqat o‘z `PAID` so‘rovi; boshqa sotuvchiniki, yo‘q
 * yoki hali to‘lanmagan (REQUESTED, APPROVED, PAYING, REJECTED, FAILED) — bir xil 404 (so‘rov borligi oshkor
 * bo‘lmaydi). Fayl saqlanmaydi — har safar ledger va so‘rovdan qayta yasaladi (summa o‘zgarmas).
 * BE-124: moliya uchun `adminReceipt` — xuddi shu PDF, sotuvchi filtrisiz (gateway’da faqat FINANCE va SUPERADMIN).
 * BE-81: YaTT operator o‘z so‘rovini xuddi shunday oladi (`receiptFor`).
 */
@Injectable()
export class WithdrawalReceiptService {
  constructor(private readonly db: DataSource) {}

  async receipt(input: {
    affiliateId: string;
    id: string;
  }): Promise<BalanceFile> {
    return this.receiptFor(
      affiliateOwner(validId(input?.affiliateId, 'affiliateId')),
      input?.id,
    );
  }

  async receiptFor(owner: PayoutOwner, id: string): Promise<BalanceFile> {
    const { fileName, contentType, base64 } = await this.build(id, owner);
    return { fileName, contentType, base64 };
  }

  /** BE-124: moliya kvitansiyasi — istalgan sotuvchining `PAID` so‘rovi; javobda audit uchun summalar ham. */
  adminReceipt(input: { id: string }): Promise<AdminWithdrawalReceiptFile> {
    return this.build(input?.id, null);
  }

  /** `owner` null — egasi filtri yo‘q (faqat moliya yo‘li). */
  private async build(
    rawId: unknown,
    owner: PayoutOwner | null,
  ): Promise<AdminWithdrawalReceiptFile> {
    const id = String(rawId ?? '');
    if (!/^[1-9]\d{0,18}$/.test(id)) throw new NotFoundException(NOT_FOUND);
    const [row] = (await this.db.query(
      `SELECT r.id::text, r.owner_type AS "ownerType", r.affiliate_id AS "affiliateId", r.amount::text,
              r.tax_percent AS "taxPercent", r.payee_tin AS tin, r.tax_amount::text AS "taxAmount",
              r.net_amount::text AS "netAmount", r.created_at AS "createdAt", r.paid_at AS "paidAt",
              r.payout_mode AS "payoutMode", r.card_mask AS "cardMask", r.payout_ref AS "payoutRef",
              j.id::text AS "journalId",
              COALESCE(r.payee_name, s.full_name) AS "sellerName", s.pinfl_last4 AS "pinflLast4",
              (SELECT value FROM finance.text_setting WHERE key = 'payer_name'
                ORDER BY (effective_from <= r.paid_at) DESC, effective_from DESC LIMIT 1) AS "payerName",
              (SELECT value FROM finance.text_setting WHERE key = 'payer_tin'
                ORDER BY (effective_from <= r.paid_at) DESC, effective_from DESC LIMIT 1) AS "payerTin"
         FROM finance.withdrawal_request r
         LEFT JOIN finance.journal j ON j.kind = 'WITHDRAWAL_PAID' AND j.reference_id = $3
         LEFT JOIN LATERAL (
           SELECT a.full_name, a.pinfl_last4 FROM finance.self_employed_application a
            WHERE r.owner_type = 'AFFILIATE' AND a.affiliate_id = r.affiliate_id AND a.verified_at IS NOT NULL
            ORDER BY (a.verified_at <= r.paid_at) DESC, a.verified_at DESC, a.id DESC LIMIT 1
         ) s ON true
        WHERE r.id = $1 AND ($2::text IS NULL OR (r.affiliate_id = $2 AND r.owner_type = $4)) AND r.status = 'PAID'`,
      [id, owner?.id ?? null, reference(id), owner?.type ?? null],
    )) as ReceiptRow[];
    if (!row) throw new NotFoundException(NOT_FOUND);
    const data: ReceiptData = {
      ...row,
      amount: moneyFromDb(row.amount),
      taxAmount: moneyFromDb(row.taxAmount),
      netAmount: moneyFromDb(row.netAmount),
      sellerName: row.sellerName?.trim() || null,
    };
    const pdf = await receiptPdf(data);
    return {
      fileName: `kvitansiya_${row.id}.pdf`,
      contentType: 'application/pdf',
      base64: pdf.toString('base64'),
      withdrawalId: row.id,
      ownerType: row.ownerType,
      affiliateId: row.affiliateId,
      amount: data.amount,
      taxAmount: data.taxAmount,
      netAmount: data.netAmount,
    };
  }
}
