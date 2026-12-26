import { ConfigService } from '@nestjs/config';
import { Client } from 'pg';
import { NEVER, Observable, of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  FinanceAccountType,
  FinanceSettingKey,
  LeadOrderStatus,
  OperatorEmployment,
  OperatorEmploymentQuery,
  OperatorPayee,
  OrderStatusChangedEvent,
  OutboxEvent,
  WithdrawalBlockReason,
  WithdrawalStatus,
} from '@app/common';
import { FINANCE_DB } from '../database';
import { Be81OperatorFee1800000140081 } from '../migrations/1800000140081-be81-operator-fee';
import { PayoutService } from '../payout/payout.service';
import { AffiliateBalancesService } from './affiliate-balances.service';
import { BalanceCheckService } from './balance-check.service';
import { FinanceAccountsService } from './finance-accounts.service';
import { FinanceSettingsService } from './finance-settings.service';
import { LedgerController } from './ledger.controller';
import { LedgerQueryService } from './ledger-query.service';
import { LedgerService } from './ledger.service';
import { OperatorAccountService } from './operator-account.service';
import { operatorFeeAmount } from './operator-fee';
import { OperatorFeeService } from './operator-fee.service';
import { orderEvent } from './order-events.samples';
import { PlatformMetricsService } from './platform-metrics.service';
import { SelfEmployedService } from './self-employed.service';
import { TaxWithholdingService } from './tax-withholding.service';
import { TurnoverTaxService } from './turnover-tax.service';
import { WithdrawalReceiptService } from './withdrawal-receipt.service';
import { WithdrawalService } from './withdrawal.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** Session advisory lock: finance sxemasi testlari ketma-ket (BE-23 tekshiruvi). */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
let schemaLock: Client | undefined;

/** YaTT operator, shtatdagi operator va sotuvchi. */
const YATT = '71';
const STAFF = '72';
const SELLER = '42';
const CONFIRMED_AT = '2026-12-19T08:00:00.000Z';
const FEE = 5_000;

jest.setTimeout(20_000);

describe('operatorFeeAmount', () => {
  const items = (...callCenter: number[]) => ({
    items: callCenter.map((callCenterFee) => ({ split: { callCenterFee } })),
  });

  it('sozlama; qatordan ko‘p emas; kiritilmagan yoki qatorsiz — 0', () => {
    expect(operatorFeeAmount(5_000, items(12_000) as never)).toBe(5_000);
    expect(operatorFeeAmount(15_000, items(12_000) as never)).toBe(12_000);
    expect(operatorFeeAmount(15_000, items(9_000, 4_000) as never)).toBe(
      13_000,
    );
    expect(operatorFeeAmount(null, items(12_000) as never)).toBe(0);
    expect(operatorFeeAmount(5_000, items(0) as never)).toBe(0);
  });
});

/** BE-81 — haqiqiy PostgreSQL; har testdan keyin kechki balans tekshiruvi farqsiz. */
describePostgres('BE-81 YaTT operator haqi (PostgreSQL)', () => {
  let ds: DataSource;
  let ledger: LedgerService;
  let fees: OperatorFeeService;
  let withdrawals: WithdrawalService;
  let accounts: OperatorAccountService;
  let controller: LedgerController;
  let check: BalanceCheckService;
  let settings: FinanceSettingsService;
  let seq = 0;

  /** identity `employment-at` o‘rniga; `down` — javob yo‘q. */
  const identity = {
    down: false,
    asked: [] as OperatorEmploymentQuery[][],
    employment: new Map<string, OperatorEmployment | null>(),
    /** Javobdan oldin bajariladigan ish (poyga uchun). */
    before: null as null | (() => Promise<void>),
  };
  const identityClient = {
    send: (_pattern: unknown, data: { items: OperatorEmploymentQuery[] }) => {
      identity.asked.push(data.items);
      if (identity.down) return throwError(() => new Error('identity yo‘q'));
      const answer = data.items.map((i) => ({
        ...i,
        employment: identity.employment.get(i.operatorId) ?? null,
      }));
      return new Observable((subscriber) => {
        void Promise.resolve(identity.before?.()).then(() => {
          subscriber.next(answer);
          subscriber.complete();
        });
      });
    },
  };
  let callCenterFee: number | null = 12_000;
  const catalogClient = {
    send: () =>
      callCenterFee === null
        ? throwError(() => new Error('katalog yo‘q'))
        : of({ callCenterFee }),
  };

  const payee = (over: Partial<OperatorPayee> = {}): OperatorPayee => ({
    operatorId: YATT,
    active: true,
    fullName: 'Jasur Tursunov',
    tin: '305123456',
    ...over,
  });
  const setFee = (value: number, effectiveFrom = '2026-12-01T00:00:00Z') =>
    ds.query(
      `INSERT INTO finance.setting (key, value, effective_from) VALUES ('operator_order_fee', $1, $2)`,
      [value, effectiveFrom],
    );
  const setTax = (value: number) =>
    settings.set({
      key: FinanceSettingKey.OPERATOR_WITHDRAWAL_TAX_PERCENT,
      value,
      actorId: '1',
      comment: 'EQ-23 javobi',
    });

  const delivered = (
    over: Partial<OrderStatusChangedEvent> = {},
    callCenter = 12_000,
  ) => {
    const orderId = over.orderId ?? String(500 + ++seq);
    return orderEvent(
      {
        eventId: `d-${orderId}`,
        orderId,
        orderNumber: `L-${orderId}`,
        leadId: `9${orderId}`,
        affiliateId: SELLER,
        wholesalerId: '7',
        confirmedBy: YATT,
        confirmedAt: CONFIRMED_AT,
        ...over,
      },
      {
        split: {
          affiliateFee: 65_000,
          callCenterFee: callCenter,
          hiddenDelivery: 0,
        },
      },
    );
  };
  const deliver = async (
    over: Partial<OrderStatusChangedEvent> = {},
    callCenter = 12_000,
  ) => {
    const event = delivered(over, callCenter);
    await controller.orderStatusChanged(event);
    return event.orderId;
  };
  const remit = (orderId: string, eventId = `rem-${orderId}`) =>
    ledger.onRemittance({
      schemaVersion: 2,
      eventId,
      orderId,
      shipmentId: `s-${orderId}`,
      elchiStatus: 'paid',
      collectedFromCustomer: 291_000,
      elchiFee: 40_000,
      marketPaidAmount: 251_000,
      occurredAt: '2026-12-21T10:00:00.000Z',
    });
  const giveBack = (orderId: string, quantity = 1) =>
    controller.orderReturned({
      eventId: `ret-${orderId}-${quantity}`,
      orderId,
      returnRequestId: `r-${orderId}`,
      items: [{ productId: '88', quantity }],
      occurredAt: '2026-12-22T10:00:00.000Z',
    });

  /** `[ushlab turilgan, mavjud]`; hisob yo‘q — null. */
  const account = async (type: string, owner = '') => {
    const [row] = (await ds.query(
      `SELECT hold_balance::int AS hold, available_balance::int AS available
         FROM finance.account WHERE type = $1 AND owner_id = $2`,
      [type, owner],
    )) as Array<{ hold: number; available: number }>;
    return row ? [row.hold, row.available] : null;
  };
  const operator = (id = YATT) => account('OPERATOR', id);
  const decision = async (orderId: string) => {
    const [row] = (await ds.query(
      `SELECT operator_id AS "operatorId", amount::int AS amount, employment, status, journal_id IS NOT NULL AS journal
         FROM finance.operator_fee WHERE order_id = $1`,
      [orderId],
    )) as Array<Record<string, unknown>>;
    return row ?? null;
  };
  const feeJournals = async () =>
    Number(
      (
        await ds.query(
          `SELECT count(*)::int AS n FROM finance.journal WHERE kind = 'OPERATOR_FEE'`,
        )
      )[0].n,
    );
  /** YaTT operatorga «mavjud» pul: `n` ta buyurtma, puli Elchi’dan kelgan. */
  const earn = async (n: number) => {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = await deliver();
      await remit(id);
      ids.push(id);
    }
    return ids;
  };
  /** So‘rov → tasdiq → «To‘landi». */
  const withdraw = async (amount: number) => {
    const w = await accounts.create({ payee: payee(), amount });
    await withdrawals.approve({ id: w.id, approverId: '7', payeeActive: true });
    return withdrawals.markPaid({ id: w.id, paidBy: '7' });
  };
  const nextDay = () =>
    ds.query(
      `UPDATE finance.withdrawal_request SET request_day = request_day - 1`,
    );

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
    await schemaLock.query('DROP SCHEMA IF EXISTS finance CASCADE');
    await schemaLock.query('CREATE SCHEMA finance');
    ds = await new DataSource({
      type: 'postgres',
      url,
      schema: 'finance',
      entities: [OutboxEvent],
      migrations: FINANCE_DB.migrations as never,
      migrationsRun: true,
      synchronize: false,
      logging: false,
      extra: { max: 12 },
    }).initialize();
    ledger = new LedgerService(ds);
    fees = new OperatorFeeService(ds, ledger, identityClient as never);
    withdrawals = new WithdrawalService(ds, ledger);
    accounts = new OperatorAccountService(
      ds,
      withdrawals,
      new WithdrawalReceiptService(ds),
    );
    check = new BalanceCheckService(ds);
    settings = new FinanceSettingsService(ds, catalogClient as never);
    controller = new LedgerController(
      ledger,
      new LedgerQueryService(ds),
      check,
      {} as never,
      fees,
    );
  }, 300_000);

  beforeEach(async () => {
    await ds.query(`TRUNCATE finance.operator_fee, finance.withdrawal_approval, finance.withdrawal_request,
      finance.payout_card, finance.affiliate_payout_profile, finance.self_employed_application, finance.ledger_entry,
      finance.journal, finance.remittance_item, finance.elchi_remittance, finance.balance_check, finance.fee_hold,
      finance.return_pending, finance.processed_event, finance.event_failure, finance.order_fact, finance.outbox_event
      CASCADE`);
    await ds.query(`DELETE FROM finance.account WHERE owner_id <> ''`);
    await ds.query(
      `UPDATE finance.account SET hold_balance = 0, available_balance = 0`,
    );
    await ds.query(
      `DELETE FROM finance.setting WHERE key = 'operator_order_fee'
          OR (key = 'operator_withdrawal_tax_percent' AND changed_by <> 'migration BE-81')`,
    );
    Object.assign(identity, { down: false, asked: [], before: null });
    identity.employment = new Map<string, OperatorEmployment | null>([
      [YATT, OperatorEmployment.FREELANCE],
      [STAFF, OperatorEmployment.STAFF],
    ]);
    callCenterFee = 12_000;
    await setFee(FEE);
  });

  afterEach(async () => {
    const result = await check.run();
    expect(result.details.unbalancedJournals).toEqual([]);
    expect(result.details.grossMismatch).toEqual([]);
    expect(result.details.accounts).toEqual([]);
    expect(result.ok).toBe(true);
  });

  afterAll(async () => {
    await ds?.destroy();
    await schemaLock?.end();
  });

  describe('haq: ushlab turish, bo‘shatish, teskari yozuv', () => {
    it('TC1: YaTT operator tasdiqlagan buyurtma yetkazildi → OPERATOR hisobida HOLD, haq «Qo‘ng‘iroq markazi» qatoridan', async () => {
      const id = await deliver();
      expect(await operator()).toEqual([FEE, 0]);
      expect(await account('CALL_CENTER')).toEqual([12_000 - FEE, 0]);
      // qolgan hisoblar bugungidek: taqsimot yig‘indisi o‘zgarmadi
      expect(await account('AFFILIATE', SELLER)).toEqual([65_000, 0]);
      expect(await account('WHOLESALER', '7')).toEqual([140_000, 0]);
      expect(await account('PLATFORM_SERVICE')).toEqual([34_000, 0]);
      expect(await account('COD_CLEARING')).toEqual([-251_000, 0]);
      expect(await decision(id)).toEqual({
        operatorId: YATT,
        amount: FEE,
        employment: 'FREELANCE',
        status: 'RECORDED',
        journal: true,
      });
      // ish turi aynan tasdiq payti bo‘yicha so‘raladi (yetkazilgan payt emas)
      expect(identity.asked).toEqual([
        [{ operatorId: YATT, at: CONFIRMED_AT }],
      ]);
      const split = (await controller.orderSplit({ orderId: id })) as Array<
        Record<string, unknown>
      >;
      expect(
        split
          .filter((l) => l.journal === 'OPERATOR_FEE')
          .map((l) => [l.account, l.ownerId, l.amount, l.state]),
      ).toEqual([
        ['CALL_CENTER', null, -FEE, 'HOLD'],
        ['OPERATOR', YATT, FEE, 'HOLD'],
      ]);
    });

    it('TC2: Elchi o‘tkazmasi → AVAILABLE; takror o‘tkazma o‘zgartirmaydi', async () => {
      const id = await deliver();
      await remit(id);
      expect(await operator()).toEqual([0, FEE]);
      expect(await account('CALL_CENTER')).toEqual([0, 12_000 - FEE]);
      await remit(id, `rem2-${id}`);
      expect(await operator()).toEqual([0, FEE]);
    });

    it('TC3: qaytarildi → teskari yozuv (HOLD da ham, AVAILABLE da ham); takror qaytarish ikkinchi marta yozmaydi', async () => {
      const held = await deliver();
      await giveBack(held);
      expect(await operator()).toEqual([0, 0]);
      const available = await deliver();
      await remit(available);
      await giveBack(available);
      await giveBack(available);
      expect(await operator()).toEqual([0, 0]);
      expect(await account('CALL_CENTER')).toEqual([0, 0]);
      const rows = await ds.query(
        `SELECT e.amount::int AS amount, e.state, j.kind FROM finance.ledger_entry e
           JOIN finance.account a ON a.id = e.account_id AND a.type = 'OPERATOR'
           JOIN finance.journal j ON j.id = e.journal_id AND j.order_id = $1 ORDER BY e.id`,
        [available],
      );
      expect(rows).toEqual([
        { amount: FEE, state: 'REVERSED', kind: 'OPERATOR_FEE' },
        { amount: -FEE, state: 'REVERSED', kind: 'ORDER_REVERSAL' },
      ]);
    });

    it('TC4: shtat operatori, mijoz SMS bilan tasdiqlagani, eski hodisa, noma’lum operator → OPERATOR yozuvi yo‘q', async () => {
      const staff = await deliver({ confirmedBy: STAFF });
      await deliver({ confirmedBy: null });
      await deliver({ confirmedBy: undefined, confirmedAt: undefined });
      const unknown = await deliver({ confirmedBy: '999' });
      expect(await decision(staff)).toMatchObject({
        employment: 'STAFF',
        status: 'SKIPPED',
        journal: false,
      });
      expect(await decision(unknown)).toMatchObject({
        employment: null,
        status: 'SKIPPED',
      });
      expect(
        await ds.query(
          `SELECT id FROM finance.account WHERE type = 'OPERATOR'`,
        ),
      ).toEqual([]);
      expect(await account('CALL_CENTER')).toEqual([48_000, 0]);
    });

    it('rad etilgan (mijoz olmagan) buyurtmada haq yo‘q', async () => {
      const id = await deliver({ status: LeadOrderStatus.REFUSED });
      expect(await decision(id)).toBeNull();
      expect(await operator()).toBeNull();
    });

    it('sozlama kiritilmagan yoki 0 → yozuv yo‘q, identity so‘ralmaydi, taqsimot bugungidek', async () => {
      await ds.query(
        `DELETE FROM finance.setting WHERE key = 'operator_order_fee'`,
      );
      const id = await deliver();
      await setFee(0);
      await deliver();
      expect(await decision(id)).toBeNull();
      expect(identity.asked).toEqual([]);
      expect(await operator()).toBeNull();
      expect(await account('CALL_CENTER')).toEqual([24_000, 0]);
      // keyin summa kiritilsa ham eski buyurtma o‘zgarmaydi (takror hodisa bilan ham)
      await setFee(FEE, '2026-12-02T00:00:00Z');
      await deliver({ orderId: id, eventId: `again-${id}` });
      await fees.resolve();
      expect(await operator()).toBeNull();
    });

    it('buyurtmaning o‘z qatori kichikroq — haq shu qatordan oshmaydi; ko‘p tovarda qatorlar yig‘indisi', async () => {
      const id = await deliver({}, 3_000);
      expect(await decision(id)).toMatchObject({ amount: 3_000 });
      expect(await account('CALL_CENTER')).toEqual([0, 0]);
      expect(await operator()).toEqual([3_000, 0]);
      const none = await deliver({}, 0);
      expect(await decision(none)).toBeNull();
    });

    it('summa yetkazilgan paytdagi sozlama bo‘yicha muhrlanadi: keyingi o‘zgarish eski buyurtmaga ta’sir qilmaydi', async () => {
      identity.down = true;
      const id = await deliver(); // hodisa 2026-12-20
      await setFee(9_000, '2026-12-21T00:00:00Z');
      identity.down = false;
      await fees.resolve();
      expect(await decision(id)).toMatchObject({
        amount: FEE,
        status: 'RECORDED',
      });
      await deliver({ occurredAt: '2026-12-22T10:00:00.000Z' });
      expect(await operator()).toEqual([FEE + 9_000, 0]);
    });

    it('aniqlangan ish turi muhrlanadi: rol keyin almashsa ham eski buyurtma YaTT niki', async () => {
      const id = await deliver();
      identity.employment.set(YATT, OperatorEmployment.STAFF);
      await fees.resolve();
      await remit(id);
      expect(await operator()).toEqual([0, FEE]);
      expect(await decision(id)).toMatchObject({ employment: 'FREELANCE' });
      await deliver();
      expect(await operator()).toEqual([0, FEE]);
    });

    it('firibgarlik tekshiruvi sotuvchi haqini ushlaydi — operator haqi odatdagidek AVAILABLE', async () => {
      const id = await deliver();
      await ledger.onFeeHold(
        {
          eventId: 'hold',
          incidentId: '1',
          affiliateId: SELLER,
          leadIds: [`9${id}`],
          reason: 'sinov',
          at: CONFIRMED_AT,
        },
        'HELD',
      );
      await remit(id);
      expect(await account('AFFILIATE', SELLER)).toEqual([65_000, 0]);
      expect(await operator()).toEqual([0, FEE]);
    });
  });

  describe('takror, tartibsiz hodisalar va identity javob bermagan holat', () => {
    it('takror hodisa (o‘sha va yangi eventId, parallel) — haq bir marta', async () => {
      const id = await deliver();
      await controller.orderStatusChanged(delivered({ orderId: id }));
      await Promise.all(
        [1, 2, 3, 4].map((n) =>
          deliver({ orderId: id, eventId: `dup-${id}-${n}` }),
        ),
      );
      expect(await operator()).toEqual([FEE, 0]);
      expect(await feeJournals()).toBe(1);
    });

    it('identity javob bermadi: taqsimot yozilgan, haq PENDING; keyin bir marta yoziladi', async () => {
      identity.down = true;
      const id = await deliver();
      expect(await account('AFFILIATE', SELLER)).toEqual([65_000, 0]);
      expect(await account('CALL_CENTER')).toEqual([12_000, 0]);
      expect(await operator()).toBeNull();
      expect(await decision(id)).toMatchObject({
        status: 'PENDING',
        employment: null,
      });
      expect(await fees.resolve()).toBe(0);
      identity.down = false;
      // ikki nusxa bir vaqtda aniqlasa ham bitta jurnal
      const closed = await Promise.all([fees.resolve(), fees.resolve(id)]);
      expect(closed.sort()).toEqual([0, 1]);
      expect(await fees.resolve()).toBe(0);
      expect(await operator()).toEqual([FEE, 0]);
      expect(await feeJournals()).toBe(1);
    });

    it('to‘liq bo‘lmagan identity javobi — hech narsa yopilmaydi', async () => {
      const broken = new OperatorFeeService(ds, ledger, {
        send: () => of([]),
      } as never);
      identity.down = true;
      const id = await deliver();
      expect(await broken.resolve()).toBe(0);
      expect(await decision(id)).toMatchObject({ status: 'PENDING' });
    });

    it('o‘tkazma «yetkazildi» dan oldin yoki haq aniqlanishidan oldin keldi → haq darhol AVAILABLE', async () => {
      const early = String(500 + ++seq);
      await remit(early);
      await deliver({ orderId: early });
      expect(await operator()).toEqual([0, FEE]);
      identity.down = true;
      const id = await deliver();
      await remit(id);
      identity.down = false;
      await fees.resolve();
      expect(await operator()).toEqual([0, 2 * FEE]);
      expect(await account('CALL_CENTER')).toEqual([0, 24_000 - 2 * FEE]);
    });

    it('haq aniqlanguncha qaytarildi → haq yozilmaydi (RETURNED)', async () => {
      identity.down = true;
      const id = await deliver();
      await giveBack(id);
      identity.down = false;
      expect(await fees.resolve()).toBe(1);
      expect(await decision(id)).toMatchObject({
        status: 'RETURNED',
        employment: 'FREELANCE',
        journal: false,
      });
      expect(await operator()).toBeNull();
    });

    it('identity javobi yo‘lda ekan buyurtma qaytarildi — haq yozilmaydi', async () => {
      const id = String(500 + ++seq);
      identity.before = () => giveBack(id);
      await deliver({ orderId: id });
      expect(await decision(id)).toMatchObject({ status: 'RETURNED' });
      expect(await account('CALL_CENTER')).toEqual([0, 0]);
    });

    it('o‘tkazma, qaytarish va aniqlash parallel — yozuvlar muvozanatda, haq yoki teskari yoziladi, yoki umuman yo‘q', async () => {
      identity.down = true;
      const ids = await Promise.all([1, 2, 3, 4, 5, 6].map(() => deliver()));
      identity.down = false;
      await Promise.all([
        fees.resolve(),
        ...ids.map((id) => remit(id)),
        ...ids.slice(0, 3).map((id) => giveBack(id)),
        fees.resolve(),
      ]);
      await fees.resolve();
      expect(await operator()).toEqual([0, 3 * FEE]);
      expect(await account('CALL_CENTER')).toEqual([0, 3 * (12_000 - FEE)]);
    });

    it('qisman qaytarish — sotuvchidagi kabi: hech narsa teskari yozilmaydi (event_failure)', async () => {
      const event = delivered();
      event.items[0].quantity = 2;
      event.items[0].split = {
        affiliateFee: 130_000,
        callCenterFee: 24_000,
        hiddenDelivery: 0,
      };
      await controller.orderStatusChanged(event);
      await giveBack(event.orderId, 1);
      expect(await operator()).toEqual([FEE, 0]);
      expect(await account('AFFILIATE', SELLER)).toEqual([130_000, 0]);
      const [failure] = await ds.query(
        `SELECT reason FROM finance.event_failure WHERE consumer = 'finance.order-returned'`,
      );
      expect(failure.reason).toContain('qisman qaytarish');
    });
  });

  describe('pul yechish (BE-23 oqimi)', () => {
    it('balans: ushlab turilgan, mavjud, hozirgi haq, soliq va sabab', async () => {
      expect(await accounts.balance({ operatorId: YATT })).toEqual({
        hold: 0,
        available: 0,
        reserved: 0,
        withdrawable: 0,
        minAmount: 50_000,
        taxPercent: 1,
        twoApprovalAbove: 5_000_000,
        orderFee: FEE,
        returnedOrders: 0,
        blockReason: WithdrawalBlockReason.BELOW_MIN,
      });
      const [first] = await earn(11);
      await deliver();
      await giveBack(first);
      expect(await accounts.balance({ operatorId: YATT })).toMatchObject({
        hold: FEE,
        available: 50_000,
        withdrawable: 50_000,
        returnedOrders: 1,
        blockReason: null,
      });
    });

    it('so‘rov → tasdiq → «To‘landi»: OPERATOR −summa, TAX +1%, kliring +qolgani; ism va STIR so‘rovga muhrlanadi', async () => {
      await earn(12);
      const w = await accounts.create({ payee: payee(), amount: 60_000 });
      expect(w).toMatchObject({
        ownerType: 'OPERATOR',
        affiliateId: YATT,
        amount: 60_000,
        taxPercent: 1,
        taxAmount: 600,
        netAmount: 59_400,
        status: WithdrawalStatus.REQUESTED,
        requiredApprovals: 1,
        payeeName: 'Jasur Tursunov',
        payeeTin: '305123456',
        requestedBy: null,
        autoPayout: false,
      });
      // maqom (o‘zini o‘zi band qilganlik) so‘ralmaydi — u sotuvchi uchun
      await withdrawals.approve({
        id: w.id,
        approverId: '7',
        payeeActive: true,
      });
      const paid = await withdrawals.markPaid({ id: w.id, paidBy: '7' });
      expect(paid.status).toBe(WithdrawalStatus.PAID);
      await withdrawals.markPaid({ id: w.id, paidBy: '7' });
      expect(await operator()).toEqual([0, 0]);
      expect(await account('TAX')).toEqual([0, 600]);
      const events = await ds.query(
        `SELECT payload FROM finance.outbox_event WHERE event_type = 'finance.withdrawal.paid'`,
      );
      expect(events).toHaveLength(1);
      expect(events[0].payload).toMatchObject({
        ownerType: 'OPERATOR',
        affiliateId: YATT,
        net: 59_400,
      });
      const receipt = await accounts.receipt({ operatorId: YATT, id: w.id });
      expect(
        Buffer.from(receipt.base64, 'base64').subarray(0, 4).toString(),
      ).toBe('%PDF');
      await expect(
        accounts.receipt({ operatorId: STAFF, id: w.id }),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('soliq sozlamasi 0 → soliq yozuvi yo‘q, to‘liq summa; ochiq so‘rov o‘z stavkasida qoladi; 0 va 1 dan boshqasi — 400', async () => {
      await earn(20);
      const old = await accounts.create({ payee: payee(), amount: 50_000 });
      await setTax(0);
      await withdrawals.approve({
        id: old.id,
        approverId: '7',
        payeeActive: true,
      });
      expect(
        await withdrawals.markPaid({ id: old.id, paidBy: '7' }),
      ).toMatchObject({ taxPercent: 1, taxAmount: 500 });
      await nextDay();
      expect(await withdraw(50_000)).toMatchObject({
        taxPercent: 0,
        taxAmount: 0,
        netAmount: 50_000,
      });
      expect(await account('TAX')).toEqual([0, 500]);
      await expect(setTax(2)).rejects.toMatchObject({ status: 400 });
    });

    it('qoidalar sotuvchinikidek: eng kam summa, kuniga bitta, yechish mumkin bo‘lgan summa; 5 mln dan katta — ikki tasdiq', async () => {
      await earn(22);
      const create = (amount: number) =>
        accounts.create({ payee: payee(), amount });
      await expect(create(49_999)).rejects.toMatchObject({
        response: { errorCode: 'WITHDRAWAL_BELOW_MIN' },
      });
      await expect(create(110_001)).rejects.toMatchObject({
        response: { errorCode: 'WITHDRAWAL_OVER_AVAILABLE' },
      });
      await create(50_000);
      await expect(create(50_000)).rejects.toMatchObject({
        response: { errorCode: 'WITHDRAWAL_DAILY_LIMIT' },
      });
      await ds.query(
        `UPDATE finance.setting SET value = 12000 WHERE key = 'operator_order_fee'`,
      );
      await nextDay();
      await ds.query(
        `UPDATE finance.account SET available_balance = available_balance + 6000000 WHERE type = 'OPERATOR'`,
      );
      expect((await create(5_000_001)).requiredApprovals).toBe(2);
      await ds.query(
        `UPDATE finance.account SET available_balance = available_balance - 6000000 WHERE type = 'OPERATOR'`,
      );
    });

    it('parallel so‘rovlar — faqat bittasi yoziladi', async () => {
      await earn(20);
      const results = await Promise.allSettled(
        [1, 2, 3, 4, 5].map(() =>
          accounts.create({ payee: payee(), amount: 60_000 }),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(await accounts.balance({ operatorId: YATT })).toMatchObject({
        reserved: 60_000,
        withdrawable: 40_000,
        blockReason: WithdrawalBlockReason.DAILY_LIMIT,
      });
    });

    it('pul yechilgandan keyin qaytarish: balans manfiy, keyingi haqdan qoplanadi; qaytgan ochiq so‘rov to‘lanmaydi', async () => {
      const ids = await earn(10);
      await withdraw(50_000);
      await giveBack(ids[0]);
      await giveBack(ids[1]);
      expect(await operator()).toEqual([0, -10_000]);
      expect(await accounts.balance({ operatorId: YATT })).toMatchObject({
        available: -10_000,
        withdrawable: 0,
      });
      const more = await earn(12);
      expect(await operator()).toEqual([0, 50_000]);
      await nextDay();
      const w = await accounts.create({ payee: payee(), amount: 50_000 });
      await withdrawals.approve({
        id: w.id,
        approverId: '7',
        payeeActive: true,
      });
      await giveBack(more[0]);
      await expect(
        withdrawals.markPaid({ id: w.id, paidBy: '7' }),
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('Mavjud balans yetmaydi'),
      });
      expect(
        await withdrawals.reject({
          id: w.id,
          rejectedBy: '7',
          reason: 'Buyurtma qaytdi',
        }),
      ).toMatchObject({ status: WithdrawalStatus.REJECTED });
    });

    it('[taklif] ish joyi yopilgan operator: o‘zi yecha olmaydi, qoldiqni moliya ochadi va boshqa xodim tasdiqlaydi', async () => {
      await earn(3);
      const closed = payee({ active: false });
      await expect(
        accounts.create({ payee: closed, amount: 15_000 }),
      ).rejects.toMatchObject({ status: 403 });
      const byFinance = {
        payee: closed,
        amount: 15_000,
        requestedBy: '7',
        comment: 'Tasdig‘i qaytarilgan, qoldiqni so‘radi',
      };
      await expect(
        accounts.create({ ...byFinance, payee: payee() }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        accounts.create({ ...byFinance, comment: ' ' }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        accounts.create({
          ...byFinance,
          payee: payee({ active: false, fullName: null, tin: null }),
        }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        accounts.create({ ...byFinance, amount: 1 }),
      ).rejects.toMatchObject({ status: 400 });
      // eng kam summa (50 000) yopilayotgan hisobga qo‘llanmaydi
      const w = await accounts.create(byFinance);
      expect(w).toMatchObject({
        requestedBy: '7',
        comment: 'Tasdig‘i qaytarilgan, qoldiqni so‘radi',
      });
      await expect(
        withdrawals.approve({ id: w.id, approverId: '7', payeeActive: true }),
      ).rejects.toMatchObject({ status: 409 });
      await withdrawals.approve({ id: w.id, approverId: '8' });
      await withdrawals.markPaid({ id: w.id, paidBy: '7' });
      expect(await operator()).toEqual([0, 0]);
    });

    it('tasdiq: o‘z pulini hech kim o‘zi tasdiqlamaydi; so‘rovdan keyin ish joyi yopilgan operatorga to‘lanmaydi — rad va moliya yo‘li', async () => {
      await earn(12);
      const own = await accounts.create({ payee: payee(), amount: 50_000 });
      // roli moliyaga almashgan operatorning o‘zi
      await expect(
        withdrawals.approve({
          id: own.id,
          approverId: YATT,
          payeeActive: true,
        }),
      ).rejects.toMatchObject({ status: 409 });
      for (const payeeActive of [false, undefined])
        await expect(
          withdrawals.approve({ id: own.id, approverId: '7', payeeActive }),
        ).rejects.toMatchObject({
          status: 409,
          message: expect.stringContaining('ish joyi yopilgan'),
        });
      await withdrawals.reject({
        id: own.id,
        rejectedBy: '7',
        reason: 'Tasdig‘i qaytarilgan',
      });
      // rad etilgan so‘rov kunni band qilmaydi — moliya shu kuni qayta ochadi
      const again = await accounts.create({
        payee: payee({ active: false }),
        amount: 60_000,
        requestedBy: '7',
        comment: 'Hisob yopildi',
      });
      await expect(
        withdrawals.approve({ id: again.id, approverId: YATT }),
      ).rejects.toMatchObject({ status: 409 });
      expect(
        await withdrawals.approve({ id: again.id, approverId: '8' }),
      ).toMatchObject({ status: WithdrawalStatus.APPROVED });
    });

    it('bitta odamda sotuvchi va operator hisobi: so‘rov, band summa, ro‘yxat va kartaga to‘lov aralashmaydi', async () => {
      // 71 — ilgari YaTT operator, hozir sotuvchi: ikkala hisobida ham pul bor
      await earn(12);
      const sale = await deliver({ affiliateId: YATT, confirmedBy: STAFF });
      await remit(sale);
      await new SelfEmployedService(ds, {
        get: () => undefined,
      } as never).setManually({
        affiliateId: YATT,
        selfEmployed: true,
        updatedBy: '7',
        fullName: 'Jasur Tursunov',
      });
      const own = await accounts.create({ payee: payee(), amount: 60_000 });
      const seller = await withdrawals.create({
        affiliateId: YATT,
        amount: 50_000,
      });
      expect(await withdrawals.balance({ affiliateId: YATT })).toMatchObject({
        available: 65_000,
        reserved: 50_000,
      });
      expect(await accounts.balance({ operatorId: YATT })).toMatchObject({
        available: 60_000,
        reserved: 60_000,
      });
      const [row] = await new AffiliateBalancesService(ds).balances({
        affiliateIds: [YATT],
      });
      expect(row).toMatchObject({ available: 65_000, reserved: 50_000 });
      const ids = async (page: Promise<{ items: Array<{ id: string }> }>) =>
        (await page).items.map((i) => i.id);
      expect(
        await ids(
          withdrawals.listMine({ affiliateId: YATT, query: { limit: 10 } }),
        ),
      ).toEqual([seller.id]);
      expect(await ids(accounts.list({ operatorId: YATT }))).toEqual([own.id]);
      const list = (query: object) => ids(withdrawals.adminList({ query }));
      expect(await list({})).toEqual([seller.id, own.id]);
      expect(await list({ affiliateId: YATT })).toEqual([seller.id]);
      expect(await list({ operatorId: YATT })).toEqual([own.id]);
      expect(await list({ ownerType: 'OPERATOR' })).toEqual([own.id]);
      expect(await list({ ownerType: 'OPERATOR', affiliateId: YATT })).toEqual(
        [],
      );
      // sotuvchi kartasi bor bo‘lsa ham operator so‘rovi provayderga ketmaydi
      await ds.query(
        `INSERT INTO finance.payout_card (affiliate_id, token_cipher, mask, session_ref)
         VALUES ($1, 'x', '8600 **** **** 1234', gen_random_uuid())`,
        [YATT],
      );
      const config = new ConfigService({
        PAYOUT_API_URL: 'https://pay.test',
        PAYOUT_API_KEY: 'k'.repeat(20),
        PAYOUT_WEBHOOK_SECRET: 'w'.repeat(32),
        PAYOUT_SECRET_KEY: 's'.repeat(32),
      });
      const auto = new WithdrawalService(ds, ledger, config);
      await auto.approve({ id: own.id, approverId: '7', payeeActive: true });
      expect(await auto.one({ id: own.id })).toMatchObject({
        autoPayout: false,
      });
      const send = jest.fn();
      const payouts = new PayoutService(
        ds,
        config,
        { isConfigured: () => true, payout: send, send } as never,
        auto,
      );
      expect(await payouts.tick()).toEqual({ sent: 0, checked: 0 });
      expect(send).not.toHaveBeenCalled();
      expect(await auto.markPaid({ id: own.id, paidBy: '7' })).toMatchObject({
        status: WithdrawalStatus.PAID,
        payoutMode: 'MANUAL',
      });
      expect(await account('AFFILIATE', YATT)).toEqual([0, 65_000]);
    });

    it('harakatlar: haq, qaytarish, pul yechish; holat, kun filtri va sahifa; begona yozuv yo‘q', async () => {
      const ids = await earn(10);
      await withdraw(50_000);
      await giveBack(ids[0]);
      const hold = await deliver({ occurredAt: '2026-12-23T10:00:00.000Z' });
      await deliver({ confirmedBy: STAFF });
      const list = (query: object) =>
        accounts.movements({ operatorId: YATT, query });
      const all = await list({ limit: 100 });
      expect(all.total).toBe(13);
      const sum = (state: string) =>
        all.items
          .filter((i) => i.state === state)
          .reduce((s, i) => s + i.amount, 0);
      expect(sum('AVAILABLE') + sum('PAID')).toBe(-FEE);
      expect(sum('HOLD')).toBe(FEE);
      expect(sum('REVERSED')).toBe(0);
      expect((await list({ state: 'HOLD' })).items).toEqual([
        {
          id: expect.any(String),
          kind: 'FEE',
          state: 'HOLD',
          amount: FEE,
          at: new Date('2026-12-23T10:00:00.000Z'),
          orderNumber: `L-${hold}`,
          releasedAt: null,
          withdrawalId: null,
          taxAmount: null,
          netAmount: null,
        },
      ]);
      expect((await list({ state: 'PAID' })).items).toEqual([
        expect.objectContaining({
          kind: 'WITHDRAWAL',
          amount: -50_000,
          orderNumber: null,
          taxAmount: 500,
          netAmount: 49_500,
        }),
      ]);
      expect(
        (await list({ state: 'REVERSED' })).items.map((i) => i.kind),
      ).toEqual(['REVERSAL', 'FEE']);
      expect(
        await list({ from: '2026-12-20', to: '2026-12-20', page: 3, limit: 5 }),
      ).toMatchObject({ items: [], total: 10, totalPages: 2 });
      expect(await accounts.movements({ operatorId: '999' })).toMatchObject({
        items: [],
        total: 0,
      });
      await expect(
        list({ from: '2026-12-21', to: '2026-12-20' }),
      ).rejects.toMatchObject({ status: 400 });
    });
  });

  describe('sozlama', () => {
    const set = (value: number) =>
      settings.set({
        key: FinanceSettingKey.OPERATOR_ORDER_FEE,
        value,
        actorId: '1',
        comment: 'Ega qarori',
      });

    it('narxdagi «Qo‘ng‘iroq markazi» summasidan katta — 400; katalog javob bermasa — 503; 0 — doim mumkin', async () => {
      await expect(set(12_001)).rejects.toMatchObject({ status: 400 });
      expect(await set(12_000)).toMatchObject({ before: FEE, after: 12_000 });
      callCenterFee = null;
      await expect(set(6_000)).rejects.toMatchObject({ status: 503 });
      const silent = new FinanceSettingsService(ds, {
        send: () => NEVER,
      } as never);
      const started = Date.now();
      await expect(
        silent.set({
          key: FinanceSettingKey.OPERATOR_ORDER_FEE,
          value: 6_000,
          actorId: '1',
          comment: 'Ega qarori',
        }),
      ).rejects.toMatchObject({ status: 503 });
      expect(Date.now() - started).toBeLessThan(8_000); // gateway 10 s kutadi
      expect(await set(0)).toMatchObject({ after: 0 });
      const list = await settings.list();
      expect(
        list.find((s) => s.key === FinanceSettingKey.OPERATOR_ORDER_FEE)!
          .current!.value,
      ).toBe(0);
    });
  });

  describe('hisobotlar (BE-62, BE-63, BE-104, BE-46)', () => {
    it('BE-62: OPERATOR hisobi turlar, egalar va yozuvlar sahifasida; jami 0', async () => {
      await earn(2);
      const svc = new FinanceAccountsService(ds);
      const o = await svc.overview({ type: FinanceAccountType.OPERATOR });
      expect(o.types.find((t) => t.type === 'OPERATOR')).toMatchObject({
        ownerScoped: true,
        accountCount: 1,
        available: 2 * FEE,
      });
      expect(o.totals.zeroSum).toBe(true);
      expect(o.owners!.items).toMatchObject([
        { ownerId: YATT, available: 2 * FEE },
      ]);
      const entries = await svc.entries('OPERATOR', YATT, {});
      expect(entries.items.map((e) => [e.lineKind, e.amount])).toEqual([
        ['OPERATOR_FEE', FEE],
        ['OPERATOR_FEE', FEE],
      ]);
      expect(entries.items[0].orderNumber).toMatch(/^L-/);
      expect(entries.verification.ok).toBe(true);
    });

    it('BE-63: ushlangan 1% reestrda alohida qator (STIR bilan), TAX bilan teng; sotuvchi ma’lumotnomasiga kirmaydi', async () => {
      await earn(12);
      await withdraw(60_000);
      const tax = new TaxWithholdingService(ds);
      const month = new Date(Date.now() + 5 * 3_600_000)
        .toISOString()
        .slice(0, 7);
      const r = await tax.registry({ month });
      expect(r.rows).toMatchObject([
        {
          ownerType: 'OPERATOR',
          affiliateId: YATT,
          fullName: 'Jasur Tursunov',
          tin: '305123456',
          pinflSealed: null,
          gross: 60_000,
          tax: 600,
        },
      ]);
      expect(r.totals).toMatchObject({
        sellers: 0,
        operators: 1,
        withoutPinfl: 0,
      });
      expect(r.ledger).toMatchObject({ ok: true, withdrawnSum: 60_000 });
      const statement = await tax.statement({
        affiliateId: YATT,
        year: month.slice(0, 4),
      });
      expect(statement.totals.payments).toBe(0);
      // soliq ushlanmasa — reestr bo‘sh va baribir teng
      await setTax(0);
      await nextDay();
      await earn(10);
      await withdraw(50_000);
      const after = await tax.registry({ month });
      expect(after.rows).toHaveLength(1);
      expect(after.rows[0].payments).toBe(1);
      expect(after.ledger.ok).toBe(true);
    });

    it('BE-104: qo‘ng‘iroq markazi qatori to‘liq, operator ulushi alohida; soliq bazasi o‘zgarmaydi', async () => {
      const ids = await earn(3);
      await giveBack(ids[0]);
      const report = await new TurnoverTaxService(
        ds,
        new TaxWithholdingService(ds),
      ).report({ month: '2026-12' });
      expect(report.excluded).toEqual({
        refusalFee: 0,
        callCenter: 24_000,
        operatorFee: 2 * FEE,
      });
      expect(report.base).toBe(68_000);
      expect(report.reconciliation.ok).toBe(true);
    });

    it('BE-46: «pul yechish medianasi» — sotuvchi ko‘rsatkichi, operator so‘rovi kirmaydi', async () => {
      await earn(12);
      await withdraw(60_000);
      const today = new Date(Date.now() + 5 * 3_600_000)
        .toISOString()
        .slice(0, 10);
      const metrics = await new PlatformMetricsService(ds).platform({
        from: today,
        to: today,
      });
      expect(metrics.totals.withdrawalMedianHours).toBeNull();
    });
  });

  it('migratsiya: haq yozilgan bazada orqaga qaytmaydi; bo‘sh bazada down → up', async () => {
    const migration = new Be81OperatorFee1800000140081();
    const down = async () => {
      const runner = ds.createQueryRunner();
      await runner.startTransaction();
      try {
        await migration.down(runner);
        await migration.up(runner);
        await runner.commitTransaction();
      } catch (error) {
        await runner.rollbackTransaction();
        throw error;
      } finally {
        await runner.release();
      }
    };
    const id = await deliver();
    await expect(down()).rejects.toThrow('orqaga qaytarib bo‘lmaydi');
    await giveBack(id);
    await ds.query('TRUNCATE finance.operator_fee');
    await ds.query(
      `TRUNCATE finance.ledger_entry, finance.journal, finance.withdrawal_request CASCADE`,
    );
    await ds.query(`DELETE FROM finance.account WHERE owner_id <> ''`);
    await down();
    await deliver();
    expect(await operator()).toBeNull(); // sozlama ham o‘chgan — haq yo‘q
  });
});
