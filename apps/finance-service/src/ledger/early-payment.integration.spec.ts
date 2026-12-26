import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  EarlyPaymentRuleCode,
  EarlyPaymentStatus,
  FinanceSettingKey,
  LeadOrderStatus,
  WholesalerSettlementStatus,
} from '@app/common';
import { inspectPdf } from '@app/common/pdf/pdf-inspect';
import { FINANCE_DB } from '../database';
import { Be120EarlyPayment1800000120000 } from '../migrations/1800000120000-be120-early-payment';
import { BalanceCheckService } from './balance-check.service';
import { EarlyPaymentService } from './early-payment.service';
import { FinanceSettingsService } from './finance-settings.service';
import { LedgerService } from './ledger.service';
import { LegalDocumentsService } from './legal-documents.service';
import { orderEvent } from './order-events.samples';
import { SettlementResponseService } from './settlement-response.service';
import { SettlementService } from './settlement.service';
import { StorageFeeService } from './storage-fee.service';
import { TaxWithholdingService } from './tax-withholding.service';
import { TurnoverTaxService } from './turnover-tax.service';
import { WholesalerBalanceService } from './wholesaler-balance.service';
import { WholesalerSalesExportService } from './wholesaler-sales-export.service';
import { wholesalerPosition } from './early-payment.sql';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
const M = 1_000_000;
const { FEE, LIMIT, STORAGE } = {
  FEE: FinanceSettingKey.EARLY_PAYMENT_FEE_PERCENT,
  LIMIT: FinanceSettingKey.EARLY_PAYMENT_LIMIT,
  STORAGE: FinanceSettingKey.STORAGE_FEE_PER_UNIT_DAY,
};
const WEEK1 = { asOf: '2027-01-11T04:00:00.000Z', end: '2027-01-10' };
const WEEK2 = { asOf: '2027-01-18T04:00:00.000Z', end: '2027-01-17' };
const WEEK3 = { asOf: '2027-01-25T04:00:00.000Z', end: '2027-01-24' };
/** Qaytarish muddati 10 kun: shu kunlarda yetkazilgani 1-, 2- va 3-haftalik aktga tushadi. */
const DUE = { week1: '2026-12-28', week2: '2027-01-04', week3: '2027-01-11' };

/**
 * BE-120 (TZ 6.8 MOL-10) haqiqiy PostgreSQL da: so‘rov → tasdiq → bank fayli → «To‘landi» → haftalik aktda ayirish.
 */
describePostgres('BE-120 optovikka erta to‘lov (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let ledger: LedgerService;
  let acts: SettlementService;
  let svc: EarlyPaymentService;
  let storage: StorageFeeService;
  let balances: WholesalerBalanceService;
  let check: BalanceCheckService;
  const noDetails = new Set<string>();
  const catalog = {
    send: jest.fn((_: unknown, data: { ids?: string[] }) =>
      of(
        data.ids
          ? data.ids.map((id) => ({
              id,
              name: `Optovik ${id} MCHJ`,
              tin: noDetails.has(id) ? null : '301234567',
              bankName: 'Ipoteka bank',
              bankAccount: '20208000900123456789',
              bankMfo: '00450',
              contractNumber: 'K-12',
              contractDate: '2026-12-01',
            }))
          : { shops: [], products: [], variants: [] },
      ),
    ),
  };

  let seq = 0;
  /** Yetkazilgan buyurtma: optovikka `amount`; `settled` — Elchi puli kelgan (AVAILABLE). */
  const deliver = async (
    amount: number,
    day: string,
    { wholesalerId = '501', settled = true } = {},
  ) => {
    const orderId = String(700 + ++seq);
    const sale = amount + 111_000;
    await ledger.onOrderStatusChanged(
      orderEvent(
        {
          eventId: `d-${orderId}`,
          orderId,
          leadId: String(8000 + seq),
          affiliateId: '42',
          wholesalerId,
          codAmount: sale + 40_000,
          occurredAt: `${day}T10:00:00.000Z`,
        },
        { basePrice: amount, approvedPrice: sale, salePrice: sale },
      ),
    );
    if (settled) await settle(orderId, sale, day);
    return orderId;
  };
  const settle = (orderId: string, sale: number, day: string) =>
    ledger.onRemittance({
      schemaVersion: 2,
      eventId: `rem-${orderId}`,
      orderId,
      shipmentId: `s-${orderId}`,
      elchiStatus: 'paid',
      collectedFromCustomer: sale + 40_000,
      elchiFee: 40_000,
      marketPaidAmount: sale,
      occurredAt: `${day}T10:00:00.000Z`,
    });
  const giveBack = (orderId: string, at = '2027-01-08T09:00:00.000Z') =>
    ledger.onOrderReturned({
      eventId: `ret-${orderId}`,
      orderId,
      returnRequestId: `RR-${orderId}`,
      items: [{ productId: '88', quantity: 1 }],
      occurredAt: at,
    });
  const setting = (key: string, value: number, from = '2026-12-01') =>
    ds.query(
      `INSERT INTO finance.setting (key, value, effective_from, changed_by) VALUES ($1, $2, $3, 'test')
       ON CONFLICT (key, effective_from) DO UPDATE SET value = EXCLUDED.value`,
      [key, value, `${from}T00:00:00+05:00`],
    );
  const enable = async (percent = 2, limit = 100 * M) => {
    await setting(FEE, percent);
    await setting(LIMIT, limit);
  };
  const store = (day: string, amount: number, wholesalerId = '501') =>
    storage.onDaily({
      eventId: `storage:${wholesalerId}:${day}`,
      wholesalerId,
      day,
      staleDays: 90,
      lots: [
        {
          lotId: '348',
          lotNumber: 'PS-000120',
          productId: '511',
          productName: 'Termos 1 l',
          sku: 'TRM-1L',
          quantity: amount / 1_000,
        },
      ],
    });

  const ask = (amount: number, wholesalerId = '501') =>
    svc.create({ wholesalerId, userId: '900', amount });
  const approve = async (id: string) => {
    let p = await svc.approve({ id, approverId: '7' });
    if (p.status === EarlyPaymentStatus.REQUESTED)
      p = await svc.approve({ id, approverId: '8' });
    return p;
  };
  const pay = async (amount: number, wholesalerId = '501') => {
    const { id } = await ask(amount, wholesalerId);
    await approve(id);
    await svc.bankFile({ id, exportedBy: '8' });
    return svc.markPaid({ id, paidBy: '7' });
  };
  const terms = async (wholesalerId = '501') =>
    (await svc.mine({ wholesalerId })).terms;
  const act = async (periodEnd: string, wholesalerId = '501') =>
    (await acts.list({ query: { periodEnd, wholesalerId } })).items[0];
  const payable = async (wholesalerId = '501') =>
    (await balances.balance({ wholesalerId })).payable;
  const lines = (file: { base64: string }) =>
    Buffer.from(file.base64, 'base64')
      .toString('utf8')
      .split('\r\n')
      .filter(Boolean)
      .slice(1);
  /** Haftalik akt: tuzish va bank fayli; o‘tkazma bo‘lmasa (404) — bo‘sh ro‘yxat. */
  const weekly = async (week: { asOf: string; end: string }) => {
    await acts.run({ asOf: week.asOf });
    return acts.bankFile({ periodEnd: week.end }).then(lines, (e: unknown) => {
      expect(e).toMatchObject({ status: 404 });
      return [];
    });
  };
  const count = async (table: string, where = 'TRUE') =>
    (
      (await ds.query(
        `SELECT COUNT(*)::int AS n FROM finance.${table} WHERE ${where}`,
      )) as Array<{ n: number }>
    )[0].n;
  const pdf = async (id: string) =>
    inspectPdf(Buffer.from((await acts.actPdf({ id })).base64, 'base64')).text;
  const report = () =>
    new LegalDocumentsService(ds).commissionReport({
      wholesalerId: '501',
      from: '2027-01-01',
      to: '2027-01-31',
    });
  const code = (errorCode: string, status = 400) => ({
    status,
    response: { errorCode },
  });

  beforeAll(async () => {
    if (!new URL(url!).pathname.endsWith('_finance_test'))
      throw new Error(
        'FINANCE_TEST_DATABASE_URL nomi _finance_test bilan tugashi kerak',
      );
    lock = new Client({ connectionString: url });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [FINANCE_SCHEMA_TEST_LOCK]);
    await lock.query('DROP SCHEMA IF EXISTS finance CASCADE');
    await lock.query('CREATE SCHEMA finance');
    ds = await new DataSource({
      type: 'postgres',
      url,
      schema: 'finance',
      entities: FINANCE_DB.entities as never,
      migrations: FINANCE_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    jest
      .spyOn(SettlementService.prototype as never, 'nowMs' as never)
      .mockReturnValue(Date.parse('2027-04-01T00:00:00Z') as never);
    ledger = new LedgerService(ds);
    acts = new SettlementService(ds, ledger, catalog as never);
    svc = new EarlyPaymentService(ds, ledger, acts);
    storage = new StorageFeeService(ds, ledger);
    balances = new WholesalerBalanceService(ds);
    check = new BalanceCheckService(ds);
    await acts.updateSettings({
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
  }, 300_000);

  beforeEach(async () => {
    noDetails.clear();
    await ds.query(
      `TRUNCATE finance.early_payment_approval, finance.early_payment, finance.storage_charge,
        finance.settlement_dispute, finance.wholesaler_settlement_item, finance.wholesaler_settlement,
        finance.ledger_entry, finance.journal, finance.remittance_item, finance.elchi_remittance,
        finance.return_pending, finance.balance_check, finance.processed_event, finance.event_failure CASCADE`,
    );
    await ds.query(`DELETE FROM finance.account WHERE owner_id <> ''`);
    await ds.query(
      `UPDATE finance.account SET hold_balance = 0, available_balance = 0`,
    );
    await ds.query(
      `DELETE FROM finance.setting WHERE key IN ('return_window_days', $1, $2, $3)`,
      [FEE, LIMIT, STORAGE],
    );
    await setting('return_window_days', 10, '2026-01-01');
  });

  // har holatdan keyin: jurnallar muvozanatda, kesh = yozuvlar yig‘indisi
  afterEach(async () => {
    if (ds?.isInitialized) expect((await check.run()).ok).toBe(true);
  });

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS finance CASCADE');
      await ds.destroy();
    }
    await lock?.end();
  });

  it('TC1 + TC2: 10 000 000 so‘rov, 2% → 9 800 000 bank faylida, 200 000 platformaga; keyingi haftalik aktda ayirildi', async () => {
    await enable();
    await deliver(12 * M, DUE.week1);
    expect(await terms()).toEqual({
      enabled: true,
      feePercent: 2,
      limit: 100 * M,
      limitUsed: 0,
      available: 12 * M,
      maxAmount: 12 * M,
      blockReason: null,
    });

    const p = await ask(10 * M);
    expect(p).toMatchObject({
      number: `ET-${p.id.padStart(6, '0')}`,
      amount: 10 * M,
      feePercent: 2,
      feeAmount: 200_000,
      netAmount: 9_800_000,
      status: 'REQUESTED',
      requiredApprovals: 2,
      settlement: null,
    });
    // so‘rov ledgerga yozilmaydi — faqat band
    expect(await payable()).toBe(12 * M);
    expect(await terms()).toMatchObject({ available: 2 * M, maxAmount: 0 });

    await approve(p.id);
    const file = await svc.bankFile({ id: p.id, exportedBy: '8' });
    expect(file.fileName).toBe(`bank-topshiriqnoma_${p.number}.csv`);
    const [row, ...rest] = lines(file);
    expect(rest).toEqual([]);
    expect(row).toContain(`;${p.number};`);
    expect(row).toContain(';9800000;00668;');
    expect(row).toMatch(
      /;K-12-sonli 01\.12\.2026 sanadagi komissiya shartnomasi bo‘yicha sotilgan tovarlar uchun erta to‘lov, so‘rov ET-\d{6}, foiz 200000 so‘m ushlangan$/,
    );
    await svc.markPaid({ id: p.id, paidBy: '7' });
    expect(
      await ds.query(
        `SELECT a.type, a.owner_id AS owner, e.line_kind AS kind, e.amount::int AS amount, e.state, j.reference_id AS ref,
                j.gross_amount::int AS gross
           FROM finance.ledger_entry e JOIN finance.journal j ON j.id = e.journal_id AND j.kind = 'EARLY_PAYMENT'
           JOIN finance.account a ON a.id = e.account_id ORDER BY e.amount`,
      ),
    ).toEqual(
      [
        ['WHOLESALER', '501', 'EARLY_PAYMENT', -10 * M],
        ['PLATFORM_SERVICE', '', 'EARLY_PAYMENT_FEE', 200_000],
        ['COD_CLEARING', '', 'EARLY_PAYMENT', 9_800_000],
      ].map(([type, owner, kind, amount]) => ({
        type,
        owner,
        kind,
        amount,
        state: 'AVAILABLE',
        ref: `early-payment:${p.id}`,
        gross: 10 * M,
      })),
    );
    expect(await balances.balance({ wholesalerId: '501' })).toEqual({
      held: 0,
      payable: 2 * M,
      paid: 0,
      storageFees: 0,
      earlyPayments: 10 * M,
    });

    // TC2: akt tuzilganda ham, bank faylida ham ayirilgan
    await acts.run({ asOf: WEEK1.asOf });
    const expected = {
      totalAmount: 12 * M,
      earlyPaymentAmount: 10 * M,
      earlyPayments: [
        {
          id: p.id,
          number: p.number,
          amount: 10 * M,
          feeAmount: 200_000,
          netAmount: 9_800_000,
        },
      ],
      payoutAmount: 2 * M,
      debtDeducted: 0,
      carriedDebt: 0,
    };
    expect(await act(WEEK1.end)).toMatchObject({
      ...expected,
      status: 'READY',
    });
    const [weekRow] = lines(await acts.bankFile({ periodEnd: WEEK1.end }));
    expect(weekRow).toContain(';2000000;00668;');
    expect(weekRow).toMatch(/, erta to‘lov 10000000 so‘m ushlangan$/);
    const s = await act(WEEK1.end);
    expect(s).toMatchObject({
      ...expected,
      status: 'EXPORTED',
      exportedTotal: 2 * M,
    });
    const text = await pdf(s.id);
    expect(text).toContain('Erta to‘lovlar (shu aktdan ayriladi)');
    expect(text).toMatch(
      /ET-\d{6} \| \d{2}\.\d{2}\.\d{4} \| 9 800 000 \| 200 000 \| 10 000 000/,
    );
    expect(text).toContain('Erta to‘lov: −10 000 000 so‘m');
    expect(text).toContain('O‘tkaziladi: 2 000 000 so‘m');
    expect((await svc.get({ id: p.id })).settlement).toEqual({
      id: s.id,
      number: s.number,
    });
    await acts.markPaid({ id: s.id, paidBy: '7' });
    expect(await payable()).toBe(0);
    expect(await terms()).toMatchObject({ limitUsed: 0, available: 0 });
    // keyingi aktda qayta ayirilmaydi
    await deliver(3 * M, DUE.week2);
    expect((await weekly(WEEK2))[0]).toContain(';3000000;');
    expect(await act(WEEK2.end)).toMatchObject({
      earlyPaymentAmount: 0,
      debtDeducted: 0,
    });
    expect(await report()).toMatchObject({
      outstandingDebt: 0,
      debtIncludesEarlyPayment: true,
      totals: { earlyPaymentAmount: 10 * M, awaitingPayment: 3 * M },
      ledger: { ok: true },
    });
  });

  it('TC3: limitdan ortiq — 400; limit optovikning jami ochiq erta to‘loviga, aktda ayirilgach bo‘shaydi', async () => {
    await enable(2, 10 * M);
    await deliver(40 * M, DUE.week1);
    await expect(ask(10 * M + 1)).rejects.toMatchObject(
      code(EarlyPaymentRuleCode.OVER_LIMIT),
    );
    await pay(6 * M);
    expect(await terms()).toMatchObject({ limitUsed: 6 * M, maxAmount: 4 * M });
    await expect(ask(4 * M + 1)).rejects.toMatchObject(
      code(EarlyPaymentRuleCode.OVER_LIMIT),
    );
    await approve((await ask(4 * M)).id);
    expect(await terms()).toMatchObject({
      limitUsed: 10 * M,
      maxAmount: 0,
      blockReason: EarlyPaymentRuleCode.OVER_LIMIT,
    });
    expect(await count('early_payment')).toBe(2);
    await weekly(WEEK1);
    // to‘langan 6 mln aktda ayirildi; tasdiqlangan 4 mln hali ochiq
    expect(await terms()).toMatchObject({ limitUsed: 4 * M });
  });

  it('sozlama bo‘sh yoki 0 — o‘chiq (400), akt, PDF va bank fayli avvalgidek', async () => {
    await deliver(5 * M, DUE.week1);
    const off = code(EarlyPaymentRuleCode.DISABLED);
    for (const [fee, limit] of [
      [null, null],
      [2, null],
      [2, 0],
      [0, 10 * M],
    ]) {
      if (fee !== null) await setting(FEE, fee);
      if (limit !== null) await setting(LIMIT, limit);
      await expect(ask(M)).rejects.toMatchObject(off);
      expect(await terms()).toMatchObject({
        enabled: false,
        maxAmount: 0,
        blockReason: EarlyPaymentRuleCode.DISABLED,
      });
    }
    // kelajakka rejalashtirilgan foiz ham hali yoqmaydi
    await setting(FEE, 2, '2036-01-01');
    await expect(ask(M)).rejects.toMatchObject(off);
    const [row] = await weekly(WEEK1);
    expect(row).toContain(';5000000;');
    expect(row).toMatch(/04\.01\.2027–10\.01\.2027$/);
    const s = await act(WEEK1.end);
    expect(s).toMatchObject({
      earlyPaymentAmount: 0,
      earlyPayments: [],
      payoutAmount: 5 * M,
    });
    expect(await pdf(s.id)).not.toContain('Erta');
    expect(await report()).toMatchObject({ debtIncludesEarlyPayment: false });
  });

  it('mavjud summa: HOLD, qaytarish so‘ralgan va xatosi ochiq buyurtma kirmaydi; ortiq so‘rov — 400', async () => {
    await enable();
    await deliver(5 * M, DUE.week2);
    await deliver(7 * M, DUE.week2, { settled: false }); // HOLD
    const pending = await deliver(M, DUE.week2);
    await ledger.onOrderStatusChanged(
      orderEvent({
        eventId: 'rr-1',
        orderId: pending,
        status: LeadOrderStatus.RETURN_REQUESTED,
      }),
    );
    const failed = await deliver(2 * M, DUE.week2);
    await ds.query(
      `INSERT INTO finance.event_failure (consumer, event_id, reason, payload) VALUES ('x', 'e1', 'test', $1::jsonb)`,
      [JSON.stringify({ orderId: failed })],
    );
    expect(await terms()).toMatchObject({ available: 5 * M });
    await expect(ask(5 * M + 1)).rejects.toMatchObject(
      code(EarlyPaymentRuleCode.OVER_AVAILABLE),
    );
    expect(await ask(5 * M)).toMatchObject({ requiredApprovals: 1 });
    for (const amount of [0, -5, 1.5, Number.NaN, '100'])
      await expect(ask(amount as number)).rejects.toMatchObject({
        status: 400,
      });
  });

  it('parallel so‘rovlar mavjud summadan oshmaydi: bittasi o‘tadi; tasdiqdan keyingi parallel so‘rov ham', async () => {
    await enable();
    await deliver(10 * M, DUE.week2);
    const race = async (amount: number) => {
      const res = await Promise.allSettled([1, 2, 3].map(() => ask(amount)));
      return res.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    };
    const [first, ...more] = await race(6 * M);
    expect(more).toEqual([]);
    await approve(first.id);
    expect(await race(6 * M)).toEqual([]);
    const [second] = await race(4 * M);
    await approve(second.id);
    expect(await terms()).toMatchObject({ available: 0 });
    // ikkala fayl parallel: jami aynan mavjud summa
    await Promise.all(
      [first, second, first].map(({ id }) =>
        svc.bankFile({ id, exportedBy: '8' }),
      ),
    );
    await Promise.all(
      [first, second, first, second].map(({ id }) =>
        svc.markPaid({ id, paidBy: '7' }),
      ),
    );
    expect(await payable()).toBe(0);
    expect(await count('journal', `kind = 'EARLY_PAYMENT'`)).toBe(2);
  });

  it('ko‘rib chiqilmagan so‘rov bitta; rad va bekor qilish summani bo‘shatadi, ledgerga tegmaydi', async () => {
    await enable();
    await deliver(4 * M, DUE.week2);
    const a = await ask(3 * M);
    await expect(ask(M)).rejects.toMatchObject(
      code(EarlyPaymentRuleCode.REQUEST_OPEN),
    );
    const cancel = () =>
      svc.cancel({ id: a.id, wholesalerId: '501', userId: '900' });
    expect(await cancel()).toMatchObject({ status: 'CANCELLED' });
    await expect(cancel()).resolves.toMatchObject({ status: 'CANCELLED' });
    expect(await terms()).toMatchObject({ available: 4 * M, limitUsed: 0 });

    const b = await ask(4 * M);
    await approve(b.id);
    await expect(
      svc.cancel({ id: b.id, wholesalerId: '501', userId: '900' }),
    ).rejects.toMatchObject(code('INVALID_STATE', 409));
    expect(
      await svc.reject({ id: b.id, rejectedBy: '7', reason: 'Qaytarish ko‘p' }),
    ).toMatchObject({
      status: 'REJECTED',
      rejectReason: 'Qaytarish ko‘p',
      closedBy: '7',
    });
    expect(await terms()).toMatchObject({ available: 4 * M, maxAmount: 4 * M });
    // yopilgan so‘rov qayta jonlanmaydi
    for (const work of [
      () => svc.approve({ id: b.id, approverId: '8' }),
      () => svc.bankFile({ id: b.id, exportedBy: '8' }),
      () => svc.markPaid({ id: b.id, paidBy: '7' }),
      () => svc.reject({ id: a.id, rejectedBy: '7', reason: 'yana' }),
    ])
      await expect(work()).rejects.toMatchObject(code('INVALID_STATE', 409));
    expect(await count('journal', `kind = 'EARLY_PAYMENT'`)).toBe(0);
    expect((await weekly(WEEK2))[0]).toContain(';4000000;');
  });

  it('tasdiq: 5 mln dan katta — ikki xil xodim; bir xodim ikki marta emas; o‘zi so‘ragan o‘zi tasdiqlamaydi', async () => {
    await enable();
    await deliver(20 * M, DUE.week2);
    const small = await ask(5 * M);
    expect(small.requiredApprovals).toBe(1);
    await expect(
      svc.approve({ id: small.id, approverId: '900' }),
    ).rejects.toMatchObject({ status: 403 });
    expect(await svc.approve({ id: small.id, approverId: '7' })).toMatchObject({
      status: 'APPROVED',
    });

    const big = await ask(5 * M + 1);
    // ikki bosish ham, parallel ham — bitta tasdiq
    const twice = await Promise.allSettled(
      [1, 2].map(() => svc.approve({ id: big.id, approverId: '7' })),
    );
    expect(twice.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    await expect(
      svc.bankFile({ id: big.id, exportedBy: '8' }),
    ).rejects.toMatchObject(code('INVALID_STATE', 409));
    const done = await svc.approve({ id: big.id, approverId: '8' });
    expect(done.status).toBe('APPROVED');
    expect(done.approvals.map((x) => x.approvedBy)).toEqual(['7', '8']);
  });

  it('bo‘lib so‘rash ikkinchi tasdiqni aylanib o‘tmaydi: ochiq erta to‘lovlar jami 5 mln dan oshsa — ikki xodim', async () => {
    await enable();
    await deliver(12 * M, DUE.week1);
    expect((await pay(3 * M)).requiredApprovals).toBe(1);
    expect((await pay(2 * M)).requiredApprovals).toBe(1);
    const third = await ask(M);
    expect(third.requiredApprovals).toBe(2);
    await approve(third.id);
    // haftalik aktda ayirilgach hisob boshidan
    await svc.bankFile({ id: third.id, exportedBy: '8' });
    await weekly(WEEK1);
    await deliver(5 * M, DUE.week2);
    expect((await ask(5 * M)).requiredApprovals).toBe(1);
  });

  it('takror bank fayli va «To‘landi» — bir marta: hujjat raqami va summa o‘sha, jurnal bitta', async () => {
    await enable();
    await deliver(4 * M, DUE.week2);
    const { id } = await ask(4 * M);
    await expect(svc.markPaid({ id, paidBy: '7' })).rejects.toMatchObject(
      code('INVALID_STATE', 409),
    );
    await approve(id);
    const files = await Promise.all(
      [1, 2, 3].map(() => svc.bankFile({ id, exportedBy: '8' })),
    );
    expect(new Set(files.map((f) => f.base64)).size).toBe(1);
    // fayl olingan — pul ketgan bo‘lishi mumkin: rad ham, bekor ham yo‘q; yangi so‘rovga summa yo‘q
    await expect(
      svc.reject({ id, rejectedBy: '7', reason: 'kech' }),
    ).rejects.toMatchObject(code('INVALID_STATE', 409));
    await expect(ask(1_000)).rejects.toMatchObject(
      code(EarlyPaymentRuleCode.OVER_AVAILABLE),
    );
    await Promise.all([1, 2, 3].map(() => svc.markPaid({ id, paidBy: '7' })));
    expect(await svc.markPaid({ id, paidBy: '9' })).toMatchObject({
      status: 'PAID',
      exportedBy: '8',
      paidBy: '7',
    });
    expect(await count('journal', `kind = 'EARLY_PAYMENT'`)).toBe(1);
    expect(await payable()).toBe(0);
    await expect(svc.bankFile({ id, exportedBy: '8' })).rejects.toMatchObject(
      code('INVALID_STATE', 409),
    );
  });

  it('rekvizit yetishmasa bank fayli 409, so‘rov tasdiqlangan holda qoladi', async () => {
    await enable();
    await deliver(4 * M, DUE.week2);
    const { id } = await ask(M);
    await approve(id);
    noDetails.add('501');
    await expect(svc.bankFile({ id, exportedBy: '8' })).rejects.toMatchObject({
      status: 409,
    });
    expect((await svc.get({ id })).status).toBe('APPROVED');
    noDetails.clear();
    await svc.bankFile({ id, exportedBy: '8' });
  });

  it('foiz so‘rovga muhrlanadi: keyin o‘zgarsa ham, o‘chirilsa ham eski so‘rov o‘zgarmaydi', async () => {
    await enable(2);
    await deliver(10 * M, DUE.week2);
    const old = await ask(M);
    await approve(old.id);
    await setting(FEE, 5, '2026-12-02');
    expect(await ask(M)).toMatchObject({ feePercent: 5, feeAmount: 50_000 });
    await setting(FEE, 0, '2026-12-03');
    const [row] = lines(await svc.bankFile({ id: old.id, exportedBy: '8' }));
    expect(row).toContain(';980000;');
    expect(await svc.markPaid({ id: old.id, paidBy: '7' })).toMatchObject({
      feePercent: 2,
      feeAmount: 20_000,
      netAmount: 980_000,
    });
  });

  it('yaxlitlash: foiz yuqoriga, qoldiq platformaga; foizdan keyin pul qolmasa — 400', async () => {
    await enable(3);
    await deliver(M, DUE.week2);
    await expect(ask(1)).rejects.toMatchObject(
      code(EarlyPaymentRuleCode.TOO_SMALL),
    );
    // 333 333 × 3% = 9 999,99 → 10 000
    const p = await pay(333_333);
    expect([p.feeAmount, p.netAmount]).toEqual([10_000, 323_333]);
    expect(await payable()).toBe(M - 333_333);
  });

  it('tasdiqdan keyin tovar qaytsa yoki haftalik akt pulni olsa — bank fayli 409, pul ikki yo‘ldan chiqmaydi', async () => {
    await enable();
    const orderId = await deliver(4 * M, DUE.week1);
    const a = await ask(4 * M);
    await approve(a.id);
    await giveBack(orderId);
    await expect(
      svc.bankFile({ id: a.id, exportedBy: '8' }),
    ).rejects.toMatchObject(code('INVALID_STATE', 409));
    await svc.reject({ id: a.id, rejectedBy: '7', reason: 'qaytdi' });

    await deliver(6 * M, DUE.week1);
    const b = await ask(6 * M);
    // tasdiqlangan, lekin fayli olinmagan so‘rov haftalik aktni kamaytirmaydi
    await approve(b.id);
    expect((await weekly(WEEK1))[0]).toContain(';6000000;');
    await expect(
      svc.bankFile({ id: b.id, exportedBy: '8' }),
    ).rejects.toMatchObject(code('INVALID_STATE', 409));
    // haftalik fayl olingan (ledgerda hali yo‘q) — yangi so‘rovga ham summa yo‘q
    await svc.reject({ id: b.id, rejectedBy: '7', reason: 'aktda to‘landi' });
    await expect(ask(M)).rejects.toMatchObject(
      code(EarlyPaymentRuleCode.OVER_AVAILABLE),
    );
  });

  it('erta to‘lov fayli va haftalik bank fayli bir vaqtda: jami chiqqan pul tovar pulidan oshmaydi', async () => {
    await enable();
    for (let round = 0; round < 8; round++) {
      const wholesalerId = String(600 + round);
      await deliver(4 * M, DUE.week1, { wholesalerId });
      const { id } = await ask(3 * M, wholesalerId);
      await approve(id);
      await acts.run({ asOf: WEEK1.asOf });
      const [early] = await Promise.allSettled([
        svc.bankFile({ id, exportedBy: '8' }),
        acts.bankFile({ periodEnd: WEEK1.end }),
      ]);
      const s = await act(WEEK1.end, wholesalerId);
      if (early.status === 'fulfilled') {
        expect(s).toMatchObject({
          exportedTotal: M,
          earlyPaymentAmount: 3 * M,
        });
        await svc.markPaid({ id, paidBy: '7' });
      } else {
        expect(early.reason).toMatchObject({ status: 409 });
        expect(s).toMatchObject({
          exportedTotal: 4 * M,
          earlyPaymentAmount: 0,
        });
      }
      await acts.markPaid({ id: s.id, paidBy: '7' });
      expect(await payable(wholesalerId)).toBe(0);
      // davr yopilmasin: keyingi optovik ham shu haftada
      await ds.query(
        `UPDATE finance.wholesaler_settlement SET period_end = period_end - 700, period_start = period_start - 700`,
      );
    }
  });

  it('akt tuzilgach, bank faylidan oldin olingan erta to‘lov ham shu aktdan; «To‘landi» fayldan keyin bosilsa ham', async () => {
    await enable();
    await deliver(9 * M, DUE.week1);
    await acts.run({ asOf: WEEK1.asOf });
    expect((await act(WEEK1.end)).payoutAmount).toBe(9 * M);
    const { id } = await ask(5 * M);
    await approve(id);
    await svc.bankFile({ id, exportedBy: '8' });
    expect(lines(await acts.bankFile({ periodEnd: WEEK1.end }))[0]).toContain(
      ';4000000;',
    );
    const s = await act(WEEK1.end);
    await acts.markPaid({ id: s.id, paidBy: '7' });
    expect(await payable()).toBe(5 * M); // erta to‘lov hali ledgerda emas
    await expect(ask(1_000)).rejects.toMatchObject(
      code(EarlyPaymentRuleCode.OVER_AVAILABLE),
    );
    await svc.markPaid({ id, paidBy: '7' });
    expect(await payable()).toBe(0);
  });

  it('erta to‘lov haftalik aktdan katta: NETTED, qolgani keyingi aktdan; hisobot qarzi mos', async () => {
    await enable();
    await deliver(3 * M, DUE.week1);
    await deliver(8 * M, DUE.week2); // muddati hali o‘tmagan, puli kelgan
    await pay(10 * M);
    expect(await weekly(WEEK1)).toEqual([]);
    const first = await act(WEEK1.end);
    expect(first).toMatchObject({
      status: WholesalerSettlementStatus.NETTED,
      earlyPaymentAmount: 10 * M,
      payoutAmount: 0,
      debtDeducted: 0,
      carriedDebt: 7 * M,
    });
    const text = await pdf(first.id);
    expect(text).toContain('Holat: Erta to‘lovga ushlandi, o‘tkazma yo‘q');
    expect(text).toContain('Keyingi aktdan ushlanadigan qarz: 7 000 000 so‘m');
    expect((await report()).outstandingDebt).toBe(7 * M);
    // sotuv faylida: aktda hisoblangan qator abadiy «To‘lanadigan» emas (BE-79)
    const sold = await new WholesalerSalesExportService(ds).chunk({
      wholesalerId: '501',
      from: '2026-12-01',
      to: '2027-01-31',
      until: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(sold.rows.map((r) => [r.amount, r.netted, r.paidAt])).toEqual([
      [8 * M, false, null],
      [3 * M, true, null],
    ]);
    // yopilmagan qismi limitni band qiladi
    expect(await terms()).toMatchObject({ available: M, limitUsed: 7 * M });

    expect((await weekly(WEEK2))[0]).toContain(';1000000;');
    const second = await act(WEEK2.end);
    expect(second).toMatchObject({
      earlyPaymentAmount: 0,
      debtDeducted: 7 * M,
      carriedDebt: 0,
    });
    expect(await pdf(second.id)).toContain(
      'Oldingi aktlardan qolgan qarz ushlandi: 7 000 000 so‘m',
    );
    expect(await report()).toMatchObject({
      outstandingDebt: 0,
      totals: { earlyPaymentAmount: 10 * M, debtDeducted: 7 * M },
    });
    expect(await terms()).toMatchObject({ limitUsed: 0 });
  });

  it('erta to‘langan tovar qaytsa: aktgacha — keyingi tovarli aktdan, aktdan keyin — qarz bo‘lib; summa yo‘qolmaydi', async () => {
    await enable();
    const orderId = await deliver(6 * M, DUE.week1);
    const early = await pay(6 * M);
    await acts.run({ asOf: WEEK1.asOf });
    expect((await act(WEEK1.end)).earlyPaymentAmount).toBe(6 * M);
    await giveBack(orderId); // akt tuzilgan, fayl olinmagan
    expect(await payable()).toBe(-6 * M);
    await expect(acts.bankFile({ periodEnd: WEEK1.end })).rejects.toMatchObject(
      { status: 404 },
    );
    // tovar qolmadi — akt bekor, erta to‘lov keyingi aktga bo‘shadi
    expect(await act(WEEK1.end)).toMatchObject({
      status: WholesalerSettlementStatus.VOID,
      earlyPaymentAmount: 0,
      earlyPayments: [],
    });
    expect((await svc.get({ id: early.id })).settlement).toBeNull();
    expect(await terms()).toMatchObject({ available: 0, limitUsed: 6 * M });
    // faqat erta to‘lov uchun bo‘sh akt tuzilmaydi
    expect(await acts.run({ asOf: WEEK2.asOf })).toMatchObject({
      settlements: 0,
    });

    const late = await deliver(10 * M, DUE.week2);
    expect((await weekly(WEEK2))[0]).toContain(';4000000;');
    const s = await act(WEEK2.end);
    expect(s).toMatchObject({ earlyPaymentAmount: 6 * M, debtDeducted: 0 });
    await acts.markPaid({ id: s.id, paidBy: '7' });
    // aktdan keyin qaytgan tovar — qarz, keyingi aktdan
    await giveBack(late, '2027-01-19T09:00:00.000Z');
    await deliver(12 * M, DUE.week3);
    expect((await weekly(WEEK3))[0]).toContain(';2000000;');
    expect(await act(WEEK3.end)).toMatchObject({
      earlyPaymentAmount: 0,
      debtDeducted: 10 * M,
    });
  });

  it('qarz, saqlash haqi va erta to‘lov birga: tartib qarz → saqlash → erta to‘lov', async () => {
    await enable();
    await setting(STORAGE, 1_000);
    const old = await deliver(2 * M, DUE.week1);
    await weekly(WEEK1);
    await acts.markPaid({ id: (await act(WEEK1.end)).id, paidBy: '7' });
    await giveBack(old, '2027-01-12T09:00:00.000Z'); // 2 mln qarz
    await deliver(9 * M, DUE.week2);
    await store('2027-01-12', 50_000);
    expect(await terms()).toMatchObject({
      available: 9 * M - 2 * M - 50_000,
      limitUsed: 2 * M, // yopilmagan qarz; aktga kirmagan saqlash haqi emas
    });
    await pay(4 * M);
    await store('2027-01-13', 30_000);
    await store('2027-01-18', 20_000); // keyingi hafta — shu aktdan ushlanmaydi
    const [row] = await weekly(WEEK2);
    expect(row).toContain(';2920000;');
    expect(row).toMatch(
      /, saqlash xizmati 80000 so‘m ushlangan, erta to‘lov 4000000 so‘m ushlangan$/,
    );
    const s = await act(WEEK2.end);
    expect(s).toMatchObject({
      totalAmount: 9 * M,
      debtDeducted: 2 * M,
      storageAmount: 80_000,
      earlyPaymentAmount: 4 * M,
      payoutAmount: 2_920_000,
      carriedDebt: 0,
    });
    await acts.markPaid({ id: s.id, paidBy: '7' });
    expect(await payable()).toBe(-20_000);
  });

  it('faqat saqlash haqi bor akt erta to‘lovni olmaydi — tovarli aktga qoladi', async () => {
    await enable();
    await setting(STORAGE, 1_000);
    await deliver(5 * M, DUE.week2);
    await pay(5 * M);
    await store('2027-01-05', 40_000);
    expect(await weekly(WEEK1)).toEqual([]);
    expect(await act(WEEK1.end)).toMatchObject({
      status: 'NETTED',
      storageAmount: 40_000,
      earlyPaymentAmount: 0,
      carriedDebt: 40_000,
    });
    await deliver(M, DUE.week2);
    expect((await weekly(WEEK2))[0]).toContain(';960000;');
    expect(await act(WEEK2.end)).toMatchObject({
      earlyPaymentAmount: 5 * M,
      debtDeducted: 40_000,
    });
  });

  it('eski haftaning olinmagan akti: puli yo‘g‘i keyingi fayl paytida yopiladi, puli bori o‘z erta to‘lovini o‘zi ushlaydi', async () => {
    await enable();
    await deliver(3 * M, DUE.week1);
    await deliver(4 * M, DUE.week2);
    await pay(5 * M);
    await acts.run({ asOf: WEEK1.asOf }); // fayli olinmadi
    expect((await weekly(WEEK2))[0]).toContain(';2000000;');
    expect(await act(WEEK1.end)).toMatchObject({
      status: 'NETTED',
      carriedDebt: 2 * M,
    });

    const id = { wholesalerId: '502' };
    await deliver(6 * M, DUE.week1, id);
    await deliver(4 * M, DUE.week2, id);
    await ds.query(
      `UPDATE finance.wholesaler_settlement SET period_end = period_end - 700, period_start = period_start - 700`,
    );
    await pay(5 * M, '502');
    await acts.run({ asOf: WEEK1.asOf });
    await acts.run({ asOf: WEEK2.asOf });
    expect(lines(await acts.bankFile({ periodEnd: WEEK2.end }))[0]).toContain(
      ';4000000;',
    );
    expect(await act(WEEK1.end, '502')).toMatchObject({
      status: 'READY',
      earlyPaymentAmount: 5 * M,
    });
    expect(lines(await acts.bankFile({ periodEnd: WEEK1.end }))[0]).toContain(
      ';1000000;',
    );
  });

  it('ikki hafta akti tayyor, eski haftaning fayli birinchi olinsa ham erta to‘lov undan ayriladi — ortiqcha pul chiqmaydi', async () => {
    await enable();
    await deliver(10 * M, DUE.week1);
    await acts.run({ asOf: WEEK1.asOf }); // fayli olinmadi
    await deliver(3 * M, DUE.week2);
    const early = await pay(8 * M);
    await acts.run({ asOf: WEEK2.asOf });
    // erta to‘lov yangi aktda turibdi, tovari esa (3 mln) uni qoplamaydi
    expect((await act(WEEK2.end)).earlyPaymentAmount).toBe(8 * M);
    expect(lines(await acts.bankFile({ periodEnd: WEEK1.end }))[0]).toContain(
      ';2000000;',
    );
    expect((await svc.get({ id: early.id })).settlement?.id).toBe(
      (await act(WEEK1.end)).id,
    );
    expect(await act(WEEK2.end)).toMatchObject({
      status: 'READY',
      earlyPaymentAmount: 0,
      earlyPayments: [],
      payoutAmount: 3 * M,
    });
    expect(lines(await acts.bankFile({ periodEnd: WEEK2.end }))[0]).toContain(
      ';3000000;',
    );
  });

  it('aktda hali ayirilmagan erta to‘lov hisobotda alohida; tovar qaytib akt bekor bo‘lsa ham ko‘rinadi', async () => {
    await enable();
    const orderId = await deliver(6 * M, DUE.week1);
    const { id } = await ask(6 * M);
    await approve(id);
    expect((await report()).earlyPaymentsOpen).toBe(0);
    await svc.bankFile({ id, exportedBy: '8' });
    expect(await report()).toMatchObject({
      earlyPaymentsOpen: 6 * M,
      outstandingDebt: 0,
      notInAct: { availableAmount: 6 * M },
    });
    await svc.markPaid({ id, paidBy: '7' });
    await acts.run({ asOf: WEEK1.asOf });
    await giveBack(orderId);
    await acts.bankFile({ periodEnd: WEEK1.end }).catch(() => undefined);
    expect((await act(WEEK1.end)).status).toBe('VOID');
    expect((await report()).earlyPaymentsOpen).toBe(6 * M);
    await deliver(7 * M, DUE.week2);
    await weekly(WEEK2);
    expect(await report()).toMatchObject({
      earlyPaymentsOpen: 0,
      outstandingDebt: 0,
    });
  });

  it('begona optovik: ro‘yxatda ko‘rinmaydi, bekor qila olmaydi (404); optovikka xodim ID lari berilmaydi', async () => {
    await enable();
    await deliver(8 * M, DUE.week2);
    const { id } = await ask(M);
    expect(await svc.mine({ wholesalerId: '502' })).toMatchObject({
      items: [],
      total: 0,
      terms: { available: 0, maxAmount: 0 },
    });
    await expect(
      svc.cancel({ id, wholesalerId: '502', userId: '901' }),
    ).rejects.toMatchObject({ status: 404 });
    await approve(id);
    await svc.bankFile({ id, exportedBy: '8' });
    await svc.markPaid({ id, paidBy: '7' });
    const { items } = await svc.mine({ wholesalerId: '501' });
    expect(items).toMatchObject([
      { id, approvals: [], exportedBy: null, paidBy: null },
    ]);
    expect((await svc.list({ query: { wholesalerId: '501' } })).items).toEqual([
      expect.objectContaining({ id, paidBy: '7' }),
    ]);
    expect(
      (await svc.list({ query: { status: EarlyPaymentStatus.REQUESTED } }))
        .total,
    ).toBe(0);
    await expect(svc.get({ id: '999999' })).rejects.toMatchObject({
      status: 404,
    });
  });

  it('BE-46: qabul qilingan akt summasi erta to‘lov sabab o‘zgarsa, qabul amalda emas', async () => {
    await enable();
    await deliver(9 * M, DUE.week1);
    await acts.run({ asOf: WEEK1.asOf });
    const { id } = await act(WEEK1.end);
    const responses = new SettlementResponseService(ds, acts);
    const me = { id, wholesalerId: '501', userId: '900' };
    expect((await responses.accept(me)).acceptedAmount).toBe(9 * M);
    await pay(4 * M);
    await acts.bankFile({ periodEnd: WEEK1.end });
    expect((await responses.wholesalerGet(me)).acceptedAt).toBeNull();
    expect((await responses.accept(me)).acceptedAmount).toBe(5 * M);
  });

  it('BE-104: foiz soliq bazasida, pul o‘tkazilgan oyda; solishtiruv mos', async () => {
    await enable();
    await deliver(10 * M, DUE.week1);
    await pay(10 * M);
    const month = (
      (await ds.query(
        `SELECT to_char(occurred_at AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM') AS month
           FROM finance.journal WHERE kind = 'EARLY_PAYMENT'`,
      )) as Array<{ month: string }>
    )[0].month;
    const r = await new TurnoverTaxService(
      ds,
      new TaxWithholdingService(ds),
    ).report({ month });
    expect(
      r.lines.find((l) => String(l.lineKind) === 'EARLY_PAYMENT_FEE'),
    ).toMatchObject({ accrued: 200_000, amount: 200_000 });
    expect(r.reconciliation).toMatchObject({ ok: true });
  });

  it('mezon: foiz va limit superadmin sozlamasida; foiz 20 dan oshmaydi', async () => {
    const settings = new FinanceSettingsService(ds);
    const base = { actorId: '1', comment: 'Ega qarori' };
    for (const value of [21, 100, 1.5, -1])
      await expect(
        settings.set({ ...base, key: FEE, value }),
      ).rejects.toMatchObject({ status: 400 });
    await settings.set({ ...base, key: FEE, value: 2 });
    await settings.set({ ...base, key: LIMIT, value: 10 * M });
    expect(await terms()).toMatchObject({
      enabled: true,
      feePercent: 2,
      limit: 10 * M,
    });
  });

  it.each([
    [11, true],
    [42, true],
    [2027, true],
    [5004, false],
    [5011, false],
    [5013, false],
  ])(
    'tasodifiy ketma-ketlik (%i, qaytarish va saqlash: %s): oxirida bankdan chiqqan pul = qolgan tovar − foiz − saqlash, balans 0',
    async (seed, losses) => {
      await enable(3, 60 * M);
      await setting(STORAGE, 1_000);
      const wholesalerId = String(1_000 + seed);
      let state = seed;
      /** mulberry32: takrorlanadigan tasodifiy son, 0..n−1. */
      const rnd = (n: number) => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4_294_967_296) * n);
      };
      const day = (offset: number) =>
        new Date(Date.UTC(2027, 0, 1 + offset)).toISOString().slice(0, 10);
      let goods = 0;
      let stored = 0;
      let banked = 0;
      let fees = 0;
      const orders: Array<{ id: string; amount: number }> = [];
      const open: string[] = [];
      const payAct = async (week: number, all = false) => {
        const monday = 10 + week * 7;
        await acts.run({ asOf: `${day(monday)}T04:00:00.000Z` });
        if (!all && rnd(3) === 0) return; // fayl bu hafta olinmadi
        for (let w = 0; w <= week; w++) {
          if (!all && w < week && rnd(2)) continue; // eski haftaniki ham, tartibi har xil
          const end = day(10 + w * 7 - 1);
          await acts.bankFile({ periodEnd: end }).catch(() => undefined);
          await assertCovered();
          const s = await act(end, wholesalerId);
          if (s?.status !== WholesalerSettlementStatus.EXPORTED) continue;
          await acts.markPaid({ id: s.id, paidBy: '7' });
          banked += s.exportedTotal!;
        }
      };
      /** Qaytarish va saqlash haqi bo‘lmasa, chiqqan pul hech qachon mavjud tovardan oshmaydi. */
      const assertCovered = async () => {
        const [account] = (await ds.query(
          `SELECT id::text FROM finance.account WHERE type = 'WHOLESALER' AND owner_id = $1`,
          [wholesalerId],
        )) as Array<{ id: string }>;
        if (losses || !account) return;
        const { free } = await wholesalerPosition(ds.manager, {
          accountId: account.id,
          wholesalerId,
          actId: null,
        });
        expect(free).toBeGreaterThanOrEqual(0);
      };
      const payEarly = async (id: string) => {
        const p = await svc.markPaid({ id, paidBy: '7' });
        banked += p.netAmount;
        fees += p.feeAmount;
      };
      for (let week = 0; week < 5; week++) {
        for (let step = 0; step < 9; step++) {
          const at = week * 7 + rnd(7);
          const pick = rnd(7);
          if (!losses && (pick === 2 || pick === 3)) continue;
          if (pick <= 1) {
            const amount = 100_000 + rnd(9) * 777_777;
            const id = await deliver(amount, day(at - 8), { wholesalerId });
            orders.push({ id, amount });
            goods += amount;
          } else if (pick === 2 && orders.length > 1) {
            const [o] = orders.splice(rnd(orders.length), 1);
            await giveBack(o.id, `${day(at)}T09:00:00.000Z`);
            goods -= o.amount;
          } else if (pick === 3) {
            const d = day(at);
            const before = await count('storage_charge');
            await store(d, 7_000, wholesalerId);
            if ((await count('storage_charge')) > before) stored += 7_000;
          } else if (pick <= 5) {
            const { maxAmount } = await terms(wholesalerId);
            if (maxAmount < 100) continue;
            const { id } = await ask(maxAmount - rnd(50), wholesalerId);
            await approve(id);
            const file = await svc
              .bankFile({ id, exportedBy: '8' })
              .catch(() => null);
            if (file) open.push(id);
          } else if (open.length) await payEarly(open.shift()!);
        }
        await payAct(week);
      }
      // hammasini qoplaydigan sotuv va yopuvchi aktlar
      goods += 90 * M;
      await deliver(90 * M, day(35), { wholesalerId });
      for (const id of open) await payEarly(id);
      await payAct(6, true);
      await payAct(7, true);
      expect({ seed, banked, balance: await payable(wholesalerId) }).toEqual({
        seed,
        banked: goods - fees - stored,
        balance: 0,
      });
      expect(fees > 0 && stored > 0 === losses).toBe(true);
    },
    60_000,
  );

  it('migratsiya: puli chiqqan erta to‘lov bo‘lsa orqaga qaytmaydi; bo‘lmasa qaytadi va qayta qo‘yiladi', async () => {
    const migration = new Be120EarlyPayment1800000120000();
    const run = async (work: 'down' | 'up') => {
      const qr = ds.createQueryRunner();
      await qr.startTransaction();
      try {
        await migration[work](qr);
        await qr.commitTransaction();
      } catch (e) {
        await qr.rollbackTransaction();
        throw e;
      } finally {
        await qr.release();
      }
    };
    await enable();
    await deliver(M, DUE.week1);
    await pay(M);
    await expect(run('down')).rejects.toThrow('EARLY_PAYMENT to‘lovlari bor');
    await ds.query(
      'TRUNCATE finance.early_payment, finance.ledger_entry, finance.journal CASCADE',
    );
    await ds.query(`UPDATE finance.account SET available_balance = 0`);
    await run('down');
    await run('up');
  });
});
