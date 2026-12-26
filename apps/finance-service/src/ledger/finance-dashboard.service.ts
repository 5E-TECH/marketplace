import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  FinanceAccountType,
  FinanceDashboardDayDto,
  FinanceDashboardDto,
  FinanceDashboardFlowDto,
  moneyFromDb,
  tashkentDate,
} from '@app/common';
import { ElchiAccountService } from './elchi-account.service';
import { FinanceAccountsService } from './finance-accounts.service';
import { PlatformMetricsService } from './platform-metrics.service';
import { readWithTimeout, validRange } from './remittance.service';

/**
 * Pul chiqimi (ledger, «To‘landi» kuni — jurnal vaqti, Toshkent): sotuvchiga kartaga (WITHDRAWAL_NET), soliq
 * (WITHDRAWAL_TAX), optovikka akt bo‘yicha (WHOLESALER_PAYOUT — kliring tomonidagi musbat qator). $1..$2 — kunlar.
 */
const PAYOUTS_SQL = `
  SELECT to_char((j.occurred_at AT TIME ZONE 'Asia/Tashkent')::date, 'YYYY-MM-DD') AS day,
         COALESCE(SUM(e.amount) FILTER (WHERE j.kind = 'WITHDRAWAL_PAID' AND e.line_kind = 'WITHDRAWAL_NET'), 0)::text
           AS "affiliatePayouts",
         COALESCE(SUM(e.amount) FILTER (WHERE j.kind = 'WITHDRAWAL_PAID' AND e.line_kind = 'WITHDRAWAL_TAX'), 0)::text
           AS tax,
         COALESCE(SUM(e.amount) FILTER (WHERE j.kind = 'WHOLESALER_PAID' AND e.line_kind = 'WHOLESALER_PAYOUT'
                                          AND a.type = 'COD_CLEARING'), 0)::text AS "wholesalerPayouts"
    FROM finance.journal j
    JOIN finance.ledger_entry e ON e.journal_id = j.id
    JOIN finance.account a ON a.id = e.account_id
   WHERE j.kind IN ('WITHDRAWAL_PAID', 'WHOLESALER_PAID')
     AND j.occurred_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Tashkent'
     AND j.occurred_at < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent'
   GROUP BY 1`;

const ZERO: FinanceDashboardFlowDto = {
  elchiReceived: 0,
  elchiOrders: 0,
  refusalFee: 0,
  affiliatePayouts: 0,
  tax: 0,
  wholesalerPayouts: 0,
  net: 0,
  reconciliationDiff: 0,
  withdrawalMedianHours: null,
};

function dayKeys(from: string, to: string): string[] {
  const keys: string[] = [];
  for (
    let t = Date.parse(`${from}T00:00:00Z`);
    t <= Date.parse(`${to}T00:00:00Z`);
    t += 86_400_000
  )
    keys.push(new Date(t).toISOString().slice(0, 10));
  return keys;
}

/**
 * BE-105 (MOL-9): moliya paneli — mavjud hisoblarning yig‘masi, yangi qoida yo‘q:
 * - Elchi o‘tkazmalari va rad to‘lovi — Elchi sverkasi kunlari (FE-19 `elchiTotal`, `refusalFee`, o‘tkazma kuni);
 * - to‘lovlar va soliq — ledger jurnallari («To‘landi» kuni);
 * - qoldiqlar — hisob keshi tur bo‘yicha (BE-62 `accounts`), kutilayotgan — Elchi hisobi (BE-62 `elchi-account`);
 * - sverka farqi va yechish medianasi — 9-bo‘lim moliya qismi (BE-46 `PlatformMetricsService`).
 * Birinchi uchtasi bitta snapshot va bitta muddatda (`readWithTimeout`); 9-bo‘lim qismi — o‘z o‘qishida.
 */
@Injectable()
export class FinanceDashboardService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly accounts: FinanceAccountsService,
    private readonly elchi: ElchiAccountService,
    private readonly metrics: PlatformMetricsService,
  ) {}

  protected now(): Date {
    return new Date();
  }

  async dashboard(input: {
    from?: unknown;
    to?: unknown;
  }): Promise<FinanceDashboardDto> {
    const [from, to] = validRange(input?.from, input?.to);
    const today = tashkentDate(this.now());
    const { payouts, overview, elchi } = await readWithTimeout(
      this.dataSource,
      async (q) => ({
        payouts: await q<
          Array<{
            day: string;
            affiliatePayouts: string;
            tax: string;
            wholesalerPayouts: string;
          }>
        >(PAYOUTS_SQL, [from, to]),
        overview: await this.accounts.overviewIn(q, {}),
        elchi: await this.elchi.summaryIn(q, { from, to }, today),
      }),
    );
    const finance = await this.metrics.platform({ from, to });

    const days = new Map<string, FinanceDashboardFlowDto>(
      dayKeys(from, to).map((day) => [day, { ...ZERO }]),
    );
    for (const d of elchi.transfers.days) {
      const flow = days.get(d.day);
      if (!flow) continue;
      flow.elchiReceived = d.elchiTotal;
      flow.elchiOrders = d.orders;
      flow.refusalFee = d.refusalFee;
    }
    for (const p of payouts) {
      const flow = days.get(p.day);
      if (!flow) continue;
      flow.affiliatePayouts = moneyFromDb(p.affiliatePayouts);
      flow.tax = moneyFromDb(p.tax);
      flow.wholesalerPayouts = moneyFromDb(p.wholesalerPayouts);
    }
    for (const r of finance.rows) {
      const flow = days.get(r.key);
      if (!flow) continue;
      flow.reconciliationDiff = r.reconciliationDiff;
      flow.withdrawalMedianHours = r.withdrawalMedianHours;
    }
    const rows: FinanceDashboardDayDto[] = [...days.entries()].map(
      ([day, flow]) => ({ day, ...withNet(flow) }),
    );
    const sum = (k: keyof FinanceDashboardFlowDto) =>
      rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
    const totals = withNet({
      elchiReceived: sum('elchiReceived'),
      elchiOrders: sum('elchiOrders'),
      refusalFee: sum('refusalFee'),
      affiliatePayouts: sum('affiliatePayouts'),
      tax: sum('tax'),
      wholesalerPayouts: sum('wholesalerPayouts'),
      net: 0,
      reconciliationDiff: finance.totals.reconciliationDiff,
      withdrawalMedianHours: finance.totals.withdrawalMedianHours,
    });
    return {
      generatedAt: this.now(),
      from,
      to,
      days: rows,
      totals,
      balances: overview.types.map((t) => ({
        type: t.type as FinanceAccountType,
        hold: t.hold,
        available: t.available,
        balance: t.balance,
        technical: t.technical,
      })),
      elchiAwaiting: {
        count: elchi.awaiting.count,
        amount: elchi.awaiting.amount,
        lateCount: elchi.awaiting.late.count,
        lateAmount: elchi.awaiting.late.amount,
      },
    };
  }
}

function withNet(flow: FinanceDashboardFlowDto): FinanceDashboardFlowDto {
  return {
    ...flow,
    // soliq — ushlangan, hali davlatga o‘tkazilmagan (TAX hisobida qoladi) — sof oqimga kirmaydi [taklif]
    net: flow.elchiReceived - flow.affiliatePayouts - flow.wholesalerPayouts,
  };
}
