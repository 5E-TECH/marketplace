import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  CommissionReportActDto,
  CommissionReportDto,
  ElchiActDto,
  ElchiActLineDto,
  EsfChunk,
  EsfPeriodInput,
  EsfRow,
  EsfRowKind,
  EsfSummary,
  isLeadBigintId,
  LegalProvisionalReason,
  moneyFromDb,
  settlementNumber as actNumber,
  tashkentDate,
  wholesalerSalesPeriod,
  WholesalerSettlementStatus,
} from '@app/common';
import {
  COMMISSION_ACTS,
  COMMISSION_PRODUCTS,
  ELCHI_DAYS,
  ELCHI_LINES,
  ELCHI_RETURNED_KEPT,
  ELCHI_ROUNDING,
  ELCHI_TOTALS,
  ESF_READY,
  ESF_RETURNS_CHUNK,
  ESF_RETURNS_TOTALS,
  ESF_SALES_CHUNK,
  ESF_SALES_TOTALS,
  NOT_IN_ACT,
  OUTSTANDING_DEBT,
  RETURN_ROWS,
  RETURN_WINDOW_DAYS,
  WEEK_OPEN,
} from './legal-documents.sql';
import { ReadQuery, readWithTimeout } from './remittance.service';
import { monthRange, PAYER } from './tax-withholding.service';

/** ESF bo‘lagidagi qatorlar (BE-79 eksport bo‘lagi kabi). */
export const ESF_CHUNK_ROWS = 1_000;
export const ELCHI_ACT_FUTURE_MONTH = 'month: kelajakdagi oy uchun akt yo‘q';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** `YYYY-MM-DD` kuni Toshkentda boshlanadigan lahza. */
const dayStartMs = (day: string) =>
  Date.parse(`${day}T00:00:00Z`) - 5 * HOUR_MS;
const sum = <T>(items: T[], pick: (item: T) => number): number =>
  items.reduce((total, item) => total + pick(item), 0);

interface Row {
  rowId: string;
  actId: string;
  actPeriodStart: string;
  actPeriodEnd: string;
  wholesalerId: string;
  orderNumber: string;
  deliveredOn: string;
  returnedOn: string | null;
  productId: string | null;
  quantity: number;
  base: string;
  sale: string;
  affiliate: string;
  callCenter: string;
  elchi: string;
  platform: string;
}

/**
 * BE-125 (TZ 8, MOL-1, ELC-4, ELC-5): yuridik va soliq hujjatlari ma’lumoti — faqat o‘qish; har javob bitta
 * REPEATABLE READ snapshotdan.
 * - `elchiAct` — ELCHI hisobining oylik aylanmasi (TC1). Hisoblangan, Elchi ushlagan va qaytarish bilan bekor
 *   qilingan summalar alohida: teskari yozuv «to‘lov» emas.
 * - `commissionReport` — bitta optovikning davrdagi haftalik aktlari (TC2: jami = akt-sverkalar yig‘indisi), akt
 *   muzlatilgandan keyingi qaytarishlar alohida.
 * - `esfSummary` / `esfChunk` — faqat muzlatilgan aktlar: READY aktdan qator chiqib, keyingi aktga qayta kirishi mumkin
 *   (bir sotuv ikki faylda chiqib qolardi).
 */
@Injectable()
export class LegalDocumentsService {
  constructor(private readonly db: DataSource) {}

  /** Hozirgi vaqt (testda almashtiriladi). */
  protected nowMs(): number {
    return Date.now();
  }

  /** ESF bo‘lagi hajmi (testda kichraytiriladi). */
  protected chunkRows(): number {
    return ESF_CHUNK_ROWS;
  }

  // ---------------------------------------------------------------- Elchi

  async elchiAct(input: { month: string }): Promise<ElchiActDto> {
    const month = String(input?.month ?? '');
    const { from, to } = monthRange(month);
    const now = this.nowMs();
    if (Date.parse(from) > now)
      throw new BadRequestException(ELCHI_ACT_FUTURE_MONTH);
    return readWithTimeout(this.db, async (q: ReadQuery) => {
      const [t] = await q<
        Array<{
          opening: string;
          closing: string;
          credit: string;
          debit: string;
          entries: number;
          entriesSum: string;
          accountBalance: string;
        }>
      >(ELCHI_TOTALS, [from, to]);
      const lines = (
        await q<Array<Omit<ElchiActLineDto, 'amount'> & { amount: string }>>(
          ELCHI_LINES,
          [from, to],
        )
      ).map((l) => ({ ...l, amount: moneyFromDb(l.amount) }));
      const days = await q<
        Array<{
          day: string;
          accrued: string;
          withheld: string;
          cancelled: string;
        }>
      >(ELCHI_DAYS, [from, to]);
      const [kept] = await q<Array<{ orders: number; amount: string }>>(
        ELCHI_RETURNED_KEPT,
        [to],
      );
      const [rounding] = await q<Array<{ amount: string }>>(ELCHI_ROUNDING, [
        from,
        to,
      ]);
      const payer = await this.payer(q, Math.min(Date.parse(to), now));
      const opening = moneyFromDb(t.opening);
      const closing = moneyFromDb(t.closing);
      const of = (...kinds: string[]) =>
        sum(
          lines.filter((l) => kinds.includes(l.journalKind)),
          (l) => l.amount,
        );
      const accrued = of('ORDER_DELIVERED', 'ORDER_REFUSED');
      // `0 - x`: bo‘sh oyda −0 emas, 0
      const withheld = 0 - of('ELCHI_SETTLEMENT');
      const cancelled = 0 - of('ORDER_REVERSAL');
      const accountBalance = moneyFromDb(t.accountBalance);
      const entriesSum = moneyFromDb(t.entriesSum);
      return {
        month,
        from: `${month}-01`,
        to: tashkentDate(new Date(Date.parse(to) - 1)),
        closed: Date.parse(to) <= now,
        opening,
        accrued,
        withheld,
        cancelled,
        closing,
        creditTurnover: moneyFromDb(t.credit),
        debitTurnover: moneyFromDb(t.debit),
        entries: t.entries,
        lines,
        days: days.map((d) => ({
          day: d.day,
          accrued: moneyFromDb(d.accrued),
          withheld: moneyFromDb(d.withheld),
          cancelled: moneyFromDb(d.cancelled),
        })),
        returnedKept: {
          orders: kept.orders,
          amount: moneyFromDb(kept.amount),
        },
        deliveryRounding: moneyFromDb(rounding.amount),
        ledger: {
          accountBalance,
          entriesSum,
          ok:
            accountBalance === entriesSum &&
            opening + accrued - withheld - cancelled === closing,
        },
        ...payer,
      };
    });
  }

  // ---------------------------------------------------------------- komissioner hisoboti

  async commissionReport(input: {
    wholesalerId: string;
    from: string;
    to: string;
  }): Promise<CommissionReportDto> {
    const { from, to, wholesalerId } = this.period(input);
    if (!wholesalerId) throw new BadRequestException('wholesalerId kerak');
    const scope = [from, to, wholesalerId];
    return readWithTimeout(this.db, async (q: ReadQuery) => {
      const actRows = await q<
        Array<{
          id: string;
          periodStart: string;
          periodEnd: string;
          status: WholesalerSettlementStatus;
          total: string;
          debt: string;
          storage: string;
          early: string;
          exported: string | null;
          paidOn: string | null;
          items: number;
          entriesSum: string;
          deliveredFrom: string | null;
          deliveredTo: string | null;
        }>
      >(COMMISSION_ACTS, scope);
      const productRows = await q<
        Array<
          Pick<
            Row,
            | 'productId'
            | 'base'
            | 'sale'
            | 'affiliate'
            | 'callCenter'
            | 'elchi'
            | 'platform'
          > & {
            quantity: string;
            readyReturnedBase: string;
            readyReturnedSale: string;
          }
        >
      >(COMMISSION_PRODUCTS, scope);
      const returnRows = (await q<Row[]>(RETURN_ROWS, scope)).map((r) =>
        toRow(r, EsfRowKind.RETURN),
      );
      const [debt] = await q<
        Array<{
          amount: string;
          includesStorage: boolean;
          includesEarly: boolean;
          earlyOpen: string;
        }>
      >(OUTSTANDING_DEBT, [wholesalerId]);
      const [open] = await q<
        Array<{
          holdItems: number;
          holdAmount: string;
          availableItems: number;
          availableAmount: string;
        }>
      >(NOT_IN_ACT, [wholesalerId, to]);

      const acts = actRows.map((a): CommissionReportActDto => {
        const ready = a.status === WholesalerSettlementStatus.READY;
        return {
          id: a.id,
          number: actNumber(a.id),
          periodStart: a.periodStart,
          periodEnd: a.periodEnd,
          status: a.status,
          items: a.items,
          totalAmount: moneyFromDb(a.total),
          storageAmount: moneyFromDb(a.storage),
          earlyPaymentAmount: moneyFromDb(a.early),
          // READY: qarz bank faylida hisoblanadi — bungacha «0» deb ko‘rsatish noto‘g‘ri bo‘lardi
          debtDeducted: ready ? null : moneyFromDb(a.debt),
          payable: ready ? null : moneyFromDb(a.exported),
          paidOn: a.paidOn,
        };
      });
      const products = productRows.map((p) => ({
        productId: p.productId,
        productName: null,
        quantity: Number(p.quantity ?? 0),
        base: moneyFromDb(p.base),
        sale: moneyFromDb(p.sale),
      }));
      const payableOf = (status: WholesalerSettlementStatus) =>
        sum(
          acts.filter((a) => a.status === status),
          (a) => a.payable ?? 0,
        );
      const base = sum(products, (p) => p.base);
      const sale = sum(products, (p) => p.sale);
      // qaytarish qatorlari manfiy — hisobotda musbat
      const returnedBase = 0 - sum(returnRows, (r) => r.base);
      const returnedSale = 0 - sum(returnRows, (r) => r.sale);
      const readyReturnedBase = sum(productRows, (p) =>
        moneyFromDb(p.readyReturnedBase),
      );
      const readyReturnedSale = sum(productRows, (p) =>
        moneyFromDb(p.readyReturnedSale),
      );
      const actsSum = sum(acts, (a) => a.totalAmount);
      const days = (key: 'deliveredFrom' | 'deliveredTo') =>
        actRows
          .map((a) => a[key])
          .filter((d): d is string => !!d)
          .sort();
      return {
        wholesaler: {
          id: wholesalerId,
          name: null,
          tin: null,
          contractNumber: null,
          contractDate: null,
        },
        from,
        to,
        deliveredFrom: days('deliveredFrom')[0] ?? null,
        deliveredTo: days('deliveredTo').at(-1) ?? null,
        provisional: await this.provisional(
          q,
          { from, to, wholesalerId },
          acts.some((a) => a.status === WholesalerSettlementStatus.READY),
        ),
        acts,
        products,
        returns: returnRows.map((r) => ({
          actNumber: r.actNumber,
          orderNumber: r.orderNumber,
          productId: r.productId,
          productName: null,
          quantity: 0 - r.quantity,
          base: 0 - r.base,
          sale: 0 - r.sale,
          returnedOn: r.returnedOn!,
        })),
        totals: {
          quantity: sum(products, (p) => p.quantity),
          base,
          sale,
          saleMinusBase: sale - base,
          split: {
            affiliate: sum(productRows, (p) => moneyFromDb(p.affiliate)),
            callCenter: sum(productRows, (p) => moneyFromDb(p.callCenter)),
            elchi: sum(productRows, (p) => moneyFromDb(p.elchi)),
            platform: sum(productRows, (p) => moneyFromDb(p.platform)),
          },
          returnedQuantity: 0 - sum(returnRows, (r) => r.quantity),
          returnedBase,
          returnedSale,
          readyReturnedBase,
          readyReturnedSale,
          netBase: base - returnedBase - readyReturnedBase,
          netSale: sale - returnedSale - readyReturnedSale,
          storageAmount: sum(acts, (a) => a.storageAmount),
          earlyPaymentAmount: sum(acts, (a) => a.earlyPaymentAmount),
          debtDeducted: sum(acts, (a) => a.debtDeducted ?? 0),
          paid: payableOf(WholesalerSettlementStatus.PAID),
          awaitingPayment: payableOf(WholesalerSettlementStatus.EXPORTED),
          readyBase: sum(
            acts.filter((a) => a.status === WholesalerSettlementStatus.READY),
            (a) => a.totalAmount,
          ),
        },
        outstandingDebt: Math.max(0, moneyFromDb(debt.amount)),
        debtIncludesStorage: debt.includesStorage,
        debtIncludesEarlyPayment: debt.includesEarly,
        earlyPaymentsOpen: moneyFromDb(debt.earlyOpen),
        notInAct: {
          holdItems: open.holdItems,
          holdAmount: moneyFromDb(open.holdAmount),
          availableItems: open.availableItems,
          availableAmount: moneyFromDb(open.availableAmount),
        },
        ledger: {
          entriesSum: base,
          actsSum,
          // har akt alohida: ikki aktdagi qarama-qarshi farq jamida ko‘rinmay qolmasin
          ok:
            base === actsSum &&
            actRows.every(
              (a) => moneyFromDb(a.entriesSum) === moneyFromDb(a.total),
            ),
        },
        ...(await this.payer(q, this.periodEndMs(to))),
      };
    });
  }

  // ---------------------------------------------------------------- ESF ma’lumoti

  async esfSummary(input: Partial<EsfPeriodInput>): Promise<EsfSummary> {
    const { from, to, wholesalerId } = this.period(input);
    const scope = [from, to, wholesalerId];
    return readWithTimeout(this.db, async (q: ReadQuery) => {
      const read = async (sql: string) => {
        const [t] = await q<
          Array<{
            rows: number;
            base: string;
            sale: string;
            wholesalerIds: string[];
          }>
        >(sql, scope);
        return {
          ids: t.wholesalerIds,
          totals: {
            rows: t.rows,
            base: moneyFromDb(t.base),
            sale: moneyFromDb(t.sale),
          },
        };
      };
      const sales = await read(ESF_SALES_TOTALS);
      const returns = await read(ESF_RETURNS_TOTALS);
      const [ready] = await q<
        Array<{ acts: number; items: number; amount: string }>
      >(ESF_READY, scope);
      return {
        from,
        to,
        wholesalerId,
        provisional: await this.provisional(
          q,
          { from, to, wholesalerId },
          ready.acts > 0,
        ),
        totals: {
          rows: sales.totals.rows + returns.totals.rows,
          base: sales.totals.base + returns.totals.base,
          sale: sales.totals.sale + returns.totals.sale,
        },
        sales: sales.totals,
        returns: returns.totals,
        ready: { ...ready, amount: moneyFromDb(ready.amount) },
        wholesalerIds: [...new Set([...sales.ids, ...returns.ids])],
        ...(await this.payer(q, this.periodEndMs(to))),
      };
    });
  }

  /** Bo‘lak: avval sotuv, keyin qaytarish qatorlari; `after` — oldingi bo‘lakning `nextAfter` i. */
  async esfChunk(
    input: Partial<EsfPeriodInput> & { after?: string | null },
  ): Promise<EsfChunk> {
    const { from, to, wholesalerId } = this.period(input);
    const cursor = /^(SALE|RETURN):(\d{1,18})$/.exec(
      String(input.after ?? `${EsfRowKind.SALE}:0`),
    );
    if (!cursor) throw new BadRequestException('after noto‘g‘ri');
    const kind = cursor[1] as EsfRowKind;
    const limit = this.chunkRows();
    return readWithTimeout(this.db, async (q: ReadQuery) => {
      const rows = await q<Row[]>(
        kind === EsfRowKind.SALE ? ESF_SALES_CHUNK : ESF_RETURNS_CHUNK,
        [from, to, wholesalerId, cursor[2], limit],
      );
      return {
        rows: rows.map((r) => toRow(r, kind)),
        nextAfter:
          rows.length === limit
            ? `${kind}:${rows[rows.length - 1].rowId}`
            : kind === EsfRowKind.SALE
              ? `${EsfRowKind.RETURN}:0`
              : null,
      };
    });
  }

  // ---------------------------------------------------------------- umumiy

  /** Davr (gateway bilan bir qoida) va ixtiyoriy optovik. */
  private period(
    input: Partial<Record<keyof EsfPeriodInput, unknown>> | undefined,
  ): EsfPeriodInput {
    const wholesalerId = input?.wholesalerId ?? null;
    if (wholesalerId !== null && !isLeadBigintId(wholesalerId))
      throw new BadRequestException('wholesalerId noto‘g‘ri');
    return { ...wholesalerSalesPeriod(input?.from, input?.to), wholesalerId };
  }

  /** Davr oxiri (yoki hozir, davr tugamagan bo‘lsa) — platforma rekvizitlari shu sanadagi sozlamadan. */
  private periodEndMs(to: string): number {
    return Math.min(dayStartMs(to) + DAY_MS, this.nowMs());
  }

  private async payer(
    q: ReadQuery,
    atMs: number,
  ): Promise<{ payerName: string | null; payerTin: string | null }> {
    const [row] = await q<
      Array<{ payerName: string | null; payerTin: string | null }>
    >(PAYER, [new Date(atMs).toISOString()]);
    return {
      payerName: row?.payerName?.trim() || null,
      payerTin: row?.payerTin?.trim() || null,
    };
  }

  /**
   * Hujjat nega yakuniy emas. Hafta (dushanba–yakshanba) akti dushanba 09:00 (Toshkent) da tuziladi
   * (`SettlementService.weekly`), lekin `run` keyingi dushanbagacha shu haftaga akt qo‘shishi mumkin — soatning o‘zi
   * yetarli emas, `WEEK_OPEN` ma’lumotdan tekshiradi. Keyingi dushanbadan sotuv yangi haftaga o‘tadi.
   */
  private async provisional(
    q: ReadQuery,
    scope: EsfPeriodInput,
    hasReady: boolean,
  ): Promise<LegalProvisionalReason[]> {
    const { from, to, wholesalerId } = scope;
    const now = this.nowMs();
    const [window] = await q<Array<{ days: number }>>(RETURN_WINDOW_DAYS, [
      new Date(now).toISOString(),
    ]);
    const reasons: LegalProvisionalReason[] = [];
    if (dayStartMs(to) + DAY_MS > now)
      reasons.push(LegalProvisionalReason.PERIOD_NOT_ENDED);
    // davrdagi oxirgi yakshanba va undan keyingi dushanba boshi
    const weekday = new Date(`${to}T00:00:00Z`).getUTCDay();
    const sunday = dayStartMs(to) - weekday * DAY_MS;
    const monday = sunday + DAY_MS;
    if (sunday >= dayStartMs(from) && window) {
      const [week] =
        now >= monday + 9 * HOUR_MS && now < monday + 7 * DAY_MS
          ? await q<Array<{ open: boolean }>>(WEEK_OPEN, [
              tashkentDate(new Date(sunday)),
              wholesalerId,
              window.days,
            ])
          : [{ open: now < monday + 9 * HOUR_MS }];
      if (week.open) reasons.push(LegalProvisionalReason.LAST_WEEK_OPEN);
    }
    if (hasReady) reasons.push(LegalProvisionalReason.READY_ACTS);
    if (!window) reasons.push(LegalProvisionalReason.RETURN_WINDOW_NOT_SET);
    return reasons;
  }
}

function toRow(r: Row, kind: EsfRowKind): EsfRow {
  return {
    kind,
    actNumber: actNumber(r.actId),
    actPeriodStart: r.actPeriodStart,
    actPeriodEnd: r.actPeriodEnd,
    wholesalerId: r.wholesalerId,
    orderNumber: r.orderNumber,
    deliveredOn: r.deliveredOn,
    returnedOn: r.returnedOn,
    productId: r.productId,
    quantity: Number(r.quantity),
    base: moneyFromDb(r.base),
    sale: moneyFromDb(r.sale),
    split: {
      affiliate: moneyFromDb(r.affiliate),
      callCenter: moneyFromDb(r.callCenter),
      elchi: moneyFromDb(r.elchi),
      platform: moneyFromDb(r.platform),
    },
  };
}
