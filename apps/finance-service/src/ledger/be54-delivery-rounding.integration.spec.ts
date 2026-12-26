import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  FinanceRemittanceEvent,
  LeadOrderStatus,
  OrderStatusChangedEvent,
} from '@app/common';
import { FINANCE_DB } from '../database';
import { AddDeliveryRoundingLineKind1799452800000 } from '../migrations/1799452800000-add-delivery-rounding-line-kind';
import { BalanceCheckService } from './balance-check.service';
import { CodDailyCheckService } from './cod-daily-check.service';
import { ElchiAccountService } from './elchi-account.service';
import { FinanceAccountsService } from './finance-accounts.service';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import { PlatformMetricsService } from './platform-metrics.service';
import { RemittanceService } from './remittance.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** Session advisory lock: finance sxemasi testlari ketma-ket (BE-23 tekshiruvi). */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
const ZONE = 'Asia/Tashkent';

type Item = OrderStatusChangedEvent['items'][number];

/** Toshkent kuni (YYYY-MM-DD), `days` kun siljishi bilan. */
const tashkentDay = (days = 0) =>
  new Date(Date.now() + days * 86_400_000).toLocaleDateString('sv-SE', {
    timeZone: ZONE,
  });

/**
 * BE-54 (TZ 2.4, 01:101-102; 2.5-7, 01:120) haqiqiy Postgres da: Elchi «to‘landi» o‘tkazmasidagi yetkazish yaxlitlash
 * qoldig‘i PLATFORM_SERVICE ga alohida qator turi (DELIVERY_ROUNDING) bilan yoziladi, COD_CLEARING buyurtma bo‘yicha
 * kelgan pulga teng bo‘ladi (kliring + kelgan = 0).
 *
 * Qisman rejim namunasi (BE-62 dagi 502 kabi): tasdiqlangan = sotuv 262 000 = optovik 140 000 + sotuvchi 65 000 +
 * qo‘ng‘iroq markazi 12 000 + yashirin yetkazish 11 000 (tarifning ko‘rinmagan 10 000 i yaxlitlangan) + platforma
 * 34 000; ko‘rinadigan yetkazish 30 000, COD 292 000. Elchi tarifi 40 000 → o‘tkazma 252 000, qatorlar bo‘yicha
 * kutilgan 251 000 → qoldiq 1 000. Alohida rejim: sotuv 251 000, COD 291 000, Elchi 40 000 → 251 000, qoldiq yo‘q.
 */
describePostgres(
  'BE-54 Elchi o‘tkazmasi: yetkazish yaxlitlash qoldig‘i PLATFORM_SERVICE ga (PostgreSQL)',
  () => {
    jest.setTimeout(30_000);
    let schemaLock: Client | undefined;
    let ds: DataSource;
    let ledger: LedgerService;
    let check: BalanceCheckService;
    let accounts: FinanceAccountsService;
    let remittances: RemittanceService;
    let elchi: ElchiAccountService;
    let metrics: PlatformMetricsService;
    let daily: CodDailyCheckService;
    let seq = 0;

    /** Alohida rejim (SEPARATE): sotuv 251 000, yashirin yetkazish 0, COD 291 000. */
    const separate = (
      id: string,
      over: Partial<OrderStatusChangedEvent> = {},
      item: Partial<Item> = {},
    ) =>
      orderEvent(
        {
          orderId: id,
          eventId: `evt-${id}-${++seq}`,
          orderNumber: `L-${id}`,
          leadId: `9${id}`,
          affiliateId: '42',
          wholesalerId: '501',
          parcel: { shipmentId: `S${id}`, trackingUrl: null },
          delivery: { mode: 'SEPARATE', cost: 40000, elchiTariff: 40000 },
          ...over,
        },
        item,
      );
    /** Qisman rejim (PARTIAL): sotuv 262 000, yashirin yetkazish 11 000, COD 292 000. */
    const partial = (
      id: string,
      over: Partial<OrderStatusChangedEvent> = {},
      item: Partial<Item> = {},
    ) =>
      separate(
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
    /** Elchi o‘tkazmasi (v2): `market_paid_amount` — shu paytgacha to‘langan jami. */
    const remittance = (
      id: string,
      over: Partial<FinanceRemittanceEvent> = {},
    ): FinanceRemittanceEvent => ({
      schemaVersion: 2,
      eventId: `rem-${id}-${++seq}`,
      orderId: id,
      shipmentId: `S${id}`,
      elchiStatus: 'paid',
      collectedFromCustomer: 292000,
      elchiFee: 40000,
      marketPaidAmount: 252000,
      refusalFee: null,
      occurredAt: '2026-12-21T10:00:00.000Z',
      ...over,
    });

    /** Buyurtmaning yozuvlari: [jurnal, hisob, qator turi, summa, holat] (jurnal va yozuv tartibida). */
    const lines = async (orderId: string) =>
      (
        (await ds.query(
          `SELECT j.kind, a.type, e.line_kind AS "lineKind", e.amount::int AS amount, e.state
             FROM finance.ledger_entry e
             JOIN finance.journal j ON j.id = e.journal_id
             JOIN finance.account a ON a.id = e.account_id
            WHERE j.order_id = $1 ORDER BY j.id, e.id`,
          [orderId],
        )) as Array<{
          kind: string;
          type: string;
          lineKind: string;
          amount: number;
          state: string;
        }>
      ).map((r) => [r.kind, r.type, r.lineKind, r.amount, r.state]);
    /** Buyurtma bo‘yicha hisob yig‘indisi (hamma jurnallar). */
    const orderSum = async (orderId: string, type: string) =>
      Number(
        (
          (await ds.query(
            `SELECT COALESCE(SUM(e.amount), 0)::int AS sum
               FROM finance.ledger_entry e
               JOIN finance.journal j ON j.id = e.journal_id
               JOIN finance.account a ON a.id = e.account_id
              WHERE j.order_id = $1 AND a.type = $2`,
            [orderId, type],
          )) as Array<{ sum: number }>
        )[0].sum,
      );
    const roundingEntries = async () =>
      (
        (await ds.query(
          `SELECT j.order_id AS "orderId", a.type, e.amount::int AS amount
             FROM finance.ledger_entry e
             JOIN finance.journal j ON j.id = e.journal_id
             JOIN finance.account a ON a.id = e.account_id
            WHERE e.line_kind = 'DELIVERY_ROUNDING' ORDER BY e.id`,
        )) as Array<{ orderId: string; type: string; amount: number }>
      ).map((r) => [r.orderId, r.type, r.amount]);
    const balances = async () =>
      Object.fromEntries(
        (
          (await ds.query(
            `SELECT type, SUM(hold_balance)::int AS hold, SUM(available_balance)::int AS available
               FROM finance.account GROUP BY type`,
          )) as Array<{ type: string; hold: number; available: number }>
        ).map((r) => [r.type, [r.hold, r.available]]),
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
        migrations: FINANCE_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
      ledger = new LedgerService(ds);
      check = new BalanceCheckService(ds);
      accounts = new FinanceAccountsService(ds);
      remittances = new RemittanceService(ds);
      elchi = new ElchiAccountService(ds, remittances);
      metrics = new PlatformMetricsService(ds);
      daily = new CodDailyCheckService(ds);
    }, 300_000);

    beforeEach(async () => {
      await ds.query(`TRUNCATE finance.early_payment_approval, finance.early_payment, finance.storage_charge, finance.settlement_dispute, finance.wholesaler_settlement_item,
        finance.wholesaler_settlement, finance.withdrawal_approval, finance.withdrawal_request,
        finance.affiliate_payout_profile, finance.ledger_entry, finance.operator_fee, finance.journal, finance.remittance_item,
        finance.elchi_remittance, finance.balance_check, finance.processed_event, finance.event_failure,
        finance.fee_hold, finance.return_pending, finance.elchi_check_item, finance.elchi_check_run,
        finance.order_fact, finance.cod_daily_check, finance.outbox_event`);
      await ds.query(`DELETE FROM finance.account WHERE owner_id <> ''`);
      await ds.query(
        `UPDATE finance.account SET hold_balance = 0, available_balance = 0`,
      );
    });

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS finance CASCADE');
        await ds.destroy();
      }
      await schemaLock?.end();
    });

    it('migratsiya: qator turi CHECK da DELIVERY_ROUNDING bor', async () => {
      const [row] = (await ds.query(
        `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
           JOIN pg_namespace n ON n.oid = c.connamespace
          WHERE n.nspname = 'finance' AND c.conname = 'chk_finance_entry_line_kind'`,
      )) as Array<{ def: string }>;
      expect(row.def).toContain(`'DELIVERY_ROUNDING'`);
    });

    it('TC1: qisman rejim — 292 000 yig‘ildi, Elchi haqi 40 000 → +1 000 PLATFORM_SERVICE ga (DELIVERY_ROUNDING), COD_CLEARING kelgan pulga teng (kliring + kelgan = 0)', async () => {
      await ledger.onOrderStatusChanged(partial('502'));
      await ledger.onRemittance(remittance('502'));

      expect(await lines('502')).toEqual([
        [
          'ORDER_DELIVERED',
          'WHOLESALER',
          'WHOLESALER_BASE',
          140000,
          'AVAILABLE',
        ],
        ['ORDER_DELIVERED', 'AFFILIATE', 'AFFILIATE_FEE', 65000, 'AVAILABLE'],
        [
          'ORDER_DELIVERED',
          'CALL_CENTER',
          'CALL_CENTER_FEE',
          12000,
          'AVAILABLE',
        ],
        ['ORDER_DELIVERED', 'ELCHI', 'HIDDEN_DELIVERY', 11000, 'AVAILABLE'],
        [
          'ORDER_DELIVERED',
          'PLATFORM_SERVICE',
          'PLATFORM_SERVICE',
          34000,
          'AVAILABLE',
        ],
        [
          'ORDER_DELIVERED',
          'COD_CLEARING',
          'COD_RECEIVABLE',
          -262000,
          'AVAILABLE',
        ],
        ['ELCHI_SETTLEMENT', 'ELCHI', 'ELCHI_KEPT', -11000, 'AVAILABLE'],
        ['ELCHI_SETTLEMENT', 'COD_CLEARING', 'ELCHI_KEPT', 11000, 'AVAILABLE'],
        [
          'ELCHI_SETTLEMENT',
          'PLATFORM_SERVICE',
          'DELIVERY_ROUNDING',
          1000,
          'AVAILABLE',
        ],
        [
          'ELCHI_SETTLEMENT',
          'COD_CLEARING',
          'DELIVERY_ROUNDING',
          -1000,
          'AVAILABLE',
        ],
      ]);
      // qabul mezoni 1: COD_CLEARING kelgan pulga teng — qoldiq 0
      expect(await orderSum('502', 'COD_CLEARING')).toBe(-252000);
      expect((await orderSum('502', 'COD_CLEARING')) + 252000).toBe(0);
      expect(await orderSum('502', 'ELCHI')).toBe(0);
      expect(await orderSum('502', 'PLATFORM_SERVICE')).toBe(35000);
      expect(await balances()).toMatchObject({
        PLATFORM_SERVICE: [0, 35000],
        ELCHI: [0, 0],
        COD_CLEARING: [0, -252000],
      });
      const [settlement] = (await ds.query(
        `SELECT gross_amount::int AS gross, event_id AS "eventId" FROM finance.journal
          WHERE kind = 'ELCHI_SETTLEMENT' AND reference_id = '502'`,
      )) as Array<{ gross: number; eventId: string }>;
      expect(settlement).toEqual({ gross: 12000, eventId: 'settlement:502' });

      // qabul mezoni 2: platforma xizmati hisobida alohida turdagi yozuv
      const platform = await accounts.entries('PLATFORM_SERVICE', '-', {
        limit: 100,
      });
      expect(
        platform.items.map((i) => [
          i.orderId,
          i.journalKind,
          i.lineKind,
          i.state,
          i.amount,
        ]),
      ).toEqual(
        expect.arrayContaining([
          ['502', 'ELCHI_SETTLEMENT', 'DELIVERY_ROUNDING', 'AVAILABLE', 1000],
          ['502', 'ORDER_DELIVERED', 'PLATFORM_SERVICE', 'AVAILABLE', 34000],
        ]),
      );
      expect(platform.items).toHaveLength(2);
      expect(platform.account).toMatchObject({ available: 35000, hold: 0 });
      const overview = await accounts.overview();
      expect(overview.totals).toMatchObject({ balance: 0, zeroSum: true });

      // BE-22 kechki tekshiruvi: kesh = yozuvlar, jurnallar muvozanatda
      const nightly = await check.run();
      expect(nightly).toMatchObject({ ok: true, diffAbsTotal: 0 });
      expect(nightly.details.openRemittances).toEqual([]);
    });

    it('TC1 sverka: farq «mos» (MATCHED, ochiq farq yo‘q, xabar yo‘q), lekin ko‘rinadi — diff 1 000 = jurnaldagi qoldiq; Elchi ko‘prigi 0; platforma ulushida', async () => {
      const now = new Date().toISOString();
      await ledger.onOrderStatusChanged(partial('502', { occurredAt: now }));
      await ledger.onRemittance(remittance('502', { occurredAt: now }));

      const page = await remittances.items({ query: { search: '502' } });
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        orderId: '502',
        matchState: 'MATCHED',
        state: 'MATCHED',
        expectedAmount: 251000,
        marketPaidAmount: 252000,
        diff: 1000,
      });
      const today = tashkentDay();
      const [day] = await remittances.days({ from: today, to: today });
      expect(day).toMatchObject({
        state: 'MATCHED',
        diffCount: 0,
        partialCount: 0,
        matchedCount: 1,
        openDiff: 0,
        releasedCount: 1,
      });

      // BE-21 kunlik COD sverkasi: mos, farq xabari yo‘q
      const cod = await daily.run({ date: today });
      expect(cod).toMatchObject({
        matched: 1,
        partial: 0,
        mismatch: 0,
        pending: 0,
        mismatches: [],
        alertedAt: null,
      });
      // BE-68: farq xabari outbox orqali — mos kunda outboxga hech narsa yozilmaydi
      expect(
        await ds.query(`SELECT event_type FROM finance.outbox_event`),
      ).toEqual([]);

      // BE-62 Elchi ko‘prigi buzilmaydi; Q78 farqi (ko‘rsatish) yozilgan qoldiqqa teng
      const summary = await elchi.summary({}, today);
      expect(summary.ledger).toMatchObject({ unexplained: 0, codHold: 0 });
      const gaps = await elchi.tariffGaps({ from: today, to: today }, today);
      expect(gaps.summary.matched).toEqual({ count: 1, amount: 1000 });

      // BE-46 platforma ulushi: 34 000 + 1 000 (2.5-7)
      const m = await metrics.platform({
        from: tashkentDay(-1),
        to: tashkentDay(1),
      });
      expect(m.totals).toMatchObject({ platformShare: 35000 });
    });

    it('TC2: alohida rejim (farq yo‘q) → qo‘shimcha yozuv yo‘q; COD_CLEARING kelgan pulga teng', async () => {
      await ledger.onOrderStatusChanged(separate('501'));
      await ledger.onRemittance(
        remittance('501', {
          collectedFromCustomer: 291000,
          marketPaidAmount: 251000,
        }),
      );
      expect(await lines('501')).toEqual([
        [
          'ORDER_DELIVERED',
          'WHOLESALER',
          'WHOLESALER_BASE',
          140000,
          'AVAILABLE',
        ],
        ['ORDER_DELIVERED', 'AFFILIATE', 'AFFILIATE_FEE', 65000, 'AVAILABLE'],
        [
          'ORDER_DELIVERED',
          'CALL_CENTER',
          'CALL_CENTER_FEE',
          12000,
          'AVAILABLE',
        ],
        [
          'ORDER_DELIVERED',
          'PLATFORM_SERVICE',
          'PLATFORM_SERVICE',
          34000,
          'AVAILABLE',
        ],
        [
          'ORDER_DELIVERED',
          'COD_CLEARING',
          'COD_RECEIVABLE',
          -251000,
          'AVAILABLE',
        ],
      ]);
      expect(await roundingEntries()).toEqual([]);
      const [{ n }] = (await ds.query(
        `SELECT count(*)::int AS n FROM finance.journal WHERE kind = 'ELCHI_SETTLEMENT'`,
      )) as Array<{ n: number }>;
      expect(n).toBe(0);
      expect(await orderSum('501', 'COD_CLEARING')).toBe(-251000);
      expect(await orderSum('501', 'PLATFORM_SERVICE')).toBe(34000);
    });

    it('TC2: qisman rejim, yaxlitlashsiz (yashirin = tarifning ko‘rinmagan qismi) → faqat ELCHI_KEPT, DELIVERY_ROUNDING yo‘q', async () => {
      // sotuv 261 000, yashirin 10 000, COD 291 000; Elchi 40 000 → 251 000 = kutilgan
      await ledger.onOrderStatusChanged(
        partial(
          '503',
          { codAmount: 291000 },
          {
            approvedPrice: 261000,
            salePrice: 261000,
            split: {
              affiliateFee: 65000,
              callCenterFee: 12000,
              hiddenDelivery: 10000,
            },
          },
        ),
      );
      await ledger.onRemittance(
        remittance('503', {
          collectedFromCustomer: 291000,
          marketPaidAmount: 251000,
        }),
      );
      expect(
        (await lines('503')).filter((l) => l[0] === 'ELCHI_SETTLEMENT'),
      ).toEqual([
        ['ELCHI_SETTLEMENT', 'ELCHI', 'ELCHI_KEPT', -10000, 'AVAILABLE'],
        ['ELCHI_SETTLEMENT', 'COD_CLEARING', 'ELCHI_KEPT', 10000, 'AVAILABLE'],
      ]);
      expect(await roundingEntries()).toEqual([]);
      expect(await orderSum('503', 'COD_CLEARING')).toBe(-251000);
    });

    it('TC3: hodisa ikki marta (o‘sha eventId, yangi eventId bilan takror, parallel, «yetkazildi» qayta) → yozuv bir marta', async () => {
      await ledger.onOrderStatusChanged(partial('502'));
      const paid = remittance('502');
      await ledger.onRemittance(paid);
      await ledger.onRemittance(paid); // o‘sha eventId — processOnce
      await ledger.onRemittance(remittance('502')); // Elchi qayta yubordi — yangi eventId, o‘sha summa
      await Promise.all([
        ledger.onRemittance(remittance('502')),
        ledger.onRemittance(remittance('502')),
      ]);
      await ledger.onOrderStatusChanged(partial('502')); // DELIVERED qayta (yangi eventId)

      expect(await roundingEntries()).toEqual([
        ['502', 'PLATFORM_SERVICE', 1000],
        ['502', 'COD_CLEARING', -1000],
      ]);
      expect(await orderSum('502', 'COD_CLEARING')).toBe(-252000);
      expect(await balances()).toMatchObject({
        PLATFORM_SERVICE: [0, 35000],
        COD_CLEARING: [0, -252000],
      });
      const states = (await ds.query(
        `SELECT match_state AS "match", diff::int AS diff FROM finance.remittance_item
          WHERE order_id = '502' ORDER BY id`,
      )) as Array<{ match: string; diff: number }>;
      expect(states).toHaveLength(4); // o‘sha eventId ikkinchi marta yozilmaydi
      expect(states.every((s) => s.match === 'MATCHED')).toBe(true);
      expect(await ds.query(`SELECT 1 FROM finance.event_failure`)).toEqual([]);
      expect(await check.run()).toMatchObject({ ok: true, diffAbsTotal: 0 });
    });

    it('o‘tkazma «yetkazildi» dan oldin kelsa — qoldiq yetkazilganda bir marta yoziladi', async () => {
      await ledger.onRemittance(remittance('504'));
      expect(await roundingEntries()).toEqual([]);
      await ledger.onOrderStatusChanged(partial('504'));
      await ledger.onOrderStatusChanged(partial('504'));
      expect(await roundingEntries()).toEqual([
        ['504', 'PLATFORM_SERVICE', 1000],
        ['504', 'COD_CLEARING', -1000],
      ]);
      expect(await orderSum('504', 'COD_CLEARING')).toBe(-252000);
    });

    it('qisman o‘tkazma (partly_paid) — qoldiq yo‘q (hisob-kitob emas); keyin «to‘landi» — qoldiq', async () => {
      await ledger.onOrderStatusChanged(partial('505'));
      await ledger.onRemittance(
        remittance('505', {
          elchiStatus: 'partly_paid',
          marketPaidAmount: 100000,
        }),
      );
      expect(await roundingEntries()).toEqual([]);
      expect(await balances()).toMatchObject({ PLATFORM_SERVICE: [34000, 0] });
      await ledger.onRemittance(remittance('505'));
      expect(await roundingEntries()).toEqual([
        ['505', 'PLATFORM_SERVICE', 1000],
        ['505', 'COD_CLEARING', -1000],
      ]);
    });

    it('kelgan pul «yig‘ilgan − Elchi haqi» dan kam — faqat kelgan qismi; ortiqcha to‘lov qoldiqqa kirmaydi (sverkada farq)', async () => {
      await ledger.onOrderStatusChanged(partial('506'));
      await ledger.onRemittance(
        remittance('506', { marketPaidAmount: 251500 }),
      );
      await ledger.onOrderStatusChanged(partial('507'));
      await ledger.onRemittance(
        remittance('507', { marketPaidAmount: 260000 }),
      );
      expect(await roundingEntries()).toEqual([
        ['506', 'PLATFORM_SERVICE', 500],
        ['506', 'COD_CLEARING', -500],
        ['507', 'PLATFORM_SERVICE', 1000],
        ['507', 'COD_CLEARING', -1000],
      ]);
      // 506: kliring kelgan pulga teng; 507: hisoblanmagan 8 000 ortiqcha — kliringda yo‘q, sverkada farq 9 000
      expect(await orderSum('506', 'COD_CLEARING')).toBe(-251500);
      expect(await orderSum('507', 'COD_CLEARING')).toBe(-252000);
      const page = await remittances.items({ query: { search: '507' } });
      expect(page.items[0]).toMatchObject({
        matchState: 'MATCHED',
        diff: 9000,
      });
    });

    it('kam to‘lov (MISMATCH) va rad etilgan buyurtma — qoldiq yozilmaydi', async () => {
      await ledger.onOrderStatusChanged(partial('508'));
      await ledger.onRemittance(
        remittance('508', { marketPaidAmount: 250000 }),
      );
      await ledger.onOrderStatusChanged(
        separate('509', { status: LeadOrderStatus.REFUSED }),
      );
      await ledger.onRemittance(
        remittance('509', {
          elchiStatus: 'closed',
          collectedFromCustomer: 0,
          elchiFee: 0,
          marketPaidAmount: 0,
          refusalFee: 20000,
        }),
      );
      expect(await roundingEntries()).toEqual([]);
      const items = (await ds.query(
        `SELECT order_id AS "orderId", match_state AS "match" FROM finance.remittance_item ORDER BY order_id`,
      )) as Array<{ orderId: string; match: string }>;
      expect(items).toEqual([
        { orderId: '508', match: 'MISMATCH' },
        { orderId: '509', match: 'MATCHED' },
      ]);
    });

    it('migratsiya down: yaxlitlash yozuvi bor — to‘xtaydi (pul yozuvi o‘chirilmaydi); bo‘sh jadvalda — CHECK qaytadi, up yana kengaytiradi', async () => {
      await ledger.onOrderStatusChanged(partial('502'));
      await ledger.onRemittance(remittance('502'));
      const migration = new AddDeliveryRoundingLineKind1799452800000();
      const qr = ds.createQueryRunner();
      await qr.connect();
      try {
        await qr.startTransaction();
        await expect(migration.down(qr)).rejects.toThrow('DELIVERY_ROUNDING');
        await qr.rollbackTransaction();

        await qr.startTransaction();
        await qr.query(
          `DELETE FROM finance.ledger_entry WHERE line_kind = 'DELIVERY_ROUNDING'`,
        );
        await migration.down(qr);
        await qr.query('SAVEPOINT s');
        await expect(
          qr.query(
            `UPDATE finance.ledger_entry SET line_kind = 'DELIVERY_ROUNDING' WHERE id = (SELECT min(id) FROM finance.ledger_entry)`,
          ),
        ).rejects.toThrow('chk_finance_entry_line_kind');
        await qr.query('ROLLBACK TO SAVEPOINT s');
        await migration.up(qr);
        await qr.query(
          `UPDATE finance.ledger_entry SET line_kind = 'DELIVERY_ROUNDING' WHERE id = (SELECT min(id) FROM finance.ledger_entry)`,
        );
        await qr.rollbackTransaction();
      } finally {
        if (qr.isTransactionActive) await qr.rollbackTransaction();
        await qr.release();
      }
      expect(await roundingEntries()).toHaveLength(2);
    });
  },
);
