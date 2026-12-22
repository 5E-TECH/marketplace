import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  EsfRow,
  EsfRowKind,
  LeadOrderStatus,
  LegalProvisionalReason,
  WholesalerSettlementStatus,
} from '@app/common';
import { FINANCE_DB } from '../database';
import { BalanceCheckService } from './balance-check.service';
import { LedgerService } from './ledger.service';
import * as sql from './legal-documents.sql';
import {
  ELCHI_ACT_FUTURE_MONTH,
  LegalDocumentsService,
} from './legal-documents.service';
import { orderEvent } from './order-events.samples';
import { SettlementService } from './settlement.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** Session advisory lock: finance sxemasi testlari ketma-ket (BE-23 tekshiruvi bilan bir qulf). */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;

/** BE-125: yuridik hujjatlar ma’lumoti — haqiqiy PostgreSQL, BE-22 ledger va BE-33 haftalik aktlar orqali. */
describePostgres('BE-125 yuridik hujjatlar (PostgreSQL)', () => {
  let ds: DataSource;
  let schemaLock: Client | undefined;
  let ledger: LedgerService;
  let settlements: SettlementService;
  let docs: LegalDocumentsService;
  let check: BalanceCheckService;
  let now = Date.parse('2027-03-01T00:00:00Z');
  let seq = 0;

  /** 2027-01-11 dushanba 09:00: davr 01-04 … 01-10; keyingi haftalar +7 kun. */
  const MONDAY = '2027-01-11T04:00:00.000Z';
  const NEXT_MONDAY = '2027-01-18T04:00:00.000Z';
  const JANUARY = { from: '2027-01-01', to: '2027-01-31' };

  const catalog = {
    send: jest.fn((_pattern: unknown, data: { ids?: string[] }) =>
      of(
        (data.ids ?? []).map((id) => ({
          id,
          name: `Optovik ${id}`,
          tin: '301234567',
          bankName: 'Bank',
          bankAccount: '20208000900123456789',
          bankMfo: '00450',
          contractNumber: 'K-12',
          contractDate: '2026-12-01',
        })),
      ),
    ),
  };

  /** Yozuv vaqtini suradi: `created_at` real «hozir» bo‘ladi, testga esa aniq oy kerak. */
  const postedAt = (orderId: string, kind: string, at: string) =>
    ds.query(
      `WITH j AS (UPDATE finance.journal SET created_at = $3 WHERE order_id = $1 AND kind = $2 RETURNING id)
       UPDATE finance.ledger_entry SET created_at = $3 WHERE journal_id IN (SELECT id FROM j)`,
      [orderId, kind, at],
    );

  /** Yetkazilgan buyurtma: bazaviy 140 000, sotuv 251 000 + yashirin yetkazish. */
  const deliver = async (
    at: string,
    options: { wholesalerId?: string; hidden?: number; quantity?: number } = {},
  ) => {
    const { wholesalerId = '501', hidden = 0, quantity = 1 } = options;
    const orderId = String(700 + ++seq);
    // `split` qiymatlari qator uchun (soni bilan), narxlar — dona uchun
    const price = 251000 + hidden;
    await ledger.onOrderStatusChanged(
      orderEvent(
        {
          eventId: `d-${orderId}`,
          orderId,
          orderNumber: `L-${orderId}`,
          leadId: String(8000 + seq),
          affiliateId: '42',
          wholesalerId,
          occurredAt: at,
          codAmount: price * quantity + 40000,
        },
        {
          quantity,
          approvedPrice: price,
          salePrice: price,
          split: {
            affiliateFee: 65000,
            callCenterFee: 12000,
            hiddenDelivery: hidden,
          },
        },
      ),
    );
    await postedAt(orderId, 'ORDER_DELIVERED', at);
    return orderId;
  };

  const remit = async (orderId: string, at: string, paid = 251000) => {
    await ledger.onRemittance({
      schemaVersion: 2,
      eventId: `rem-${orderId}`,
      orderId,
      shipmentId: `s-${orderId}`,
      elchiStatus: 'paid',
      collectedFromCustomer: paid + 40000,
      elchiFee: 40000,
      marketPaidAmount: paid,
      occurredAt: at,
    });
    await postedAt(orderId, 'ELCHI_SETTLEMENT', at);
  };

  const refuse = async (at: string) => {
    const orderId = String(700 + ++seq);
    await ledger.onOrderStatusChanged(
      orderEvent({
        eventId: `r-${orderId}`,
        orderId,
        leadId: String(8000 + seq),
        status: LeadOrderStatus.REFUSED,
        occurredAt: at,
      }),
    );
    await postedAt(orderId, 'ORDER_REFUSED', at);
    return orderId;
  };

  const giveBack = async (orderId: string, at: string, quantity = 1) => {
    await ledger.onOrderReturned({
      eventId: `ret-${orderId}`,
      orderId,
      returnRequestId: `rr-${orderId}`,
      items: [{ productId: '88', quantity }],
      occurredAt: at,
    } as never);
    await postedAt(orderId, 'ORDER_REVERSAL', at);
  };

  /** Yetkazilgan va puli kelgan. */
  const sell = async (
    at: string,
    options: { wholesalerId?: string; quantity?: number } = {},
  ) => {
    const orderId = await deliver(at, options);
    await remit(orderId, at, 251000 * (options.quantity ?? 1));
    return orderId;
  };

  const pay = async (periodEnd: string) => {
    await settlements.bankFile({ periodEnd });
    const { items } = await settlements.list({
      query: { periodEnd, status: WholesalerSettlementStatus.EXPORTED },
    });
    for (const s of items)
      await settlements.markPaid({ id: s.id, paidBy: '7' });
  };

  const window = () =>
    ds.query(
      `INSERT INTO finance.setting (key, value, effective_from, changed_by)
       VALUES ('return_window_days', 10, '2026-01-01T00:00:00Z', 'test')`,
    );

  /** Optovik akt-sverkalari — BE-33 ro‘yxatining o‘zi (hisobotdan mustaqil manba). */
  const actsTotal = async (wholesalerId?: string) =>
    (await settlements.list({ query: { wholesalerId, limit: 100 } })).items;

  const esfAll = async (period: {
    from: string;
    to: string;
    wholesalerId?: string | null;
  }) => {
    const rows: EsfRow[] = [];
    let after: string | null = null;
    do {
      const chunk = await docs.esfChunk({ ...period, after });
      rows.push(...chunk.rows);
      after = chunk.nextAfter;
    } while (after);
    return rows;
  };

  const expectBalanced = async () => {
    const r = await check.run();
    expect(r.details.accounts).toEqual([]);
    expect(r.details.unbalancedJournals).toEqual([]);
  };

  beforeAll(async () => {
    if (!new URL(url!).pathname.endsWith('_finance_test'))
      throw new Error(
        'FINANCE_TEST_DATABASE_URL nomi _finance_test bilan tugashi kerak',
      );
    schemaLock = new Client({ connectionString: url });
    await schemaLock.connect();
    await schemaLock.query('SELECT pg_advisory_lock($1)', [
      FINANCE_SCHEMA_TEST_LOCK,
    ]);
    const admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query('DROP SCHEMA IF EXISTS finance CASCADE');
    await admin.query('CREATE SCHEMA finance');
    await admin.end();
    ds = await new DataSource({
      type: 'postgres',
      url,
      schema: 'finance',
      entities: FINANCE_DB.entities,
      migrations: FINANCE_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    jest
      .spyOn(SettlementService.prototype as never, 'nowMs' as never)
      .mockImplementation((() => now) as never);
    jest
      .spyOn(LegalDocumentsService.prototype as never, 'nowMs' as never)
      .mockImplementation((() => now) as never);
    ledger = new LedgerService(ds);
    settlements = new SettlementService(ds, ledger, catalog as never);
    docs = new LegalDocumentsService(ds);
    check = new BalanceCheckService(ds);
  }, 300_000);

  beforeEach(async () => {
    now = Date.parse('2027-03-01T00:00:00Z');
    await ds.query(`TRUNCATE finance.return_pending, finance.settlement_dispute, finance.wholesaler_settlement_item,
      finance.wholesaler_settlement, finance.withdrawal_approval, finance.withdrawal_request, finance.ledger_entry,
      finance.journal, finance.remittance_item, finance.elchi_remittance, finance.balance_check,
      finance.processed_event, finance.event_failure, finance.fee_hold, finance.outbox_event, finance.text_setting,
      finance.order_fact`);
    await ds.query(`DELETE FROM finance.account WHERE owner_id <> ''`);
    await ds.query(
      `UPDATE finance.account SET hold_balance = 0, available_balance = 0`,
    );
    await ds.query(
      `DELETE FROM finance.setting WHERE key = 'return_window_days'`,
    );
    await settlements.updateSettings({
      dto: {
        payerName: 'Elchi Marketplace MChJ',
        payerTin: '305000000',
        payerAccount: '20208000900100000001',
        payerMfo: '01158',
        payerBankName: 'Kapitalbank',
        paymentPurposeCode: '00668',
      },
      changedBy: '1',
    });
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS finance CASCADE');
      await ds.destroy();
    }
    await schemaLock?.end();
  });

  describe('Elchi oylik akt-sverkasi', () => {
    /** ELCHI hisobining oylik aylanmasi — servisdan mustaqil, xom yozuvlardan. */
    const rawTurnover = async (from: string, to: string) => {
      const rows = (await ds.query(
        `SELECT e.amount::text AS amount FROM finance.ledger_entry e
           JOIN finance.account a ON a.id = e.account_id AND a.type = 'ELCHI'
          WHERE e.created_at >= $1 AND e.created_at < $2`,
        [from, to],
      )) as Array<{ amount: string }>;
      const amounts = rows.map((r) => BigInt(r.amount));
      const total = (pick: (n: bigint) => boolean) =>
        amounts.filter(pick).reduce((s, n) => s + n, 0n);
      return {
        entries: rows.length,
        credit: Number(total((n) => n > 0n)),
        debit: -Number(total((n) => n < 0n)),
      };
    };

    it('TC1: akt aylanmasi = ELCHI hisobi oylik aylanmasi; qoldiqlar oydan oyga o‘tadi; oy chegarasi Toshkent vaqti', async () => {
      // noyabr: hisoblandi, ushlanishi dekabrda
      const a = await deliver('2026-11-20T10:00:00Z', { hidden: 11000 });
      await remit(a, '2026-12-02T10:00:00Z');
      const b = await deliver('2026-12-05T10:00:00Z', { hidden: 7000 });
      await remit(b, '2026-12-07T10:00:00Z');
      await refuse('2026-12-08T10:00:00Z');
      // chegara: 31-dekabr 23:59 va 1-yanvar 00:00 (Toshkent)
      await deliver('2026-12-31T18:59:59Z', { hidden: 3000 });
      await deliver('2026-12-31T19:00:00Z', { hidden: 5000 });

      const nov = await docs.elchiAct({ month: '2026-11' });
      const dec = await docs.elchiAct({ month: '2026-12' });
      const jan = await docs.elchiAct({ month: '2027-01' });
      const raw = await rawTurnover(
        '2026-11-30T19:00:00Z',
        '2026-12-31T19:00:00Z',
      );
      expect(dec).toMatchObject({
        month: '2026-12',
        from: '2026-12-01',
        to: '2026-12-31',
        closed: true,
        opening: 11000,
        accrued: 30000,
        withheld: 18000,
        cancelled: 0,
        closing: 23000,
        creditTurnover: raw.credit,
        debitTurnover: raw.debit,
        entries: raw.entries,
        payerName: 'Elchi Marketplace MChJ',
        payerTin: '305000000',
      });
      expect(raw).toEqual({ entries: 5, credit: 30000, debit: 18000 });
      expect(nov.closing).toBe(dec.opening);
      expect(dec.closing).toBe(jan.opening);
      expect(jan).toMatchObject({ accrued: 5000, closing: 28000 });
      // turlar va kunlar yig‘indisi ham o‘sha aylanma
      expect(dec.lines.reduce((s, l) => s + l.amount, 0)).toBe(
        dec.closing - dec.opening,
      );
      expect(dec.days.map((d) => d.day)).toEqual([
        '2026-12-02',
        '2026-12-05',
        '2026-12-07',
        '2026-12-08',
        '2026-12-31',
      ]);
      expect(dec.days.reduce((s, d) => s + d.accrued, 0)).toBe(dec.accrued);
      expect(dec.days.reduce((s, d) => s + d.withheld, 0)).toBe(dec.withheld);
      // MOL-1: hisob keshi = hamma yozuvlar
      expect(jan.ledger).toEqual({
        accountBalance: 28000,
        entriesSum: 28000,
        ok: true,
      });
      await expectBalanced();
    });

    it('qaytarish «Elchi ushladi» emas: alohida qator, qoldiqdagi kelishilmagan qism ko‘rinadi', async () => {
      const paid = await deliver('2026-12-05T10:00:00Z', { hidden: 11000 });
      await remit(paid, '2026-12-07T10:00:00Z');
      await giveBack(paid, '2027-01-10T10:00:00Z');
      const held = await deliver('2027-01-05T10:00:00Z', { hidden: 4000 });
      await giveBack(held, '2027-01-06T10:00:00Z');

      expect(await docs.elchiAct({ month: '2026-12' })).toMatchObject({
        accrued: 11000,
        withheld: 11000,
        cancelled: 0,
        closing: 0,
        returnedKept: { orders: 0, amount: 0 },
      });
      const jan = await docs.elchiAct({ month: '2027-01' });
      expect(jan).toMatchObject({
        opening: 0,
        accrued: 4000,
        withheld: 0,
        cancelled: 15000,
        closing: -11000,
        returnedKept: { orders: 1, amount: 11000 },
      });
      expect(jan.ledger.ok).toBe(true);
      expect(
        await rawTurnover('2026-12-31T19:00:00Z', '2027-01-31T19:00:00Z'),
      ).toEqual({
        entries: 3,
        credit: jan.creditTurnover,
        debit: jan.debitTurnover,
      });
    });

    it('yaxlitlash qoldig‘i aktga kirmaydi, ma’lumot sifatida chiqadi', async () => {
      const id = await deliver('2026-12-05T10:00:00Z', { hidden: 11000 });
      await remit(id, '2026-12-07T10:00:00Z', 252000);
      const act = await docs.elchiAct({ month: '2026-12' });
      expect(act).toMatchObject({
        accrued: 11000,
        withheld: 11000,
        deliveryRounding: 1000,
      });
    });

    it('bo‘sh oy — nollar (−0 emas); joriy oy yopilmagan; kelajak va noto‘g‘ri oy — 400; kesh buzilsa ok: false', async () => {
      const empty = await docs.elchiAct({ month: '2027-02' });
      expect(empty).toMatchObject({
        opening: 0,
        accrued: 0,
        withheld: 0,
        cancelled: 0,
        closing: 0,
        closed: true,
        lines: [],
        days: [],
      });
      expect(Object.is(empty.withheld, 0)).toBe(true);
      expect((await docs.elchiAct({ month: '2027-03' })).closed).toBe(false);
      await expect(docs.elchiAct({ month: '2027-04' })).rejects.toThrow(
        ELCHI_ACT_FUTURE_MONTH,
      );
      await expect(docs.elchiAct({ month: '2027-13' })).rejects.toThrow(
        'month: YYYY-MM',
      );
      await deliver('2027-02-05T10:00:00Z', { hidden: 11000 });
      await ds.query(
        `UPDATE finance.account SET hold_balance = hold_balance + 1 WHERE type = 'ELCHI'`,
      );
      expect((await docs.elchiAct({ month: '2027-02' })).ledger).toEqual({
        accountBalance: 11001,
        entriesSum: 11000,
        ok: false,
      });
    });
  });

  describe('Komissioner hisoboti va ESF', () => {
    it('TC2: hisobot summasi = optovik akt-sverkalari yig‘indisi; boshqa optovik va boshqa davr kirmaydi', async () => {
      await window();
      await sell('2026-12-28T10:00:00Z');
      await sell('2026-12-29T10:00:00Z', { quantity: 3 });
      await sell('2026-12-29T10:00:00Z', { wholesalerId: '502' });
      await sell('2027-01-05T10:00:00Z');
      await settlements.run({ asOf: MONDAY });
      await pay('2027-01-10');
      await settlements.run({ asOf: NEXT_MONDAY });

      const acts = await actsTotal('501');
      expect(acts).toHaveLength(2);
      const sum = acts.reduce((s, a) => s + a.totalAmount, 0);
      const r = await docs.commissionReport({
        wholesalerId: '501',
        ...JANUARY,
      });
      expect(sum).toBe(700000);
      expect(r.totals.base).toBe(sum);
      expect(r.ledger).toEqual({ entriesSum: sum, actsSum: sum, ok: true });
      expect(r.acts.map((a) => a.number).sort()).toEqual(
        acts.map((a) => a.number).sort(),
      );
      expect(r.products).toEqual([
        {
          productId: '88',
          productName: null,
          quantity: 5,
          base: 700000,
          sale: 1255000,
        },
      ]);
      // farq tarkibi — ledger qatorlari, yig‘indisi sotuv − bazaviy
      const { split, saleMinusBase } = r.totals;
      expect(saleMinusBase).toBe(555000);
      expect(
        split.affiliate + split.callCenter + split.elchi + split.platform,
      ).toBe(saleMinusBase);
      expect(split).toMatchObject({ affiliate: 195000, callCenter: 36000 });
      expect(r).toMatchObject({
        deliveredFrom: '2026-12-28',
        deliveredTo: '2027-01-05',
        payerName: 'Elchi Marketplace MChJ',
      });
      // birinchi akt to‘langan, ikkinchisi READY — qarzi va o‘tkaziladigani hali noma’lum
      expect(r.acts[0]).toMatchObject({
        status: 'PAID',
        payable: 560000,
        debtDeducted: 0,
      });
      expect(r.acts[1]).toMatchObject({
        status: 'READY',
        payable: null,
        debtDeducted: null,
      });
      expect(r.totals).toMatchObject({
        paid: 560000,
        awaitingPayment: 0,
        readyBase: 140000,
      });
      expect(r.provisional).toEqual([LegalProvisionalReason.READY_ACTS]);
      // akt oxirgi kuni bo‘yicha: birinchi hafta alohida
      const week = await docs.commissionReport({
        wholesalerId: '501',
        from: '2027-01-10',
        to: '2027-01-10',
      });
      expect(week.totals.base).toBe(560000);
      expect(week.provisional).toEqual([]);
      const other = await docs.commissionReport({
        wholesalerId: '502',
        ...JANUARY,
      });
      expect(other.totals.base).toBe(140000);
      await expectBalanced();
    });

    it('to‘langan aktdan keyin qaytgan tovar: jami aktlar bilan teng qoladi, qaytarish alohida, qarz keyingi aktda ushlanadi', async () => {
      await window();
      await sell('2026-12-28T10:00:00Z');
      const back = await sell('2026-12-29T10:00:00Z');
      await settlements.run({ asOf: MONDAY });
      await pay('2027-01-10');
      await giveBack(back, '2027-01-13T10:00:00Z');
      const before = await docs.commissionReport({
        wholesalerId: '501',
        ...JANUARY,
      });
      expect(before.outstandingDebt).toBe(140000);
      expect(before.totals).toMatchObject({
        quantity: 2,
        base: 280000,
        returnedQuantity: 1,
        returnedBase: 140000,
        returnedSale: 251000,
        netBase: 140000,
        netSale: 251000,
      });
      expect(before.returns).toEqual([
        {
          actNumber: before.acts[0].number,
          orderNumber: `L-${back}`,
          productId: '88',
          productName: null,
          quantity: 1,
          base: 140000,
          sale: 251000,
          returnedOn: '2027-01-13',
        },
      ]);

      // keyingi akt: 2 ta tovar, 140 000 qarz ushlanadi
      await sell('2027-01-05T10:00:00Z');
      await sell('2027-01-06T10:00:00Z');
      await settlements.run({ asOf: NEXT_MONDAY });
      await pay('2027-01-17');
      const r = await docs.commissionReport({
        wholesalerId: '501',
        ...JANUARY,
      });
      const acts = await actsTotal('501');
      expect(r.totals.base).toBe(acts.reduce((s, a) => s + a.totalAmount, 0));
      expect(r.totals).toMatchObject({
        base: 560000,
        returnedBase: 140000,
        netBase: 420000,
        debtDeducted: 140000,
        paid: 420000,
      });
      expect(r.outstandingDebt).toBe(0);
      expect(r.provisional).toEqual([]);
      // qaytarish fevral hisobotiga kirmaydi
      expect(
        (
          await docs.commissionReport({
            wholesalerId: '501',
            from: '2027-02-01',
            to: '2027-02-28',
          })
        ).returns,
      ).toEqual([]);
      await expectBalanced();
    });

    it('hammasi qarzga ketgan (NETTED) akt: jami ichida, o‘tkaziladigani 0', async () => {
      await window();
      const back = await sell('2026-12-28T10:00:00Z');
      await settlements.run({ asOf: MONDAY });
      await pay('2027-01-10');
      await giveBack(back, '2027-01-13T10:00:00Z');
      await sell('2027-01-05T10:00:00Z');
      await settlements.run({ asOf: NEXT_MONDAY });
      await settlements.bankFile({ periodEnd: '2027-01-17' }).catch(() => null);
      const r = await docs.commissionReport({
        wholesalerId: '501',
        ...JANUARY,
      });
      expect(r.acts.at(-1)).toMatchObject({
        status: 'NETTED',
        totalAmount: 140000,
        debtDeducted: 140000,
        payable: 0,
      });
      expect(r.totals).toMatchObject({ base: 280000, netBase: 140000 });
      expect(r.outstandingDebt).toBe(0);
    });

    it('READY aktdan qaytib chiqqan tovar: hisobotda ham, ESF da ham sotuv yoki qaytarish bo‘lib qolmaydi', async () => {
      await window();
      const back = await sell('2026-12-28T10:00:00Z');
      await sell('2026-12-29T10:00:00Z');
      await settlements.run({ asOf: MONDAY });
      await giveBack(back, '2027-01-11T10:00:00Z');
      // muzlatilmaguncha ESF bo‘sh, READY alohida ko‘rinadi
      const early = await docs.esfSummary({ ...JANUARY, wholesalerId: null });
      expect(early.totals).toEqual({ rows: 0, base: 0, sale: 0 });
      expect(early.ready).toEqual({ acts: 1, items: 2, amount: 280000 });
      expect(early.provisional).toEqual([LegalProvisionalReason.READY_ACTS]);
      await settlements.bankFile({ periodEnd: '2027-01-10' });
      const r = await docs.commissionReport({
        wholesalerId: '501',
        ...JANUARY,
      });
      expect(r.totals.base).toBe(140000);
      expect(r.returns).toEqual([]);
      const rows = await esfAll({ ...JANUARY });
      expect(rows).toHaveLength(1);
      expect(rows[0].orderNumber).not.toBe(`L-${back}`);
    });

    it('ESF: qatorlar jami = komissioner hisobotlari (sotuv − qaytarish); bo‘laklar bilan ham bir xil', async () => {
      await window();
      await sell('2026-12-28T10:00:00Z', { quantity: 2 });
      const back = await sell('2026-12-29T10:00:00Z');
      await sell('2026-12-29T10:00:00Z', { wholesalerId: '502' });
      await settlements.run({ asOf: MONDAY });
      await pay('2027-01-10');
      await giveBack(back, '2027-01-13T10:00:00Z');

      const summary = await docs.esfSummary({ ...JANUARY, wholesalerId: null });
      const rows = await esfAll({ ...JANUARY });
      expect(rows.map((r) => r.kind)).toEqual([
        EsfRowKind.SALE,
        EsfRowKind.SALE,
        EsfRowKind.SALE,
        EsfRowKind.RETURN,
      ]);
      expect(rows.at(-1)).toMatchObject({
        orderNumber: `L-${back}`,
        returnedOn: '2027-01-13',
        quantity: -1,
        base: -140000,
        sale: -251000,
        split: { affiliate: -65000, callCenter: -12000, elchi: 0 },
      });
      const total = (pick: (r: EsfRow) => number) =>
        rows.reduce((s, r) => s + pick(r), 0);
      expect(summary.totals).toEqual({
        rows: rows.length,
        base: total((r) => r.base),
        sale: total((r) => r.sale),
      });
      expect([...summary.wholesalerIds].sort()).toEqual(['501', '502']);
      const reports = await Promise.all(
        ['501', '502'].map((wholesalerId) =>
          docs.commissionReport({ wholesalerId, ...JANUARY }),
        ),
      );
      expect(summary.totals.base).toBe(
        reports.reduce((s, r) => s + r.totals.netBase, 0),
      );
      expect(summary.totals.sale).toBe(
        reports.reduce((s, r) => s + r.totals.netSale, 0),
      );
      for (const r of rows)
        expect(
          r.split.affiliate +
            r.split.callCenter +
            r.split.elchi +
            r.split.platform,
        ).toBe(r.sale - r.base);
      // kichik bo‘lak: SQL kursor bilan bir marta, tartibda
      const ids: string[] = [];
      let after = '0';
      for (;;) {
        const part = (await ds.query(sql.ESF_SALES_CHUNK, [
          JANUARY.from,
          JANUARY.to,
          null,
          after,
          2,
        ])) as Array<{ rowId: string; orderNumber: string }>;
        ids.push(...part.map((p) => p.orderNumber));
        if (part.length < 2) break;
        after = part[part.length - 1].rowId;
      }
      expect(ids).toEqual(
        rows
          .filter((r) => r.kind === EsfRowKind.SALE)
          .map((r) => r.orderNumber),
      );
      // optovik filtri
      const own = await esfAll({ ...JANUARY, wholesalerId: '502' });
      expect(own.map((r) => r.wholesalerId)).toEqual(['502']);
    });

    it('akt yo‘q bo‘lsa «0» yakuniy ko‘rinmaydi: sabablar va aktga kirmagan sotuv chiqadi', async () => {
      await sell('2027-01-05T10:00:00Z');
      await deliver('2027-01-06T10:00:00Z'); // Elchi puli kelmagan
      const r = await docs.commissionReport({
        wholesalerId: '501',
        ...JANUARY,
      });
      expect(r.totals.base).toBe(0);
      expect(r.provisional).toEqual([
        LegalProvisionalReason.RETURN_WINDOW_NOT_SET,
      ]);
      expect(r.notInAct).toEqual({
        holdItems: 1,
        holdAmount: 140000,
        availableItems: 1,
        availableAmount: 140000,
      });
      // 31-yanvar 2027 — yakshanba: akti 1-fevral 09:00 da tuziladi
      await window();
      now = Date.parse('2027-02-01T03:59:00Z');
      expect(
        (await docs.commissionReport({ wholesalerId: '501', ...JANUARY }))
          .provisional,
      ).toEqual([LegalProvisionalReason.LAST_WEEK_NOT_RUN]);
      now = Date.parse('2027-02-01T04:00:00Z');
      expect(
        (await docs.commissionReport({ wholesalerId: '501', ...JANUARY }))
          .provisional,
      ).toEqual([]);
      now = Date.parse('2027-01-20T04:00:00Z');
      expect(
        (await docs.commissionReport({ wholesalerId: '501', ...JANUARY }))
          .provisional,
      ).toEqual([
        LegalProvisionalReason.PERIOD_NOT_ENDED,
        LegalProvisionalReason.LAST_WEEK_NOT_RUN,
      ]);
    });

    it('akt summasi ledgerdan farq qilsa — ok: false', async () => {
      await window();
      await sell('2026-12-28T10:00:00Z');
      await settlements.run({ asOf: MONDAY });
      await ds.query(
        `UPDATE finance.wholesaler_settlement SET total_amount = total_amount + 1`,
      );
      const r = await docs.commissionReport({
        wholesalerId: '501',
        ...JANUARY,
      });
      expect(r.ledger).toEqual({
        entriesSum: 140000,
        actsSum: 140001,
        ok: false,
      });
    });

    it('noto‘g‘ri kirish — 400', async () => {
      await expect(
        docs.commissionReport({ wholesalerId: '9'.repeat(19), ...JANUARY }),
      ).rejects.toThrow('wholesalerId');
      await expect(
        docs.commissionReport({
          wholesalerId: '501',
          from: '2027-02-01',
          to: '2027-01-01',
        }),
      ).rejects.toThrow();
      await expect(
        docs.esfChunk({ ...JANUARY, after: 'SALE:1; DROP' }),
      ).rejects.toThrow('after');
    });
  });
});
