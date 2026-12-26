import { Client } from 'pg';
import { DataSource, EntityManager } from 'typeorm';
import {
  ElchiAgeBucket,
  ElchiTariffGapState,
  FINANCE_ACCOUNT_OWNER_INVALID,
  FINANCE_ACCOUNT_TYPE_INVALID,
  FinanceAccountsDto,
  FinanceAccountType,
  FraudFeeEvent,
  LeadOrderStatus,
  LedgerEntryState,
  LedgerJournalKind,
  LedgerLineKind,
  OrderStatusChangedEvent,
} from '@app/common';
import { FINANCE_DB } from '../database';
import { BalanceCheckService } from './balance-check.service';
import { ElchiAccountService, elchiSummarySql } from './elchi-account.service';
import {
  FinanceAccountsService,
  OWNER_TYPE_REQUIRED,
} from './finance-accounts.service';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import {
  ReadQuery,
  readTimeoutError,
  RemittanceService,
} from './remittance.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** Session advisory lock: finance sxemasi testlari ketma-ket (BE-23 tekshiruvi). */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
let schemaLock: Client | undefined;

type Item = OrderStatusChangedEvent['items'][number];
type Quad = [
  hold: number,
  available: number,
  reversed: number,
  balance: number,
];

/**
 * BE-62 «Moliya hisoblari va Elchi hisobi» haqiqiy Postgres da (faqat o‘qish — ledger yozuvlari BE-22 handlerlari
 * orqali). Namuna buyurtma (order-events.samples): tasdiqlangan 251 000 = optovik 140 000 + sotuvchi 65 000 +
 * qo‘ng‘iroq markazi 12 000 + platforma 34 000; COD 291 000, Elchi tarifi 40 000 (SEPARATE — yashirin yetkazish 0).
 * PARTIAL namuna (502 kabi): sotuv 262 000, yashirin yetkazish 11 000, COD 292 000 → Elchi kutilgani 251 000, Q78
 * farqi 1 000. Kunlar — Toshkent kalendar kuni.
 */
describePostgres(
  'BE-62 moliya: hisoblar, yozuvlar, Elchi hisobi (PostgreSQL)',
  () => {
    // Har test bir necha buyurtmani haqiqiy handlerlar orqali yozadi va o‘qishlarni bir necha marta chaqiradi —
    // yuklangan mashinada standart 5 s yetmasligi mumkin.
    jest.setTimeout(30_000);
    let ds: DataSource;
    let ledger: LedgerService;
    let check: BalanceCheckService;
    let svc: FinanceAccountsService;
    let remittances: RemittanceService;
    let elchi: ElchiAccountService;
    let seq = 0;

    /** Namuna buyurtma: sotuvchi 42, optovik 501, Elchi tarifi 40 000. */
    const ev = (
      over: Partial<OrderStatusChangedEvent> = {},
      item: Partial<Item> = {},
    ) =>
      orderEvent(
        {
          affiliateId: '42',
          wholesalerId: '501',
          delivery: { mode: 'SEPARATE', cost: 40000, elchiTariff: 40000 },
          ...over,
        },
        item,
      );
    /** `id` buyurtmasi: raqami `L-<id>`, lidi `9<id>`, treki `S<id>`. */
    const order = (
      id: string,
      over: Partial<OrderStatusChangedEvent> = {},
      item: Partial<Item> = {},
    ) =>
      ev(
        {
          orderId: id,
          eventId: `evt-${id}-${++seq}`,
          orderNumber: `L-${id}`,
          leadId: `9${id}`,
          parcel: { shipmentId: `S${id}`, trackingUrl: null },
          ...over,
        },
        item,
      );
    const deliver = (
      id: string,
      over: Partial<OrderStatusChangedEvent> = {},
      item: Partial<Item> = {},
    ) => ledger.onOrderStatusChanged(order(id, over, item));
    const refuse = (id: string, over: Partial<OrderStatusChangedEvent> = {}) =>
      ledger.onOrderStatusChanged(
        order(id, { status: LeadOrderStatus.REFUSED, ...over }),
      );
    /** PARTIAL rejim: yashirin yetkazish 11 000 (ELCHI HOLD), sotuv 262 000, COD 292 000. */
    const deliverPartial = (
      id: string,
      over: Partial<OrderStatusChangedEvent> = {},
      item: Partial<Item> = {},
    ) =>
      deliver(
        id,
        {
          delivery: { mode: 'PARTIAL', cost: 30000, elchiTariff: 40000 },
          codAmount: 292000,
          ...over,
        },
        {
          approvedPrice: 262000,
          salePrice: 262000,
          split: {
            affiliateFee: 65000,
            callCenterFee: 12000,
            hiddenDelivery: 11000,
          },
          ...item,
        },
      );
    /** Elchi o‘tkazmasi (`market_paid_amount` — shu paytgacha to‘langan jami). */
    const pay = (
      id: string,
      paid: number,
      status: 'paid' | 'partly_paid' = 'paid',
      collected = 291000,
    ) =>
      ledger.onRemittance({
        schemaVersion: 2,
        eventId: `rem-${id}-${paid}-${++seq}`,
        orderId: id,
        shipmentId: `S${id}`,
        elchiStatus: status,
        collectedFromCustomer: collected,
        elchiFee: 40000,
        marketPaidAmount: paid,
        refusalFee: null,
        occurredAt: '2026-12-21T10:00:00.000Z',
      });
    /** To‘liq qaytarish (1 dona, tovar 88). */
    const giveBack = (id: string, returnRequestId: string) =>
      ledger.onOrderReturned({
        eventId: `ret-${id}-${++seq}`,
        orderId: id,
        returnRequestId,
        items: [{ productId: '88', quantity: 1 }],
        occurredAt: '2026-12-22T10:00:00.000Z',
      });
    const feeHold = (
      status: 'HELD' | 'RELEASED' | 'CANCELLED',
      leadIds: string[],
    ) => {
      const event: FraudFeeEvent = {
        eventId: `fee-${++seq}`,
        incidentId: '12',
        affiliateId: '42',
        leadIds,
        reason: 'test',
        at: '2026-12-21T00:00:00.000Z',
      };
      return ledger.onFeeHold(event, status);
    };
    /** Pul yechish jurnali (BE-23 `writePaid` qatorlari): sotuvchi −50 000, soliq +500, kliring +49 500. */
    const withdrawal = (id: string) =>
      ds.transaction((m) =>
        ledger.writeJournal(
          m,
          {
            kind: 'WITHDRAWAL_PAID',
            referenceId: `withdrawal:${id}`,
            orderId: null,
            affiliateId: '42',
            eventId: `withdrawal:${id}`,
            occurredAt: '2026-12-23T10:00:00.000Z',
            gross: 50000,
          },
          [
            {
              account: 'AFFILIATE',
              ownerId: '42',
              lineKind: 'WITHDRAWAL',
              itemSeq: 0,
              productId: null,
              amount: -50000,
            },
            {
              account: 'TAX',
              ownerId: '',
              lineKind: 'WITHDRAWAL_TAX',
              itemSeq: 0,
              productId: null,
              amount: 500,
            },
            {
              account: 'COD_CLEARING',
              ownerId: '',
              lineKind: 'WITHDRAWAL_NET',
              itemSeq: 0,
              productId: null,
              amount: 49500,
            },
          ],
          'AVAILABLE',
        ),
      );
    /** Ikkala o‘qish xizmatining soati (`generatedAt`, `today`, `stale`). */
    const clock = (iso: string) => {
      for (const proto of [
        FinanceAccountsService.prototype,
        ElchiAccountService.prototype,
      ])
        jest
          .spyOn(proto as never, 'nowMs' as never)
          .mockReturnValue(Date.parse(iso) as never);
    };
    const byType = (o: FinanceAccountsDto) =>
      Object.fromEntries(o.types.map((t) => [t.type, t]));
    const quad = (x: {
      hold: number;
      available: number;
      reversed: number;
      balance: number;
    }): Quad => [x.hold, x.available, x.reversed, x.balance];
    /** Hisob yozuvlarining hamma sahifalari (`limit` bilan). */
    const allEntries = async (
      type: string,
      ownerId: string,
      limit: number,
      query: Record<string, unknown> = {},
    ) => {
      const first = await svc.entries(type, ownerId, {
        ...query,
        page: 1,
        limit,
      });
      const items = [...first.items];
      for (let page = 2; page <= first.totalPages; page++)
        items.push(
          ...(await svc.entries(type, ownerId, { ...query, page, limit }))
            .items,
        );
      return { first, items };
    };
    /** To‘g‘ridan-to‘g‘ri SQL: har hisob keshi va yozuvlar yig‘indilari (MOL-1 ning mustaqil hisobi). */
    const directAccounts = async () =>
      (await ds.query(
        `SELECT a.id::text AS id, a.type, a.owner_id AS owner,
                a.hold_balance::int AS hold, a.available_balance::int AS available,
                COUNT(e.id)::int AS entries,
                COALESCE(SUM(e.amount) FILTER (WHERE e.state = 'HOLD'), 0)::int AS "holdSum",
                COALESCE(SUM(e.amount) FILTER (WHERE e.state = 'AVAILABLE'), 0)::int AS "availableSum",
                COALESCE(SUM(e.amount) FILTER (WHERE e.state = 'REVERSED'), 0)::int AS "reversedSum",
                COALESCE(SUM(e.amount), 0)::int AS "entriesSum",
                COALESCE(-SUM(e.amount) FILTER (WHERE e.reverses_entry_id IS NOT NULL), 0)::int AS reversed
           FROM finance.account a LEFT JOIN finance.ledger_entry e ON e.account_id = a.id
          GROUP BY a.id ORDER BY a.id`,
      )) as Array<{
        id: string;
        type: string;
        owner: string;
        hold: number;
        available: number;
        entries: number;
        holdSum: number;
        availableSum: number;
        reversedSum: number;
        entriesSum: number;
        reversed: number;
      }>;
    const remittanceItemId = async (orderId: string) =>
      (
        (await ds.query(
          `SELECT id::text AS id FROM finance.remittance_item WHERE order_id = $1 ORDER BY id DESC LIMIT 1`,
          [orderId],
        )) as Array<{ id: string }>
      )[0].id;

    /**
     * MOL-1 ssenariysi (TC3):
     * - 501 (SEPARATE) — yetkazildi, to‘liq to‘landi (251 000);
     * - 502 (PARTIAL, L-1184) — to‘landi 252 000 (MATCHED, hisob-kitob ELCHI_KEPT va BE-54 yaxlitlash qoldig‘i
     *   1 000: PLATFORM_SERVICE +, COD_CLEARING −), keyin qaytarildi (so‘rov 77; hisob-kitob qatorlari qoladi);
     * - 503 (L-1185) — rad etildi (rad to‘lovi 20 000, ELCHI HOLD);
     * - 504 (L-1186) — lid haqi bekor qilindi (fee_hold CANCELLED), keyin to‘landi: sotuvchi yozuvi HOLD da qoladi.
     */
    const seedMol1 = async () => {
      await ledger.onOrderStatusChanged(ev());
      await pay('501', 251000);
      await deliverPartial('502', { orderNumber: 'L-1184', leadId: '9502' });
      await pay('502', 252000, 'paid', 292000);
      await giveBack('502', '77');
      await refuse('503', { orderNumber: 'L-1185', leadId: '9503' });
      await deliver('504', { orderNumber: 'L-1186', leadId: '9504' });
      await feeHold('CANCELLED', ['9504']);
      await pay('504', 251000);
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
        migrations: FINANCE_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
      ledger = new LedgerService(ds);
      check = new BalanceCheckService(ds);
      svc = new FinanceAccountsService(ds);
      remittances = new RemittanceService(ds);
      elchi = new ElchiAccountService(ds, remittances);
    }, 300_000);

    beforeEach(async () => {
      await ds.query(`TRUNCATE finance.early_payment_approval, finance.early_payment, finance.storage_charge, finance.settlement_dispute, finance.wholesaler_settlement_item,
      finance.wholesaler_settlement, finance.withdrawal_approval, finance.withdrawal_request,
      finance.affiliate_payout_profile, finance.ledger_entry, finance.operator_fee, finance.journal, finance.remittance_item,
      finance.elchi_remittance, finance.balance_check, finance.processed_event, finance.event_failure,
      finance.fee_hold, finance.return_pending, finance.elchi_check_item, finance.elchi_check_run,
      finance.order_fact`);
      await ds.query(`DELETE FROM finance.account WHERE owner_id <> ''`);
      await ds.query(
        `UPDATE finance.account SET hold_balance = 0, available_balance = 0`,
      );
    });

    afterEach(() => jest.restoreAllMocks());

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS finance CASCADE');
        await ds.destroy();
      }
      await schemaLock?.end();
    });

    it('enumlar baza CHECK lari bilan bir xil: hisob turi, holat, jurnal turi, qator turi', async () => {
      const values = async (name: string) => {
        const [row] = (await ds.query(
          `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
             JOIN pg_namespace n ON n.oid = c.connamespace
            WHERE n.nspname = 'finance' AND c.conname = $1`,
          [name],
        )) as Array<{ def: string }>;
        return [...row.def.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
      };
      const sorted = (v: string[]) => [...v].sort();
      // hisob turlari — migratsiyadagi tartib ham (ko‘rsatish tartibi)
      expect(await values('chk_finance_account_type')).toEqual(
        Object.values(FinanceAccountType),
      );
      expect(sorted(await values('chk_finance_entry_state'))).toEqual(
        sorted(Object.values(LedgerEntryState)),
      );
      expect(sorted(await values('chk_finance_journal_kind'))).toEqual(
        sorted(Object.values(LedgerJournalKind)),
      );
      expect(sorted(await values('chk_finance_entry_line_kind'))).toEqual(
        sorted(Object.values(LedgerLineKind)),
      );
    });

    describe('hisoblar (TC1–TC3, MOL-1)', () => {
      it('TC1: yetkazildi — hamma qator HOLD; 8 tur enum tartibida, jami 0; tekshiruvsiz nightlyDiff null, tekshiruvdan keyin 0; egalar sahifasi; yozuvi yo‘q ega — nollar', async () => {
        // hisob ID lari: optovik 501 — 98, sotuvchi 42 — 99, sotuvchi 43 — ≥ 100: teng balansda ID bo‘yicha
        // tartib son sifatida (matn sifatida '100' < '99' bo‘lardi)
        await ds.query(
          `SELECT setval(pg_get_serial_sequence('finance.account', 'id'), 97)`,
        );
        await ledger.onOrderStatusChanged(ev());
        clock('2026-12-20T12:00:00.000Z');
        const o = await svc.overview();
        expect(o.generatedAt).toEqual(new Date('2026-12-20T12:00:00.000Z'));
        expect(o.types.map((t) => t.type)).toEqual(
          Object.values(FinanceAccountType),
        );
        const t = byType(o);
        expect(t.WHOLESALER).toEqual({
          type: 'WHOLESALER',
          ownerScoped: true,
          technical: false,
          accountId: null,
          accountCount: 1,
          hold: 140000,
          available: 0,
          balance: 140000,
          reversed: 0,
          feeHeld: 0,
          nightlyDiff: null,
        });
        expect(
          Object.fromEntries(
            o.types.map((x) => [x.type, [x.hold, x.available, x.balance]]),
          ),
        ).toEqual({
          PLATFORM_SERVICE: [34000, 0, 34000],
          CALL_CENTER: [12000, 0, 12000],
          WHOLESALER: [140000, 0, 140000],
          AFFILIATE: [65000, 0, 65000],
          OPERATOR: [0, 0, 0],
          ELCHI: [0, 0, 0],
          TAX: [0, 0, 0],
          COD_CLEARING: [-251000, 0, -251000],
        });
        expect(
          o.types.map((x) => [x.type, x.ownerScoped, x.technical]),
        ).toEqual([
          ['PLATFORM_SERVICE', false, false],
          ['CALL_CENTER', false, false],
          ['WHOLESALER', true, false],
          ['AFFILIATE', true, false],
          ['OPERATOR', true, false],
          ['ELCHI', false, false],
          ['TAX', false, false],
          ['COD_CLEARING', false, true],
        ]);
        // tizim hisoblari migratsiyada yaratilgan — ID bor; ega hisoblarida null
        for (const x of o.types)
          if (x.ownerScoped) expect(x.accountId).toBeNull();
          else {
            expect(x.accountId).toMatch(/^\d+$/);
            expect(x.accountCount).toBe(1);
          }
        expect(o.totals).toEqual({
          hold: 0,
          available: 0,
          balance: 0,
          reversed: 0,
          zeroSum: true,
        });
        expect(o.check).toBeNull();
        expect(o.owners).toBeNull();
        expect(o.types.every((x) => x.nightlyDiff === null)).toBe(true);

        await check.run();
        jest.restoreAllMocks();
        const o2 = await svc.overview({
          type: FinanceAccountType.AFFILIATE,
          ownerId: '42',
        });
        expect(o2.check).toMatchObject({
          ok: true,
          diffAbsTotal: 0,
          stale: false,
          accountDiffCount: 0,
          accountDiffs: [],
          unbalancedJournalCount: 0,
          grossMismatchCount: 0,
          openRemittanceCount: 0,
        });
        expect(o2.check!.id).toMatch(/^\d+$/);
        expect(o2.types.every((x) => x.nightlyDiff === 0)).toBe(true);
        expect(o2.owners).toEqual({
          items: [
            {
              accountId: expect.stringMatching(/^\d+$/),
              type: 'AFFILIATE',
              ownerId: '42',
              hold: 65000,
              available: 0,
              balance: 65000,
              reversed: 0,
              feeHeld: 0,
              nightlyDiff: 0,
              createdAt: expect.any(Date),
            },
          ],
          total: 1,
          page: 1,
          limit: 20,
          totalPages: 1,
        });
        // eskirganlik: tekshiruv tugaganidan 26 soatdan ko‘p o‘tgan
        const finished = o2.check!.finishedAt!.getTime();
        clock(new Date(finished + 25 * 3_600_000).toISOString());
        expect((await svc.overview()).check!.stale).toBe(false);
        jest.restoreAllMocks();
        clock(new Date(finished + 27 * 3_600_000).toISOString());
        expect((await svc.overview()).check!.stale).toBe(true);
        jest.restoreAllMocks();

        // noma’lum ega — sun’iy qator yo‘q; sahifa oxiridan keyin — jami alohida COUNT bilan
        expect(
          (
            await svc.overview({
              type: FinanceAccountType.AFFILIATE,
              ownerId: '999',
            })
          ).owners,
        ).toEqual({ items: [], total: 0, page: 1, limit: 20, totalPages: 0 });
        expect(
          (await svc.overview({ type: FinanceAccountType.WHOLESALER, page: 3 }))
            .owners,
        ).toEqual({ items: [], total: 1, page: 3, limit: 20, totalPages: 1 });
        // tekshiruvdan keyin yaratilgan hisob — tekshirilmagan: nightlyDiff null
        await deliver('505', { affiliateId: '43' });
        const owners = (
          await svc.overview({ type: FinanceAccountType.AFFILIATE })
        ).owners!.items;
        expect(owners.map((x) => [x.ownerId, x.nightlyDiff])).toEqual([
          ['42', 0],
          ['43', null],
        ]);
        expect(owners[0].accountId).toBe('99');
        expect(Number(owners[1].accountId)).toBeGreaterThanOrEqual(100);

        const none = await svc.entries('AFFILIATE', '999', {});
        expect(none).toEqual({
          account: {
            accountId: null,
            type: 'AFFILIATE',
            ownerId: '999',
            hold: 0,
            available: 0,
            balance: 0,
            reversed: 0,
            feeHeld: 0,
            nightlyDiff: null,
            createdAt: null,
          },
          verification: {
            entries: 0,
            holdSum: 0,
            availableSum: 0,
            reversedSum: 0,
            entriesSum: 0,
            diff: 0,
            ok: true,
          },
          items: [],
          total: 0,
          page: 1,
          limit: 20,
          totalPages: 0,
        });
        const aff = await svc.entries('AFFILIATE', '42', {});
        expect(aff.account).toMatchObject({
          type: 'AFFILIATE',
          ownerId: '42',
          hold: 65000,
          balance: 65000,
          nightlyDiff: 0,
        });
        expect(aff.verification).toEqual({
          entries: 1,
          holdSum: 65000,
          availableSum: 0,
          reversedSum: 0,
          entriesSum: 65000,
          diff: 0,
          ok: true,
        });
        expect(aff.items).toEqual([
          {
            id: expect.stringMatching(/^\d+$/),
            journalId: expect.stringMatching(/^\d+$/),
            journalKind: 'ORDER_DELIVERED',
            lineKind: 'AFFILIATE_FEE',
            state: 'HOLD',
            amount: 65000,
            itemSeq: 0,
            productId: '88',
            quantity: 1,
            orderId: '501',
            orderNumber: 'L-1183',
            leadId: '9001',
            referenceId: '501',
            reversesEntryId: null,
            occurredAt: new Date('2026-12-20T10:00:00.000Z'),
            createdAt: expect.any(Date),
            availableAt: null,
            reversedAt: null,
            feeHoldStatus: null,
          },
        ]);
        // tizim hisobi: ownerId «-», javobda null (501 va 505 COD qatorlari, ko‘zgu emas — soni null)
        const cod = await svc.entries('COD_CLEARING', '-', {});
        expect(cod.account).toMatchObject({
          accountId: t.COD_CLEARING.accountId,
          ownerId: null,
          hold: -502000,
        });
        expect(
          cod.items.map((i) => [i.orderId, i.lineKind, i.amount, i.quantity]),
        ).toEqual([
          ['505', 'COD_RECEIVABLE', -251000, null],
          ['501', 'COD_RECEIVABLE', -251000, null],
        ]);
      });

      it('TC2: Elchi to‘liq to‘ladi — hamma HOLD 0, AVAILABLE ga o‘tdi; Elchi’dan kutilayotgan 0', async () => {
        await ledger.onOrderStatusChanged(ev());
        await pay('501', 251000);
        const t = byType(await svc.overview());
        expect(
          Object.fromEntries(
            Object.values(t).map((x) => [x.type, [x.hold, x.available]]),
          ),
        ).toEqual({
          PLATFORM_SERVICE: [0, 34000],
          CALL_CENTER: [0, 12000],
          WHOLESALER: [0, 140000],
          AFFILIATE: [0, 65000],
          OPERATOR: [0, 0],
          ELCHI: [0, 0],
          TAX: [0, 0],
          COD_CLEARING: [0, -251000],
        });
        const aff = await svc.entries('AFFILIATE', '42', {});
        expect(aff.items).toHaveLength(1);
        expect(aff.items[0]).toMatchObject({
          state: 'AVAILABLE',
          amount: 65000,
          lineKind: 'AFFILIATE_FEE',
          journalKind: 'ORDER_DELIVERED',
          orderNumber: 'L-1183',
        });
        expect(aff.items[0].availableAt).toBeInstanceOf(Date);
        expect(aff.verification).toEqual({
          entries: 1,
          holdSum: 0,
          availableSum: 65000,
          reversedSum: 0,
          entriesSum: 65000,
          diff: 0,
          ok: true,
        });
        const s = await elchi.summary({}, '2026-12-22');
        expect(s.awaiting).toMatchObject({ count: 0, amount: 0 });
        expect(s.ledger).toMatchObject({
          orders: 0,
          codHold: 0,
          expected: 0,
          unexplained: 0,
        });
      });

      it('TC3 (MOL-1): qaytarish (hisob-kitobdan keyin), rad, lid haqi bekor — har hisob: kesh = Σ yozuvlar, REVERSED alohida, sahifalar yig‘indisi = balans; jami 0', async () => {
        await seedMol1();
        const o = await svc.overview();
        const t = byType(o);
        expect(
          Object.fromEntries(o.types.map((x) => [x.type, quad(x)])),
        ).toEqual({
          // BE-54: 502 yaxlitlash qoldig‘i 1 000 — PLATFORM_SERVICE +, COD_CLEARING −
          PLATFORM_SERVICE: [-20000, 69000, 34000, 49000],
          CALL_CENTER: [0, 24000, 12000, 24000],
          WHOLESALER: [0, 280000, 140000, 280000],
          AFFILIATE: [65000, 65000, 65000, 130000],
          OPERATOR: [0, 0, 0, 0],
          ELCHI: [20000, -11000, 11000, 9000],
          TAX: [0, 0, 0, 0],
          COD_CLEARING: [0, -492000, -262000, -492000],
        });
        expect(t.AFFILIATE.feeHeld).toBe(65000);
        expect(
          o.types.filter((x) => x.type !== 'AFFILIATE').map((x) => x.feeHeld),
        ).toEqual([0, 0, 0, 0, 0, 0, 0]);
        expect(o.totals).toEqual({
          hold: 65000,
          available: -65000,
          balance: 0,
          reversed: 0,
          zeroSum: true,
        });
        const owners = {
          WHOLESALER: (
            await svc.overview({ type: FinanceAccountType.WHOLESALER })
          ).owners!.items,
          AFFILIATE: (
            await svc.overview({ type: FinanceAccountType.AFFILIATE })
          ).owners!.items,
        };
        expect(owners.AFFILIATE).toEqual([
          expect.objectContaining({
            ownerId: '42',
            hold: 65000,
            available: 65000,
            balance: 130000,
            reversed: 65000,
            feeHeld: 65000,
            nightlyDiff: null,
          }),
        ]);
        expect(owners.WHOLESALER.map(quad)).toEqual([
          [0, 280000, 140000, 280000],
        ]);

        // har hisob: o‘qish = to‘g‘ridan-to‘g‘ri SQL; E2 reversed = O2 reversed; Σ sahifalar (limit 2) = balans
        const direct = await directAccounts();
        expect(direct).toHaveLength(7);
        for (const a of direct) {
          const owner = a.owner === '' ? '-' : a.owner;
          const { first, items } = await allEntries(a.type, owner, 2);
          expect(first.account).toMatchObject({
            accountId: a.id,
            hold: a.hold,
            available: a.available,
            balance: a.hold + a.available,
            reversed: a.reversed,
          });
          expect(first.verification).toEqual({
            entries: a.entries,
            holdSum: a.holdSum,
            availableSum: a.availableSum,
            reversedSum: 0,
            entriesSum: a.hold + a.available,
            diff: 0,
            ok: true,
          });
          expect(a.entriesSum).toBe(a.hold + a.available);
          const o2 =
            a.type === 'WHOLESALER' || a.type === 'AFFILIATE'
              ? owners[a.type as keyof typeof owners].find(
                  (x) => x.accountId === a.id,
                )!.reversed
              : t[a.type].reversed;
          expect(first.account.reversed).toBe(o2);
          expect(items).toHaveLength(a.entries);
          expect(new Set(items.map((i) => i.id)).size).toBe(a.entries);
          expect(items.reduce((s, i) => s + i.amount, 0)).toBe(
            first.account.balance,
          );
        }

        const aff = await svc.entries('AFFILIATE', '42', { limit: 100 });
        expect(aff.total).toBe(4);
        expect(aff.account.feeHeld).toBe(65000);
        expect(
          aff.items.map((i) => [
            i.orderId,
            i.journalKind,
            i.state,
            i.amount,
            i.feeHoldStatus,
          ]),
        ).toEqual([
          ['504', 'ORDER_DELIVERED', 'HOLD', 65000, 'CANCELLED'],
          ['502', 'ORDER_REVERSAL', 'REVERSED', -65000, null],
          ['502', 'ORDER_DELIVERED', 'REVERSED', 65000, null],
          ['501', 'ORDER_DELIVERED', 'AVAILABLE', 65000, null],
        ]);
        const cod = await svc.entries('COD_CLEARING', '-', { limit: 100 });
        expect(cod.total).toBe(6);
        expect(cod.items.reduce((s, i) => s + i.amount, 0)).toBe(-492000);

        // ELCHI balansi: ko‘zgu qatorlarsiz, REVERSED = −Σ ko‘zgu
        const s = await elchi.summary({}, '2026-12-23');
        expect(s.balance).toEqual({
          accountId: t.ELCHI.accountId,
          hold: 20000,
          available: -11000,
          reversed: 11000,
          balance: 9000,
          lines: [
            {
              lineKind: 'HIDDEN_DELIVERY',
              state: 'REVERSED',
              orders: 1,
              amount: 11000,
            },
            {
              lineKind: 'REFUSAL_FEE',
              state: 'HOLD',
              orders: 1,
              amount: 20000,
            },
            {
              lineKind: 'ELCHI_KEPT',
              state: 'AVAILABLE',
              orders: 1,
              amount: -11000,
            },
          ],
          ok: true,
        });
        expect(s.ledger).toMatchObject({
          orders: 0,
          codHold: 0,
          hiddenDeliveryHold: 0,
          expected: 0,
          unexplained: 0,
        });

        await check.run();
        const after = await svc.overview({
          type: FinanceAccountType.AFFILIATE,
        });
        expect(after.check).toMatchObject({
          ok: true,
          diffAbsTotal: 0,
          accountDiffCount: 0,
        });
        expect(after.types.every((x) => x.nightlyDiff === 0)).toBe(true);
        expect(after.owners!.items[0].nightlyDiff).toBe(0);
      });

      it('TC3: kesh siljishi — kechki tekshiruv farqni hisob va tur bo‘yicha ko‘rsatadi, jami 0 emas, jonli tekshiruv ham farq', async () => {
        await seedMol1();
        const cc = (await svc.entries('CALL_CENTER', '-', {})).account
          .accountId;
        // tekshiruv ID lari 9 (farqsiz) va 10 (farq): «oxirgi» — son bo‘yicha (matn sifatida '9' > '10' bo‘lardi)
        await ds.query(
          `SELECT setval(pg_get_serial_sequence('finance.balance_check', 'id'), 8)`,
        );
        await check.run();
        expect((await svc.overview()).check).toMatchObject({
          id: '9',
          ok: true,
        });
        await ds.query(
          `UPDATE finance.account SET hold_balance = hold_balance + 5 WHERE type = 'CALL_CENTER'`,
        );
        await check.run();
        const o = await svc.overview();
        expect(o.check).toMatchObject({
          id: '10',
          ok: false,
          diffAbsTotal: 5,
          accountDiffCount: 1,
          unbalancedJournalCount: 0,
          grossMismatchCount: 0,
        });
        expect(o.check!.accountDiffs).toEqual([
          {
            accountId: cc,
            type: 'CALL_CENTER',
            ownerId: null,
            hold: 5,
            holdSum: 0,
            available: 24000,
            availableSum: 24000,
            reversedSum: 0,
            diff: 5,
          },
        ]);
        expect(
          Object.fromEntries(o.types.map((x) => [x.type, x.nightlyDiff])),
        ).toEqual({
          PLATFORM_SERVICE: 0,
          CALL_CENTER: 5,
          WHOLESALER: 0,
          AFFILIATE: 0,
          OPERATOR: 0,
          ELCHI: 0,
          TAX: 0,
          COD_CLEARING: 0,
        });
        expect(o.totals).toMatchObject({ balance: 5, zeroSum: false });
        const live = await svc.entries('CALL_CENTER', '-', {});
        expect(live.verification).toMatchObject({
          holdSum: 0,
          diff: 5,
          ok: false,
        });
        expect(live.account.nightlyDiff).toBe(5);
        expect(
          (await svc.entries('PLATFORM_SERVICE', '-', {})).account.nightlyDiff,
        ).toBe(0);
      });

      it('SITE buyurtmasi: sotuvchi haqi platformada — AFFILIATE hisobi yo‘q, PLATFORM_SERVICE HOLD 99 000', async () => {
        await ledger.onOrderStatusChanged(ev({ source: 'SITE' }));
        const o = await svc.overview({ type: FinanceAccountType.AFFILIATE });
        const t = byType(o);
        expect(t.AFFILIATE).toMatchObject({ accountCount: 0, hold: 0 });
        expect(t.PLATFORM_SERVICE.hold).toBe(99000);
        expect(o.owners).toMatchObject({ items: [], total: 0 });
        expect(o.totals.zeroSum).toBe(true);
        expect(
          (await svc.entries('PLATFORM_SERVICE', '-', {})).items
            .map((i) => [i.lineKind, i.amount])
            .sort(),
        ).toEqual([
          ['AFFILIATE_FEE', 65000],
          ['PLATFORM_SERVICE', 34000],
        ]);
        expect(
          (await svc.entries('AFFILIATE', '42', {})).account.accountId,
        ).toBeNull();
      });

      it('lid haqi HELD → to‘landi (HOLD da qoladi, feeHeld) → RELEASED: AVAILABLE ga o‘tadi, feeHeld 0', async () => {
        await ledger.onOrderStatusChanged(ev());
        await feeHold('HELD', ['9001']);
        await pay('501', 251000);
        let o = await svc.overview({ type: FinanceAccountType.AFFILIATE });
        expect(byType(o).AFFILIATE).toMatchObject({
          hold: 65000,
          available: 0,
          feeHeld: 65000,
        });
        expect(o.owners!.items[0].feeHeld).toBe(65000);
        let aff = await svc.entries('AFFILIATE', '42', {});
        expect(aff.account.feeHeld).toBe(65000);
        expect(aff.items[0]).toMatchObject({
          state: 'HOLD',
          feeHoldStatus: 'HELD',
        });
        await feeHold('RELEASED', ['9001']);
        o = await svc.overview({ type: FinanceAccountType.AFFILIATE });
        expect(byType(o).AFFILIATE).toMatchObject({
          hold: 0,
          available: 65000,
          feeHeld: 0,
        });
        aff = await svc.entries('AFFILIATE', '42', {});
        expect(aff.account.feeHeld).toBe(0);
        expect(aff.items[0]).toMatchObject({
          state: 'AVAILABLE',
          feeHoldStatus: null,
        });
        expect(aff.verification.ok).toBe(true);
      });
    });

    describe('yozuvlar: qidiruv, filtrlar, sahifalash', () => {
      it('qidiruv — buyurtma ID si yoki raqami (hamma jurnallari), manba faqat pul yechish/optovik to‘lovida (77 to‘qnashmaydi)', async () => {
        await seedMol1();
        await withdrawal('15');
        const s = await svc.entries('ELCHI', '-', { search: 'L-1184' });
        expect(s.total).toBe(3);
        expect(s.verification.entries).toBe(4);
        expect(
          s.items.map((i) => [
            i.journalKind,
            i.lineKind,
            i.amount,
            i.state,
            i.orderNumber,
            i.leadId,
            i.referenceId,
            i.quantity,
          ]),
        ).toEqual([
          [
            'ORDER_REVERSAL',
            'HIDDEN_DELIVERY',
            -11000,
            'REVERSED',
            'L-1184',
            '9502',
            '77',
            null,
          ],
          [
            'ELCHI_SETTLEMENT',
            'ELCHI_KEPT',
            -11000,
            'AVAILABLE',
            'L-1184',
            '9502',
            '502',
            null,
          ],
          [
            'ORDER_DELIVERED',
            'HIDDEN_DELIVERY',
            11000,
            'REVERSED',
            'L-1184',
            '9502',
            '502',
            1,
          ],
        ]);
        // ko‘zgu — asl yozuvga ishora qiladi; asl yozuv REVERSED vaqti bilan
        expect(s.items[0].reversesEntryId).toBe(s.items[2].id);
        expect(s.items[2].reversedAt).toBeInstanceOf(Date);
        expect(s.items[2].availableAt).toBeInstanceOf(Date);
        expect((await svc.entries('ELCHI', '-', { search: '502' })).total).toBe(
          3,
        );
        expect((await svc.entries('ELCHI', '-', { search: '77' })).total).toBe(
          0,
        );
        expect(
          (await svc.entries('ELCHI', '-', { search: 'L-404' })).total,
        ).toBe(0);
        // pul yechish: faqat manba bo‘yicha; buyurtmasi yo‘q — raqam va lid null
        const w = await svc.entries('AFFILIATE', '42', {
          search: 'withdrawal:15',
        });
        expect(w.items).toEqual([
          expect.objectContaining({
            journalKind: 'WITHDRAWAL_PAID',
            lineKind: 'WITHDRAWAL',
            state: 'AVAILABLE',
            amount: -50000,
            itemSeq: 0,
            productId: null,
            quantity: null,
            orderId: null,
            orderNumber: null,
            leadId: null,
            referenceId: 'withdrawal:15',
            feeHoldStatus: null,
          }),
        ]);
        expect(
          (await svc.entries('AFFILIATE', '42', { search: '15' })).total,
        ).toBe(0);
        expect(
          (
            await svc.entries('TAX', '-', { search: 'withdrawal:15' })
          ).items.map((i) => [i.lineKind, i.amount]),
        ).toEqual([['WITHDRAWAL_TAX', 500]]);
        // bo‘sh joylar kesiladi
        expect(
          (await svc.entries('AFFILIATE', '42', { search: ' 504 ' })).items.map(
            (i) => [i.orderId, i.feeHoldStatus],
          ),
        ).toEqual([['504', 'CANCELLED']]);
      });

      it('filtrlar: holat, jurnal turi, Toshkent kunlari (yaratilgan vaqt, chegarada), birgalikda; tekshiruv filtrsiz', async () => {
        await seedMol1();
        const rv = await svc.entries('ELCHI', '-', {
          journalKind: LedgerJournalKind.ORDER_REVERSAL,
        });
        expect(
          rv.items.map((i) => [i.amount, i.reversesEntryId !== null]),
        ).toEqual([[-11000, true]]);
        const hold = await svc.entries('ELCHI', '-', {
          state: LedgerEntryState.HOLD,
        });
        expect(hold.items.map((i) => [i.orderId, i.lineKind])).toEqual([
          ['503', 'REFUSAL_FEE'],
        ]);
        expect(hold.verification).toMatchObject({ entries: 4, ok: true });
        expect(
          (
            await svc.entries('ELCHI', '-', {
              search: 'L-1184',
              state: LedgerEntryState.REVERSED,
            })
          ).total,
        ).toBe(2);
        expect(
          (
            await svc.entries('ELCHI', '-', {
              search: 'L-1184',
              journalKind: LedgerJournalKind.ELCHI_SETTLEMENT,
            })
          ).items.map((i) => i.lineKind),
        ).toEqual(['ELCHI_KEPT']);
        // kunlar: qolganlari 25.12, 501 yozuvlari 21.12 23:59:59, 503 yozuvlari 22.12 00:30 (Toshkent)
        await ds.query(
          `UPDATE finance.ledger_entry SET created_at = '2026-12-25T10:00:00Z'`,
        );
        await ds.query(
          `UPDATE finance.ledger_entry SET created_at = '2026-12-21T18:59:59Z'
            WHERE journal_id IN (SELECT id FROM finance.journal WHERE order_id = '501')`,
        );
        await ds.query(
          `UPDATE finance.ledger_entry SET created_at = '2026-12-21T19:30:00Z'
            WHERE journal_id IN (SELECT id FROM finance.journal WHERE order_id = '503')`,
        );
        const day = async (from: string, to: string) =>
          (await svc.entries('PLATFORM_SERVICE', '-', { from, to })).items.map(
            (i) => [i.orderId, i.lineKind],
          );
        expect(await day('2026-12-21', '2026-12-21')).toEqual([
          ['501', 'PLATFORM_SERVICE'],
        ]);
        expect(await day('2026-12-22', '2026-12-22')).toEqual([
          ['503', 'REFUSAL_FEE'],
        ]);
        expect(await day('2026-12-21', '2026-12-22')).toEqual([
          ['503', 'REFUSAL_FEE'],
          ['501', 'PLATFORM_SERVICE'],
        ]);
        expect(
          (
            await svc.entries('ELCHI', '-', {
              from: '2026-12-21',
              to: '2026-12-21',
            })
          ).total,
        ).toBe(0);
        expect(
          (await svc.entries('PLATFORM_SERVICE', '-', { to: '2026-12-21' }))
            .total,
        ).toBe(1);
        expect(
          (
            await svc.entries('PLATFORM_SERVICE', '-', {
              from: '2001-01-01',
              to: '2001-01-02',
            })
          ).total,
        ).toBe(0);
      });

      it('sahifalash: yaratilgan vaqti va ID kamayishi bo‘yicha (indeks tartibi); Σ sahifalar = balans; oxiridan keyin — bo‘sh sahifa, jami saqlanadi', async () => {
        await seedMol1();
        await withdrawal('15');
        const ids = (
          (await ds.query(
            `SELECT e.id::text AS id FROM finance.ledger_entry e
               JOIN finance.account a ON a.id = e.account_id AND a.type = 'AFFILIATE' AND a.owner_id = '42'
              ORDER BY e.created_at DESC, e.id DESC`,
          )) as Array<{ id: string }>
        ).map((r) => r.id);
        expect(ids).toHaveLength(5);
        const { first, items } = await allEntries('AFFILIATE', '42', 2);
        expect(first).toMatchObject({
          total: 5,
          page: 1,
          limit: 2,
          totalPages: 3,
        });
        expect(items.map((i) => i.id)).toEqual(ids);
        expect(items.reduce((s, i) => s + i.amount, 0)).toBe(
          first.account.balance,
        );
        expect(first.account.balance).toBe(80000);
        expect(
          await svc.entries('AFFILIATE', '42', { page: 4, limit: 2 }),
        ).toMatchObject({ items: [], total: 5, page: 4, totalPages: 3 });
        // default 20, chegara 100 (RPC to‘g‘ridan-to‘g‘ri chaqirilsa ham)
        expect(await svc.entries('AFFILIATE', '42', {})).toMatchObject({
          limit: 20,
          page: 1,
        });
        expect(
          await svc.entries('AFFILIATE', '42', { limit: 1000 }),
        ).toMatchObject({ limit: 100 });
      });
    });

    describe('Elchi hisobi: yosh guruhlari (TC4)', () => {
      it('TC4: 0–2 / 3–7 / 8+ kun — kechikkanlar = /late; muddati kelmagan; posilkalar sahifasi', async () => {
        await ledger.onOrderStatusChanged(ev()); // 20.12 15:00 Toshkent, to‘lanmagan
        const table: Array<
          [today: string, buckets: number[], late: number, notYetDue: number]
        > = [
          ['2026-12-20', [1, 0, 0], 0, 1],
          ['2026-12-21', [1, 0, 0], 0, 0],
          ['2026-12-22', [1, 0, 0], 0, 0],
          ['2026-12-23', [0, 1, 0], 1, 0],
          ['2026-12-27', [0, 1, 0], 1, 0],
          ['2026-12-28', [0, 0, 1], 1, 0],
          ['2027-03-01', [0, 0, 1], 1, 0],
        ];
        for (const [today, buckets, late, due] of table) {
          const s = await elchi.summary({}, today);
          expect([today, s.awaiting.buckets.map((b) => b.count)]).toEqual([
            today,
            buckets,
          ]);
          expect(s.awaiting.buckets.map((b) => b.amount)).toEqual(
            buckets.map((n) => n * 251000),
          );
          expect(s.awaiting).toMatchObject({ count: 1, amount: 251000 });
          expect(s.awaiting.late).toEqual({
            count: late,
            amount: late * 251000,
          });
          expect(s.awaiting.late).toEqual(await remittances.late(today));
          expect(s.awaiting.notYetDue).toEqual({
            count: due,
            amount: due * 251000,
          });
          expect(s.ledger).toMatchObject({
            orders: 1,
            codHold: 251000,
            expected: 251000,
            outstanding: 251000,
            unexplained: 0,
          });
        }
        const s = await elchi.summary({}, '2026-12-23');
        expect(s.awaiting.buckets).toEqual([
          {
            bucket: 'D0_2',
            minDays: 0,
            maxDays: 2,
            late: false,
            count: 0,
            amount: 0,
          },
          {
            bucket: 'D3_7',
            minDays: 3,
            maxDays: 7,
            late: true,
            count: 1,
            amount: 251000,
          },
          {
            bucket: 'D8_PLUS',
            minDays: 8,
            maxDays: null,
            late: true,
            count: 0,
            amount: 0,
          },
        ]);
        const p = await elchi.parcels(
          { bucket: ElchiAgeBucket.D3_7 },
          '2026-12-23',
        );
        expect(p).toEqual({
          items: [
            {
              orderId: '501',
              orderNumber: 'L-1183',
              shipmentId: '1251131',
              productName: 'Simsiz quloqchin',
              deliveryMode: 'DOOR',
              state: 'NOT_REPORTED',
              remittanceItemId: null,
              finishedAt: new Date('2026-12-20T10:00:00.000Z'),
              finishedOn: '2026-12-20',
              ageDays: 3,
              bucket: 'D3_7',
              sverkaDay: '2026-12-21',
              lateDays: 3,
              expectedAmount: 251000,
              paidAmount: 0,
              remaining: 251000,
              systemCollected: 291000,
              systemElchiFee: 40000,
            },
          ],
          total: 1,
          page: 1,
          limit: 20,
          totalPages: 1,
        });
        expect(
          await elchi.parcels({ bucket: ElchiAgeBucket.D8_PLUS }, '2026-12-23'),
        ).toMatchObject({ items: [], total: 0, totalPages: 0 });
        expect(
          (
            await elchi.parcels(
              { bucket: ElchiAgeBucket.D8_PLUS },
              '2026-12-28',
            )
          ).items.map((i) => [i.ageDays, i.lateDays, i.bucket]),
        ).toEqual([[8, 8, 'D8_PLUS']]);
        expect(
          (await elchi.parcels({}, '2026-12-20')).items.map((i) => [
            i.ageDays,
            i.lateDays,
            i.bucket,
          ]),
        ).toEqual([[0, null, 'D0_2']]);
        // sahifa oxiridan keyin — jami alohida
        expect(await elchi.parcels({ page: 2 }, '2026-12-23')).toEqual({
          items: [],
          total: 1,
          page: 2,
          limit: 20,
          totalPages: 1,
        });
      });

      it('TC4: Toshkent yarim tuni — 18:59:59Z (23:59:59) oldingi kun, 19:30Z (00:30) keyingi kun; kelajak vaqti (soat farqi) — 0 kun, D0_2', async () => {
        await deliver('511', { occurredAt: '2026-12-20T18:59:59.000Z' });
        await deliver('512', { occurredAt: '2026-12-20T19:30:00.000Z' });
        await deliver('513', { occurredAt: '2026-12-25T10:00:00.000Z' });
        const p = await elchi.parcels({}, '2026-12-23');
        expect(
          p.items.map((i) => [
            i.orderId,
            i.finishedOn,
            i.ageDays,
            i.lateDays,
            i.bucket,
            i.sverkaDay,
          ]),
        ).toEqual([
          ['511', '2026-12-20', 3, 3, 'D3_7', '2026-12-21'],
          ['512', '2026-12-21', 2, null, 'D0_2', '2026-12-22'],
          ['513', '2026-12-25', 0, null, 'D0_2', '2026-12-26'],
        ]);
        const s = await elchi.summary({}, '2026-12-23');
        expect(s.awaiting.buckets.map((b) => [b.count, b.amount])).toEqual([
          [2, 502000],
          [1, 251000],
          [0, 0],
        ]);
        expect(s.awaiting.late).toEqual({ count: 1, amount: 251000 });
        expect(s.awaiting.late).toEqual(await remittances.late('2026-12-23'));
        expect(s.awaiting.notYetDue).toEqual({ count: 1, amount: 251000 });
      });
    });

    describe('Elchi hisobi: sverka bilan ko‘prik (qabul mezoni 2)', () => {
      /**
       * Bugun 17.01.2027. Yakunlangan 12.01 10:00Z (5 kun), SEPARATE, kutilgan 251 000:
       * A to‘lanmagan, B qisman 100 000, C to‘landi 200 000 (MISMATCH), D 200 000 va hal qilindi, E to‘liq,
       * G yetkazilib qaytarildi, H rad, I PARTIAL (yashirin 11 000) to‘lanmagan; F 17.01 03:00Z, J 15.01 10:00Z
       * to‘lanmagan. O‘tkazma qatorlari 16.01 11:00 Toshkent.
       */
      const A = '601';
      const B = '602';
      const C = '603';
      const D = '604';
      const E = '605';
      const F = '606';
      const G = '607';
      const H = '608';
      const I = '609';
      const J = '610';
      const seed = async () => {
        const at = '2027-01-12T10:00:00.000Z';
        for (const id of [A, B, C, D, E, G])
          await deliver(id, { occurredAt: at });
        await deliver(F, { occurredAt: '2027-01-17T03:00:00.000Z' });
        await deliver(J, { occurredAt: '2027-01-15T10:00:00.000Z' });
        await refuse(H, { occurredAt: at });
        await deliverPartial(I, { occurredAt: at });
        await pay(B, 100000, 'partly_paid');
        await pay(C, 200000);
        await pay(D, 200000);
        await pay(E, 251000);
        await giveBack(G, 'RR-607');
        await remittances.resolve(
          { id: await remittanceItemId(D), comment: 'kelishildi', userId: '7' },
          '2027-01-16',
        );
        await ds.query(
          `UPDATE finance.remittance_item SET created_at = '2027-01-16T06:00:00Z'`,
        );
      };

      it('ko‘prik: ledger kutgani = qoldiq + qisman kelgan + ochiq farq + hal qilingan, tushuntirilmagan 0; guruhlar, /late, muddati kelmagan; sverka ayniyati; balans; o‘tkazmalar = daysIn', async () => {
        await seed();
        clock('2027-01-17T06:00:00.000Z');
        const s = await elchi.summary();
        expect(s.today).toBe('2027-01-17');
        expect(s.generatedAt).toEqual(new Date('2027-01-17T06:00:00.000Z'));
        expect(s.ledger).toEqual({
          codHold: 1768000,
          hiddenDeliveryHold: 11000,
          expected: 1757000,
          orders: 7,
          outstanding: 1155000,
          partialPaid: { count: 1, amount: 100000 },
          mismatch: { count: 1, expected: 251000, paid: 200000 },
          resolved: { count: 1, expected: 251000, paid: 200000 },
          other: { count: 0, amount: 0 },
          unexplained: 0,
        });
        expect(s.awaiting).toMatchObject({
          count: 5,
          amount: 1155000,
          late: { count: 3, amount: 653000 },
          notYetDue: { count: 1, amount: 251000 },
        });
        expect(
          s.awaiting.buckets.map((b) => [b.bucket, b.count, b.amount, b.late]),
        ).toEqual([
          ['D0_2', 2, 502000, false],
          ['D3_7', 3, 653000, true],
          ['D8_PLUS', 0, 0, true],
        ]);
        expect(s.awaiting.late).toEqual(await remittances.late('2027-01-17'));
        // sverka ayniyati: kunlar ro‘yxati qoldig‘i + kutilayotgan kunlar = kutilayotgan − hali muddati kelmagan
        const range = { from: '2027-01-01', to: '2027-01-17' };
        const days = await remittances.days(range, '2027-01-17');
        const awaiting = await remittances.awaiting(range, '2027-01-17');
        const partialRemaining = days.reduce(
          (sum, d) => sum + d.partialRemaining,
          0,
        );
        const notIncluded = awaiting.reduce(
          (sum, d) => sum + d.expectedTotal + d.refusalFee,
          0,
        );
        expect([partialRemaining, notIncluded]).toEqual([402000, 502000]);
        expect(partialRemaining + notIncluded).toBe(
          s.awaiting.amount - s.awaiting.notYetDue.amount,
        );
        expect(s.balance).toEqual({
          accountId: expect.stringMatching(/^\d+$/),
          hold: 31000,
          available: 0,
          reversed: 0,
          balance: 31000,
          lines: [
            {
              lineKind: 'HIDDEN_DELIVERY',
              state: 'HOLD',
              orders: 1,
              amount: 11000,
            },
            {
              lineKind: 'REFUSAL_FEE',
              state: 'HOLD',
              orders: 1,
              amount: 20000,
            },
          ],
          ok: true,
        });
        // o‘tkazmalar: default oyna — bugundan 30 kun (kiradi), `daysIn` o‘zgarishsiz
        expect([s.transfers.from, s.transfers.to]).toEqual([
          '2026-12-19',
          '2027-01-17',
        ]);
        expect(s.transfers.days).toEqual(
          await remittances.days(
            { from: '2026-12-19', to: '2027-01-17' },
            '2027-01-17',
          ),
        );
        expect(s.transfers.days.map((d) => d.day)).toEqual(['2027-01-16']);
        const one = await elchi.summary(
          { from: '2027-01-16', to: '2027-01-16' },
          '2027-01-17',
        );
        expect(one.transfers).toEqual({
          from: '2027-01-16',
          to: '2027-01-16',
          days: await remittances.days(
            { from: '2027-01-16', to: '2027-01-16' },
            '2027-01-17',
          ),
        });
        expect(one.ledger).toEqual(s.ledger);
      });

      it('posilkalar: eskisi birinchi; holat, o‘tkazma qatori, sverka kuni; guruh va qidiruv (ID, raqam, trek)', async () => {
        await seed();
        const p = await elchi.parcels(
          { bucket: ElchiAgeBucket.D3_7 },
          '2027-01-17',
        );
        expect(
          p.items.map((i) => [
            i.orderId,
            i.state,
            i.remaining,
            i.paidAmount,
            i.expectedAmount,
            i.sverkaDay,
            i.lateDays,
          ]),
        ).toEqual([
          [A, 'NOT_REPORTED', 251000, 0, 251000, '2027-01-13', 5],
          [B, 'PARTIAL', 151000, 100000, 251000, '2027-01-16', 5],
          [I, 'NOT_REPORTED', 251000, 0, 251000, '2027-01-13', 5],
        ]);
        expect(p.items[1].remittanceItemId).toBe(await remittanceItemId(B));
        expect(p.items[1].shipmentId).toBe(`S${B}`);
        expect(p.items[2]).toMatchObject({
          systemCollected: 292000,
          systemElchiFee: 40000,
        });
        const all = await elchi.parcels({}, '2027-01-17');
        expect(all.total).toBe(5);
        expect(all.items.map((i) => [i.orderId, i.bucket, i.ageDays])).toEqual([
          [A, 'D3_7', 5],
          [B, 'D3_7', 5],
          [I, 'D3_7', 5],
          [J, 'D0_2', 2],
          [F, 'D0_2', 0],
        ]);
        expect(all.items.reduce((sum, i) => sum + i.remaining, 0)).toBe(
          1155000,
        );
        for (const search of [B, `L-${B}`, `S${B}`])
          expect(
            (await elchi.parcels({ search }, '2027-01-17')).items.map(
              (i) => i.orderId,
            ),
          ).toEqual([B]);
        // to‘langan, farqli, hal qilingan, qaytarilgan, rad — posilkalarda yo‘q
        for (const search of [C, D, E, G, H])
          expect((await elchi.parcels({ search }, '2027-01-17')).total).toBe(0);
        const second = await elchi.parcels({ page: 2, limit: 2 }, '2027-01-17');
        expect(second).toMatchObject({ total: 5, totalPages: 3 });
        expect(second.items.map((i) => i.orderId)).toEqual([I, J]);
      });

      it('S3 rejasi: nomzodlar (`cand`) statementda bir marta', async () => {
        type PlanNode = Record<string, unknown> & { Plans?: PlanNode[] };
        const [{ 'QUERY PLAN': explained }] = (await ds.query(
          `EXPLAIN (FORMAT JSON) ${elchiSummarySql()}`,
          [null, null, '2027-01-17'],
        )) as Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>;
        const nodes: PlanNode[] = [];
        const walk = (n: PlanNode) => {
          nodes.push(n);
          (n.Plans ?? []).forEach(walk);
        };
        walk(explained[0].Plan);
        expect(
          nodes.filter((n) => n['Subplan Name'] === 'CTE cand'),
        ).toHaveLength(1);
      });
    });

    describe('Q78: Elchi tarifi va ledger yashirin yetkazish farqi', () => {
      it('ochiq — taxminiy, to‘langan — haqiqiy farq (qaytarilsa ham), taxmin mos emas, noma’lum (tarif yoki fakt yo‘q), 2 dona — 12 000; SEPARATE yo‘q', async () => {
        const at = '2027-01-12T10:00:00.000Z';
        await deliverPartial('701', { occurredAt: at });
        await pay('701', 252000, 'paid', 292000);
        await giveBack('701', 'RR-701');
        await deliverPartial('702', { occurredAt: at });
        await pay('702', 251000, 'paid', 292000);
        await deliverPartial('703', { occurredAt: at });
        await deliverPartial('704', {
          occurredAt: at,
          delivery: { mode: 'PARTIAL', cost: 30000 },
        });
        await deliverPartial(
          '705',
          { occurredAt: at, codAmount: 554000 },
          {
            quantity: 2,
            split: {
              affiliateFee: 130000,
              callCenterFee: 24000,
              hiddenDelivery: 22000,
            },
          },
        );
        await deliverPartial('706', { occurredAt: at });
        await ds.query(`DELETE FROM finance.order_fact WHERE order_id = '706'`);
        await deliverPartial('707', { occurredAt: at });
        await giveBack('707', 'RR-707'); // to‘lanmay qaytarildi — pul kelmagan, ro‘yxatda yo‘q
        await deliver('708', { occurredAt: at }); // SEPARATE: farq 0

        const g = await elchi.tariffGaps(
          { from: '2027-01-12', to: '2027-01-12' },
          '2027-01-17',
        );
        expect([g.from, g.to]).toEqual(['2027-01-12', '2027-01-12']);
        expect(g.summary).toEqual({
          orders: 6,
          gapAmount: 14000,
          matched: { count: 2, amount: 1000 },
          open: { count: 4, amount: 13000 },
          unknownCount: 2,
          projectionMismatchCount: 1,
        });
        expect(g).toMatchObject({
          total: 6,
          page: 1,
          limit: 20,
          totalPages: 1,
        });
        // yangisi birinchi (bir vaqt — buyurtma ID si kamayishi)
        expect(g.items.map((i) => i.orderId)).toEqual([
          '706',
          '705',
          '704',
          '703',
          '702',
          '701',
        ]);
        const by = Object.fromEntries(g.items.map((i) => [i.orderId, i]));
        expect(by['701']).toEqual({
          orderId: '701',
          orderNumber: 'L-701',
          shipmentId: 'S701',
          productName: 'Simsiz quloqchin',
          state: 'MATCHED',
          returned: true,
          finishedAt: new Date(at),
          receivedAt: expect.any(Date),
          gross: 262000,
          ledgerHidden: 11000,
          codAmount: 292000,
          elchiTariff: 40000,
          visibleDelivery: 30000,
          elchiKeptFromGoods: 10000,
          projectedGap: 1000,
          actualGap: 1000,
          gap: 1000,
        });
        expect(by['702']).toMatchObject({
          state: 'MATCHED',
          returned: false,
          projectedGap: 1000,
          actualGap: 0,
          gap: 0,
        });
        expect(by['703']).toMatchObject({
          state: 'OPEN',
          receivedAt: null,
          projectedGap: 1000,
          actualGap: null,
          gap: 1000,
        });
        expect(by['704']).toMatchObject({
          state: 'OPEN',
          codAmount: 292000,
          elchiTariff: null,
          visibleDelivery: 30000,
          elchiKeptFromGoods: null,
          projectedGap: null,
          gap: null,
        });
        expect(by['705']).toMatchObject({
          gross: 524000,
          ledgerHidden: 22000,
          codAmount: 554000,
          visibleDelivery: 30000,
          elchiKeptFromGoods: 10000,
          projectedGap: 12000,
          gap: 12000,
        });
        expect(by['706']).toMatchObject({
          shipmentId: null,
          productName: null,
          codAmount: null,
          elchiTariff: null,
          visibleDelivery: null,
          projectedGap: null,
          gap: null,
        });

        // filtrlar va sahifalash (jami — filtrlangan; summary — butun oyna)
        const open = await elchi.tariffGaps(
          {
            from: '2027-01-12',
            to: '2027-01-12',
            state: ElchiTariffGapState.OPEN,
            limit: 2,
            page: 2,
          },
          '2027-01-17',
        );
        expect(open).toMatchObject({ total: 4, page: 2, totalPages: 2 });
        expect(open.items.map((i) => i.orderId)).toEqual(['704', '703']);
        expect(open.summary.orders).toBe(6);
        expect(
          (
            await elchi.tariffGaps(
              {
                from: '2027-01-12',
                to: '2027-01-12',
                state: ElchiTariffGapState.MATCHED,
              },
              '2027-01-17',
            )
          ).items.map((i) => i.orderId),
        ).toEqual(['702', '701']);
        expect(
          (
            await elchi.tariffGaps(
              { from: '2027-01-12', to: '2027-01-12', search: 'L-705' },
              '2027-01-17',
            )
          ).items.map((i) => i.orderId),
        ).toEqual(['705']);
        expect(
          await elchi.tariffGaps(
            { from: '2027-01-12', to: '2027-01-12', page: 9 },
            '2027-01-17',
          ),
        ).toMatchObject({ items: [], total: 6, summary: { orders: 6 } });
        // default oyna — bugundan 30 kun; oynadan tashqari — bo‘sh
        const def = await elchi.tariffGaps({}, '2027-01-17');
        expect([def.from, def.to, def.summary.orders]).toEqual([
          '2026-12-19',
          '2027-01-17',
          6,
        ]);
        expect(
          await elchi.tariffGaps(
            { from: '2027-01-13', to: '2027-01-17' },
            '2027-01-17',
          ),
        ).toEqual({
          from: '2027-01-13',
          to: '2027-01-17',
          summary: {
            orders: 0,
            gapAmount: 0,
            matched: { count: 0, amount: 0 },
            open: { count: 0, amount: 0 },
            unknownCount: 0,
            projectionMismatchCount: 0,
          },
          items: [],
          total: 0,
          page: 1,
          limit: 20,
          totalPages: 0,
        });
        // farq hech qayerga yozilmagan: ledger o‘zgarmagan, MOL-1 butun
        const result = await check.run();
        expect(result.ok).toBe(true);
      });
    });

    describe('kirish, bitta snapshot, muddat', () => {
      it('400: tur, ega, holat, jurnal turi, kunlar, davr, guruh, sahifa — tranzaksiya ochilmaydi', async () => {
        const tx = jest.spyOn(ds, 'transaction');
        const bad = (p: Promise<unknown>, message?: string) =>
          expect(p).rejects.toMatchObject(
            message === undefined ? { status: 400 } : { status: 400, message },
          );
        await bad(svc.overview({ ownerId: '42' }), OWNER_TYPE_REQUIRED);
        await bad(
          svc.overview({ type: FinanceAccountType.ELCHI, ownerId: '42' }),
          OWNER_TYPE_REQUIRED,
        );
        await bad(
          svc.overview({ type: 'FOO' as never }),
          FINANCE_ACCOUNT_TYPE_INVALID,
        );
        await bad(
          svc.overview({ type: FinanceAccountType.AFFILIATE, ownerId: '4a' }),
          'ownerId noto‘g‘ri',
        );
        await bad(svc.entries('FOO', '-'), FINANCE_ACCOUNT_TYPE_INVALID);
        for (const [type, owner] of [
          ['ELCHI', '42'],
          ['ELCHI', ''],
          ['AFFILIATE', '-'],
          ['AFFILIATE', '4a'],
          ['WHOLESALER', ''],
          ['AFFILIATE', '1'.repeat(20)],
        ])
          await bad(svc.entries(type, owner), FINANCE_ACCOUNT_OWNER_INVALID);
        await bad(
          svc.entries('AFFILIATE', '42', { state: 'FOO' as never }),
          'state noto‘g‘ri',
        );
        await bad(
          svc.entries('AFFILIATE', '42', { journalKind: 'X' as never }),
          'journalKind noto‘g‘ri',
        );
        await bad(svc.entries('AFFILIATE', '42', { from: '2026-1-1' }));
        await bad(svc.entries('AFFILIATE', '42', { from: '1999-12-31' }));
        await bad(
          svc.entries('AFFILIATE', '42', {
            from: '2026-12-22',
            to: '2026-12-21',
          }),
          'from > to',
        );
        await bad(
          svc.entries('AFFILIATE', '42', { page: Number.MAX_SAFE_INTEGER }),
          'page juda katta',
        );
        await bad(
          elchi.summary({ from: '2026-01-01', to: '2027-01-17' }, '2027-01-17'),
          'Davr 366 kundan oshmasin',
        );
        await bad(
          elchi.summary({ from: '2027-01-17', to: '2027-01-16' }, '2027-01-17'),
          'from > to',
        );
        await bad(elchi.summary({ to: '2027-02-30' }, '2027-01-17'));
        await bad(
          elchi.parcels({ bucket: '8+' as never }, '2027-01-17'),
          'bucket noto‘g‘ri',
        );
        await bad(
          elchi.tariffGaps({ state: 'FOO' as never }, '2027-01-17'),
          'state noto‘g‘ri',
        );
        await bad(
          elchi.tariffGaps(
            { from: '2025-01-01', to: '2027-01-17' },
            '2027-01-17',
          ),
          'Davr 366 kundan oshmasin',
        );
        expect(tx).not.toHaveBeenCalled();
      });

      it('bitta snapshot: Elchi hisobining hamma statementlari bitta REPEATABLE READ da — o‘qish orasida yozilgan buyurtma ko‘rinmaydi, ko‘prik buzilmaydi', async () => {
        await deliver('521', { occurredAt: '2027-01-12T10:00:00.000Z' });
        const before = await elchi.summary({}, '2027-01-17');
        const realRead = elchi.read.bind(elchi);
        const statements: string[] = [];
        jest.spyOn(elchi, 'read').mockImplementation(((
          work: (q: ReadQuery) => Promise<unknown>,
        ) =>
          realRead((q) =>
            work(async (sql, params) => {
              const result = await q(sql, params);
              statements.push(sql);
              // birinchi statementdan keyin boshqa ulanishda yangi buyurtma (commit)
              if (statements.length === 1)
                await deliver('522', {
                  occurredAt: '2027-01-12T10:00:00.000Z',
                });
              return result as never;
            }),
          )) as never);
        const tx = jest.spyOn(ds, 'transaction');
        const nested = jest.spyOn(RemittanceService.prototype, 'read');
        const sent = jest.spyOn(EntityManager.prototype, 'query');
        const s = await elchi.summary({}, '2027-01-17');
        const isolation = tx.mock.calls
          .map((c) => c[0])
          .filter((c) => c === 'REPEATABLE READ');
        expect(isolation).toHaveLength(1);
        expect(nested).not.toHaveBeenCalled();
        // S1 hisoblar, S2 ELCHI yozuvlari, S3 taxta, S4 o‘tkazma kunlari (`daysIn`) — har biri muddat bilan
        expect(statements).toHaveLength(4);
        expect(
          sent.mock.calls.filter((c) =>
            String(c[0]).startsWith('SET LOCAL statement_timeout'),
          ),
        ).toHaveLength(4);
        expect(s.ledger).toEqual(before.ledger);
        expect(s.awaiting).toEqual(before.awaiting);
        jest.restoreAllMocks();
        const fresh = await elchi.summary({}, '2027-01-17');
        expect(fresh.ledger).toMatchObject({
          orders: 2,
          codHold: 502000,
          outstanding: 502000,
          unexplained: 0,
        });
      });

      it('bitta snapshot: yozuvlar — hisob keshi va yozuvlar bitta snapshotda (orada yozilgan qator tekshiruvni buzmaydi)', async () => {
        await ledger.onOrderStatusChanged(ev());
        const realRead = svc.read.bind(svc);
        let n = 0;
        jest.spyOn(svc, 'read').mockImplementation(((
          work: (q: ReadQuery) => Promise<unknown>,
        ) =>
          realRead((q) =>
            work(async (sql, params) => {
              const result = await q(sql, params);
              if (++n === 1) await deliver('531');
              return result as never;
            }),
          )) as never);
        const r = await svc.entries('AFFILIATE', '42', {});
        expect(r.account.hold).toBe(65000);
        expect(r.verification).toMatchObject({
          entries: 1,
          holdSum: 65000,
          diff: 0,
          ok: true,
        });
        expect(r.total).toBe(1);
        jest.restoreAllMocks();
        const fresh = await svc.entries('AFFILIATE', '42', {});
        expect(fresh.verification).toMatchObject({
          entries: 2,
          holdSum: 130000,
          ok: true,
        });
      });

      it('muddat: soat 8 s dan oshsa — 503 RECONCILIATION_TIMEOUT, statement yuborilmaydi (har 5 o‘qish)', async () => {
        await ledger.onOrderStatusChanged(ev());
        const late = (proto: object) => {
          let calls = 0;
          jest
            .spyOn(proto as never, 'clockMs' as never)
            .mockImplementation((() => (++calls <= 1 ? 0 : 10_000)) as never);
        };
        late(FinanceAccountsService.prototype);
        late(ElchiAccountService.prototype);
        const sent = jest.spyOn(EntityManager.prototype, 'query');
        await expect(svc.overview()).rejects.toThrow(readTimeoutError());
        expect(
          sent.mock.calls.some((c) => String(c[0]).includes('finance.account')),
        ).toBe(false);
        jest.restoreAllMocks();
        for (const run of [
          () => svc.entries('AFFILIATE', '42', {}),
          () => elchi.summary({}, '2026-12-23'),
          () => elchi.parcels({}, '2026-12-23'),
          () => elchi.tariffGaps({}, '2026-12-23'),
        ]) {
          late(FinanceAccountsService.prototype);
          late(ElchiAccountService.prototype);
          await expect(run()).rejects.toThrow(readTimeoutError());
          jest.restoreAllMocks();
        }
        // muddat yetarli — o‘tadi
        await expect(elchi.parcels({}, '2026-12-23')).resolves.toMatchObject({
          total: 1,
        });
      });
    });
  },
);
