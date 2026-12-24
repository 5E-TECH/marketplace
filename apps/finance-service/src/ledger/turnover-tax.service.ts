import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import {
  FinanceSettingKey,
  LedgerLineKind,
  moneyFromDb,
  recordOutboxEvent,
  runAsLeader,
  tashkentDate,
  TURNOVER_THRESHOLD_EVENT,
  TurnoverTaxCheckDto,
  TurnoverTaxMonthDto,
  TurnoverTaxReportDto,
  TurnoverTaxYearDto,
  TurnoverThresholdEvent,
  TurnoverYearStatus,
} from '@app/common';
import { ReadQuery, readWithTimeout } from './remittance.service';
import { monthRange, TaxWithholdingService } from './tax-withholding.service';

export const TURNOVER_FUTURE_MONTH = 'month: kelajakdagi oy uchun hisobot yo‘q';

/** Yillik kuzatuv so‘rovi muddati: tungi ish, foydalanuvchi kutmaydi. */
const WATCH_BUDGET_MS = 120_000;

/**
 * Soliq bazasi — `PLATFORM_SERVICE` hisobining daromad qatorlari [taklif: buxgalter tasdiqlaydi]. AFFILIATE_FEE va
 * AFFILIATE_MARKUP bu hisobda — asosiy sayt sotuvida platformada qolgan sotuvchi haqi (2.5-6). STORAGE_FEE — optovikka
 * ko‘rsatilgan saqlash xizmati (BE-118): platforma o‘z xizmati uchun olgan haq, saqlangan kunda tan olinadi [taklif].
 * EARLY_PAYMENT_FEE — optovikka erta to‘lov foizi (BE-120), pul o‘tkazilgan kunda [taklif].
 */
export const TURNOVER_BASE_LINES = [
  LedgerLineKind.PLATFORM_SERVICE,
  LedgerLineKind.PLATFORM_MARKUP,
  LedgerLineKind.AFFILIATE_FEE,
  LedgerLineKind.AFFILIATE_MARKUP,
  LedgerLineKind.DELIVERY_ROUNDING,
  LedgerLineKind.STORAGE_FEE,
  LedgerLineKind.EARLY_PAYMENT_FEE,
] as const;
const BASE_LINES: ReadonlySet<string> = new Set(TURNOVER_BASE_LINES);

/** Sozlama hali kiritilmagan davr uchun (migratsiya seedi bilan bir xil). */
const DEFAULTS = {
  [FinanceSettingKey.TURNOVER_TAX_PERCENT]: 4,
  [FinanceSettingKey.VAT_TURNOVER_LIMIT]: 5_000_000_000,
  [FinanceSettingKey.VAT_WARNING_PERCENT]: 80,
} as const;
type TaxSetting = keyof typeof DEFAULTS;

/**
 * Hisob yozuvlari oy (Toshkent, jurnal vaqti `occurred_at` — yetkazilgan, qaytarilgan yoki o‘tkazma hisob-kitob
 * qilingan payt) va qator turi bo‘yicha. Holat filtri ataylab yo‘q: qaytarilgan buyurtmaning asl yozuvi (REVERSED)
 * yetkazilgan oyida qoladi, ko‘zgusi (`reverses_entry_id`) — qaytarilgan oyda minus.
 *
 * $1..$2 — davr, $3 — hisob turi, $4 — `late` chegarasi: shu vaqtdan keyin yozilgan qatorlar.
 */
const ENTRIES = `
  SELECT to_char(j.occurred_at AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM') AS month, e.line_kind AS "lineKind",
         COALESCE(SUM(e.amount) FILTER (WHERE e.reverses_entry_id IS NULL), 0)::text AS accrued,
         COALESCE(SUM(e.amount) FILTER (WHERE e.reverses_entry_id IS NOT NULL), 0)::text AS reversed,
         count(*) FILTER (WHERE e.created_at >= $4::timestamptz)::int AS "lateCount",
         COALESCE(SUM(e.amount) FILTER (WHERE e.created_at >= $4::timestamptz), 0)::text AS "lateAmount"
    FROM finance.journal j
    JOIN finance.ledger_entry e ON e.journal_id = j.id
   WHERE e.account_id = (SELECT id FROM finance.account WHERE type = $3 AND owner_id = '')
     AND j.occurred_at >= $1::timestamptz AND j.occurred_at < $2::timestamptz
   GROUP BY 1, 2`;

/**
 * Ledgerga yozilmay qolgan yetkazildi va qaytarildi hodisalari (`event_failure`, keyin ham jurnali yo‘q) — buyurtmalar
 * soni: baza to‘liq emas. `occurredAt` ISO (UTC) matn bo‘lib solishtiriladi: buzilgan qiymat hisobotni yiqitmaydi.
 */
const FAILED_ORDERS = `
  SELECT count(DISTINCT COALESCE(f.payload->>'orderId', f.id::text))::int AS n
    FROM finance.event_failure f
   WHERE COALESCE(f.payload->>'occurredAt',
                  to_char(f.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) COLLATE "C" >= $1
     AND COALESCE(f.payload->>'occurredAt',
                  to_char(f.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) COLLATE "C" < $2
     AND ((f.consumer = 'finance.order-status' AND f.payload->>'status' = 'DELIVERED'
           AND NOT EXISTS (SELECT 1 FROM finance.journal j
                            WHERE j.order_id = f.payload->>'orderId' AND j.kind = 'ORDER_DELIVERED'))
       OR (f.consumer = 'finance.order-returned'
           AND NOT EXISTS (SELECT 1 FROM finance.journal j
                            WHERE j.order_id = f.payload->>'orderId' AND j.kind = 'ORDER_REVERSAL')))`;

/** MOL-1: hisob keshi va hamma yozuvlari yig‘indisi. */
const ACCOUNT = `
  SELECT (a.hold_balance + a.available_balance)::text AS balance,
         (SELECT COALESCE(SUM(e.amount), 0) FROM finance.ledger_entry e WHERE e.account_id = a.id)::text AS entries
    FROM finance.account a WHERE a.type = 'PLATFORM_SERVICE' AND a.owner_id = ''`;

interface EntryRow {
  month: string;
  lineKind: string;
  accrued: string;
  reversed: string;
  lateCount: number;
  lateAmount: string;
}

interface Entry {
  month: string;
  lineKind: string;
  accrued: number;
  reversed: number;
  amount: number;
  lateCount: number;
  lateAmount: number;
}

/** Oy (yil) oxirida — ochiq davrda hozir — amaldagi qiymat. */
type SettingAt = (key: TaxSetting, before: string) => number;

/**
 * Aylanma solig‘i: butun so‘m, yuqoriga yaxlitlab (BE-23 1% bilan bir qoida — soliq kam to‘lanmasin); manfiy baza — 0
 * [taklif: buxgalter tasdiqlaydi].
 */
export function turnoverTax(base: number, percent: number): number {
  return base > 0 ? Math.ceil((base * percent) / 100) : 0;
}

/** Yil chegaralari (Toshkent), ISO. */
function yearRange(year: number): { from: string; to: string } {
  return {
    from: monthRange(`${year}-01`).from,
    to: monthRange(`${year}-12`).to,
  };
}

/** Ogohlantirish summasi: chegaraning `percent` foizi. */
export function warningAmount(limit: number, percent: number): number {
  return Math.ceil((limit * percent) / 100);
}

/**
 * Yil holati: oylar tartib bilan. Chegaradan oshish — «ko‘p» (teng emas), ogohlantirish — «yetdi» (teng ham). Har oy o‘z
 * paytidagi chegara bilan solishtiriladi: bir marta oshgan bo‘lsa, keyingi qaytarish ham, chegara oshirilishi ham
 * `vatRequired` ni o‘chirmaydi.
 */
export function yearStatus(
  months: Array<Pick<TurnoverTaxMonthDto, 'month' | 'base'>>,
  limitAt: (month: string) => number,
  percent: number,
): Pick<
  TurnoverTaxYearDto,
  | 'revenue'
  | 'limit'
  | 'warningAmount'
  | 'usedPercent'
  | 'status'
  | 'vatRequired'
  | 'exceededMonth'
> {
  let revenue = 0;
  let exceededMonth: string | null = null;
  for (const m of months) {
    revenue += m.base;
    if (exceededMonth === null && revenue > limitAt(m.month))
      exceededMonth = m.month;
  }
  const limit = limitAt(months[months.length - 1].month);
  const warning = warningAmount(limit, percent);
  return {
    revenue,
    limit,
    warningAmount: warning,
    usedPercent: Math.floor((Math.max(revenue, 0) * 1000) / limit) / 10,
    status: exceededMonth
      ? TurnoverYearStatus.EXCEEDED
      : revenue >= warning
        ? TurnoverYearStatus.WARNING
        : TurnoverYearStatus.OK,
    vatRequired: exceededMonth !== null,
    exceededMonth,
  };
}

/**
 * BE-104 (TZ 6.8 MOL-8; ega qarori 2026-12-23): platformaning oylik aylanma solig‘i va yillik tushumning QQS chegarasiga
 * yaqinligi. Manba — faqat BE-22 ledger, hisob va solishtiruv bitta REPEATABLE READ snapshotda. Tushum yetkazilgan kunda
 * tan olinadi (Elchi o‘tkazmasini kutmaydi) — BE-46 `platformShare` bilan bir qoida [taklif: buxgalter tasdiqlaydi].
 */
@Injectable()
export class TurnoverTaxService {
  private readonly logger = new Logger(TurnoverTaxService.name);

  constructor(
    private readonly db: DataSource,
    private readonly withholding: TaxWithholdingService,
  ) {}

  /** Hozirgi vaqt (testda almashtiriladi). */
  protected now(): Date {
    return new Date();
  }

  async report(input: { month: string }): Promise<TurnoverTaxReportDto> {
    const month = String(input?.month ?? '');
    const { from, to } = monthRange(month);
    const now = this.now().getTime();
    if (Date.parse(from) > now)
      throw new BadRequestException(TURNOVER_FUTURE_MONTH);
    const year = Number(month.slice(0, 4));
    return readWithTimeout(this.db, async (q) => {
      const settingAt = await this.settings(q, now);
      const yearFrom = yearRange(year).from;
      const platform = await this.entries(q, 'PLATFORM_SERVICE', yearFrom, to);
      const callCenter = await this.entries(q, 'CALL_CENTER', from, to);
      const [account] =
        await q<Array<{ balance: string; entries: string }>>(ACCOUNT);
      const registry = await this.withholding.registryIn(q, month);
      const [failed] = await q<Array<{ n: number }>>(FAILED_ORDERS, [from, to]);
      const [alert] = await q<Array<{ createdAt: Date }>>(
        `SELECT created_at AS "createdAt" FROM finance.turnover_alert WHERE year = $1`,
        [year],
      );

      const own = platform.filter((e) => e.month === month);
      const lines = TURNOVER_BASE_LINES.map((lineKind) => {
        const row = own.find((e) => e.lineKind === lineKind);
        return {
          lineKind,
          accrued: row?.accrued ?? 0,
          reversed: row?.reversed ?? 0,
          amount: row?.amount ?? 0,
        };
      });
      const months = this.months(platform, month, settingAt);
      const { base, ratePercent, tax } = months[months.length - 1];
      const refusalFee = sum(
        own.filter(
          (e) => (e.lineKind as LedgerLineKind) === LedgerLineKind.REFUSAL_FEE,
        ),
        (e) => e.amount,
      );
      const late = own.filter((e) => BASE_LINES.has(e.lineKind));
      const reconciliation = {
        tax: check(
          registry.totals.tax,
          registry.ledger.taxEntriesSum,
          registry.ledger.ok && registry.ledger.taxAccountOk,
        ),
        // hisobda hisobotga noma’lum yangi qator turi paydo bo‘lsa — farq
        platform: check(
          base + refusalFee,
          sum(own, (e) => e.amount),
          moneyFromDb(account?.balance) === moneyFromDb(account?.entries),
        ),
      };
      const warningPercent = settingAt(
        FinanceSettingKey.VAT_WARNING_PERCENT,
        to,
      );
      return {
        month,
        closed: Date.parse(to) <= now,
        lines,
        base,
        ratePercent,
        tax,
        excluded: {
          refusalFee,
          // BE-81: YaTT operator haqi shu qatordan ajralgan — qator to‘liq ko‘rsatiladi, operator ulushi alohida
          callCenter: sum(
            callCenter.filter((e) => !isOperatorFee(e)),
            (e) => e.amount,
          ),
          operatorFee:
            0 - sum(callCenter.filter(isOperatorFee), (e) => e.amount),
        },
        lateEntries: {
          count: sum(late, (e) => e.lateCount),
          amount: sum(late, (e) => e.lateAmount),
        },
        withholding: {
          payments: registry.totals.payments,
          gross: registry.totals.gross,
          tax: registry.totals.tax,
        },
        reconciliation: {
          ...reconciliation,
          failedOrders: failed.n,
          ok:
            reconciliation.tax.ok &&
            reconciliation.platform.ok &&
            failed.n === 0,
        },
        year: {
          year: String(year),
          months,
          warningPercent,
          ...yearStatus(
            months,
            (m) =>
              settingAt(FinanceSettingKey.VAT_TURNOVER_LIMIT, monthRange(m).to),
            warningPercent,
          ),
          alertedAt: alert ? new Date(alert.createdAt).toISOString() : null,
        },
        payerName: registry.payerName,
        payerTin: registry.payerTin,
      };
    });
  }

  /** Vaqt [taklif]: har kuni 08:30 Toshkent — xabar ish kuni boshida keladi. */
  @Cron('0 30 8 * * *', {
    name: 'finance-turnover-threshold',
    timeZone: 'Asia/Tashkent',
    waitForCompletion: true,
  })
  async daily(): Promise<void> {
    await runAsLeader(this.db, 'finance-turnover-threshold', () =>
      this.checkThreshold(),
    );
  }

  /**
   * Yil boshidan tushum ogohlantirish chegarasiga yetgan bo‘lsa — moliya va superadminga xabar. Belgi
   * (`turnover_alert`, yil — kalit) va hodisa bitta tranzaksiyada: bitta yilda bir marta, xabar yo‘qolmaydi.
   * Yanvarda o‘tgan yil ham qaraladi: 31-dekabrda oshgan yoki hodisasi kech kelgan tushum o‘tib ketmasin.
   * Qaytaradi: xabar yozilgan yillar.
   */
  async checkThreshold(): Promise<number[]> {
    const now = this.now();
    const [y, m] = tashkentDate(now).split('-').map(Number);
    const alerted: number[] = [];
    for (const year of m === 1 ? [y - 1, y] : [y])
      if (await this.checkYear(year, now)) alerted.push(year);
    return alerted;
  }

  private async checkYear(year: number, now: Date): Promise<boolean> {
    const [done] = (await this.db.query(
      `SELECT 1 FROM finance.turnover_alert WHERE year = $1`,
      [year],
    )) as unknown[];
    if (done) return false;
    const { from, to } = yearRange(year);
    const end = Date.parse(to) <= now.getTime() ? to : now.toISOString();
    const { revenue, limit, warningPercent } = await readWithTimeout(
      this.db,
      async (q) => {
        const settingAt = await this.settings(q, now.getTime());
        const entries = await this.entries(q, 'PLATFORM_SERVICE', from, end);
        return {
          revenue: sum(
            entries.filter((e) => BASE_LINES.has(e.lineKind)),
            (e) => e.amount,
          ),
          limit: settingAt(FinanceSettingKey.VAT_TURNOVER_LIMIT, to),
          warningPercent: settingAt(FinanceSettingKey.VAT_WARNING_PERCENT, to),
        };
      },
      { budgetMs: WATCH_BUDGET_MS },
    );
    if (revenue < warningAmount(limit, warningPercent)) return false;
    return this.db.transaction(async (m) => {
      const inserted = (await m.query(
        `INSERT INTO finance.turnover_alert (year, revenue, limit_amount, warning_percent)
         VALUES ($1, $2, $3, $4) ON CONFLICT (year) DO NOTHING RETURNING year`,
        [year, revenue, limit, warningPercent],
      )) as unknown[];
      if (!inserted.length) return false;
      const event: TurnoverThresholdEvent = {
        eventId: `turnover-threshold:${year}`,
        year: String(year),
        revenue,
        limit,
        warningPercent,
      };
      await recordOutboxEvent(m, 'finance', {
        aggregateType: 'turnover_alert',
        aggregateId: String(year),
        eventType: TURNOVER_THRESHOLD_EVENT,
        payload: event,
      });
      this.logger.warn(
        `Yillik tushum ogohlantirish chegarasiga yetdi: ${year} — ${revenue} so‘m (chegara ${limit})`,
      );
      return true;
    });
  }

  private async entries(
    q: ReadQuery,
    account: 'PLATFORM_SERVICE' | 'CALL_CENTER',
    from: string,
    to: string,
  ): Promise<Entry[]> {
    const rows = await q<EntryRow[]>(ENTRIES, [from, to, account, to]);
    return rows.map((r) => {
      const accrued = moneyFromDb(r.accrued);
      const reversed = moneyFromDb(r.reversed);
      return {
        month: r.month,
        lineKind: r.lineKind,
        accrued,
        reversed,
        amount: accrued + reversed,
        lateCount: r.lateCount,
        lateAmount: moneyFromDb(r.lateAmount),
      };
    });
  }

  /** Yanvardan `month` gacha har oy; stavka — oy oxirida amaldagi. */
  private months(
    entries: Entry[],
    month: string,
    settingAt: SettingAt,
  ): TurnoverTaxMonthDto[] {
    const [year, last] = month.split('-');
    return Array.from({ length: Number(last) }, (_, i) => {
      const key = `${year}-${String(i + 1).padStart(2, '0')}`;
      const base = sum(
        entries.filter((e) => e.month === key && BASE_LINES.has(e.lineKind)),
        (e) => e.amount,
      );
      const ratePercent = settingAt(
        FinanceSettingKey.TURNOVER_TAX_PERCENT,
        monthRange(key).to,
      );
      return {
        month: key,
        base,
        ratePercent,
        tax: turnoverTax(base, ratePercent),
      };
    });
  }

  /**
   * `before` dan oldin kuchga kirgan oxirgi qiymat: 1-yanvar 00:00 dagi yangi stavka dekabrga ta’sir qilmaydi. Hali kuchga
   * kirmagan (rejalashtirilgan) qiymat ochiq oyda ham ishlatilmaydi — hisobot va kunlik tekshiruv bir xil ko‘radi.
   */
  private async settings(q: ReadQuery, now: number): Promise<SettingAt> {
    const rows = await q<Array<{ key: string; value: string; at: Date }>>(
      `SELECT key, value::text AS value, effective_from AS at FROM finance.setting
        WHERE key = ANY($1) AND effective_from <= $2 ORDER BY effective_from DESC`,
      [Object.keys(DEFAULTS), new Date(now)],
    );
    return (key, before) => {
      const row = rows.find(
        (r) =>
          r.key === String(key) &&
          new Date(r.at).getTime() < Date.parse(before),
      );
      return row ? moneyFromDb(row.value) : DEFAULTS[key];
    };
  }
}

function check(
  report: number,
  ledger: number,
  accountOk: boolean,
): TurnoverTaxCheckDto {
  const diff = Math.abs(report - ledger);
  return { report, ledger, diff, ok: diff === 0 && accountOk };
}

const isOperatorFee = (e: Entry): boolean =>
  (e.lineKind as LedgerLineKind) === LedgerLineKind.OPERATOR_FEE;

function sum<T>(items: T[], pick: (item: T) => number): number {
  return items.reduce((s, i) => s + pick(i), 0);
}
