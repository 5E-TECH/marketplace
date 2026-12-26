import { BadRequestException } from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  FinanceSettingKey,
  StorageDailyEvent,
  WholesalerSettlementStatus,
} from '@app/common';
import { inspectPdf } from '@app/common/pdf/pdf-inspect';
import { FINANCE_DB } from '../database';
import { Be118StorageFee1800000118000 } from '../migrations/1800000118000-be118-storage-fee';
import { BalanceCheckService } from './balance-check.service';
import { FinanceSettingsService } from './finance-settings.service';
import { LedgerService } from './ledger.service';
import { LegalDocumentsService } from './legal-documents.service';
import { orderEvent } from './order-events.samples';
import { SettlementResponseService } from './settlement-response.service';
import {
  SettlementService,
  SKIPPED_PERIOD_EXPORTED,
} from './settlement.service';
import { StorageFeeService } from './storage-fee.service';
import { TaxWithholdingService } from './tax-withholding.service';
import { TurnoverTaxService } from './turnover-tax.service';
import { WholesalerBalanceService } from './wholesaler-balance.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
const KEY = FinanceSettingKey.STORAGE_FEE_PER_UNIT_DAY;

/** `from` dan boshlab ketma-ket `count` kun. */
const days = (from: string, count: number) =>
  Array.from({ length: count }, (_, i) =>
    new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000)
      .toISOString()
      .slice(0, 10),
  );

/**
 * BE-118 (TZ 6.6 OMB-9) haqiqiy PostgreSQL da: kunlik son → ledger → haftalik akt, bank fayli va kabinet. Davrlar BE-33
 * testidagidek: birinchi akt 2027-01-04…10, ikkinchisi 11…17, uchinchisi 18…24.
 */
describePostgres('BE-118 pullik saqlash (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let ledger: LedgerService;
  let svc: StorageFeeService;
  let acts: SettlementService;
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
  const WEEK1 = { asOf: '2027-01-11T04:00:00.000Z', end: '2027-01-10' };
  const WEEK2 = { asOf: '2027-01-18T04:00:00.000Z', end: '2027-01-17' };
  const WEEK3 = { asOf: '2027-01-25T04:00:00.000Z', end: '2027-01-24' };

  let seq = 0;
  /** Yetkazilgan va Elchi puli kelgan buyurtma: optovikka 140 000. */
  const deliver = async (wholesalerId: string, day: string) => {
    const orderId = String(700 + ++seq);
    await ledger.onOrderStatusChanged(
      orderEvent({
        eventId: `d-${orderId}`,
        orderId,
        leadId: String(8000 + seq),
        affiliateId: '42',
        wholesalerId,
        occurredAt: `${day}T10:00:00.000Z`,
      }),
    );
    await ledger.onRemittance({
      schemaVersion: 2,
      eventId: `rem-${orderId}`,
      orderId,
      shipmentId: `s-${orderId}`,
      elchiStatus: 'paid',
      collectedFromCustomer: 291000,
      elchiFee: 40000,
      marketPaidAmount: 251000,
      occurredAt: `${day}T10:00:00.000Z`,
    });
    return orderId;
  };
  const giveBack = (orderId: string, at: string) =>
    ledger.onOrderReturned({
      eventId: `ret-${orderId}`,
      orderId,
      returnRequestId: `RR-${orderId}`,
      items: [{ productId: '88', quantity: 1 }],
      occurredAt: at,
    });
  const event = (
    day: string,
    quantity: number,
    over: { wholesalerId?: string; lotId?: string; eventId?: string } = {},
  ): StorageDailyEvent => {
    const { wholesalerId = '501', lotId = '348' } = over;
    return {
      eventId: over.eventId ?? `storage:${wholesalerId}:${day}`,
      wholesalerId,
      day,
      staleDays: 90,
      lots: [
        {
          lotId,
          lotNumber: 'PS-000120',
          productId: '511',
          productName: 'Termos 1 l',
          sku: 'TRM-1L',
          quantity,
        },
      ],
    };
  };
  const price = (value: number, from: string) =>
    ds.query(
      `INSERT INTO finance.setting (key, value, effective_from, changed_by) VALUES ($1, $2, $3, 'test')`,
      [KEY, value, from],
    );
  const store = async (from: string, count: number, quantity: number) => {
    for (const day of days(from, count))
      await svc.onDaily(event(day, quantity));
  };
  const act = async (periodEnd: string, wholesalerId = '501') =>
    (await acts.list({ query: { periodEnd, wholesalerId } })).items[0];
  const payable = async (wholesalerId = '501') =>
    (await balances.balance({ wholesalerId })).payable;
  const count = async (table: string, where = 'TRUE') =>
    (
      (await ds.query(
        `SELECT COUNT(*)::int AS n FROM finance.${table} WHERE ${where}`,
      )) as Array<{ n: number }>
    )[0].n;
  const text = async (id: string) =>
    inspectPdf(Buffer.from((await acts.actPdf({ id })).base64, 'base64')).text;
  const bankLines = async (periodEnd: string) =>
    Buffer.from((await acts.bankFile({ periodEnd })).base64, 'base64')
      .toString('utf8')
      .split('\r\n')
      .filter(Boolean)
      .slice(1);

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
      .mockReturnValue(Date.parse('2027-03-01T00:00:00Z') as never);
    ledger = new LedgerService(ds);
    svc = new StorageFeeService(ds, ledger);
    acts = new SettlementService(ds, ledger, catalog as never);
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
      `TRUNCATE finance.storage_charge, finance.settlement_dispute, finance.wholesaler_settlement_item,
        finance.wholesaler_settlement, finance.ledger_entry, finance.journal, finance.remittance_item,
        finance.elchi_remittance, finance.balance_check, finance.processed_event, finance.event_failure CASCADE`,
    );
    await ds.query(`DELETE FROM finance.account WHERE owner_id <> ''`);
    await ds.query(
      `UPDATE finance.account SET hold_balance = 0, available_balance = 0`,
    );
    await ds.query(
      `DELETE FROM finance.setting WHERE key IN ('return_window_days', $1)`,
      [KEY],
    );
    await ds.query(
      `INSERT INTO finance.setting (key, value, effective_from, changed_by)
       VALUES ('return_window_days', 10, '2026-01-01T00:00:00Z', 'test')`,
    );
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

  it('TC1: 100 dona × 10 kun × 50 so‘m = 50 000 — aktda, PDF da, bank faylida va kabinetda bir xil', async () => {
    await price(50, '2026-12-01T00:00:00+05:00');
    await deliver('501', '2026-12-28');
    await store('2027-01-01', 10, 100);
    expect(await payable()).toBe(140_000 - 50_000);

    expect(await acts.run({ asOf: WEEK1.asOf })).toMatchObject({
      settlements: 1,
      items: 1,
    });
    const s = await act(WEEK1.end);
    expect(s).toMatchObject({
      status: WholesalerSettlementStatus.READY,
      totalAmount: 140_000,
      storageAmount: 50_000,
      payoutAmount: 90_000,
      debtDeducted: 0,
      storage: [
        {
          lotId: '348',
          lotNumber: 'PS-000120',
          productId: '511',
          productName: 'Termos 1 l',
          sku: 'TRM-1L',
          from: '2027-01-01',
          to: '2027-01-10',
          days: 10,
          quantity: 100,
          unitPrice: 50,
          amount: 50_000,
        },
      ],
    });

    // mezon: kabinet ro‘yxati, akt va panel — bitta summa
    const services = await svc.list({
      wholesalerId: '501',
      settlementId: s.id,
    });
    expect(services).toMatchObject({
      amount: s.storageAmount,
      notInActAmount: 0,
      total: 10,
    });
    expect(services.items[0]).toEqual({
      type: 'STORAGE',
      day: '2027-01-10',
      quantity: 100,
      unitPrice: 50,
      amount: 5_000,
      settlement: { id: s.id, number: s.number },
      lots: [
        {
          lotId: '348',
          lotNumber: 'PS-000120',
          productId: '511',
          productName: 'Termos 1 l',
          sku: 'TRM-1L',
          quantity: 100,
          amount: 5_000,
        },
      ],
    });
    expect(services.items.reduce((sum, i) => sum + i.amount, 0)).toBe(50_000);
    expect((await balances.balance({ wholesalerId: '501' })).storageFees).toBe(
      50_000,
    );

    const [row] = await bankLines(WEEK1.end);
    expect(row).toContain(';90000;00668;');
    expect(row).toMatch(
      /akt AS-\d{6}, 04\.01\.2027–10\.01\.2027, saqlash xizmati 50000 so‘m ushlangan$/,
    );
    expect(await act(WEEK1.end)).toMatchObject({
      status: WholesalerSettlementStatus.EXPORTED,
      exportedTotal: 90_000,
      payoutAmount: 90_000,
      storageAmount: 50_000,
      debtDeducted: 0,
      carriedDebt: 0,
    });
    const pdf = await text(s.id);
    expect(pdf).toContain(
      'PS-000120 | Termos 1 l | 01.01.2027–10.01.2027 | 100 × 10 × 50 | 50 000',
    );
    expect(pdf).toContain('Saqlash xizmati: −50 000 so‘m');
    expect(pdf).toContain('O‘tkaziladi: 90 000 so‘m');
    expect(pdf).not.toContain('qarz');

    await acts.markPaid({ id: s.id, paidBy: '7' });
    expect(await payable()).toBe(0);
  });

  it('TC2: sotilgan dona hisobdan chiqdi — dona kamaygan kundan alohida qator, tovar yo‘q kunlar uchun haq yo‘q', async () => {
    await price(50, '2026-12-01T00:00:00+05:00');
    await store('2027-01-04', 3, 100);
    await store('2027-01-07', 2, 60);
    await acts.run({ asOf: WEEK1.asOf });
    const s = await act(WEEK1.end);
    expect(s.storage.map((l) => [l.quantity, l.days, l.amount])).toEqual([
      [100, 3, 15_000],
      [60, 2, 6_000],
    ]);
    expect(s.storageAmount).toBe(21_000);
  });

  it('sozlama bo‘sh yoki 0 — hech narsa yozilmaydi, akt, PDF va bank fayli avvalgidek', async () => {
    await deliver('501', '2026-12-28');
    await store('2027-01-01', 5, 100);
    await price(0, '2027-01-06T00:00:00+05:00');
    await store('2027-01-06', 5, 100);
    expect(await count('storage_charge')).toBe(0);
    expect(await count('journal', `kind = 'STORAGE_FEE'`)).toBe(0);
    expect(await count('event_failure')).toBe(0);
    expect(await payable()).toBe(140_000);
    expect(await svc.list({ wholesalerId: '501' })).toMatchObject({
      unitPrice: null,
      staleDays: 90,
      amount: 0,
      items: [],
      total: 0,
    });
    // boshqa optovikda ham akt yo‘q: faqat sotuvi bor optovik
    expect(await acts.run({ asOf: WEEK1.asOf })).toMatchObject({
      settlements: 1,
    });
    const s = await act(WEEK1.end);
    expect(s).toMatchObject({
      totalAmount: 140_000,
      storageAmount: 0,
      storage: [],
      payoutAmount: 140_000,
      carriedDebt: 0,
    });
    const [row] = await bankLines(WEEK1.end);
    expect(row).toContain(';140000;');
    expect(row).toMatch(/04\.01\.2027–10\.01\.2027$/);
    expect(await text(s.id)).not.toMatch(/[Ss]aqlash/);
  });

  it('narx kun boshidagi: kun o‘rtasida kiritilsa ertadan; o‘zgarsa eski kun o‘zgarmaydi — kech kelgan hodisa ham eski narxda', async () => {
    await price(50, '2027-01-05T14:00:00+05:00'); // 5-yanvar kun o‘rtasida
    await price(70, '2027-01-08T00:00:00+05:00');
    for (const day of days('2027-01-04', 3)) await svc.onDaily(event(day, 10));
    await svc.onDaily(event('2027-01-08', 10));
    // 7-yanvar hodisasi 8-yanvar narxi kuchga kirgandan keyin keldi
    await svc.onDaily(event('2027-01-07', 10));
    const { items } = await svc.list({ wholesalerId: '501' });
    expect(items.map((i) => [i.day, i.unitPrice, i.amount])).toEqual([
      ['2027-01-08', 70, 700],
      ['2027-01-07', 50, 500],
      ['2027-01-06', 50, 500], // 4 va 5-yanvar — narx hali yo‘q edi
    ]);
    // narxni o‘chirish yozilgan kunlarga tegmaydi
    await price(0, '2027-01-09T00:00:00+05:00');
    await svc.onDaily(event('2027-01-09', 10));
    expect((await svc.list({ wholesalerId: '501' })).amount).toBe(1_700);
  });

  it('bir kun bir marta: takror hodisa, parallel ishchilar, boshqa eventId bilan o‘sha kun', async () => {
    await price(50, '2026-12-01T00:00:00+05:00');
    const e = event('2027-01-05', 100);
    await Promise.all([1, 2, 3, 4].map(() => svc.onDaily(e)));
    await svc.onDaily(e);
    await svc.onDaily(event('2027-01-05', 70, { eventId: 'boshqa-hodisa' }));
    expect(await count('storage_charge')).toBe(1);
    expect(await count('journal', `kind = 'STORAGE_FEE'`)).toBe(1);
    expect(await payable()).toBe(-5_000);
    // akt ham ikki marta olmaydi
    await acts.run({ asOf: WEEK1.asOf });
    await acts.run({ asOf: WEEK1.asOf });
    await acts.run({ asOf: WEEK2.asOf });
    expect((await acts.list({ query: {} })).items).toHaveLength(1);
    expect((await act(WEEK1.end)).storageAmount).toBe(5_000);
  });

  it('ledger: WHOLESALER − va PLATFORM_SERVICE +, jurnal vaqti — saqlangan kun; buzilgan hodisa — event_failure, yarim yozuv yo‘q', async () => {
    await price(50, '2026-12-01T00:00:00+05:00');
    await svc.onDaily(event('2027-01-05', 100));
    expect(
      await ds.query(
        `SELECT a.type, a.owner_id AS owner, e.line_kind AS kind, e.amount::int AS amount, e.state, j.reference_id AS ref,
                to_char(j.occurred_at AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS day
           FROM finance.ledger_entry e JOIN finance.journal j ON j.id = e.journal_id
           JOIN finance.account a ON a.id = e.account_id ORDER BY e.amount`,
      ),
    ).toEqual(
      [
        { type: 'WHOLESALER', owner: '501', amount: -5_000 },
        { type: 'PLATFORM_SERVICE', owner: '', amount: 5_000 },
      ].map((x) => ({
        ...x,
        kind: 'STORAGE_FEE',
        state: 'AVAILABLE',
        ref: 'storage:501:2027-01-05',
        day: '2027-01-05',
      })),
    );
    const bad = event('2027-01-06', 10);
    for (const broken of [
      { ...bad, day: '2027-02-30' },
      { ...bad, wholesalerId: '' },
      { ...bad, lots: [] },
      { ...bad, lots: [bad.lots[0], bad.lots[0]] },
      { ...bad, lots: [bad.lots[0], { ...bad.lots[0], quantity: 1.5 }] },
    ])
      await svc.onDaily(broken);
    expect(await count('event_failure')).toBe(5);
    expect(await count('storage_charge')).toBe(1);
    // tuzatilgan hodisa o‘sha ID bilan qayta yuborilsa — yoziladi
    await svc.onDaily(bad);
    expect(await count('storage_charge')).toBe(2);
  });

  it('haq haftalik to‘lovdan katta: NETTED, qolgani qarz — keyingi aktlardan ushlanadi; jami bir so‘m ham yo‘qolmaydi', async () => {
    await price(500, '2026-12-01T00:00:00+05:00');
    await deliver('501', '2026-12-28'); // 140 000
    await store('2027-01-04', 7, 100); // 350 000
    await acts.run({ asOf: WEEK1.asOf });
    expect((await act(WEEK1.end)).payoutAmount).toBe(0);
    await expect(acts.bankFile({ periodEnd: WEEK1.end })).rejects.toMatchObject(
      { status: 404 },
    );
    const first = await act(WEEK1.end);
    expect(first).toMatchObject({
      status: WholesalerSettlementStatus.NETTED,
      exportedTotal: null,
      payoutAmount: 0,
      debtDeducted: 0,
      carriedDebt: 210_000,
    });
    expect(await payable()).toBe(-210_000);
    expect(await text(first.id)).toContain(
      'Keyingi aktdan ushlanadigan qarz: 210 000 so‘m',
    );
    const report = await new LegalDocumentsService(ds).commissionReport({
      wholesalerId: '501',
      from: '2027-01-01',
      to: '2027-01-31',
    });
    expect(report.outstandingDebt).toBe(210_000);
    expect(report.totals).toMatchObject({
      storageAmount: 350_000,
      debtDeducted: 0,
    });
    expect(report.ledger.ok).toBe(true);

    // 2-hafta: 280 000 − 50 000 saqlash − 210 000 qarz = 20 000
    await deliver('501', '2027-01-04');
    await deliver('501', '2027-01-05');
    await store('2027-01-11', 1, 100);
    await acts.run({ asOf: WEEK2.asOf });
    // fayl olinishidan oldin 3-hafta kunlari ham yechildi — ular bu aktdan ushlanmaydi
    await store('2027-01-18', 2, 100);
    expect(await bankLines(WEEK2.end)).toHaveLength(1);
    const second = await act(WEEK2.end);
    expect(second).toMatchObject({
      status: WholesalerSettlementStatus.EXPORTED,
      totalAmount: 280_000,
      storageAmount: 50_000,
      debtDeducted: 210_000,
      exportedTotal: 20_000,
      carriedDebt: 0,
    });
    const pdf = await text(second.id);
    expect(pdf).toContain(
      'Oldingi aktlardan qolgan qarz ushlandi: 210 000 so‘m',
    );
    expect(pdf).toContain('O‘tkaziladi: 20 000 so‘m');
    await acts.markPaid({ id: second.id, paidBy: '7' });
    // to‘landi: qolgani — faqat 3-haftaning ikki kuni
    expect(await payable()).toBe(-100_000);
    expect((await svc.list({ wholesalerId: '501' })).notInActAmount).toBe(
      100_000,
    );
  });

  it('qaytarish qarzi va saqlash haqi birga: avval eski qarz, keyin saqlash; qoldiq keyingi aktga', async () => {
    await price(100, '2027-01-11T00:00:00+05:00');
    const a = await deliver('501', '2026-12-28');
    await acts.run({ asOf: WEEK1.asOf });
    await acts.bankFile({ periodEnd: WEEK1.end });
    await acts.markPaid({ id: (await act(WEEK1.end)).id, paidBy: '7' });
    await giveBack(a, '2027-01-12T10:00:00.000Z'); // −140 000 qarz
    await deliver('501', '2027-01-04');
    await store('2027-01-11', 3, 100); // 30 000
    await acts.run({ asOf: WEEK2.asOf });
    await expect(acts.bankFile({ periodEnd: WEEK2.end })).rejects.toMatchObject(
      { status: 404 },
    );
    expect(await act(WEEK2.end)).toMatchObject({
      status: WholesalerSettlementStatus.NETTED,
      debtDeducted: 140_000,
      storageAmount: 30_000,
      payoutAmount: 0,
      carriedDebt: 30_000,
    });
    await deliver('501', '2027-01-11');
    await acts.run({ asOf: WEEK3.asOf });
    await acts.bankFile({ periodEnd: WEEK3.end });
    const third = await act(WEEK3.end);
    expect(third).toMatchObject({
      storageAmount: 0,
      debtDeducted: 30_000,
      exportedTotal: 110_000,
    });
    await acts.markPaid({ id: third.id, paidBy: '7' });
    expect(await payable()).toBe(0);
  });

  it('muzlatilmagan ikki akt: yangisi avval olinsa ham har akt faqat o‘z saqlash haqini ushlaydi', async () => {
    await price(50, '2026-12-01T00:00:00+05:00');
    await deliver('501', '2026-12-28');
    await store('2027-01-04', 7, 100); // 35 000
    await acts.run({ asOf: WEEK1.asOf });
    await deliver('501', '2027-01-04');
    await store('2027-01-11', 2, 100); // 10 000
    await acts.run({ asOf: WEEK2.asOf });
    await acts.bankFile({ periodEnd: WEEK2.end });
    await acts.bankFile({ periodEnd: WEEK1.end });
    const [w1, w2] = [await act(WEEK1.end), await act(WEEK2.end)];
    expect([w1.exportedTotal, w1.debtDeducted]).toEqual([105_000, 0]);
    expect([w2.exportedTotal, w2.debtDeducted]).toEqual([130_000, 0]);
    for (const s of [w1, w2]) await acts.markPaid({ id: s.id, paidBy: '7' });
    expect(await payable()).toBe(0);
  });

  it('eski haftaning fayli olinmagan (faqat saqlash, to‘lanadigani yo‘q) — qarzi baribir keyingi to‘lovdan ushlanadi', async () => {
    await price(500, '2026-12-01T00:00:00+05:00');
    await store('2027-01-04', 7, 100); // 350 000, sotuv yo‘q
    await acts.run({ asOf: WEEK1.asOf });
    await deliver('501', '2027-01-04');
    await deliver('501', '2027-01-05');
    await acts.run({ asOf: WEEK2.asOf });
    await expect(acts.bankFile({ periodEnd: WEEK2.end })).rejects.toMatchObject(
      { status: 404 },
    );
    expect(await act(WEEK1.end)).toMatchObject({
      status: WholesalerSettlementStatus.NETTED,
      carriedDebt: 350_000,
    });
    const second = await act(WEEK2.end);
    expect(second).toMatchObject({
      status: WholesalerSettlementStatus.NETTED,
      totalAmount: 280_000,
      storageAmount: 0,
      debtDeducted: 280_000,
      carriedDebt: 70_000,
    });
    expect(await payable()).toBe(-70_000);
    // o‘zida saqlash bo‘lmagan aktda ham qarz manbasi va qoldig‘i ko‘rinadi
    const pdf = await text(second.id);
    expect(pdf).toContain(
      'Oldingi aktlardan qolgan qarz ushlandi: 280 000 so‘m',
    );
    expect(pdf).toContain('Keyingi aktdan ushlanadigan qarz: 70 000 so‘m');
    const report = await new LegalDocumentsService(ds).commissionReport({
      wholesalerId: '501',
      from: '2027-01-11',
      to: '2027-01-17',
    });
    expect(report).toMatchObject({
      outstandingDebt: 70_000,
      debtIncludesStorage: true,
      totals: { storageAmount: 0, debtDeducted: 280_000 },
    });
  });

  it('eski aktda to‘lanadigan pul bor bo‘lsa — u o‘z fayligacha READY qoladi, qatorlari o‘zgarmaydi', async () => {
    await price(50, '2026-12-01T00:00:00+05:00');
    await deliver('501', '2026-12-28');
    const back = await deliver('501', '2026-12-29');
    await store('2027-01-04', 7, 100); // 35 000
    await acts.run({ asOf: WEEK1.asOf });
    await giveBack(back, '2027-01-12T10:00:00.000Z');
    await deliver('501', '2027-01-04');
    await acts.run({ asOf: WEEK2.asOf });
    expect(await bankLines(WEEK2.end)).toHaveLength(1);
    expect(await act(WEEK1.end)).toMatchObject({
      status: WholesalerSettlementStatus.READY,
      itemsCount: 2,
    });
    await acts.bankFile({ periodEnd: WEEK1.end });
    const [w1, w2] = [await act(WEEK1.end), await act(WEEK2.end)];
    expect([w1.exportedTotal, w2.exportedTotal]).toEqual([105_000, 140_000]);
    for (const s of [w1, w2]) await acts.markPaid({ id: s.id, paidBy: '7' });
    expect(await payable()).toBe(0);
  });

  it('shu hafta qayta ishga tushirish: Elchi puli keyin kelsa, sotuv faqat saqlashli aktga qo‘shiladi; tovarli aktga — yo‘q (BE-33)', async () => {
    await price(50, '2026-12-01T00:00:00+05:00');
    await svc.onDaily(event('2027-01-05', 100)); // 5 000
    await acts.run({ asOf: WEEK1.asOf });
    const before = await act(WEEK1.end);
    await deliver('501', '2026-12-28');
    expect(await acts.run({ asOf: WEEK1.asOf })).toMatchObject({
      settlements: 1,
      items: 1,
    });
    expect(await act(WEEK1.end)).toMatchObject({
      id: before.id,
      totalAmount: 140_000,
      storageAmount: 5_000,
      payoutAmount: 135_000,
    });
    await deliver('501', '2026-12-29');
    expect(await acts.run({ asOf: WEEK1.asOf })).toMatchObject({
      settlements: 0,
      items: 0,
    });
  });

  it('faqat saqlashli aktlar davrni yopmaydi: fayl chiqmagan (404), boshqa optovik shu haftada akt oladi; haqiqiy fayldan keyin — yopiq', async () => {
    await price(50, '2026-12-01T00:00:00+05:00');
    await svc.onDaily(event('2027-01-05', 10, { wholesalerId: '777' }));
    await acts.run({ asOf: WEEK1.asOf });
    await expect(acts.bankFile({ periodEnd: WEEK1.end })).rejects.toMatchObject(
      { status: 404 },
    );
    expect((await act(WEEK1.end, '777')).status).toBe(
      WholesalerSettlementStatus.NETTED,
    );
    await deliver('502', '2026-12-28');
    expect(await acts.run({ asOf: WEEK1.asOf })).toMatchObject({
      skipped: null,
      settlements: 1,
    });
    expect(await bankLines(WEEK1.end)).toHaveLength(1);
    await deliver('503', '2026-12-28');
    expect(await acts.run({ asOf: WEEK1.asOf })).toMatchObject({
      skipped: SKIPPED_PERIOD_EXPORTED,
    });
  });

  it('sotuvi yo‘q optovikka ham akt; rekviziti yo‘q bo‘lsa boshqalarning bank fayli to‘silmaydi', async () => {
    await price(50, '2026-12-01T00:00:00+05:00');
    await deliver('501', '2026-12-28');
    await svc.onDaily(event('2027-01-05', 20, { wholesalerId: '777' }));
    noDetails.add('777');
    expect(await acts.run({ asOf: WEEK1.asOf })).toMatchObject({
      settlements: 2,
      items: 1,
    });
    expect(await bankLines(WEEK1.end)).toHaveLength(1);
    const s = await act(WEEK1.end, '777');
    expect(s).toMatchObject({
      status: WholesalerSettlementStatus.NETTED,
      totalAmount: 0,
      storageAmount: 1_000,
      payoutAmount: 0,
      carriedDebt: 1_000,
      items: [],
    });
    // qabul: o‘tkazma 0 bo‘lsa ham optovik aktni tasdiqlaydi
    const responses = new SettlementResponseService(ds, acts);
    expect(
      await responses.accept({ id: s.id, wholesalerId: '777', userId: '9' }),
    ).toMatchObject({ acceptedAmount: 0 });
  });

  it('hamma tovari qaytgan, lekin saqlash haqi bor akt — VOID emas, NETTED; akt tuzilgach yozilgan kun keyingisiga', async () => {
    await price(50, '2026-12-01T00:00:00+05:00');
    const a = await deliver('501', '2026-12-28');
    await svc.onDaily(event('2027-01-05', 100));
    await acts.run({ asOf: WEEK1.asOf });
    const responses = new SettlementResponseService(ds, acts);
    const s = await act(WEEK1.end);
    // qabul summasi saqlash ayirilgani bilan
    expect(
      await responses.accept({ id: s.id, wholesalerId: '501', userId: '9' }),
    ).toMatchObject({ acceptedAmount: 135_000 });
    await svc.onDaily(event('2027-01-06', 100)); // kechikkan kun
    await giveBack(a, '2027-01-11T10:00:00.000Z');
    await expect(acts.bankFile({ periodEnd: WEEK1.end })).rejects.toMatchObject(
      { status: 404 },
    );
    expect(await act(WEEK1.end)).toMatchObject({
      status: WholesalerSettlementStatus.NETTED,
      totalAmount: 0,
      storageAmount: 5_000,
      carriedDebt: 5_000,
    });
    await acts.run({ asOf: WEEK2.asOf });
    expect((await act(WEEK2.end)).storage).toMatchObject([
      { from: '2027-01-06', days: 1, amount: 5_000 },
    ]);
  });

  it('kabinet: faqat o‘ziniki, davr filtri va sahifa; begona akt — bo‘sh; noto‘g‘ri kiritma — 400', async () => {
    await price(50, '2026-12-01T00:00:00+05:00');
    await store('2027-01-04', 7, 100);
    await svc.onDaily(event('2027-01-05', 20, { wholesalerId: '777' }));
    await acts.run({ asOf: WEEK1.asOf });
    const own = await act(WEEK1.end);
    expect(
      await svc.list({ wholesalerId: '777', settlementId: own.id }),
    ).toMatchObject({ amount: 0, items: [], total: 0 });
    const page = await svc.list({
      wholesalerId: '501',
      from: '2027-01-05',
      to: '2027-01-07',
      page: 2,
      limit: 2,
    });
    // jami — filtr bo‘yicha, sahifa bo‘yicha emas
    expect(page).toMatchObject({ amount: 15_000, total: 3, totalPages: 2 });
    expect(page.items.map((i) => i.day)).toEqual(['2027-01-05']);
    for (const bad of [
      { wholesalerId: 'x' },
      { wholesalerId: '501', from: '2027-02-30' },
      { wholesalerId: '501', settlementId: '1; DROP' },
    ])
      await expect(svc.list(bad)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('BE-104: saqlash haqi soliq bazasida, saqlangan oyida; solishtiruv mos', async () => {
    await price(1_000, '2026-12-01T00:00:00+05:00');
    await svc.onDaily(event('2026-12-31', 10));
    await svc.onDaily(event('2027-01-01', 30));
    const tax = new TurnoverTaxService(ds, new TaxWithholdingService(ds));
    jest
      .spyOn(tax as never, 'now' as never)
      .mockReturnValue(new Date('2027-03-01T00:00:00Z') as never);
    const december = await tax.report({ month: '2026-12' });
    const january = await tax.report({ month: '2027-01' });
    expect([december.base, december.tax]).toEqual([10_000, 400]);
    expect([january.base, january.tax]).toEqual([30_000, 1_200]);
    expect(january.reconciliation).toMatchObject({ ok: true });
  });

  it('sozlama: superadmin narxi 0–100 000; ortig‘i — 400; o‘tmish sanasi — 400 (orqaga hisoblanmaydi)', async () => {
    const settings = new FinanceSettingsService(ds);
    const base = { key: KEY, actorId: '7', comment: 'Ega qarori' };
    await expect(
      settings.set({ ...base, value: 100_001 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      settings.set({ ...base, value: 50, effectiveFrom: '2026-01-01' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(settings.set({ ...base, value: 50 })).resolves.toMatchObject({
      before: null,
      after: 50,
    });
  });

  it('migratsiya: yozuv bo‘lsa orqaga qaytmaydi; bo‘sh bo‘lsa qaytadi va qayta qo‘yiladi', async () => {
    const migration = new Be118StorageFee1800000118000();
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
    await price(50, '2026-12-01T00:00:00+05:00');
    await svc.onDaily(event('2027-01-05', 1));
    await expect(run('down')).rejects.toThrow('STORAGE_FEE yozuvlari bor');
    await ds.query(
      'TRUNCATE finance.storage_charge, finance.ledger_entry, finance.journal CASCADE',
    );
    await ds.query(`UPDATE finance.account SET available_balance = 0`);
    await run('down');
    await run('up');
  });
});
