import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  moneyFromDb,
  TAX_MONTH_INVALID,
  TAX_MONTH_PATTERN,
  TAX_YEAR_INVALID,
  TAX_YEAR_PATTERN,
  TaxIncomeStatementResult,
  TaxWithholdingRegistryResult,
  TaxWithholdingRow,
  WithdrawalOwnerType,
} from '@app/common';
import { validId } from './payout-gate';
import { ReadQuery, readWithTimeout } from './remittance.service';

const TZ = `'Asia/Tashkent'`;

/**
 * Oyning to‘lovlari: TAX hisobidagi `WITHDRAWAL_TAX` yozuvi → `WITHDRAWAL_PAID` jurnali → `PAID` so‘rov. Oy — jurnal
 * vaqti (`occurred_at`, Toshkent). Yozuv `created_at` — jurnal bilan bir tranzaksiyada (bir necha ms farq), shuning
 * uchun hisob indeksidan ±1 kun oyna bilan olinadi, keyin aniq `occurred_at` bilan kesiladi.
 *
 * Kirmaydi: rad etilgan (REJECTED) va kartaga o‘tmagan (FAILED) so‘rov — ularda jurnal yo‘q; teskari yozilgan
 * (REVERSED holatidagi yoki ko‘zgusi bor) soliq yozuvi — «qaytgan to‘lov» [taklif: hozir bunday oqim yo‘q].
 *
 * BE-81: YaTT operatordan ushlangani ham (stavka 1 bo‘lsa) — JShShIR o‘rniga so‘rovga muhrlangan ism va STIR; stavka 0
 * bo‘lsa soliq yozuvi yo‘q, reestrga kirmaydi.
 *
 * $1 — oy boshi (timestamptz), $2 — keyingi oy boshi, $3 — sotuvchi (yoki NULL — hammasi, operatorlar ham).
 */
const PAYMENTS = `
  WITH tax AS (SELECT id FROM finance.account WHERE type = 'TAX' AND owner_id = '')
  SELECT r.id::text AS "withdrawalId", r.owner_type AS "ownerType", r.affiliate_id AS "affiliateId", j.gross_amount::text AS gross,
         te.amount::text AS tax, r.net_amount::text AS net,
         to_char((j.occurred_at AT TIME ZONE ${TZ})::date, 'YYYY-MM-DD') AS "paidDate",
         s.id::text AS "applicationId", COALESCE(r.payee_name, s.full_name) AS "fullName",
         s.pinfl_cipher AS "pinflSealed", s.pinfl_last4 AS "pinflLast4", r.payee_tin AS tin
    FROM finance.ledger_entry te
    JOIN finance.journal j ON j.id = te.journal_id AND j.kind = 'WITHDRAWAL_PAID'
    JOIN finance.withdrawal_request r ON j.reference_id = 'withdrawal:' || r.id AND r.status = 'PAID'
    LEFT JOIN LATERAL (
      SELECT a.id, a.full_name, a.pinfl_cipher, a.pinfl_last4 FROM finance.self_employed_application a
       WHERE r.owner_type = 'AFFILIATE' AND a.affiliate_id = r.affiliate_id AND a.verified_at IS NOT NULL
       ORDER BY (a.verified_at <= j.occurred_at) DESC, a.verified_at DESC, a.id DESC LIMIT 1
    ) s ON true
   WHERE te.account_id = (SELECT id FROM tax) AND te.line_kind = 'WITHDRAWAL_TAX'
     AND te.created_at >= $1::timestamptz - interval '1 day' AND te.created_at < $2::timestamptz + interval '1 day'
     AND j.occurred_at >= $1::timestamptz AND j.occurred_at < $2::timestamptz
     AND ($3::text IS NULL OR (r.owner_type = 'AFFILIATE' AND r.affiliate_id = $3))
     AND te.state <> 'REVERSED'
     AND NOT EXISTS (SELECT 1 FROM finance.ledger_entry m WHERE m.reverses_entry_id = te.id)
   ORDER BY j.occurred_at, r.id`;

/**
 * Ledger tomoni (reestrdan mustaqil): TAX hisobining shu oy jurnallaridagi HAMMA yozuvlari (qator turi va holatidan
 * qat’i nazar) va o‘sha jurnallarda sotuvchi (operator) hisobidan yechilgan summa. Reestr undan farq qilsa — `ok: false`.
 */
const LEDGER = `
  WITH tax AS (SELECT id FROM finance.account WHERE type = 'TAX' AND owner_id = ''),
  e AS (
    SELECT e.journal_id, e.amount FROM finance.ledger_entry e
      JOIN finance.journal j ON j.id = e.journal_id
     WHERE e.account_id = (SELECT id FROM tax)
       AND e.created_at >= $1::timestamptz - interval '1 day' AND e.created_at < $2::timestamptz + interval '1 day'
       AND j.occurred_at >= $1::timestamptz AND j.occurred_at < $2::timestamptz
  )
  SELECT (SELECT COALESCE(SUM(amount), 0) FROM e)::text AS "taxEntriesSum",
         (SELECT count(*) FROM e)::int AS "taxEntries",
         (SELECT COALESCE(-SUM(w.amount), 0) FROM finance.ledger_entry w
            JOIN finance.account a ON a.id = w.account_id AND a.type IN ('AFFILIATE', 'OPERATOR')
           WHERE w.journal_id IN (SELECT journal_id FROM e) AND w.line_kind = 'WITHDRAWAL')::text AS "withdrawnSum",
         (SELECT (hold_balance + available_balance)::text FROM finance.account WHERE id = (SELECT id FROM tax))
           AS "taxAccountBalance",
         (SELECT COALESCE(SUM(amount), 0) FROM finance.ledger_entry WHERE account_id = (SELECT id FROM tax))::text
           AS "taxAccountEntriesSum"`;

/** Soliq agenti rekvizitlari — kvitansiya bilan bir manba (`finance.text_setting`, EQ-05); $1 — sana. */
export const PAYER = `
  SELECT (SELECT value FROM finance.text_setting WHERE key = 'payer_name'
           ORDER BY (effective_from <= $1::timestamptz) DESC, effective_from DESC LIMIT 1) AS "payerName",
         (SELECT value FROM finance.text_setting WHERE key = 'payer_tin'
           ORDER BY (effective_from <= $1::timestamptz) DESC, effective_from DESC LIMIT 1) AS "payerTin"`;

interface PaymentRow {
  withdrawalId: string;
  ownerType: WithdrawalOwnerType;
  affiliateId: string;
  gross: string;
  tax: string;
  net: string;
  paidDate: string;
  applicationId: string | null;
  fullName: string | null;
  pinflSealed: string | null;
  pinflLast4: string | null;
  tin: string | null;
}

/** `YYYY-MM` → Toshkent oyi chegaralari (ISO, UTC). */
export function monthRange(month: string): { from: string; to: string } {
  const m = TAX_MONTH_PATTERN.exec(String(month ?? ''));
  if (!m) throw new BadRequestException(TAX_MONTH_INVALID);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  // Toshkent UTC+5, yozgi vaqt yo‘q
  const at = (yy: number, mm: number) =>
    new Date(Date.UTC(yy, mm - 1, 1) - 5 * 3_600_000).toISOString();
  return {
    from: at(y, mo),
    to: mo === 12 ? at(y + 1, 1) : at(y, mo + 1),
  };
}

/** Joriy yil (Toshkent). */
export function currentTashkentYear(now = new Date()): string {
  return String(new Date(now.getTime() + 5 * 3_600_000).getUTCFullYear());
}

/**
 * BE-63: soliq agenti reestri (1% — BE-23 `withdrawalTax`) va sotuvchi daromad ma’lumotnomasi. Faqat o‘qish, bitta
 * REPEATABLE READ snapshot — reestr va ledger solishtiruvi bir paytdagi holatdan (qabul mezoni 1).
 */
@Injectable()
export class TaxWithholdingService {
  constructor(private readonly db: DataSource) {}

  async registry(input: {
    month: string;
  }): Promise<TaxWithholdingRegistryResult> {
    const month = String(input?.month ?? '');
    monthRange(month); // noto‘g‘ri oy — bazaga ulanmasdan 400
    return readWithTimeout(this.db, (q: ReadQuery) =>
      this.registryIn(q, month),
    );
  }

  /** `registry` berilgan o‘qishda — BE-104 aylanma solig‘i hisoboti 1% ni shu snapshotda oladi. */
  async registryIn(
    q: ReadQuery,
    month: string,
  ): Promise<TaxWithholdingRegistryResult> {
    const { from, to } = monthRange(month);
    const payments = await q<PaymentRow[]>(PAYMENTS, [from, to, null]);
    const [ledger] = await q<
      Array<{
        taxEntriesSum: string;
        taxEntries: number;
        withdrawnSum: string;
        taxAccountBalance: string | null;
        taxAccountEntriesSum: string;
      }>
    >(LEDGER, [from, to]);
    const [payer] = await q<
      Array<{ payerName: string | null; payerTin: string | null }>
    >(PAYER, [to]);
    const rows = groupRows(payments);
    const owners = (type: WithdrawalOwnerType) =>
      new Set(
        rows.filter((r) => r.ownerType === type).map((r) => r.affiliateId),
      ).size;
    const totals = {
      sellers: owners(WithdrawalOwnerType.AFFILIATE),
      operators: owners(WithdrawalOwnerType.OPERATOR),
      payments: sum(rows, 'payments'),
      gross: sum(rows, 'gross'),
      tax: sum(rows, 'tax'),
      net: sum(rows, 'net'),
      withoutPinfl: rows.filter((r) => !r.pinflSealed && !r.tin).length,
    };
    const taxEntriesSum = moneyFromDb(ledger.taxEntriesSum);
    const withdrawnSum = moneyFromDb(ledger.withdrawnSum);
    const diff =
      Math.abs(totals.tax - taxEntriesSum) +
      Math.abs(totals.gross - withdrawnSum);
    const taxAccountBalance = moneyFromDb(ledger.taxAccountBalance);
    const taxAccountEntriesSum = moneyFromDb(ledger.taxAccountEntriesSum);
    return {
      month,
      rows,
      totals,
      ledger: {
        taxEntriesSum,
        taxEntries: ledger.taxEntries,
        withdrawnSum,
        diff,
        ok: diff === 0,
        taxAccountBalance,
        taxAccountEntriesSum,
        taxAccountOk: taxAccountBalance === taxAccountEntriesSum,
      },
      payerName: payer?.payerName?.trim() || null,
      payerTin: payer?.payerTin?.trim() || null,
    };
  }

  /** Sotuvchining yillik daromad ma’lumotnomasi — faqat o‘z to‘lovlari (TC6: sotuvchi ID si gateway’da tokendan). */
  async statement(input: {
    affiliateId: string;
    year?: string;
  }): Promise<TaxIncomeStatementResult> {
    const affiliateId = validId(input?.affiliateId, 'affiliateId');
    const year = input?.year ?? currentTashkentYear();
    if (!TAX_YEAR_PATTERN.test(String(year)))
      throw new BadRequestException(TAX_YEAR_INVALID);
    const from = monthRange(`${year}-01`).from;
    const to = monthRange(`${Number(year) + 1}-01`).from;
    return readWithTimeout(this.db, async (q: ReadQuery) => {
      const payments = await q<PaymentRow[]>(PAYMENTS, [from, to, affiliateId]);
      // Ism va JShShIR: oxirgi to‘lovdagi ariza; to‘lov yo‘q bo‘lsa — oxirgi tasdiqlangan ariza
      const last = payments.at(-1);
      const [seller] = last?.applicationId
        ? [last]
        : await q<
            Array<
              Pick<
                PaymentRow,
                'applicationId' | 'fullName' | 'pinflSealed' | 'pinflLast4'
              >
            >
          >(
            `SELECT a.id::text AS "applicationId", a.full_name AS "fullName", a.pinfl_cipher AS "pinflSealed",
                    a.pinfl_last4 AS "pinflLast4"
               FROM finance.self_employed_application a
              WHERE a.affiliate_id = $1 AND a.verified_at IS NOT NULL
              ORDER BY a.verified_at DESC, a.id DESC LIMIT 1`,
            [affiliateId],
          );
      const [payer] = await q<
        Array<{ payerName: string | null; payerTin: string | null }>
      >(PAYER, [to]);
      const byMonth = new Map<
        string,
        { payments: number; gross: number; tax: number; net: number }
      >();
      for (const p of payments) {
        const key = p.paidDate.slice(0, 7);
        const m = byMonth.get(key) ?? { payments: 0, gross: 0, tax: 0, net: 0 };
        m.payments += 1;
        m.gross += moneyFromDb(p.gross);
        m.tax += moneyFromDb(p.tax);
        m.net += moneyFromDb(p.net);
        byMonth.set(key, m);
      }
      const months = [...byMonth.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, m]) => ({ month, ...m }));
      return {
        affiliateId,
        year: String(year),
        fullName: seller?.fullName?.trim() || null,
        pinflSealed: seller?.pinflSealed ?? null,
        pinflLast4: seller?.pinflLast4 ?? null,
        payerName: payer?.payerName?.trim() || null,
        payerTin: payer?.payerTin?.trim() || null,
        months,
        totals: {
          payments: sum(months, 'payments'),
          gross: sum(months, 'gross'),
          tax: sum(months, 'tax'),
          net: sum(months, 'net'),
        },
      };
    });
  }
}

function sum<T, K extends keyof T>(items: T[], key: K): number {
  return items.reduce((s, i) => s + (i[key] as unknown as number), 0);
}

/** Har sotuvchi va JShShIR (ariza) — operatorda STIR — bo‘yicha bitta qator; tartib — F.I.Sh., keyin ID (son). */
export function groupRows(payments: PaymentRow[]): TaxWithholdingRow[] {
  const map = new Map<string, TaxWithholdingRow>();
  for (const p of payments) {
    const key = `${p.ownerType}|${p.affiliateId}|${p.applicationId ?? p.tin ?? ''}`;
    let row = map.get(key);
    if (!row) {
      row = {
        ownerType: p.ownerType,
        affiliateId: p.affiliateId,
        applicationId: p.applicationId,
        fullName: p.fullName?.trim() || null,
        pinflSealed: p.pinflSealed,
        pinflLast4: p.pinflLast4,
        tin: p.tin,
        payments: 0,
        gross: 0,
        tax: 0,
        net: 0,
        paidDates: [],
        withdrawalIds: [],
      };
      map.set(key, row);
    }
    row.payments += 1;
    row.gross += moneyFromDb(p.gross);
    row.tax += moneyFromDb(p.tax);
    row.net += moneyFromDb(p.net);
    if (!row.paidDates.includes(p.paidDate)) row.paidDates.push(p.paidDate);
    row.withdrawalIds.push(p.withdrawalId);
  }
  return [...map.values()].sort(
    (a, b) =>
      (a.fullName ?? '\uffff').localeCompare(b.fullName ?? '\uffff', 'uz') ||
      compareIds(a.affiliateId, b.affiliateId) ||
      compareIds(a.applicationId ?? '0', b.applicationId ?? '0'),
  );
}

function compareIds(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}
