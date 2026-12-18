import {
  BadRequestException,
  ConflictException,
  HttpException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Client } from 'pg';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  ErrorCode,
  LeadOrderStatus,
  OrderStatusChangedEvent,
  RemittanceExportFile,
  RemittanceItemFilter,
  RemittanceViewState,
  Role,
  RpcHttpExceptionFilter,
  sendRpc,
  UserNamesClient,
} from '@app/common';
import { inspectPdf } from '@app/common/pdf/pdf-inspect';
import { CreateFinanceTables1724673600000 } from '../migrations/1724673600000-create-finance-tables';
import { CreateCodReconciliation1724932800000 } from '../migrations/1724932800000-create-cod-reconciliation';
import { CreatePayoutSchedule1727568000000 } from '../migrations/1727568000000-create-payout-schedule';
import { CreateLedger1795478400000 } from '../migrations/1795478400000-create-ledger';
import { AddJournalLeadIndex1795564800000 } from '../migrations/1795564800000-add-journal-lead-index';
import { CreateWithdrawal1795651200000 } from '../migrations/1795651200000-create-withdrawal';
import { CreateWholesalerSettlement1795737600000 } from '../migrations/1795737600000-create-wholesaler-settlement';
import { CreateFeeHold1795824000000 } from '../migrations/1795824000000-create-fee-hold';
import { AddRemittanceResolution1796860800000 } from '../migrations/1796860800000-add-remittance-resolution';
import { CreateSettlementResponse1796947200000 } from '../migrations/1796947200000-create-settlement-response';
import { CreateElchiCheck1797638400000 } from '../migrations/1797638400000-create-elchi-check';
import { CreateReturnPending1799193600000 } from '../migrations/1799193600000-create-return-pending';
import { CreateOrderFact1799280000000 } from '../migrations/1799280000000-create-order-fact';
import { AddElchiCheckProductName1799366400000 } from '../migrations/1799366400000-add-elchi-check-product-name';
import { AddDeliveryRoundingLineKind1799452800000 } from '../migrations/1799452800000-add-delivery-rounding-line-kind';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import {
  EXPORT_BUSY_MESSAGE,
  EXPORT_READ_BUDGET_MS,
  EXPORT_RENDER_ABORT_MS,
  EXPORT_RENDER_DEADLINE_MS,
  PDF_COMMENT_MAX,
  pdfText,
  RemittanceExportService,
} from './remittance-export.service';
import {
  lateCandidatesSql,
  lateSql,
  MIN_DAY,
  ReadQuery,
  readTimeoutError,
  readWithTimeout,
  RemittanceService,
} from './remittance.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
let schemaLock: Client | undefined;

type Item = OrderStatusChangedEvent['items'][number];

/** Ikkinchi tovar qatori (2 dona): tasdiqlangan 100 000, optovik 60 000, sotuvchi haqi 20 000 → platforma 20 000. */
const CHARGER: Item = {
  productId: '89',
  sku: 'CHG-01',
  name: 'Zaryadka',
  quantity: 2,
  weightGrams: 120,
  approvedPrice: 50000,
  basePrice: 30000,
  salePrice: 50000,
  split: { affiliateFee: 20000, callCenterFee: 0, hiddenDelivery: 0 },
};

/**
 * BE-25 14-tur (FE-19 «Elchi sverkasi va farqlar», PostgreSQL). Buyurtma faktlari (`finance.order_fact`): yakun
 * hodisasida (DELIVERED/REFUSED) muhrlanadi — posilka tavsifi, markaz/eshik, og‘irlik, COD, Elchi tarifi, trek; PII yo‘q.
 * Fakt yozilmasa ham pul yozuvlari (jurnal, ledger, o‘tkazma sverkasi) yoziladi (R6). Namuna buyurtma
 * (order-events.samples): COD 291 000, tasdiqlangan narx 251 000, Elchi tarifi 40 000, og‘irlik 350 g.
 */
describePostgres(
  'FE-19 moliya: Elchi sverkasi — buyurtma faktlari (PostgreSQL)',
  () => {
    let ds: DataSource;
    let ledger: LedgerService;
    let remittances: RemittanceService;
    let seq = 0;

    /** Yakunlangan buyurtma hodisasi: Elchi tarifi 40 000, markazga (CENTER) — sverka namunasi kabi. */
    const finished = (
      status: LeadOrderStatus,
      over: Partial<OrderStatusChangedEvent> = {},
      item: Partial<Item> = {},
    ) => {
      const orderId = over.orderId ?? String(1900 + ++seq);
      const base = orderEvent({}, item);
      return orderEvent(
        {
          status,
          eventId: `${status}-${orderId}-${++seq}`,
          orderId,
          orderNumber: `L-${orderId}`,
          leadId: String(19000 + seq),
          affiliateId: '42',
          wholesalerId: '501',
          occurredAt: '2027-01-12T10:00:00.000Z',
          delivery: { mode: 'SEPARATE', cost: 40000, elchiTariff: 40000 },
          recipient: {
            ...base.recipient,
            whereDeliver: CheckoutDeliveryDestination.CENTER,
          },
          ...over,
        },
        item,
      );
    };
    const deliver = async (
      over: Partial<OrderStatusChangedEvent> = {},
      item: Partial<Item> = {},
    ) => {
      const event = finished(LeadOrderStatus.DELIVERED, over, item);
      await ledger.onOrderStatusChanged(event);
      return event.orderId;
    };
    const refuse = async (over: Partial<OrderStatusChangedEvent> = {}) => {
      const event = finished(LeadOrderStatus.REFUSED, over);
      await ledger.onOrderStatusChanged(event);
      return event.orderId;
    };
    const remit = (orderId: string) =>
      ledger.onRemittance({
        schemaVersion: 2,
        eventId: `rem-${orderId}-${++seq}`,
        orderId,
        shipmentId: '1251131',
        elchiStatus: 'paid',
        collectedFromCustomer: 291000,
        elchiFee: 40000,
        marketPaidAmount: 251000,
        refusalFee: null,
        occurredAt: '2027-01-13T06:05:00.000Z',
      });
    const fact = async (orderId: string) =>
      (
        (await ds.query(
          `SELECT product_name AS "productName", delivery_point AS "deliveryPoint", weight_grams AS "weightGrams",
                cod_amount::int AS "codAmount", elchi_tariff::int AS "elchiTariff", shipment_id AS "shipmentId"
           FROM finance.order_fact WHERE order_id = $1`,
          [orderId],
        )) as Array<Record<string, unknown>>
      )[0];
    /** Buyurtmaning pul yozuvlari: jurnal turi, qatorlar soni va holatlari, o‘tkazma sverkasi. */
    const money = async (orderId: string) => {
      const [row] = (await ds.query(
        `SELECT (SELECT string_agg(kind, ',' ORDER BY id) FROM finance.journal WHERE order_id = $1) AS journals,
              (SELECT count(*)::int FROM finance.ledger_entry e JOIN finance.journal j ON j.id = e.journal_id
                WHERE j.order_id = $1) AS lines,
              (SELECT string_agg(DISTINCT e.state, ',') FROM finance.ledger_entry e
                 JOIN finance.journal j ON j.id = e.journal_id WHERE j.order_id = $1) AS states,
              (SELECT string_agg(match_state, ',' ORDER BY id) FROM finance.remittance_item WHERE order_id = $1)
                AS remittance`,
        [orderId],
      )) as Array<{
        journals: string | null;
        lines: number;
        states: string | null;
        remittance: string | null;
      }>;
      return row;
    };
    const failures = async () =>
      (
        (await ds.query(
          `SELECT count(*)::int AS n FROM finance.event_failure`,
        )) as Array<{ n: number }>
      )[0].n;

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
        migrations: [
          CreateFinanceTables1724673600000,
          CreateCodReconciliation1724932800000,
          CreatePayoutSchedule1727568000000,
          CreateLedger1795478400000,
          AddJournalLeadIndex1795564800000,
          CreateWithdrawal1795651200000,
          CreateWholesalerSettlement1795737600000,
          CreateFeeHold1795824000000,
          AddRemittanceResolution1796860800000,
          CreateSettlementResponse1796947200000,
          CreateElchiCheck1797638400000,
          CreateReturnPending1799193600000,
          CreateOrderFact1799280000000,
          AddElchiCheckProductName1799366400000,
          AddDeliveryRoundingLineKind1799452800000,
        ],
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
      ledger = new LedgerService(ds);
      remittances = new RemittanceService(ds);
    }, 300_000);

    beforeEach(async () => {
      await ds.query(`TRUNCATE finance.settlement_dispute, finance.wholesaler_settlement_item,
      finance.wholesaler_settlement, finance.withdrawal_approval, finance.withdrawal_request,
      finance.affiliate_payout_profile, finance.ledger_entry, finance.journal, finance.remittance_item,
      finance.elchi_remittance, finance.balance_check, finance.processed_event, finance.event_failure,
      finance.fee_hold, finance.return_pending, finance.elchi_check_item, finance.elchi_check_run,
      finance.order_fact`);
      await ds.query(`DELETE FROM finance.account WHERE owner_id <> ''`);
      await ds.query(
        `UPDATE finance.account SET hold_balance = 0, available_balance = 0`,
      );
      await ds.query(
        `DELETE FROM finance.setting WHERE key = 'refusal_fee' AND changed_by = 'fe19-test'`,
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

    describe('migratsiyalar', () => {
      it('order_fact ustunlari — faqat faktlar, ism, telefon, manzil yo‘q; yakun indeksi qisman; Elchi tekshiruvida product_name', async () => {
        const columns = (
          (await ds.query(
            `SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'finance' AND table_name = 'order_fact' ORDER BY ordinal_position`,
          )) as Array<{ column_name: string }>
        ).map((c) => c.column_name);
        expect(columns).toEqual([
          'order_id',
          'product_name',
          'delivery_point',
          'weight_grams',
          'cod_amount',
          'elchi_tariff',
          'shipment_id',
          'created_at',
        ]);
        const [index] = (await ds.query(
          `SELECT indexdef FROM pg_indexes WHERE schemaname = 'finance' AND indexname = 'idx_finance_journal_finished'`,
        )) as Array<{ indexdef: string }>;
        expect(index.indexdef).toContain('(occurred_at)');
        expect(index.indexdef).toContain('ORDER_DELIVERED');
        expect(index.indexdef).toContain('ORDER_REFUSED');
        expect(
          await ds.query(
            `SELECT data_type, character_maximum_length AS max FROM information_schema.columns
            WHERE table_schema = 'finance' AND table_name = 'elchi_check_item' AND column_name = 'product_name'`,
          ),
        ).toEqual([{ data_type: 'character varying', max: 300 }]);
      });
    });

    describe('buyurtma faktlari (finance.order_fact)', () => {
      it('yetkazildi: tovar nomi, markaz, og‘irlik, COD, Elchi tarifi, trek; pul odatdagidek', async () => {
        const a = await deliver();
        expect(await fact(a)).toEqual({
          productName: 'Simsiz quloqchin',
          deliveryPoint: 'CENTER',
          weightGrams: 350,
          codAmount: 291000,
          elchiTariff: 40000,
          shipmentId: '1251131',
        });
        expect(await money(a)).toMatchObject({
          journals: 'ORDER_DELIVERED',
          states: 'HOLD',
          remittance: null,
        });
      });

      it('ko‘p qatorli buyurtma — birinchi tovar « +1», og‘irlik Σ (bir dona × soni)', async () => {
        const base = orderEvent();
        const a = await deliver({ items: [base.items[0], CHARGER] });
        expect(await fact(a)).toMatchObject({
          productName: 'Simsiz quloqchin +1',
          weightGrams: 350 + 2 * 120,
        });
        // bitta qator og‘irligi noma’lum — jami ham noma’lum (yarim og‘irlik yozilmaydi)
        const b = await deliver({
          items: [base.items[0], { ...CHARGER, weightGrams: null }],
        });
        expect(await fact(b)).toMatchObject({
          productName: 'Simsiz quloqchin +1',
          weightGrams: null,
        });
      });

      it('DELIVERED qayta yuborilsa (yangi eventId) birinchi fakt o‘zgarmaydi', async () => {
        const a = await deliver();
        await deliver(
          {
            orderId: a,
            codAmount: 999000,
            parcel: { shipmentId: '777', trackingUrl: null },
            recipient: {
              ...orderEvent().recipient,
              whereDeliver: CheckoutDeliveryDestination.ADDRESS,
            },
          },
          { name: 'Boshqa nom' },
        );
        expect(await fact(a)).toEqual({
          productName: 'Simsiz quloqchin',
          deliveryPoint: 'CENTER',
          weightGrams: 350,
          codAmount: 291000,
          elchiTariff: 40000,
          shipmentId: '1251131',
        });
        expect((await money(a)).journals).toBe('ORDER_DELIVERED');
      });

      it('manzilga (ADDRESS) — DOOR; noma’lum qiymat — null; posilka hali yo‘q — trek null', async () => {
        const door = await deliver({
          recipient: {
            ...orderEvent().recipient,
            whereDeliver: CheckoutDeliveryDestination.ADDRESS,
          },
        });
        expect(await fact(door)).toMatchObject({ deliveryPoint: 'DOOR' });
        const odd = await deliver({
          parcel: null,
          recipient: {
            ...orderEvent().recipient,
            whereDeliver: 'POCHTA' as CheckoutDeliveryDestination,
          },
        });
        expect(await fact(odd)).toMatchObject({
          deliveryPoint: null,
          shipmentId: null,
        });
      });

      it('noto‘g‘ri og‘irlik, COD, tarif — null; pul baribir yoziladi', async () => {
        for (const weightGrams of [-5, 0, 1.5, '350' as never, null]) {
          const a = await deliver({}, { weightGrams });
          expect(await fact(a)).toMatchObject({ weightGrams: null });
          expect(await money(a)).toMatchObject({
            journals: 'ORDER_DELIVERED',
            states: 'HOLD',
          });
        }
        // eski hodisa: elchiTariff yo‘q; COD kasr — null (fakt «noma’lum», 0 emas)
        const old = await deliver({
          codAmount: 291000.5,
          delivery: { mode: 'SEPARATE', cost: 40000 },
        });
        expect(await fact(old)).toMatchObject({
          codAmount: null,
          elchiTariff: null,
          weightGrams: 350,
        });
        expect((await money(old)).journals).toBe('ORDER_DELIVERED');
        expect(await failures()).toBe(0);
      });

      it('rad etildi: fakt yoziladi (rad to‘lovi bor); rad to‘lovi 0 bo‘lsa — jurnal ham, fakt ham yo‘q', async () => {
        const r = await refuse();
        expect(await fact(r)).toEqual({
          productName: 'Simsiz quloqchin',
          deliveryPoint: 'CENTER',
          weightGrams: 350,
          codAmount: 291000,
          elchiTariff: 40000,
          shipmentId: '1251131',
        });
        expect((await money(r)).journals).toBe('ORDER_REFUSED');
        await ds.query(
          `INSERT INTO finance.setting (key, value, effective_from, changed_by)
         VALUES ('refusal_fee', 0, '2027-02-01T00:00:00Z', 'fe19-test')`,
        );
        const free = await refuse({ occurredAt: '2027-02-02T10:00:00.000Z' });
        expect(await fact(free)).toBeUndefined();
        expect((await money(free)).journals).toBeNull();
      });
    });

    /**
     * Sverka taxtasi (FE-19 §2–§4, R1–R5, R8). «Hozir» — 16.01.2027 09:00 Toshkent.
     * - A (12.01 yetkazildi) — 13.01 to‘liq o‘tkazma, mos; F (12.01) — 13.01 da 247 000, farq −4 000;
     * - B (13.01 14:05) — 14.01 da qisman 123 000; C (13.01 16:30) — o‘tkazma yo‘q → 14.01 kuni ichida;
     * - G (13.01 rad, Elchi rad to‘lovini ushlamagan) — kutilgan kuni 14.01 o‘tkazma kuni → hech qayerda yo‘q (R1);
     * - D2 (14.01 09:00), D (14.01 10:00) — o‘tkazma yo‘q → kutilayotgan 15.01 (o‘tkazma kelmadi);
     * - H (14.01) — yetkazilib, qaytarilgan (ORDER_REVERSAL) → kutilmaydi;
     * - E (15.01 rad) — kutilayotgan 16.01 (bugun).
     */
    describe('sverka taxtasi: kunlar, posilkalar, kutilayotganlar, kechikkanlar', () => {
      // Har test 9 buyurtmani haqiqiy handlerlar orqali yozadi va taxta so‘rovlarini bir necha marta o‘qiydi —
      // yuklangan mashinada standart 5 s yetmasligi mumkin.
      jest.setTimeout(30_000);
      const NOW = Date.parse('2027-01-16T04:00:00Z');
      let A: string, F: string, B: string, C: string, G: string;
      let D2: string, D: string, H: string, E: string;

      /** Yakunlangan buyurtma: trek `E-<id>` (faktda), vaqt — `at` (UTC). */
      const done = async (status: LeadOrderStatus, at: string) => {
        const orderId = String(1900 + ++seq);
        await ledger.onOrderStatusChanged(
          finished(status, {
            orderId,
            occurredAt: at,
            parcel: { shipmentId: `E-${orderId}`, trackingUrl: null },
          }),
        );
        return orderId;
      };
      /** Elchi o‘tkazmasi (trek `s-<id>`); qator kelgan vaqt `receivedAt` ga qo‘yiladi (be46 kabi). */
      const remitAt = async (
        orderId: string,
        receivedAt: string,
        over: { paid?: number; status?: 'paid' | 'partly_paid' } = {},
      ) => {
        await ledger.onRemittance({
          schemaVersion: 2,
          eventId: `rem-${orderId}-${++seq}`,
          orderId,
          shipmentId: `s-${orderId}`,
          elchiStatus: over.status ?? 'paid',
          collectedFromCustomer: 291000,
          elchiFee: 40000,
          marketPaidAmount: over.paid ?? 251000,
          refusalFee: null,
          occurredAt: receivedAt,
        });
        await ds.query(
          `UPDATE finance.remittance_item SET created_at = $2
            WHERE id = (SELECT max(id) FROM finance.remittance_item WHERE order_id = $1)`,
          [orderId, receivedAt],
        );
      };
      const clock = (iso: string) =>
        jest
          .spyOn(RemittanceService.prototype as never, 'nowMs' as never)
          .mockReturnValue(Date.parse(iso) as never);
      const ids = (page: { items: Array<{ orderId: string }> }) =>
        page.items.map((i) => i.orderId);
      const day14 = async (today?: string) =>
        (
          await remittances.days(
            { from: '2027-01-14', to: '2027-01-14' },
            today,
          )
        )[0];

      beforeEach(async () => {
        clock(new Date(NOW).toISOString());
        A = await done(LeadOrderStatus.DELIVERED, '2027-01-12T05:00:00.000Z');
        F = await done(LeadOrderStatus.DELIVERED, '2027-01-12T06:00:00.000Z');
        B = await done(LeadOrderStatus.DELIVERED, '2027-01-13T09:05:00.000Z');
        C = await done(LeadOrderStatus.DELIVERED, '2027-01-13T11:30:00.000Z');
        G = await done(LeadOrderStatus.REFUSED, '2027-01-13T12:00:00.000Z');
        D2 = await done(LeadOrderStatus.DELIVERED, '2027-01-14T04:00:00.000Z');
        D = await done(LeadOrderStatus.DELIVERED, '2027-01-14T05:00:00.000Z');
        H = await done(LeadOrderStatus.DELIVERED, '2027-01-14T06:00:00.000Z');
        E = await done(LeadOrderStatus.REFUSED, '2027-01-15T07:00:00.000Z');
        await remitAt(A, '2027-01-13T06:05:00.000Z');
        await remitAt(F, '2027-01-13T06:10:00.000Z', { paid: 247000 });
        await remitAt(B, '2027-01-14T06:20:00.000Z', {
          paid: 123000,
          status: 'partly_paid',
        });
        await ledger.onOrderReturned({
          eventId: `ret-${H}`,
          orderId: H,
          returnRequestId: `RR-${H}`,
          items: [{ productId: '88', quantity: 1 }],
          occurredAt: '2027-01-15T06:00:00.000Z',
        });
      });

      it('days: o‘tkazmaga kirmagan yetkazilgan shu kunda; qisman — farq emas; tizim ustunlari faqat o‘tkazmadagi, kirmaganlar alohida (R1, R3, F1)', async () => {
        expect(remittances.today()).toBe('2027-01-16');
        const days = await remittances.days({
          from: '2027-01-13',
          to: '2027-01-16',
        });
        expect(days.map((d) => d.day)).toEqual(['2027-01-14', '2027-01-13']);
        expect(days[0]).toEqual({
          day: '2027-01-14',
          state: RemittanceViewState.DIFF,
          orders: 2, // B + C; rad etilgan G kunga qo‘shilmaydi
          diffCount: 0,
          resolvedCount: 0,
          matchedCount: 0,
          pendingCount: 1,
          collected: 291000,
          elchiFee: 40000,
          refusalFee: 0,
          elchiTotal: 123000,
          systemTotal: 502000,
          openDiff: 0,
          transferAt: new Date('2027-01-14T06:20:00.000Z'),
          // F1: tizim ustunlari Elchi ustunlari bilan bir xil qatorlar — faqat o‘tkazmadagi B
          systemCollected: 291000,
          systemElchiFee: 40000,
          systemRefusalFee: 0,
          // o‘tkazmaga kirmagan C alohida; systemTotal = 251 000 (B) + 251 000 (C)
          notIncludedCount: 1,
          notIncludedCollected: 291000,
          notIncludedElchiFee: 40000,
          notIncludedExpected: 251000,
          partialCount: 1,
          partialRemaining: 379000, // 128 000 + 251 000
          lateCount: 2, // 13.01 da yakunlangan, bugun 16.01 — 3 kun
          lateAmount: 379000,
          releasedCount: 0,
        });
        expect(days[1]).toEqual({
          day: '2027-01-13',
          state: RemittanceViewState.DIFF,
          orders: 2,
          diffCount: 1,
          resolvedCount: 0,
          matchedCount: 1,
          pendingCount: 0,
          collected: 582000,
          elchiFee: 80000,
          refusalFee: 0,
          elchiTotal: 498000,
          systemTotal: 502000,
          openDiff: -4000,
          transferAt: new Date('2027-01-13T06:10:00.000Z'),
          systemCollected: 582000,
          systemElchiFee: 80000,
          systemRefusalFee: 0,
          notIncludedCount: 0,
          notIncludedCollected: 0,
          notIncludedElchiFee: 0,
          notIncludedExpected: 0,
          partialCount: 0,
          partialRemaining: 0,
          lateCount: 0, // MISMATCH (F) kechikkan emas
          lateAmount: 0,
          releasedCount: 1, // A ochilgan, F HOLD da
        });
        // identity: orders = diff + partial + pending + resolved + matched
        for (const d of days)
          expect(
            d.diffCount +
              d.partialCount +
              d.pendingCount +
              d.resolvedCount +
              d.matchedCount,
          ).toBe(d.orders);
        // F1 identity: kun ustunlari posilkalar ro‘yxatidan — tizim* = o‘tkazmadagi (R) posilkalar, notIncluded* =
        // o‘tkazmaga kirmagan (awaiting-<id>) posilkalar; systemTotal = o‘tkazmadagi tizim hisobi + notIncludedExpected
        for (const d of days) {
          const rows = (
            await remittances.items({ query: { day: d.day, limit: 100 } })
          ).items;
          const sum = (
            list: typeof rows,
            pick: (i: (typeof rows)[number]) => number | null,
          ) => list.reduce((s, i) => s + (pick(i) ?? 0), 0);
          const signed = (i: (typeof rows)[number]) =>
            i.kind === 'REFUSED'
              ? -(i.expectedAmount ?? 0)
              : (i.expectedAmount ?? 0);
          const reported = rows.filter((i) => !i.id.startsWith('awaiting-'));
          const notIncluded = rows.filter((i) => i.id.startsWith('awaiting-'));
          expect(d.notIncludedCount).toBe(notIncluded.length);
          expect(d.systemCollected).toBe(
            sum(reported, (i) => i.systemCollected),
          );
          expect(d.systemElchiFee).toBe(sum(reported, (i) => i.systemElchiFee));
          expect(d.notIncludedCollected).toBe(
            sum(notIncluded, (i) => i.systemCollected),
          );
          expect(d.notIncludedElchiFee).toBe(
            sum(notIncluded, (i) => i.systemElchiFee),
          );
          expect(d.notIncludedExpected).toBe(sum(notIncluded, signed));
          expect(d.systemTotal - d.notIncludedExpected).toBe(
            sum(reported, signed),
          );
          // Elchi va tizim ustunlari bir xil qatorlardan — Farq «Elchi haqi» faqat haqiqiy farq
          expect(d.elchiFee - d.systemElchiFee!).toBe(
            sum(reported, (i) => (i.elchiFee ?? 0) - (i.systemElchiFee ?? 0)),
          );
        }
      });

      it('items: kun ichida o‘tkazmaga kirmagan posilka (awaiting-<id>), tablar PARTIAL/LATE/DIFF/PENDING, trek bo‘yicha qidiruv', async () => {
        const page = await remittances.items({ query: { day: '2027-01-14' } });
        expect(page).toMatchObject({
          total: 2,
          page: 1,
          limit: 10,
          totalPages: 1,
        });
        expect(ids(page)).toEqual([B, C]); // rad etilgan G yo‘q (R1)
        expect(
          (
            await remittances.items({
              query: { day: '2027-01-14', search: `L-${G}` },
            })
          ).total,
        ).toBe(0);
        expect(page.items[0]).toMatchObject({
          state: RemittanceViewState.DIFF,
          matchState: 'PARTIAL',
          elchiStatus: 'partly_paid',
          diff: -128000,
          lateDays: 3,
          finishedAt: new Date('2027-01-13T09:05:00.000Z'),
          productName: 'Simsiz quloqchin',
          deliveryMode: 'CENTER',
          systemCollected: 291000,
          systemElchiFee: 40000,
          systemRefusalFee: null,
          weightGrams: 350,
          shipmentId: `s-${B}`,
        });
        expect(page.items[1]).toEqual({
          id: `awaiting-${C}`,
          orderId: C,
          orderNumber: `L-${C}`,
          shipmentId: `E-${C}`,
          elchiStatus: null,
          kind: 'DELIVERED',
          collectedFromCustomer: null,
          elchiFee: null,
          marketPaidAmount: null,
          refusalFee: null,
          expectedAmount: 251000,
          diff: null,
          matchState: 'PENDING',
          state: RemittanceViewState.PENDING,
          receivedAt: null,
          resolution: null,
          productName: 'Simsiz quloqchin',
          deliveryMode: 'CENTER',
          finishedAt: new Date('2027-01-13T11:30:00.000Z'),
          systemCollected: 291000,
          systemElchiFee: 40000,
          systemRefusalFee: null,
          weightGrams: 350,
          lateDays: 3,
        });
        const tab = async (state: RemittanceItemFilter) =>
          ids(await remittances.items({ query: { day: '2027-01-14', state } }));
        expect(await tab(RemittanceItemFilter.PARTIAL)).toEqual([B]);
        expect(await tab(RemittanceItemFilter.DIFF)).toEqual([]);
        expect(await tab(RemittanceItemFilter.LATE)).toEqual([B, C]);
        expect(await tab(RemittanceItemFilter.PENDING)).toEqual([C]);
        expect(await tab(RemittanceItemFilter.MATCHED)).toEqual([]);
        expect(
          ids(
            await remittances.items({
              query: { day: '2027-01-13', state: RemittanceItemFilter.DIFF },
            }),
          ),
        ).toEqual([F]);
        // qidiruv: o‘tkazma treki, faktdagi trek (o‘tkazmaga kirmagan), buyurtma raqami
        for (const [search, found] of [
          [`s-${B}`, [B]],
          [`E-${C}`, [C]],
          [`L-${C}`, [C]],
        ] as const)
          expect(
            ids(
              await remittances.items({ query: { day: '2027-01-14', search } }),
            ),
          ).toEqual(found);
        await expect(
          remittances.items({ query: { state: 'X' as never } }),
        ).rejects.toBeInstanceOf(BadRequestException);
      });

      it('items kunsiz — faqat o‘tkazma qatorlari (o‘tkazmaga kirmaganlar yo‘q, R1)', async () => {
        const all = await remittances.items({ query: {} });
        expect(all.total).toBe(3);
        expect(ids(all).sort()).toEqual([A, B, F].sort());
        expect(all.items.every((i) => /^\d+$/.test(i.id))).toBe(true);
        expect((await remittances.items({ query: { search: C } })).total).toBe(
          0,
        );
      });

      it('awaiting: bugungacha va o‘tkazma kuni bo‘lmagan kunlar; rad to‘lovsiz rad shu yerda; qaytarilgan va kelajak yo‘q', async () => {
        // kelajak: bugun 08:00 da yetkazilgan — kutilgan kuni 17.01 > bugun
        await done(LeadOrderStatus.DELIVERED, '2027-01-16T03:00:00.000Z');
        expect(
          await remittances.awaiting({ from: '2027-01-13', to: '2027-01-17' }),
        ).toEqual([
          {
            day: '2027-01-16',
            finishedOn: '2027-01-15',
            missed: false,
            orders: 1,
            delivered: 0,
            refused: 1,
            collected: 0,
            elchiFee: 0,
            refusalFee: 20000,
            expectedTotal: -20000,
            lateCount: 0,
            lateAmount: 0,
          },
          {
            day: '2027-01-15',
            finishedOn: '2027-01-14',
            missed: true,
            orders: 2, // D2, D; qaytarilgan H yo‘q
            delivered: 2,
            refused: 0,
            collected: 582000,
            elchiFee: 80000,
            refusalFee: 0,
            expectedTotal: 502000,
            lateCount: 0, // 2 kun — hali kechikkan emas
            lateAmount: 0,
          },
        ]);
        // davr tekshiruvi kunlar kabi
        await expect(
          remittances.awaiting({ from: '2027-01-17', to: '2027-01-13' }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(
          await remittances.awaiting({ from: '2027-02-01', to: '2027-02-02' }),
        ).toEqual([]);
      });

      it('awaiting/items: tizim summalari Elchi ustunlarida, yakunlangan vaqti bo‘yicha; o‘tkazma kuni va noma’lum kun — bo‘sh sahifa', async () => {
        const page = await remittances.awaitingItems({
          query: { day: '2027-01-15' },
        });
        expect(page).toMatchObject({
          total: 2,
          page: 1,
          limit: 10,
          totalPages: 1,
        });
        expect(ids(page)).toEqual([D2, D]);
        expect(page.items[0]).toEqual({
          id: `awaiting-${D2}`,
          orderId: D2,
          orderNumber: `L-${D2}`,
          shipmentId: `E-${D2}`,
          elchiStatus: null,
          kind: 'DELIVERED',
          collectedFromCustomer: 291000,
          elchiFee: 40000,
          marketPaidAmount: null,
          refusalFee: null,
          expectedAmount: 251000,
          diff: null,
          matchState: 'PENDING',
          state: RemittanceViewState.PENDING,
          receivedAt: null,
          resolution: null,
          productName: 'Simsiz quloqchin',
          deliveryMode: 'CENTER',
          finishedAt: new Date('2027-01-14T04:00:00.000Z'),
          systemCollected: 291000,
          systemElchiFee: 40000,
          systemRefusalFee: null,
          weightGrams: 350,
          lateDays: null,
        });
        const refused = await remittances.awaitingItems({
          query: { day: '2027-01-16' },
        });
        expect(refused.items).toEqual([
          expect.objectContaining({
            id: `awaiting-${E}`,
            kind: 'REFUSED',
            collectedFromCustomer: 0,
            elchiFee: null,
            refusalFee: 20000,
            expectedAmount: 20000,
            systemRefusalFee: 20000,
            lateDays: null,
          }),
        ]);
        const empty = {
          items: [],
          total: 0,
          page: 1,
          limit: 10,
          totalPages: 0,
        };
        // 14.01 — o‘tkazma kuni (C u yerda), G ko‘rinmaydi; kelajak va noma’lum kun — bo‘sh
        for (const day of ['2027-01-14', '2027-01-17', '2027-01-01'])
          expect(await remittances.awaitingItems({ query: { day } })).toEqual(
            empty,
          );
        expect(
          ids(
            await remittances.awaitingItems({
              query: { day: '2027-01-15', search: `L-${D}` },
            }),
          ),
        ).toEqual([D]);
        expect(
          ids(
            await remittances.awaitingItems({
              query: { day: '2027-01-15', search: `E-${D2}` },
            }),
          ),
        ).toEqual([D2]);
        const second = await remittances.awaitingItems({
          query: { day: '2027-01-15', page: 2, limit: 1 },
        });
        expect(second).toMatchObject({
          total: 2,
          page: 2,
          limit: 1,
          totalPages: 2,
        });
        expect(ids(second)).toEqual([D]);
        await expect(
          remittances.awaitingItems({ query: {} as never }),
        ).rejects.toBeInstanceOf(BadRequestException);
      });

      it('late: qisman va o‘tkazmaga kirmagan, 2 kundan oshgan; jami = kunlar + kutilayotgan kunlar; yopilgan, rad, farq kirmaydi', async () => {
        expect(await remittances.late()).toEqual({ count: 2, amount: 379000 });
        // ichki «bugun» (R5): 17.01 — D2, D ham kechikkan (kutilayotgan 15.01 kuni)
        expect(await remittances.late('2027-01-17')).toEqual({
          count: 4,
          amount: 881000,
        });
        const [day] = await remittances.days(
          { from: '2027-01-01', to: '2027-01-17' },
          '2027-01-17',
        );
        const awaiting = await remittances.awaiting(
          { from: '2027-01-01', to: '2027-01-17' },
          '2027-01-17',
        );
        expect(day).toMatchObject({ day: '2027-01-14', lateCount: 2 });
        expect(awaiting.find((a) => a.day === '2027-01-15')).toMatchObject({
          lateCount: 2,
          lateAmount: 502000,
        });
        expect(
          day.lateAmount + awaiting.reduce((s, a) => s + a.lateAmount, 0),
        ).toBe(881000);
        // rad etilgan E (15.01) 20.01 da ham kechikkan emas
        expect(await remittances.late('2027-01-20')).toEqual({
          count: 4,
          amount: 881000,
        });
        // qisman B yopildi — endi kechikkan emas
        await remittances.resolve({
          id: (
            (await ds.query(
              `SELECT max(id)::text AS id FROM finance.remittance_item WHERE order_id = $1`,
              [B],
            )) as Array<{ id: string }>
          )[0].id,
          comment: 'Elchi qolganini keyingi haftada o‘tkazadi',
          userId: '17',
        });
        expect(await remittances.late()).toEqual({ count: 1, amount: 251000 });
        await expect(remittances.late('2027-13-01')).rejects.toBeInstanceOf(
          BadRequestException,
        );
      });

      it('late: 365 kundan eski to‘lanmagan qarz ham sanaladi; kutilayotgan kunida ko‘rinadi', async () => {
        const old = await done(
          LeadOrderStatus.DELIVERED,
          '2025-12-01T05:00:00.000Z',
        );
        expect(await remittances.late()).toEqual({ count: 3, amount: 630000 });
        expect(
          await remittances.awaiting({ from: '2025-12-01', to: '2025-12-03' }),
        ).toEqual([
          expect.objectContaining({
            day: '2025-12-02',
            missed: true,
            orders: 1,
            lateCount: 1,
            lateAmount: 251000,
          }),
        ]);
        expect(
          (
            await remittances.awaitingItems({
              query: { day: '2025-12-02' },
            })
          ).items[0],
        ).toMatchObject({ orderId: old, lateDays: 411 });
      });

      it('kechikkan faqat qoldiq > 0 bo‘lsa: to‘liq summali qisman o‘tkazma kechikkan emas', async () => {
        const full = await done(
          LeadOrderStatus.DELIVERED,
          '2027-01-12T07:00:00.000Z',
        );
        await remitAt(full, '2027-01-13T07:00:00.000Z', {
          paid: 251000,
          status: 'partly_paid',
        });
        const [day13] = await remittances.days({
          from: '2027-01-13',
          to: '2027-01-13',
        });
        expect(day13).toMatchObject({
          orders: 3,
          partialCount: 1,
          partialRemaining: 0,
          lateCount: 0,
          lateAmount: 0,
        });
        const [row] = (await remittances.items({ query: { search: full } }))
          .items;
        expect(row).toMatchObject({ matchState: 'PARTIAL', lateDays: null });
        expect(await remittances.late()).toEqual({ count: 2, amount: 379000 });
      });

      it('aralash kun: kechikkan, kechikmagan qisman va farq bir kunda — har biri o‘z tabida', async () => {
        // J — 14.01 da yakunlangan, shu kuni qisman (2 kun — kechikmagan); K — 12.01 da, 14.01 da kam o‘tkazma
        const J = await done(
          LeadOrderStatus.DELIVERED,
          '2027-01-14T07:00:00.000Z',
        );
        const K = await done(
          LeadOrderStatus.DELIVERED,
          '2027-01-12T07:00:00.000Z',
        );
        await remitAt(J, '2027-01-14T10:00:00.000Z', {
          paid: 100000,
          status: 'partly_paid',
        });
        await remitAt(K, '2027-01-14T11:00:00.000Z', { paid: 240000 });
        expect(await day14()).toMatchObject({
          state: RemittanceViewState.DIFF,
          orders: 4,
          diffCount: 1,
          openDiff: -11000,
          partialCount: 2,
          pendingCount: 1,
          partialRemaining: 379000 + 151000,
          lateCount: 2,
          lateAmount: 379000,
        });
        const tab = async (state: RemittanceItemFilter) =>
          ids(await remittances.items({ query: { day: '2027-01-14', state } }));
        expect(await tab(RemittanceItemFilter.LATE)).toEqual([B, C]);
        expect(await tab(RemittanceItemFilter.PARTIAL)).toEqual([J, B]);
        expect(await tab(RemittanceItemFilter.DIFF)).toEqual([K]);
        const all = await remittances.items({ query: { day: '2027-01-14' } });
        // ochiq farqlar (yangisi birinchi), keyin o‘tkazmaga kirmagan
        expect(ids(all)).toEqual([K, J, B, C]);
        expect(all.items.map((i) => i.lateDays)).toEqual([null, null, 3, 3]);
      });

      it('eski buyurtma (fakt yo‘q) va jurnalsiz qator: tavsif null, kun summasi null — o‘tkazmaga kirmaganda faqat notIncluded*, o‘tkazmadagida faqat system* (F1); rad to‘lovi null bo‘lmaydi', async () => {
        await ds.query(`DELETE FROM finance.order_fact WHERE order_id = $1`, [
          C,
        ]);
        const c = (
          await remittances.items({
            query: { day: '2027-01-14', state: RemittanceItemFilter.PENDING },
          })
        ).items[0];
        expect(c).toMatchObject({
          orderId: C,
          productName: null,
          deliveryMode: null,
          weightGrams: null,
          systemCollected: null,
          systemElchiFee: null,
          shipmentId: null,
          expectedAmount: 251000,
          lateDays: 3,
        });
        // F1: C o‘tkazmaga kirmagan (U) — fakti yo‘qligi faqat notIncluded* ni null qiladi; o‘tkazmadagi B tizim
        // ustunlari o‘zgarmaydi (ilgari R2 da butun kun null bo‘lardi)
        expect(await day14()).toMatchObject({
          systemCollected: 291000,
          systemElchiFee: 40000,
          systemRefusalFee: 0,
          systemTotal: 502000,
          notIncludedCount: 1,
          notIncludedCollected: null,
          notIncludedElchiFee: null,
          notIncludedExpected: 251000,
        });
        // o‘tkazma jurnaldan oldin keldi (kind null) — 13.01 tizim summasi noma’lum, kechikkan emas
        const early = String(1900 + ++seq);
        await remitAt(early, '2027-01-13T07:00:00.000Z');
        const [day13] = await remittances.days({
          from: '2027-01-13',
          to: '2027-01-13',
        });
        expect(day13).toMatchObject({
          orders: 3,
          pendingCount: 1,
          systemCollected: null,
          systemElchiFee: null,
          systemRefusalFee: 0,
          lateCount: 0,
          // jurnalsiz R qator o‘tkazmaga kirmaganlarga ta’sir qilmaydi
          notIncludedCount: 0,
          notIncludedCollected: 0,
          notIncludedElchiFee: 0,
        });
        // kutilayotgan kun: D ning fakti yo‘q — Yig‘ilgan va Elchi haqi null, kutilgan o‘tkazma baribir bor
        await ds.query(`DELETE FROM finance.order_fact WHERE order_id = $1`, [
          D,
        ]);
        expect(
          (
            await remittances.awaiting({ from: '2027-01-15', to: '2027-01-15' })
          )[0],
        ).toMatchObject({
          collected: null,
          elchiFee: null,
          expectedTotal: 502000,
        });
      });

      it('resolve: javobda yangi maydonlar; yopilgan qisman — kechikkan emas', async () => {
        const id = (
          (await ds.query(
            `SELECT max(id)::text AS id FROM finance.remittance_item WHERE order_id = $1`,
            [B],
          )) as Array<{ id: string }>
        )[0].id;
        const item = await remittances.resolve({
          id,
          comment: 'Qolgani keyingi o‘tkazmada',
          userId: '17',
        });
        expect(item).toMatchObject({
          id,
          orderId: B,
          state: RemittanceViewState.RESOLVED,
          matchState: 'PARTIAL',
          elchiStatus: 'partly_paid',
          receivedAt: new Date('2027-01-14T06:20:00.000Z'),
          productName: 'Simsiz quloqchin',
          deliveryMode: 'CENTER',
          finishedAt: new Date('2027-01-13T09:05:00.000Z'),
          systemCollected: 291000,
          systemElchiFee: 40000,
          systemRefusalFee: null,
          weightGrams: 350,
          lateDays: null,
          resolution: { by: '17', comment: 'Qolgani keyingi o‘tkazmada' },
        });
        expect(await day14()).toMatchObject({
          state: RemittanceViewState.PENDING,
          partialCount: 0,
          resolvedCount: 1,
          partialRemaining: 251000,
          lateCount: 1,
        });
      });

      /** Elchi rad to‘lovi qatori («closed»): `refusalFee` null bo‘lsa — rad to‘lovi ushlanmagan (BE-22 PENDING). */
      const closedAt = async (
        orderId: string,
        receivedAt: string,
        refusalFee: number | null,
      ) => {
        await ledger.onRemittance({
          schemaVersion: 2,
          eventId: `rem-${orderId}-${++seq}`,
          orderId,
          shipmentId: `s-${orderId}`,
          elchiStatus: 'closed' as 'paid',
          collectedFromCustomer: 0,
          elchiFee: 0,
          marketPaidAmount: 0,
          refusalFee,
          occurredAt: receivedAt,
        });
        await ds.query(
          `UPDATE finance.remittance_item SET created_at = $2
            WHERE id = (SELECT max(id) FROM finance.remittance_item WHERE order_id = $1)`,
          [orderId, receivedAt],
        );
      };
      const returned = (orderId: string) =>
        ledger.onOrderReturned({
          eventId: `ret-${orderId}`,
          orderId,
          returnRequestId: `RR-${orderId}`,
          items: [{ productId: '88', quantity: 1 }],
          occurredAt: '2027-01-15T06:00:00.000Z',
        });

      it('C9, F1: faqat rad to‘lovi qatori bor kun — transferAt null, o‘tkazmaga kirmagan yetkazilganlar qo‘shiladi va alohida; kechroq rad to‘lovi qatori o‘tkazma vaqti emas', async () => {
        // 13.01: rad to‘lovi qatori 11:30 da (paid qatorlardan keyin) — o‘tkazma vaqti baribir F ning 11:10
        const late13 = await done(
          LeadOrderStatus.REFUSED,
          '2027-01-12T07:00:00.000Z',
        );
        await closedAt(late13, '2027-01-13T06:30:00.000Z', 24000);
        // 15.01: Elchi faqat rad to‘lovini ushlagan (RR, 14.01 da rad etilgan) — o‘tkazma hali kelmagan
        const RR = await done(
          LeadOrderStatus.REFUSED,
          '2027-01-14T03:00:00.000Z',
        );
        await closedAt(RR, '2027-01-15T06:30:00.000Z', 20000);
        const days = await remittances.days({
          from: '2027-01-13',
          to: '2027-01-15',
        });
        expect(days.map((d) => [d.day, d.transferAt])).toEqual([
          ['2027-01-15', null],
          ['2027-01-14', new Date('2027-01-14T06:20:00.000Z')],
          ['2027-01-13', new Date('2027-01-13T06:10:00.000Z')],
        ]);
        expect(days[0]).toEqual({
          day: '2027-01-15',
          state: RemittanceViewState.PENDING,
          orders: 3, // RR + o‘tkazmaga kirmagan D2, D (14.01 da yetkazilgan)
          diffCount: 0,
          resolvedCount: 0,
          matchedCount: 1,
          pendingCount: 2,
          collected: 0,
          elchiFee: 0,
          refusalFee: 20000,
          elchiTotal: -20000,
          systemTotal: 482000, // −20 000 + 2 × 251 000
          openDiff: 0,
          transferAt: null,
          // o‘tkazmadagi qator — faqat rad etilgan RR
          systemCollected: 0,
          systemElchiFee: 0,
          systemRefusalFee: 20000,
          notIncludedCount: 2,
          notIncludedCollected: 582000,
          notIncludedElchiFee: 80000,
          notIncludedExpected: 502000,
          partialCount: 0,
          partialRemaining: 502000,
          lateCount: 0, // 14.01 da yakunlangan, bugun 16.01 — 2 kun
          lateAmount: 0,
          releasedCount: 0,
        });
        expect(days[0].systemTotal - days[0].notIncludedExpected).toBe(-20000);
        expect(
          ids(await remittances.items({ query: { day: '2027-01-15' } })),
        ).toEqual([D, D2, RR]);
        // 15.01 endi o‘tkazma kuni — kutilayotganlarda yo‘q
        expect(
          await remittances.awaiting({ from: '2027-01-15', to: '2027-01-15' }),
        ).toEqual([]);
        // F1 null qoidasi: o‘tkazmadagi B ning fakti yo‘q — faqat system* null, o‘tkazmaga kirmagan C o‘zgarmaydi
        await ds.query(`DELETE FROM finance.order_fact WHERE order_id = $1`, [
          B,
        ]);
        expect(await day14()).toMatchObject({
          systemCollected: null,
          systemElchiFee: null,
          systemRefusalFee: 0,
          systemTotal: 502000,
          notIncludedCount: 1,
          notIncludedCollected: 291000,
          notIncludedElchiFee: 40000,
          notIncludedExpected: 251000,
        });
      });

      it('F2: qaytarilgan buyurtma — o‘tkazma qatori (ochiq qisman yoki kutilmoqda) ro‘yxatda qoladi, lekin kechikkan emas, partialRemaining va /late ga kirmaydi', async () => {
        // X — 12.01 da yetkazilgan, 13.01 da qisman (100 000); Y — 12.01 da yetkazilgan, qaytgach Elchi faqat
        // «closed» qator yubordi (to‘lovsiz — BE-22 PENDING, kutilgan butun 251 000)
        const X = await done(
          LeadOrderStatus.DELIVERED,
          '2027-01-12T07:00:00.000Z',
        );
        const Y = await done(
          LeadOrderStatus.DELIVERED,
          '2027-01-12T08:00:00.000Z',
        );
        await remitAt(X, '2027-01-13T07:00:00.000Z', {
          paid: 100000,
          status: 'partly_paid',
        });
        await closedAt(Y, '2027-01-13T07:30:00.000Z', 20000);
        const day13 = async () =>
          (await remittances.days({ from: '2027-01-13', to: '2027-01-13' }))[0];
        // qaytarilishidan oldin — ikkalasi kechikkan qarz (16.01 − 12.01 = 4 kun)
        expect(await day13()).toMatchObject({
          partialCount: 1,
          pendingCount: 1,
          partialRemaining: 151000 + 251000,
          lateCount: 2,
          lateAmount: 151000 + 251000,
        });
        expect(await remittances.late()).toEqual({
          count: 4,
          amount: 379000 + 402000,
        });
        await returned(X);
        await returned(Y);
        // qaytarildi: qatorlar Elchi ma’lumoti sifatida ko‘rinadi (X — PARTIAL tabida, yopsa bo‘ladi), qarz emas
        expect(await day13()).toMatchObject({
          orders: 4,
          partialCount: 1,
          pendingCount: 1,
          partialRemaining: 0,
          lateCount: 0,
          lateAmount: 0,
        });
        const page = await remittances.items({ query: { day: '2027-01-13' } });
        expect(page.items.filter((i) => [X, Y].includes(i.orderId))).toEqual([
          expect.objectContaining({
            orderId: X,
            state: RemittanceViewState.DIFF,
            matchState: 'PARTIAL',
            diff: -151000,
            lateDays: null,
          }),
          expect.objectContaining({
            orderId: Y,
            state: RemittanceViewState.PENDING,
            lateDays: null,
          }),
        ]);
        const tab = async (state: RemittanceItemFilter) =>
          ids(await remittances.items({ query: { day: '2027-01-13', state } }));
        expect(await tab(RemittanceItemFilter.LATE)).toEqual([]);
        expect(await tab(RemittanceItemFilter.PARTIAL)).toEqual([X]);
        // /late: qaytarilganlar nomzod ham emas, jami — boshlang‘ich B, C
        const candidates = (
          (await ds.query(
            `SELECT order_id FROM (${lateCandidatesSql('$1')}) c ORDER BY order_id`,
            ['2027-01-16'],
          )) as Array<{ order_id: string }>
        ).map((r) => r.order_id);
        expect(candidates).toEqual(expect.arrayContaining([B, C]));
        expect(candidates).not.toContain(X);
        expect(candidates).not.toContain(Y);
        expect(await remittances.late()).toEqual({ count: 2, amount: 379000 });
        expect(await remittances.late('2027-01-20')).toEqual({
          count: 4,
          amount: 881000,
        });
        // U qatorda qaytarilgan (H) avvalgidek yo‘q
        expect(
          ids(
            await remittances.awaitingItems({ query: { day: '2027-01-15' } }),
          ),
        ).toEqual([D2, D]);
      });

      it('C8: rad etilgan hech qachon kechikkan emas — taxta yo‘lida (kutilayotgan kun, o‘tkazma kuni), 3 kundan keyin ham', async () => {
        // E — 15.01 da rad etilgan, rad to‘lovi kelmagan (kutilayotgan 16.01); bugun 20.01 — 5 kun
        expect(
          await remittances.awaiting(
            { from: '2027-01-16', to: '2027-01-16' },
            '2027-01-20',
          ),
        ).toEqual([
          expect.objectContaining({
            day: '2027-01-16',
            refused: 1,
            lateCount: 0,
            lateAmount: 0,
          }),
        ]);
        expect(
          (
            await remittances.awaitingItems(
              { query: { day: '2027-01-16' } },
              '2027-01-20',
            )
          ).items,
        ).toEqual([
          expect.objectContaining({
            orderId: E,
            kind: 'REFUSED',
            lateDays: null,
          }),
        ]);
        // RP — 12.01 da rad etilgan; Elchi 13.01 da «closed» qatorni rad to‘lovisiz yubordi (BE-22 PENDING, kutilgan
        // 20 000) — o‘tkazma kunida kutilmoqda, lekin kechikkan ham, qoldiq ham emas
        const RP = await done(
          LeadOrderStatus.REFUSED,
          '2027-01-12T07:00:00.000Z',
        );
        await closedAt(RP, '2027-01-13T07:00:00.000Z', null);
        const [day13] = await remittances.days({
          from: '2027-01-13',
          to: '2027-01-13',
        });
        expect(day13).toMatchObject({
          orders: 3,
          pendingCount: 1,
          partialRemaining: 0,
          lateCount: 0,
          lateAmount: 0,
        });
        const rp = (
          await remittances.items({ query: { day: '2027-01-13' } })
        ).items.find((i) => i.orderId === RP);
        expect(rp).toMatchObject({
          kind: 'REFUSED',
          state: RemittanceViewState.PENDING,
          expectedAmount: 20000,
          lateDays: null,
        });
        expect(
          (
            await remittances.items({
              query: { day: '2027-01-13', state: RemittanceItemFilter.LATE },
            })
          ).total,
        ).toBe(0);
      });

      it('C10: awaiting/items kelajak kuni — bugun yakunlangan posilka ertaga kutiladi: bugun bo‘sh, ertaga bor', async () => {
        // bugun (16.01) 08:00 da yetkazilgan — kutilgan kuni 17.01
        const Z = await done(
          LeadOrderStatus.DELIVERED,
          '2027-01-16T03:00:00.000Z',
        );
        const future = { query: { day: '2027-01-17' } };
        expect(await remittances.awaitingItems(future)).toEqual({
          items: [],
          total: 0,
          page: 1,
          limit: 10,
          totalPages: 0,
        });
        expect(
          await remittances.awaiting({ from: '2027-01-17', to: '2027-01-17' }),
        ).toEqual([]);
        const tomorrow = await remittances.awaitingItems(future, '2027-01-17');
        expect(tomorrow.total).toBe(1);
        expect(ids(tomorrow)).toEqual([Z]);
        expect(
          await remittances.awaiting(
            { from: '2027-01-17', to: '2027-01-17' },
            '2027-01-17',
          ),
        ).toEqual([
          expect.objectContaining({ day: '2027-01-17', missed: false }),
        ]);
      });

      it('P6: Toshkent yarim tuni — 13.01 19:30Z (14.01 00:30 Toshkent) yetkazilgan posilka 15.01 da kutiladi, 17.01 da 3 kun kechikkan', async () => {
        const M = await done(
          LeadOrderStatus.DELIVERED,
          '2027-01-13T19:30:00.000Z',
        );
        // 14.01 (o‘tkazma kuni) ga qo‘shilmaydi — UTC sanasi 13.01 bo‘lsa ham yakunlangan kun 14.01
        expect(
          ids(await remittances.items({ query: { day: '2027-01-14' } })),
        ).toEqual([B, C]);
        expect(
          await remittances.awaiting({ from: '2027-01-15', to: '2027-01-15' }),
        ).toEqual([
          expect.objectContaining({
            day: '2027-01-15',
            finishedOn: '2027-01-14',
            orders: 3, // D2, D, M
            delivered: 3,
            lateCount: 0,
          }),
        ]);
        const page = await remittances.awaitingItems(
          { query: { day: '2027-01-15' } },
          '2027-01-17',
        );
        expect(ids(page)).toEqual([M, D2, D]);
        expect(page.items[0]).toMatchObject({
          finishedAt: new Date('2027-01-13T19:30:00.000Z'),
          lateDays: 3, // 17.01 − 14.01 (UTC bo‘yicha 4 bo‘lardi)
        });
        // 16.01 da hali 2 kun — kechikkan emas; 17.01 da M ham kechikkanlarda
        expect(await remittances.late()).toEqual({ count: 2, amount: 379000 });
        expect(await remittances.late('2027-01-17')).toEqual({
          count: 5,
          amount: 881000 + 251000,
        });
      });

      it('bitta soat (R5): ichki «bugun» SQL ga yetadi; noto‘g‘ri «bugun» — 400', async () => {
        // 15.01 «bugun» bo‘lsa — 16.01 hali kelmagan kun, 15.01 o‘tkazilmagan emas
        expect(
          (
            await remittances.awaiting(
              { from: '2027-01-13', to: '2027-01-16' },
              '2027-01-15',
            )
          ).map((a) => [a.day, a.missed]),
        ).toEqual([['2027-01-15', false]]);
        expect(
          (
            await remittances.awaiting(
              { from: '2027-01-13', to: '2027-01-16' },
              '2027-01-17',
            )
          ).map((a) => [a.day, a.missed]),
        ).toEqual([
          ['2027-01-16', true],
          ['2027-01-15', true],
        ]);
        expect((await day14('2027-01-15')).lateCount).toBe(0);
        expect(
          (
            await remittances.items(
              {
                query: { day: '2027-01-14', state: RemittanceItemFilter.LATE },
              },
              '2027-01-15',
            )
          ).total,
        ).toBe(0);
        // spy soati boshqa kun ko‘rsatsa — standart «bugun» ham o‘zgaradi
        clock('2027-01-15T04:00:00Z');
        expect(remittances.today()).toBe('2027-01-15');
        expect(await remittances.late()).toEqual({ count: 0, amount: 0 });
        await expect(
          remittances.days({ from: '2027-01-13', to: '2027-01-16' }, 'bugun'),
        ).rejects.toBeInstanceOf(BadRequestException);
      });

      it('G6: 2000-yildan oldingi kun (0000-01-01 ham) — 400 «2000-01-01 dan oldingi sana qabul qilinmaydi», bazaga bormaydi; 2000-01-01 — o‘tadi', async () => {
        // avval 0000-01-01 validDay dan o‘tib, PostgreSQL da 22008 bo‘lardi — gateway’da 500 «Ichki xato»
        expect(MIN_DAY).toBe('2000-01-01');
        const bad = (field: string) => ({
          status: 400,
          message: `${field}: 2000-01-01 dan oldingi sana qabul qilinmaydi`,
        });
        const tx = jest.spyOn(ds, 'transaction');
        for (const day of ['0000-01-01', '1999-12-31']) {
          await expect(
            remittances.days({ from: day, to: day }),
          ).rejects.toMatchObject(bad('from'));
          await expect(
            remittances.days({ from: '2027-01-13', to: day }),
          ).rejects.toMatchObject(bad('to'));
          await expect(
            remittances.awaiting({ from: day, to: day }),
          ).rejects.toMatchObject(bad('from'));
          await expect(
            remittances.items({ query: { day } }),
          ).rejects.toMatchObject(bad('day'));
          await expect(
            remittances.awaitingItems({ query: { day } }),
          ).rejects.toMatchObject(bad('day'));
        }
        expect(tx).not.toHaveBeenCalled();
        // chegara: 2000-01-01 — to‘g‘ri kun (ma’lumot yo‘q)
        await expect(
          remittances.days({ from: '2000-01-01', to: '2000-01-01' }),
        ).resolves.toEqual([]);
        await expect(
          remittances.awaitingItems({ query: { day: '2000-01-01' } }),
        ).resolves.toMatchObject({ items: [], total: 0 });
      });

      it('R8: o‘qish tranzaksiyada 8 s chegarasi bilan; vaqt tugasa — 503', async () => {
        // F3: chegara endi so‘rovga (statementga — qolgan vaqt); soat to‘xtatilsa birinchi statementga butun 8 s
        expect(
          await readWithTimeout(ds, (q) => q('SHOW statement_timeout'), {
            clock: () => 0,
          }),
        ).toEqual([{ statement_timeout: '8s' }]);
        await expect(
          readWithTimeout(ds, (q) => q('SELECT pg_sleep(2)'), {
            budgetMs: 100,
          }),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        const tx = jest.spyOn(ds, 'transaction');
        await remittances.days({ from: '2027-01-13', to: '2027-01-16' });
        await remittances.items({ query: { day: '2027-01-14' } });
        await remittances.awaiting({ from: '2027-01-13', to: '2027-01-16' });
        await remittances.awaitingItems({ query: { day: '2027-01-15' } });
        await remittances.late();
        expect(tx).toHaveBeenCalledTimes(5);
        for (const call of tx.mock.calls)
          expect(call[0]).toBe('REPEATABLE READ');
      });

      it('F3: bitta so‘rov — bitta muddat: har statementga muddatgacha qolgan vaqt; 50 ms dan kam qolsa statement yuborilmaydi', async () => {
        let t = 1_000;
        const clock = () => t;
        // boshlanish 1 000 → muddat 9 000; statement oldidan 2 234 → qolgani 6 766 ms
        expect(
          await readWithTimeout(
            ds,
            (q) => {
              t = 2_234;
              return q('SHOW statement_timeout');
            },
            { clock },
          ),
        ).toEqual([{ statement_timeout: '6766ms' }]);
        // chegara: aynan 50 ms qolsa — yuboriladi; 49 ms — yuborilmaydi, 503 (57014 dagi xabar bilan)
        t = 0;
        expect(
          await readWithTimeout(
            ds,
            (q) => {
              t = 7_950;
              return q('SHOW statement_timeout');
            },
            { clock },
          ),
        ).toEqual([{ statement_timeout: '50ms' }]);
        t = 0;
        await expect(
          readWithTimeout(
            ds,
            (q) => {
              t = 7_951;
              return q('SHOW statement_timeout');
            },
            { clock },
          ),
        ).rejects.toThrow(readTimeoutError());
        // haqiqiy vaqt: 1,5 s muddat — birinchi 0,8 s statement o‘tadi, ikkinchisiga ~0,7 s qoladi — 503
        // (har statementga yangi chegara berilsa ikkalasi ham o‘tardi)
        let passed = 0;
        await expect(
          readWithTimeout(
            ds,
            async (q) => {
              await q('SELECT pg_sleep(0.8)');
              passed++;
              await q('SELECT pg_sleep(0.8)');
              passed++;
            },
            { budgetMs: 1_500 },
          ),
        ).rejects.toThrow(readTimeoutError());
        expect(passed).toBe(1);
      });

      it('F3: ommaviy o‘qishlar va eksport shakli (days + awaiting bitta read da) muddatni bo‘lishadi; sahifa oxiridan keyin jami o‘zgarmaydi', async () => {
        // sahifa oxiridan keyin: sahifa+jami statementi bo‘sh — jami alohida COUNT bilan (ilgarigidek)
        const past = { day: '2027-01-14', page: 5, limit: 1 };
        expect(await remittances.items({ query: past })).toEqual({
          items: [],
          total: 2,
          page: 5,
          limit: 1,
          totalPages: 2,
        });
        expect(
          await remittances.awaitingItems({
            query: { day: '2027-01-15', page: 3, limit: 1 },
          }),
        ).toEqual({ items: [], total: 2, page: 3, limit: 1, totalPages: 2 });
        // muddat soati: boshlanish va 1-statement — 0, keyingisi — 7 960 (40 ms qoldi)
        let calls = 0;
        const tick = jest
          .spyOn(RemittanceService.prototype as never, 'clockMs' as never)
          .mockImplementation((() => (++calls <= 2 ? 0 : 7_960)) as never);
        await expect(remittances.items({ query: past })).rejects.toThrow(
          readTimeoutError(),
        );
        expect(tick).toHaveBeenCalledTimes(3); // boshlanish, sahifa+jami, alohida COUNT (yuborilmadi)
        calls = 0;
        const range = { from: '2027-01-15', to: '2027-01-15' };
        let days: unknown;
        await expect(
          remittances.read(async (q) => {
            days = await remittances.daysIn(q, range, '2027-01-16');
            return remittances.awaitingIn(q, range, '2027-01-16');
          }),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(days).toEqual([]); // birinchi statement o‘tdi, ikkinchisiga muddat qolmadi
        // muddat yetarli bo‘lsa — o‘sha chaqiruvlar o‘tadi; ichki variantlar ham kirishni tekshiradi
        tick.mockReturnValue(0 as never);
        expect(
          await remittances.read((q) =>
            remittances.awaitingIn(q, range, '2027-01-16'),
          ),
        ).toEqual([expect.objectContaining({ day: '2027-01-15', orders: 2 })]);
        await expect(
          remittances.read((q) => remittances.lateIn(q, 'bugun')),
        ).rejects.toBeInstanceOf(BadRequestException);
      });

      it('F3: bitta read — bitta snapshot: statementlar orasida kelgan o‘tkazma ko‘rinmaydi (kun turi, kun jami va qatorlar mos)', async () => {
        const range = { from: '2027-01-15', to: '2027-01-15' };
        const seen = await remittances.read(async (q) => {
          const before = await remittances.daysIn(q, range, '2027-01-16');
          // boshqa ulanishda: Elchi D ni 15.01 da o‘tkazdi — 15.01 endi o‘tkazma kuni (D2 unga qo‘shiladi)
          await remitAt(D, '2027-01-15T06:00:00.000Z');
          return {
            before,
            days: await remittances.daysIn(q, range, '2027-01-16'),
            awaiting: await remittances.awaitingIn(q, range, '2027-01-16'),
            rows: await remittances.awaitingItemsIn(
              q,
              { day: '2027-01-15' },
              '2027-01-16',
            ),
          };
        });
        expect(seen.before).toEqual([]);
        expect(seen.days).toEqual([]);
        expect(seen.awaiting).toEqual([
          expect.objectContaining({ day: '2027-01-15', orders: 2 }),
        ]);
        expect(seen.rows.total).toBe(2);
        expect(ids(seen.rows)).toEqual([D2, D]);
        // keyingi (yangi) so‘rovlar o‘tkazmani ko‘radi: 15.01 — o‘tkazma kuni, kutilayotgan emas
        expect(await remittances.days(range)).toEqual([
          expect.objectContaining({ day: '2027-01-15', orders: 2 }),
        ]);
        expect(await remittances.awaiting(range)).toEqual([]);
        expect(
          (await remittances.awaitingItems({ query: { day: '2027-01-15' } }))
            .total,
        ).toBe(0);
      });

      it('F5: /late nomzodlari statementda bir marta (cand) — R va U undan o‘qiydi; jami = kunlar + kutilayotgan kunlar', async () => {
        type PlanNode = Record<string, unknown> & { Plans?: PlanNode[] };
        const [{ 'QUERY PLAN': explained }] = (await ds.query(
          `EXPLAIN (FORMAT JSON) ${lateSql()}`,
          [null, null, '2027-01-17'],
        )) as Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>;
        const nodes: PlanNode[] = [];
        const walk = (n: PlanNode) => {
          nodes.push(n);
          (n.Plans ?? []).forEach(walk);
        };
        walk(explained[0].Plan);
        // nomzodlar jurnali (cj) bir marta o‘qiladi; `cand` bir marta hisoblanib, ikki joyda o‘qiladi
        expect(nodes.filter((n) => n.Alias === 'cj')).toHaveLength(1);
        expect(
          nodes.filter((n) => n['Subplan Name'] === 'CTE cand'),
        ).toHaveLength(1);
        expect(
          nodes.filter(
            (n) => n['Node Type'] === 'CTE Scan' && n['CTE Name'] === 'cand',
          ),
        ).toHaveLength(2);
        // natija o‘zgarmagan: har «bugun» da /late = kunlar ro‘yxati + kutilayotgan kunlar kechikkanlari
        for (const [today, count, amount] of [
          ['2027-01-16', 2, 379000],
          ['2027-01-17', 4, 881000],
          ['2027-01-20', 4, 881000],
        ] as const) {
          const range = { from: '2027-01-01', to: today };
          const days = await remittances.days(range, today);
          const awaiting = await remittances.awaiting(range, today);
          const sum = [...days, ...awaiting].reduce(
            (s, d) => ({
              count: s.count + d.lateCount,
              amount: s.amount + d.lateAmount,
            }),
            { count: 0, amount: 0 },
          );
          expect(sum).toEqual({ count, amount });
          expect(await remittances.late(today)).toEqual(sum);
        }
      });

      /**
       * G1 (FE-19 review 2): katta hajmda kvadratik rejalar yo‘q. Rejalovchi CTE ustidagi DISTINCT ON / GROUP BY ni
       * 200 → 1 qator deb baholab, U qatorlari uchun `r` ni qayta-qayta o‘qirdi (/awaiting 31 kun ≈ 17 s, /days 366
       * kun ≈ 34 s). Tuzilma tekshiriladi (vaqt emas): CTE skaneri yo‘q, /awaiting `r` ni umuman hisoblamaydi, U
       * qatorlari o‘tkazma kunlarining kichik to‘plami bilan (bir marta hisoblangan InitPlan) solishtiriladi.
       */
      it('G1: /days va /awaiting rejasi — CTE skaneri yo‘q, /awaiting `r` siz, U qatorlari bir marta hisoblangan kun to‘plami bilan', async () => {
        type PlanNode = Record<string, unknown> & { Plans?: PlanNode[] };
        const statements: Array<{ sql: string; params?: unknown[] }> = [];
        const record: ReadQuery = async (sql, params) => {
          statements.push({ sql, params });
          return [] as never;
        };
        const range = { from: '2027-01-13', to: '2027-01-16' };
        await remittances.daysIn(record, range, '2027-01-16');
        await remittances.awaitingIn(record, range, '2027-01-16');
        expect(statements).toHaveLength(2);
        const nodesOf = async (s: { sql: string; params?: unknown[] }) => {
          const [{ 'QUERY PLAN': explained }] = (await ds.query(
            `EXPLAIN (FORMAT JSON) ${s.sql}`,
            s.params,
          )) as Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>;
          const nodes: PlanNode[] = [];
          const walk = (n: PlanNode) => {
            nodes.push(n);
            (n.Plans ?? []).forEach(walk);
          };
          walk(explained[0].Plan);
          return nodes;
        };
        const relations = (n: PlanNode): string[] => [
          ...(typeof n['Relation Name'] === 'string'
            ? [n['Relation Name']]
            : []),
          ...(n.Plans ?? []).flatMap(relations),
        ];
        const conditions = (nodes: PlanNode[]) =>
          nodes
            .flatMap((n) => [n.Filter, n['Join Filter']])
            .filter((c): c is string => typeof c === 'string');
        for (const [i, sign] of [
          [0, '= ANY ('],
          [1, '<> ALL ('],
        ] as const) {
          const nodes = await nodesOf(statements[i]);
          // CTE skaneri yo‘q: `items`, `r` kabi CTE larning qator bahosi yo‘qolmaydi
          expect(nodes.filter((n) => n['Node Type'] === 'CTE Scan')).toEqual(
            [],
          );
          // o‘tkazma kunlari — bitta InitPlan, faqat remittance_item dan (jurnal, order_fact yo‘q)
          const init = nodes.filter(
            (n) => n['Parent Relationship'] === 'InitPlan',
          );
          expect(init).toHaveLength(1);
          expect(new Set(relations(init[0]))).toEqual(
            new Set(['remittance_item']),
          );
          // U qatorlari shu to‘plam bilan `= ANY` / `<> ALL` (semi-join yoki `r` ni qayta o‘qish emas)
          expect(conditions(nodes).some((c) => c.includes(sign))).toBe(true);
        }
        // /awaiting `r` ni hisoblamaydi: o‘tkazma qatorlari jurnal LATERAL i (alias `journal`) va window yo‘q
        const awaiting = await nodesOf(statements[1]);
        expect(awaiting.filter((n) => n.Alias === 'journal')).toEqual([]);
        expect(awaiting.filter((n) => n['Node Type'] === 'WindowAgg')).toEqual(
          [],
        );
        // natija o‘zgarmagan: 15.01 — kutilayotgan (D2, D), 16.01 — bugun (E); 13.01, 14.01 — o‘tkazma kunlari
        expect(
          (await remittances.days(range)).map((d) => [d.day, d.orders]),
        ).toEqual([
          ['2027-01-14', 2],
          ['2027-01-13', 2],
        ]);
        expect(
          (await remittances.awaiting(range)).map((d) => [d.day, d.orders]),
        ).toEqual([
          ['2027-01-16', 1],
          ['2027-01-15', 2],
        ]);
      });

      it('G1: o‘tkazma kuni = buyurtmaning oxirgi qatori oraliqda bo‘lgan kun (r.day bilan bir xil); oldingi qator kunni o‘tkazma kuni qilmaydi', async () => {
        // X — 12.01 yetkazildi, o‘tkazma yo‘q: kutilgan kuni 13.01 (A va F o‘tkazmasi kelgan kun)
        const X = await done(
          LeadOrderStatus.DELIVERED,
          '2027-01-12T07:00:00.000Z',
        );
        const only13 = { from: '2027-01-13', to: '2027-01-13' };
        expect(
          (await remittances.days(only13)).map((d) => [d.day, d.orders]),
        ).toEqual([['2027-01-13', 3]]); // A, F + X (o‘tkazmaga kirmagan)
        expect(await remittances.awaiting(only13)).toEqual([]);
        // A va F ning keyingi qatori 15.01 da: ularning oxirgi qatori endi oraliqdan tashqarida — 13.01 o‘tkazma
        // kuni emas, X 13.01 da kutilayotgan (o‘tkazma kelmadi)
        await remitAt(A, '2027-01-15T06:00:00.000Z');
        await remitAt(F, '2027-01-15T06:05:00.000Z');
        expect(await remittances.days(only13)).toEqual([]);
        expect(
          (await remittances.awaiting(only13)).map((d) => [
            d.day,
            d.orders,
            d.missed,
          ]),
        ).toEqual([['2027-01-13', 1, true]]);
        expect(
          ids(
            await remittances.awaitingItems({ query: { day: '2027-01-13' } }),
          ),
        ).toEqual([X]);
        // keng oraliqda: 15.01 — o‘tkazma kuni (A, F + D2, D), 13.01 — kutilayotgan (X)
        const wide = { from: '2027-01-13', to: '2027-01-15' };
        expect(
          (await remittances.days(wide)).map((d) => [d.day, d.orders]),
        ).toEqual([
          ['2027-01-15', 4],
          ['2027-01-14', 2],
        ]);
        expect(
          (await remittances.awaiting(wide)).map((d) => [d.day, d.orders]),
        ).toEqual([['2027-01-13', 1]]);
      });

      it('G1: o‘qish tranzaksiyasida JIT o‘chiq (SET LOCAL — ulanishga qolmaydi)', async () => {
        const [{ jit: before }] = (await ds.query('SHOW jit')) as Array<{
          jit: string;
        }>;
        expect(await readWithTimeout(ds, (q) => q('SHOW jit'))).toEqual([
          { jit: 'off' },
        ]);
        expect(await ds.query('SHOW jit')).toEqual([{ jit: before }]);
      });

      /**
       * FE-19 §6 (R7): kun eksporti. Fayl qatorlari — taxta shu kun ko‘rsatgani; kun jami — `days()`/`awaiting()`
       * dan bitta «bugun» bilan. Identity soxta: 17 — «Gulnora Saidova», qolgani topilmaydi (`#ID`).
       */
      describe('kun eksporti (FE-19 §6)', () => {
        const identity = { send: jest.fn() };
        let exporter: RemittanceExportService;
        const run = (
          day: string,
          format: unknown = 'csv',
          parts: unknown = 'items,totals,diffs',
        ) => exporter.export({ day, format, parts });
        const text = (file: RemittanceExportFile) =>
          Buffer.from(file.base64, 'base64').toString('utf8');
        const lines = (file: RemittanceExportFile) =>
          text(file)
            .replace(/^\uFEFF/, '')
            .split('\r\n');
        /** Bo‘lim qatorlari: sarlavha va ustunlar qatoridan keyin, bo‘sh qatorgacha; bo‘lim yo‘q — undefined. */
        const block = (ls: string[], title: string) => {
          const start = ls.indexOf(title);
          return start < 0
            ? undefined
            : ls.slice(start + 2, ls.indexOf('', start));
        };
        /**
         * Xato RMQ orqali gateway’gacha — haqiqiy yo‘l (moliya `RpcHttpExceptionFilter` → gateway `sendRpc`), faqat
         * transport soxta: gateway controlleri oladigan HttpException.
         */
        const overRmq = async (err: HttpException): Promise<HttpException> => {
          let payload: unknown;
          new RpcHttpExceptionFilter()
            .catch(err, {} as never)
            .subscribe({ error: (e: unknown) => (payload = e) });
          return sendRpc(
            { send: () => throwError(() => payload) } as never,
            { cmd: 'finance.reconciliation.export' },
            {},
          ).then(
            () => {
              throw new Error('RPC xatosiz o‘tdi');
            },
            (e: HttpException) => e,
          );
        };
        const failure = (p: Promise<unknown>) =>
          p.then(
            () => {
              throw new Error('xato kutilgan edi');
            },
            (e: unknown) => e as HttpException,
          );
        const sverkaCells = (ls: string[]) =>
          block(ls, 'Posilkalar')!.map((l) => l.split(';').slice(13, 15));
        const itemId = async (orderId: string) =>
          String(
            (
              (await ds.query(
                `SELECT max(id)::text AS id FROM finance.remittance_item WHERE order_id = $1`,
                [orderId],
              )) as Array<{ id: string }>
            )[0].id,
          );
        /** Rad etilgan R (12.01): Elchi 13.01 da 24 000 rad to‘lovi ushlagan (kutilgan 20 000), trek — formula. */
        const refusedOn13 = async () => {
          const R = await done(
            LeadOrderStatus.REFUSED,
            '2027-01-12T07:00:00.000Z',
          );
          await ledger.onRemittance({
            schemaVersion: 2,
            eventId: `rem-${R}-${++seq}`,
            orderId: R,
            shipmentId: '=1+1',
            elchiStatus: 'closed' as 'paid',
            collectedFromCustomer: 0,
            elchiFee: 0,
            marketPaidAmount: 0,
            refusalFee: 24000,
            occurredAt: '2027-01-13T06:30:00.000Z',
          });
          await ds.query(
            `UPDATE finance.remittance_item SET created_at = '2027-01-13T06:30:00Z' WHERE order_id = $1`,
            [R],
          );
          return R;
        };
        const ITEM_HEADER =
          'Buyurtma;Trek;Mahsulot;Yetkazish;Yakunlangan;Yig‘ilgan;Tizim: Yig‘ilgan;Elchi haqi;Tizim: Elchi haqi;Rad to‘lovi;O‘tkazma (Elchi);Tizim hisobi;Farq;Sverka;Kechikkan, kun;O‘tkazma vaqti';

        beforeEach(() => {
          identity.send.mockReset();
          identity.send.mockImplementation(() =>
            of([{ id: '17', name: 'Gulnora Saidova', role: Role.FINANCE }]),
          );
          exporter = new RemittanceExportService(
            remittances,
            new UserNamesClient(identity as never),
          );
        });

        it('CSV o‘tkazma kuni: BOM, «;», CRLF; boshi, posilkalar (o‘tkazmaga kirmagan ham), kun jami, farqlar', async () => {
          const file = await run('2027-01-14');
          expect(file).toMatchObject({
            fileName: 'sverka_2027-01-14.csv',
            contentType: 'text/csv; charset=utf-8',
            rows: 2,
          });
          const raw = text(file);
          expect(raw.startsWith('\uFEFFKunlik sverka;14.01.2027\r\n')).toBe(
            true,
          );
          expect(raw.endsWith('\r\n')).toBe(true);
          expect(raw.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
          const ls = lines(file);
          expect(ls.slice(0, 9)).toEqual([
            'Kunlik sverka;14.01.2027',
            'Holat;Kechikkan',
            'Holatlar;mos 0, farq bor 0, qisman 1, kutilmoqda 1, hal qilindi 0, kechikkan 2',
            'Elchi o‘tkazmasi;14.01.2027 11:20',
            'Posilkalar;2',
            'Tayyorlandi;16.01.2027 09:00',
            'O‘tkazma — buyurtmaning oxirgi (jami) holati, kunlik kassa emas',
            '"Faylda mijoz ismi va telefoni ustuni yo‘q; izohlardagi telefon raqamlari yashirilgan"',
            '',
          ]);
          expect(ls[ls.indexOf('Posilkalar') + 1]).toBe(ITEM_HEADER);
          // B — qisman (kechikkan), C — o‘tkazmaga kirmagan: Elchi ustunlari bo‘sh, tizim — faktdan
          expect(block(ls, 'Posilkalar')).toEqual([
            `L-${B};s-${B};Simsiz quloqchin;markazgacha;13.01.2027 14:05;291000;291000;40000;40000;;123000;251000;-128000;Kechikkan;3;14.01.2027 11:20`,
            `L-${C};E-${C};Simsiz quloqchin;markazgacha;13.01.2027 16:30;;291000;;40000;;;251000;;Kechikkan;3;`,
          ]);
          expect(ls[ls.indexOf('Kun jami, so‘m') + 1]).toBe(
            'Hisob;Yig‘ilgan;Elchi haqi;Rad to‘lovi;O‘tkazma',
          );
          // F1: tizim — o‘tkazmadagi B; o‘tkazmaga kirmagan C alohida (ikkalasi = kun tizim hisobi 502 000);
          // farq — Elchi − o‘tkazmadagi tizim (faqat B ning qisman qoldig‘i)
          expect(block(ls, 'Kun jami, so‘m')).toEqual([
            'Tizim hisobi (o‘tkazmadagi);291000;40000;0;251000',
            'O‘tkazmaga kirmagan (1 ta);291000;40000;0;251000',
            'Elchi hisobi;291000;40000;0;123000',
            'Farq (Elchi − tizim);0;0;0;-128000',
          ]);
          expect(ls[ls.indexOf('Farqlar va izohlar') + 1]).toBe(
            'Buyurtma;Trek;Holat;Sabab;Elchi;Tizim;Farq;Izoh;Kim yopdi;Qachon',
          );
          expect(block(ls, 'Farqlar va izohlar')).toEqual([
            `L-${B};s-${B};Qisman o‘tkazildi;Qisman o‘tkazma;123000;251000;-128000;;;`,
          ]);
          // yopilgan farq yo‘q — identity’ga so‘rov yo‘q
          expect(identity.send).not.toHaveBeenCalled();
        });

        it('formula (mahsulot, trek, izoh) ochilmaydi; izohdagi telefon yashiriladi; yopgan — «Ism F.» yoki #ID; rad to‘lovi — xom manfiy son', async () => {
          const R = await refusedOn13();
          await ds.query(
            `UPDATE finance.order_fact SET product_name = $2 WHERE order_id = $1`,
            [F, '=HYPERLINK("http://x","y")'],
          );
          await remittances.resolve({
            id: await itemId(F),
            comment: `-2+3+cmd|' /C calc'!A0 mijoz +998 90 123 45 67`,
            userId: '17',
          });
          await remittances.resolve({
            id: await itemId(R),
            comment: 'Elchi bilan kelishildi; tel (90) 123-45-67',
            userId: '99',
          });
          await ds.query(
            `UPDATE finance.remittance_item SET resolved_at = '2027-01-15T10:38:00Z' WHERE resolved_at IS NOT NULL`,
          );
          const file = await run('2027-01-13');
          expect(file.rows).toBe(3);
          const raw = text(file);
          // C9: rad to‘lovi qatori (11:30) o‘tkazma vaqti emas — paid qatorlarning eng kechi (F, 11:10)
          expect(lines(file)).toContain('Elchi o‘tkazmasi;13.01.2027 11:10');
          for (const phone of ['998', '123 45 67', '123-45-67'])
            expect(raw).not.toContain(phone);
          const ls = lines(file);
          expect(block(ls, 'Posilkalar')).toEqual([
            `L-${R};'=1+1;Simsiz quloqchin;rad etildi;12.01.2027 12:00;0;0;0;;24000;-24000;-20000;-4000;Hal qilindi;;13.01.2027 11:30`,
            `L-${F};s-${F};"'=HYPERLINK(""http://x"",""y"")";markazgacha;12.01.2027 11:00;291000;291000;40000;40000;;247000;251000;-4000;Hal qilindi;;13.01.2027 11:10`,
            `L-${A};s-${A};Simsiz quloqchin;markazgacha;12.01.2027 10:00;291000;291000;40000;40000;;251000;251000;0;Mos;;13.01.2027 11:05`,
          ]);
          expect(block(ls, 'Farqlar va izohlar')).toEqual([
            `L-${R};'=1+1;Hal qilindi;Rad to‘lovi;-24000;-20000;-4000;"Elchi bilan kelishildi; tel (***";#99;15.01.2027 15:38`,
            `L-${F};s-${F};Hal qilindi;O‘tkazma summasi;247000;251000;-4000;'-2+3+cmd|' /C calc'!A0 mijoz ***;Gulnora S.;15.01.2027 15:38`,
          ]);
          expect(identity.send).toHaveBeenCalledTimes(1);
          expect(identity.send.mock.calls[0][1]).toEqual({ ids: ['99', '17'] });
          // identity javob bermasa — eksport yiqilmaydi, ism o‘rnida #ID
          identity.send.mockImplementation(() =>
            throwError(() => new Error('identity down')),
          );
          expect(
            block(
              lines(await run('2027-01-13', 'csv', 'diffs')),
              'Farqlar va izohlar',
            )!.map((l) => l.split(';').slice(-2, -1)[0]),
          ).toEqual(['#99', '#17']);
        });

        it('qismlar: faqat kun jami — posilka va farq qatorlarisiz (rows baribir kun posilkalari); tartib doim items, totals, diffs', async () => {
          const totalsOnly = await run('2027-01-14', 'csv', 'totals');
          expect(totalsOnly.rows).toBe(2);
          const ls = lines(totalsOnly);
          expect(block(ls, 'Posilkalar')).toBeUndefined();
          expect(block(ls, 'Farqlar va izohlar')).toBeUndefined();
          expect(block(ls, 'Kun jami, so‘m')).toHaveLength(4);
          const diffsOnly = lines(await run('2027-01-14', 'csv', ['diffs']));
          expect(block(diffsOnly, 'Posilkalar')).toBeUndefined();
          expect(block(diffsOnly, 'Farqlar va izohlar')).toHaveLength(1);
          const reordered = lines(
            await run('2027-01-14', 'csv', ['diffs', 'items', 'diffs']),
          );
          expect(reordered.indexOf('Posilkalar')).toBeGreaterThan(0);
          expect(reordered.indexOf('Posilkalar')).toBeLessThan(
            reordered.indexOf('Farqlar va izohlar'),
          );
        });

        it('chegara hamma chiqadigan qatorga (posilkalar + farqlar): oshsa — 400; faqat farqlar ham sanaladi', async () => {
          // 14.01: 2 posilka + 1 farq (B)
          const cap = jest
            .spyOn(
              RemittanceExportService.prototype as never,
              'maxRows' as never,
            )
            .mockReturnValue(2 as never);
          await expect(run('2027-01-14', 'csv', 'items,diffs')).rejects.toThrow(
            'Eksport juda katta: CSV faylga ko‘pi bilan 2 qator (posilkalar va farqlar)',
          );
          expect((await run('2027-01-14', 'csv', 'items')).rows).toBe(2);
          cap.mockReturnValue(1 as never);
          await expect(
            run('2027-01-14', 'csv', 'items'),
          ).rejects.toBeInstanceOf(BadRequestException);
          expect(
            block(
              lines(await run('2027-01-14', 'csv', 'diffs')),
              'Farqlar va izohlar',
            ),
          ).toHaveLength(1);
          cap.mockReturnValue(0 as never);
          await expect(run('2027-01-14', 'pdf', 'diffs')).rejects.toThrow(
            'PDF faylga ko‘pi bilan 0 qator (posilkalar va farqlar) — CSV ni tanlang',
          );
          // hech qanday qator chiqmaydi — chegara tegmaydi
          expect((await run('2027-01-14', 'csv', 'totals')).rows).toBe(2);
          expect(cap).toHaveBeenCalledWith('pdf');
        });

        it('kutilayotgan kun: kutilayotgan posilkalar, Elchi ustunlari bo‘sh; rad etilgan — xom manfiy, o‘tkazma katagi bo‘sh', async () => {
          const missed = await run('2027-01-15');
          expect(missed.rows).toBe(2);
          const ls = lines(missed);
          expect(ls).toContain('Holat;O‘tkazma kelmadi');
          expect(ls).toContain('Elchi o‘tkazmasi;');
          expect(ls).toContain(
            'Kutilayotgan kun: Elchi o‘tkazmasi hali kelmagan, summalar — tizim hisobi',
          );
          expect(ls.some((l) => l.startsWith('Holatlar;'))).toBe(false);
          expect(block(ls, 'Posilkalar')).toEqual([
            `L-${D2};E-${D2};Simsiz quloqchin;markazgacha;14.01.2027 09:00;;291000;;40000;;;251000;;Kutilmoqda;;`,
            `L-${D};E-${D};Simsiz quloqchin;markazgacha;14.01.2027 10:00;;291000;;40000;;;251000;;Kutilmoqda;;`,
          ]);
          expect(block(ls, 'Kun jami, so‘m')).toEqual([
            'Tizim hisobi;582000;80000;0;502000',
            'Elchi hisobi;;;;',
            'Farq (Elchi − tizim);;;;',
          ]);
          expect(block(ls, 'Farqlar va izohlar')).toEqual([]);
          const refused = lines(await run('2027-01-16'));
          expect(refused).toContain('Holat;Kutilmoqda');
          expect(block(refused, 'Posilkalar')).toEqual([
            `L-${E};E-${E};Simsiz quloqchin;rad etildi;15.01.2027 12:00;;0;;;;;-20000;;Kutilmoqda;;`,
          ]);
          expect(block(refused, 'Kun jami, so‘m')![0]).toBe(
            'Tizim hisobi;0;0;20000;-20000',
          );
        });

        it('ma’lumotsiz kun — 200 (404 yo‘q), bo‘sh bo‘limlar; kelajak kun, format, qismlar — 400', async () => {
          for (const day of ['2027-01-10', '2026-01-01']) {
            const file = await run(day);
            expect(file.rows).toBe(0);
            const ls = lines(file);
            expect(ls).toContain('Holat;Ma’lumot yo‘q');
            expect(ls).toContain('Posilkalar;0');
            expect(block(ls, 'Posilkalar')).toEqual([]);
            expect(block(ls, 'Kun jami, so‘m')).toEqual([
              'Tizim hisobi (o‘tkazmadagi);0;0;0;0',
              'O‘tkazmaga kirmagan (0 ta);0;0;0;0',
              'Elchi hisobi;0;0;0;0',
              'Farq (Elchi − tizim);0;0;0;0',
            ]);
          }
          const pdf = await run('2027-01-10', 'pdf');
          expect(inspectPdf(Buffer.from(pdf.base64, 'base64')).text).toContain(
            'Ma’lumot yo‘q',
          );
          await expect(run('2027-01-17')).rejects.toThrow(
            'day: kelajakdagi kun bo‘lmaydi',
          );
          await expect(run('2027-1-14')).rejects.toThrow(
            'day: YYYY-MM-DD sana kerak',
          );
          for (const format of ['xlsx', 'CSV', undefined])
            await expect(
              exporter.export({ day: '2027-01-14', format, parts: 'items' }),
            ).rejects.toThrow('format: csv yoki pdf');
          for (const parts of ['', ',', 'items,rows', [], undefined, ['x']])
            await expect(
              exporter.export({ day: '2027-01-14', format: 'csv', parts }),
            ).rejects.toThrow(
              'parts: items, totals yoki diffs (kamida bittasi)',
            );
        });

        it('G6: 0000-01-01 (va 2000-yildan oldingi kun) — 400 «2000-01-01 dan oldingi sana qabul qilinmaydi»; PDF semafori olinmaydi, bazaga bormaydi', async () => {
          const tx = jest.spyOn(ds, 'transaction');
          for (const day of ['0000-01-01', '1999-12-31'])
            for (const format of ['pdf', 'csv'])
              await expect(run(day, format)).rejects.toMatchObject({
                status: 400,
                message: 'day: 2000-01-01 dan oldingi sana qabul qilinmaydi',
              });
          expect(tx).not.toHaveBeenCalled();
          await expect(run('2027-01-14', 'pdf')).resolves.toMatchObject({
            rows: 2,
          });
        });

        it('PDF: A4 albom, Unicode shrift, sarlavha, qatorlar, har betda pastki yozuv; izohdagi telefon yashirin', async () => {
          const file = await run('2027-01-14', 'pdf');
          expect(file).toMatchObject({
            fileName: 'sverka_2027-01-14.pdf',
            contentType: 'application/pdf',
            rows: 2,
          });
          const pdf = Buffer.from(file.base64, 'base64');
          expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
          expect(pdf.toString('latin1')).toMatch(
            /\/MediaBox \[0 0 841\.89 595\.28\]/,
          );
          const { text: body, fonts } = inspectPdf(pdf);
          expect(fonts.some((f) => f.endsWith('+DejaVuSansCondensed'))).toBe(
            true,
          );
          for (const expected of [
            'Kunlik sverka — 14.01.2027',
            'Holat: Kechikkan',
            'Tayyorlandi: 16.01.2027 09:00',
            `L-${B} | s-${B} | Simsiz quloqchin | 291 000 | 40 000 | — | 123 000 | 251 000 | -128 000 | Kechikkan, 3 kun`,
            'Tizim hisobi (o‘tkazmadagi) | 291 000 | 40 000 | 0 | 251 000',
            'O‘tkazmaga kirmagan (1 ta) | 291 000 | 40 000 | 0 | 251 000',
            'Farq (Elchi − tizim) | 0 | 0 | 0 | -128 000',
            'Kunlik sverka 14.01.2027 · sahifa 1/1',
          ])
            expect(body).toContain(expected);

          await remittances.resolve({
            id: await itemId(F),
            comment: 'Mijoz +998 90 123 45 67 bilan gaplashildi',
            userId: '17',
          });
          const resolved = inspectPdf(
            Buffer.from((await run('2027-01-13', 'pdf')).base64, 'base64'),
          ).text;
          expect(resolved).toContain(
            'Izoh: Mijoz *** bilan gaplashildi — Gulnora S.,',
          );
          expect(resolved).not.toContain('998');
        });

        it('PDF semafori: bir vaqtda bitta PDF — ikkinchisi 409 «Eksport band» (gateway’dan matni o‘zgarmay o‘tadi), CSV band emas; tugagach (xato bilan ham) bo‘shaydi', async () => {
          const first = run('2027-01-14', 'pdf');
          const busy = await run('2027-01-14', 'pdf').then(
            () => undefined,
            (e: unknown) => e,
          );
          // F4: 503 emas — `sendRpc` 5xx matnini «Ichki xato» ga almashtirardi; 409 matni frontendga yetadi
          expect(busy).toBeInstanceOf(ConflictException);
          expect((busy as ConflictException).getStatus()).toBe(409);
          expect((busy as ConflictException).message).toBe(
            'Eksport band — boshqa PDF tayyorlanmoqda, birozdan so‘ng urinib ko‘ring',
          );
          expect(EXPORT_BUSY_MESSAGE).toBe((busy as ConflictException).message);
          const error = jest
            .spyOn(Logger.prototype, 'error')
            .mockImplementation(() => undefined);
          const atGateway = await overRmq(busy as HttpException);
          expect(atGateway.getStatus()).toBe(409);
          expect(atGateway.getResponse()).toEqual({
            message:
              'Eksport band — boshqa PDF tayyorlanmoqda, birozdan so‘ng urinib ko‘ring',
            errorCode: ErrorCode.CONFLICT,
          });
          expect(error).not.toHaveBeenCalled(); // kutilgan holat — gateway’da xato logi yo‘q
          await expect(run('2027-01-14', 'csv')).resolves.toMatchObject({
            rows: 2,
          });
          await expect(first).resolves.toMatchObject({
            contentType: 'application/pdf',
          });
          jest
            .spyOn(remittances, 'daysIn')
            .mockRejectedValueOnce(new Error('baza uzildi'));
          await expect(run('2027-01-14', 'pdf')).rejects.toThrow('baza uzildi');
          await expect(run('2027-01-14', 'pdf')).resolves.toMatchObject({
            rows: 2,
          });
        });

        it('PDF 1 000 qator (chegara) — 3 s dan tez, har 200 qatorda hodisalar sikliga navbat', async () => {
          const [b] = (
            await remittances.items({ query: { day: '2027-01-14' } })
          ).items;
          const many = Array.from({ length: 1000 }, (_, k) => ({
            ...b,
            orderNumber: `L-${k}`,
          }));
          jest
            .spyOn(
              RemittanceExportService.prototype as never,
              'rowsOf' as never,
            )
            .mockResolvedValue(many as never);
          const days = remittances.daysIn.bind(remittances);
          jest
            .spyOn(remittances, 'daysIn')
            .mockImplementation(async (...args) =>
              (await days(...args)).map((d) => ({ ...d, orders: 1000 })),
            );
          const immediate = jest.spyOn(global, 'setImmediate');
          const started = Date.now();
          const file = await run('2027-01-14', 'pdf', 'items');
          const took = Date.now() - started;
          expect(took).toBeLessThan(3000);
          expect(file.rows).toBe(1000);
          expect(immediate.mock.calls.length).toBeGreaterThanOrEqual(5);
          const pdf = Buffer.from(file.base64, 'base64');
          const { text: body, pages } = inspectPdf(pdf);
          expect(body).toContain('L-999 |');
          // P7: har betda o‘z pastki yozuvi — «sahifa k/N» lar aynan 1..N, N — PDF dagi sahifalar soni
          const count = pages.length;
          expect(count).toBeGreaterThan(1);
          expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(
            count,
          );
          expect(
            [...body.matchAll(/sahifa (\d+)\/(\d+)/g)].map((m) => [
              Number(m[1]),
              Number(m[2]),
            ]),
          ).toEqual(Array.from({ length: count }, (_, k) => [k + 1, count]));
          pages.forEach((page, k) =>
            expect(page.match(/Kunlik sverka .*sahifa \d+\/\d+/g)).toEqual([
              `Kunlik sverka 14.01.2027 · sahifa ${k + 1}/${count}`,
            ]),
          );
        });

        it('bitta soat (R5): «bugun», kun jami, qatorlar va «Tayyorlandi» — bitta o‘qishdan', async () => {
          // birinchi o‘qish 16.01 23:59 (Toshkent), keyingilari — 17.01 00:01
          const now = jest.spyOn(
            RemittanceService.prototype as never,
            'nowMs' as never,
          );
          now.mockClear();
          now
            .mockReturnValueOnce(Date.parse('2027-01-16T18:59:00Z') as never)
            .mockReturnValue(Date.parse('2027-01-16T19:01:00Z') as never);
          const days = jest.spyOn(remittances, 'daysIn');
          const awaiting = jest.spyOn(remittances, 'awaitingIn');
          const ls = lines(await run('2027-01-15'));
          expect(now).toHaveBeenCalledTimes(1);
          const range = { from: '2027-01-15', to: '2027-01-15' };
          expect(days).toHaveBeenCalledWith(
            expect.any(Function),
            range,
            '2027-01-16',
          );
          expect(awaiting).toHaveBeenCalledWith(
            expect.any(Function),
            range,
            '2027-01-16',
          );
          expect(ls).toContain('Tayyorlandi;16.01.2027 23:59');
          // 16.01 bilan D2, D 2 kun — kechikkan emas (17.01 bo‘lganda 3 kun bo‘lardi)
          expect(
            block(ls, 'Posilkalar')!.map((l) => l.split(';').slice(13, 15)),
          ).toEqual([
            ['Kutilmoqda', ''],
            ['Kutilmoqda', ''],
          ]);
          // birinchi o‘qish 16.01 — 17.01 kelajak (keyingi o‘qish 17.01 bo‘lsa ham)
          now.mockReturnValueOnce(Date.parse('2027-01-16T18:59:00Z') as never);
          await expect(run('2027-01-17')).rejects.toThrow(
            'day: kelajakdagi kun bo‘lmaydi',
          );
        });

        it('P6: eksport «bugun»i Toshkent bo‘yicha — 13.01 19:01Z = 14.01 00:01 (14.01 kelajak emas), 16.01 19:01Z = 17.01 (D2, D 3 kun kechikkan)', async () => {
          clock('2027-01-13T19:01:00Z');
          const first = lines(await run('2027-01-14'));
          expect(first).toContain('Tayyorlandi;14.01.2027 00:01');
          // 14.01 bilan B va C yakunlanganiga 1 kun — kechikkan emas
          expect(sverkaCells(first)).toEqual([
            ['Qisman o‘tkazildi', ''],
            ['Kutilmoqda', ''],
          ]);
          await expect(run('2027-01-15')).rejects.toThrow(
            'day: kelajakdagi kun bo‘lmaydi',
          );
          clock('2027-01-16T19:01:00Z');
          const missed = lines(await run('2027-01-15'));
          expect(missed).toContain('Tayyorlandi;17.01.2027 00:01');
          expect(sverkaCells(missed)).toEqual([
            ['Kechikkan', '3'],
            ['Kechikkan', '3'],
          ]);
        });

        it('F1: kun jami — o‘tkazmadagi (faqat rad to‘lovi) va o‘tkazmaga kirmagan alohida, ikkalasi = kun tizim hisobi; farq — Elchi − o‘tkazmadagi (CSV va PDF)', async () => {
          // 15.01: Elchi faqat RR ning rad to‘lovini ushlagan (kutilgandek 20 000); D2, D — o‘tkazmaga kirmagan
          const RR = await done(
            LeadOrderStatus.REFUSED,
            '2027-01-14T03:00:00.000Z',
          );
          await closedAt(RR, '2027-01-15T06:30:00.000Z', 20000);
          const file = await run('2027-01-15');
          expect(file.rows).toBe(3);
          const ls = lines(file);
          expect(block(ls, 'Posilkalar')!.map((l) => l.split(';')[0])).toEqual([
            `L-${D}`,
            `L-${D2}`,
            `L-${RR}`,
          ]);
          const sums = block(ls, 'Kun jami, so‘m')!;
          expect(sums).toEqual([
            'Tizim hisobi (o‘tkazmadagi);0;0;20000;-20000',
            'O‘tkazmaga kirmagan (2 ta);582000;80000;0;502000',
            'Elchi hisobi;0;0;20000;-20000',
            'Farq (Elchi − tizim);0;0;0;0',
          ]);
          // o‘tkazmadagi + o‘tkazmaga kirmagan = kunning butun tizim hisobi (taxtadagi systemTotal)
          const [day] = await remittances.days({
            from: '2027-01-15',
            to: '2027-01-15',
          });
          expect(
            Number(sums[0].split(';')[4]) + Number(sums[1].split(';')[4]),
          ).toBe(day.systemTotal);
          const body = inspectPdf(
            Buffer.from(
              (await run('2027-01-15', 'pdf', 'totals')).base64,
              'base64',
            ),
          ).text;
          for (const expected of [
            'Tizim hisobi (o‘tkazmadagi) | 0 | 0 | 20 000 | -20 000',
            'O‘tkazmaga kirmagan (2 ta) | 582 000 | 80 000 | 0 | 502 000',
            'Elchi hisobi | 0 | 0 | 20 000 | -20 000',
            'Farq (Elchi − tizim) | 0 | 0 | 0 | 0',
          ])
            expect(body).toContain(expected);
        });

        it('F3: eksport — kun turi, kun jami va qatorlar bitta o‘qishda: oraliqda kelgan o‘tkazma faylni bir-biriga zid qilmaydi; bitta tranzaksiya', async () => {
          // kutilayotgan kun (15.01): kun turi va jami o‘qilgandan keyin, qatorlardan oldin Elchi D ni 15.01 da
          // o‘tkazdi (boshqa ulanishda) — 15.01 endi o‘tkazma kuni bo‘ladi
          const rowsOf = (
            RemittanceExportService.prototype as unknown as {
              rowsOf: (...args: unknown[]) => Promise<unknown>;
            }
          ).rowsOf;
          const between = jest
            .spyOn(
              RemittanceExportService.prototype as never,
              'rowsOf' as never,
            )
            .mockImplementation(async function (
              this: unknown,
              ...args: unknown[]
            ) {
              await remitAt(D, '2027-01-15T06:00:00.000Z');
              return rowsOf.apply(this, args);
            } as never);
          const file = await run('2027-01-15');
          expect(between).toHaveBeenCalledTimes(1);
          // fayl — bitta snapshotdan: kutilayotgan kun, 2 posilka; jami va qatorlar mos
          expect(file.rows).toBe(2);
          const ls = lines(file);
          expect(ls).toContain('Holat;O‘tkazma kelmadi');
          expect(ls).toContain('Posilkalar;2');
          expect(block(ls, 'Posilkalar')!.map((l) => l.split(';')[0])).toEqual([
            `L-${D2}`,
            `L-${D}`,
          ]);
          expect(block(ls, 'Kun jami, so‘m')![0]).toBe(
            'Tizim hisobi;582000;80000;0;502000',
          );
          between.mockRestore();
          // keyingi eksport o‘tkazmani ko‘radi: 15.01 — o‘tkazma kuni, D — o‘tkazmada, D2 — o‘tkazmaga kirmagan
          const after = lines(await run('2027-01-15'));
          expect(after).toContain('Posilkalar;2');
          expect(
            block(after, 'Posilkalar')!.map((l) => l.split(';')[0]),
          ).toEqual([`L-${D2}`, `L-${D}`]);
          expect(block(after, 'Kun jami, so‘m')).toEqual([
            'Tizim hisobi (o‘tkazmadagi);291000;40000;0;251000',
            'O‘tkazmaga kirmagan (1 ta);291000;40000;0;251000',
            'Elchi hisobi;291000;40000;0;251000',
            'Farq (Elchi − tizim);0;0;0;0',
          ]);
          // kun turi (o‘tkazma kuni — days; kutilayotgan kun — days, awaiting) va qatorlar — bitta REPEATABLE READ
          const tx = jest.spyOn(ds, 'transaction');
          expect((await run('2027-01-15')).rows).toBe(2);
          expect((await run('2027-01-16')).rows).toBe(1);
          expect(tx.mock.calls.map((c) => c[0])).toEqual([
            'REPEATABLE READ',
            'REPEATABLE READ',
          ]);
        });

        // G5: chegara 9 000 → 8 000 ms (fayl yozishga 2 s zaxira) — kutilgan qiymatlar ataylab o‘zgardi; soat yozish
        // paytida ham o‘qiladi (pastki yozuvda), shuning uchun chaqiruvlar soni 6 → 7.
        it('F3, G5: so‘rov boshidan 8 s dan oshgan bo‘lsa fayl yozish boshlanmaydi — 503 RECONCILIATION_TIMEOUT; PDF semafori bo‘shaydi', async () => {
          const pdfRender = jest.spyOn(
            RemittanceExportService.prototype as never,
            'pdf' as never,
          );
          const csvRender = jest.spyOn(
            RemittanceExportService.prototype as never,
            'csv' as never,
          );
          const clockMs = jest.spyOn(
            RemittanceExportService.prototype as never,
            'clockMs' as never,
          );
          // boshlanish 1 000; o‘qish va ism so‘rovidan keyin 9 001 — 8 001 ms o‘tdi (yozishga 2 s zaxira qolmadi)
          clockMs
            .mockReturnValueOnce(1_000 as never)
            .mockReturnValueOnce(9_001 as never);
          const late = await failure(run('2027-01-13', 'pdf'));
          expect(late).toBeInstanceOf(ServiceUnavailableException);
          expect(late.getResponse()).toEqual({
            message: readTimeoutError().message,
            errorCode: ErrorCode.RECONCILIATION_TIMEOUT,
          });
          expect(pdfRender).not.toHaveBeenCalled();
          clockMs
            .mockReturnValueOnce(1_000 as never)
            .mockReturnValueOnce(9_001 as never);
          await expect(run('2027-01-13', 'csv')).rejects.toThrow(
            readTimeoutError(),
          );
          expect(csvRender).not.toHaveBeenCalled();
          // aynan 8 000 ms — hali yoziladi (yozish paytida ham 8 000); semafor bo‘shagan (oldingi PDF xato bilan tugagan)
          clockMs
            .mockReturnValueOnce(1_000 as never)
            .mockReturnValue(9_000 as never);
          await expect(run('2027-01-13', 'pdf')).resolves.toMatchObject({
            contentType: 'application/pdf',
            rows: 2,
          });
          expect(pdfRender).toHaveBeenCalledTimes(1);
          // 2 + 2 + 3 (boshlanish, yozishdan oldin, 1 betning pastki yozuvi)
          expect(clockMs).toHaveBeenCalledTimes(7);
          expect(EXPORT_RENDER_DEADLINE_MS).toBe(8_000);
        });

        it('G5: eksport o‘qishi kichikroq muddat bilan (6 s) — o‘qish + ism so‘rovi (1,5 s) yozishdan oldingi 8 s tekshiruvidan oshmaydi; taxta o‘qishlari 8 s da qoladi', async () => {
          expect(EXPORT_READ_BUDGET_MS).toBe(6_000);
          // FE-19 tekshiruvi: har qadam o‘z muddatida bo‘lsa eksport 503 bilan yiqilmasin (ism so‘rovi — 1,5 s)
          expect(EXPORT_READ_BUDGET_MS + 1_500).toBeLessThan(
            EXPORT_RENDER_DEADLINE_MS,
          );
          const read = jest.spyOn(remittances, 'read');
          await run('2027-01-13', 'csv');
          expect(read).toHaveBeenCalledTimes(1);
          expect((read.mock.calls[0] as unknown[])[1]).toEqual({
            budgetMs: 6_000,
          });
          // o‘qish boshida 0, keyin 5 960: eksportga 40 ms qoldi (< 50) — statement yuborilmaydi, 503
          let calls = 0;
          const tick = jest
            .spyOn(RemittanceService.prototype as never, 'clockMs' as never)
            .mockImplementation((() => (++calls === 1 ? 0 : 5_960)) as never);
          const rows = jest.spyOn(
            RemittanceExportService.prototype as never,
            'rowsOf' as never,
          );
          const failed = await failure(run('2027-01-13', 'pdf'));
          expect(failed.getStatus()).toBe(503);
          expect(failed.getResponse()).toEqual({
            message: readTimeoutError().message,
            errorCode: ErrorCode.RECONCILIATION_TIMEOUT,
          });
          expect(calls).toBe(2); // muddat hisobi va birinchi statement (yuborilmadi)
          expect(rows).not.toHaveBeenCalled();
          // o‘sha soat bilan taxta o‘qishi (8 s) o‘tadi — 2 040 ms qoladi
          calls = 0;
          expect(
            (await remittances.days({ from: '2027-01-13', to: '2027-01-13' }))
              .length,
          ).toBe(1);
          // semafor bo‘shagan
          tick.mockRestore();
          rows.mockRestore();
          await expect(run('2027-01-13', 'pdf')).resolves.toMatchObject({
            rows: 2,
          });
        });

        it('G5: PDF izohi bir qatorga yig‘iladi va 300 belgigacha qisqartiriladi (telefon yashirilgandan keyin) — 1 000 farq × 999 belgili ko‘p qatorli izoh: betlar chegarali; CSV da izoh to‘liq', async () => {
          const comment = `Tel +998 90 123 45 67\n${'a\n'.repeat(488)}b`;
          expect(comment).toHaveLength(999);
          const [b] = (
            await remittances.items({ query: { day: '2027-01-14' } })
          ).items;
          const many = Array.from({ length: 1000 }, (_, k) => ({
            ...b,
            orderNumber: `L-${k}`,
            state: RemittanceViewState.RESOLVED,
            resolution: {
              comment,
              by: '17',
              at: new Date('2027-01-15T10:38:00Z'),
            },
          }));
          jest
            .spyOn(
              RemittanceExportService.prototype as never,
              'rowsOf' as never,
            )
            .mockResolvedValue(many as never);
          const file = await run('2027-01-14', 'pdf', 'diffs');
          const pdf = Buffer.from(file.base64, 'base64');
          const { text: body, pages } = inspectPdf(pdf);
          // avval: har izoh 500 qator — 10 000+ bet (o‘lchov: 10 225 bet, ~1,3 GB); endi farq ≤ 3 qator (62 bet)
          expect(pages.length).toBeLessThanOrEqual(70);
          expect(body).toContain('L-999 |');
          expect(body.match(/Izoh: Tel \*\*\* a a a/g)).toHaveLength(1000);
          expect(body.match(/…/g)).toHaveLength(1000);
          expect(body).not.toMatch(/\+998|123 45 67/);
          // qisqartirish: bir qator, jami 300 belgi «…» bilan; surrogat juft buzilmaydi
          const flat = pdfText(
            `Tel ***\n${'a\n'.repeat(488)}b`,
            PDF_COMMENT_MAX,
          );
          expect(flat).toHaveLength(300);
          expect(flat).toMatch(/^Tel \*\*\* a a a .* a…$/);
          expect(pdfText(`${'a'.repeat(298)}\u{1F600}b`, 300)).toBe(
            `${'a'.repeat(298)}…`,
          );
          expect(pdfText('  qisqa\n\tizoh  ', 300)).toBe('qisqa izoh');
          // FE-19 tekshiruvi: `\s` qamramaydigan qator ko‘chishlari — NEL (U+0085) va boshqa C0/C1 belgilari ham
          expect(
            pdfText('a\u0085b\u2028c\u000bd\u001ce\u009ff\u0000g', 300),
          ).toBe('a b c d e f g');
          // CSV — izoh to‘liq (telefon yashirilgan), qo‘shtirnoqda
          const csv = text(await run('2027-01-14', 'csv', 'diffs'));
          expect(csv).toContain(
            `;"Tel ***\n${'a\n'.repeat(488)}b";Gulnora S.;`,
          );
          expect(csv).not.toMatch(/\+998|123 45 67/);
        });

        it('G5: yozish paytida muddat o‘tsa (so‘rov boshidan 9 500 ms dan keyin) — 503 RECONCILIATION_TIMEOUT; semafor bo‘shaydi, keyingi PDF tayyorlanadi', async () => {
          expect(EXPORT_RENDER_ABORT_MS).toBe(9_500);
          const timeout = {
            message: readTimeoutError().message,
            errorCode: ErrorCode.RECONCILIATION_TIMEOUT,
          };
          const pdfRender = jest.spyOn(
            RemittanceExportService.prototype as never,
            'pdf' as never,
          );
          const clockMs = jest.spyOn(
            RemittanceExportService.prototype as never,
            'clockMs' as never,
          );
          // boshlanish 0, yozishdan oldin 1 000 (o‘tadi), yozish paytida 9 501 — pastki yozuvda to‘xtaydi
          clockMs
            .mockReturnValueOnce(0 as never)
            .mockReturnValueOnce(1_000 as never)
            .mockReturnValue(9_501 as never);
          const footer = await failure(run('2027-01-14', 'pdf'));
          expect(footer.getStatus()).toBe(503);
          expect(footer.getResponse()).toEqual(timeout);
          expect(pdfRender).toHaveBeenCalledTimes(1); // yozish boshlangan edi
          expect(clockMs).toHaveBeenCalledTimes(3);
          // semafor bo‘shagan — keyingi PDF (haqiqiy soat) tayyorlanadi
          clockMs.mockRestore();
          await expect(run('2027-01-14', 'pdf')).resolves.toMatchObject({
            contentType: 'application/pdf',
            rows: 2,
          });

          // 1 000 qator: har 200 qatorda (navbatdan keyin) tekshiriladi — 200-qatorda to‘xtaydi (PDF ham, CSV ham)
          const [b] = (
            await remittances.items({ query: { day: '2027-01-14' } })
          ).items;
          const many = Array.from({ length: 1000 }, (_, k) => ({
            ...b,
            orderNumber: `L-${k}`,
          }));
          jest
            .spyOn(
              RemittanceExportService.prototype as never,
              'rowsOf' as never,
            )
            .mockResolvedValue(many as never);
          const days = remittances.daysIn.bind(remittances);
          jest
            .spyOn(remittances, 'daysIn')
            .mockImplementation(async (...args) =>
              (await days(...args)).map((d) => ({ ...d, orders: 1000 })),
            );
          for (const format of ['pdf', 'csv']) {
            const tick = jest
              .spyOn(
                RemittanceExportService.prototype as never,
                'clockMs' as never,
              )
              .mockReturnValueOnce(0 as never)
              .mockReturnValueOnce(1_000 as never)
              .mockReturnValue(9_501 as never);
            const rowsLate = await failure(run('2027-01-14', format, 'items'));
            expect(rowsLate.getResponse()).toEqual(timeout);
            expect(tick).toHaveBeenCalledTimes(3); // boshlanish, yozishdan oldin, 200-qator
            tick.mockRestore();
          }
          // aynan 9 500 ms — to‘xtamaydi (chegara «dan keyin»)
          jest
            .spyOn(
              RemittanceExportService.prototype as never,
              'clockMs' as never,
            )
            .mockReturnValueOnce(0 as never)
            .mockReturnValueOnce(1_000 as never)
            .mockReturnValue(9_500 as never);
          await expect(
            run('2027-01-14', 'pdf', 'items'),
          ).resolves.toMatchObject({ rows: 1000 });
        });

        it('F4: o‘qish muddati tugadi (57014 ham, muddat ham, eksportda ham) — 503 RECONCILIATION_TIMEOUT; kod RMQ orqali gateway’ga yetadi; PDF semafori bo‘shaydi', async () => {
          const timeout = {
            message:
              'Sverka so‘rovi juda uzoq davom etdi — davrni qisqartirib, qayta urinib ko‘ring',
            errorCode: 'RECONCILIATION_TIMEOUT',
          };
          expect(ErrorCode.RECONCILIATION_TIMEOUT).toBe(timeout.errorCode);
          // statement vaqti tugashi (57014): soat to‘xtatilgan — chegara 100 ms, pg_sleep(2) bekor qilinadi
          const cancelled = await failure(
            readWithTimeout(ds, (q) => q('SELECT pg_sleep(2)'), {
              budgetMs: 100,
              clock: () => 0,
            }),
          );
          expect(cancelled).toBeInstanceOf(ServiceUnavailableException);
          expect(cancelled.getStatus()).toBe(503);
          expect(cancelled.getResponse()).toEqual(timeout);
          // eksport (kutilayotgan kun): days o‘tdi, awaiting ga muddat qolmadi — qatorlar o‘qilmaydi
          let calls = 0;
          const tick = jest
            .spyOn(RemittanceService.prototype as never, 'clockMs' as never)
            .mockImplementation((() => (++calls <= 2 ? 0 : 7_960)) as never);
          const rows = jest.spyOn(
            RemittanceExportService.prototype as never,
            'rowsOf' as never,
          );
          const failed = await failure(run('2027-01-15', 'pdf'));
          expect(failed.getStatus()).toBe(503);
          expect(failed.getResponse()).toEqual(timeout);
          expect(tick).toHaveBeenCalledTimes(3); // boshlanish, days, awaiting (yuborilmadi)
          expect(rows).not.toHaveBeenCalled();
          // RMQ: moliya filtri kodni uzatadi; gateway `sendRpc` 5xx matnini almashtiradi, kod qoladi
          const error = jest
            .spyOn(Logger.prototype, 'error')
            .mockImplementation(() => undefined);
          const atGateway = await overRmq(failed);
          expect(atGateway.getStatus()).toBe(503);
          expect(atGateway.getResponse()).toMatchObject({
            errorCode: ErrorCode.RECONCILIATION_TIMEOUT,
          });
          expect(error).toHaveBeenCalledTimes(1);
          // muddat yetarli — o‘sha PDF tayyorlanadi (semafor xato bilan tugaganda bo‘shagan)
          tick.mockRestore();
          await expect(run('2027-01-15', 'pdf')).resolves.toMatchObject({
            contentType: 'application/pdf',
            rows: 2,
          });
        });
      });
    });

    describe('R6: fakt yozuvi pulni hech qachon yiqitmaydi', () => {
      it('order_fact jadvali yo‘q — yetkazildi va rad: jurnal, ledger, o‘tkazma sverkasi yoziladi; faqat ogohlantirish', async () => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        await ds.query('DROP TABLE finance.order_fact');
        try {
          // o‘tkazma «yetkazildi» dan oldin keldi — yetkazilganda shu tranzaksiyada sverka qilinadi (applyRemittance)
          const orderId = String(1900 + ++seq);
          await remit(orderId);
          expect((await money(orderId)).remittance).toBe('PENDING');
          await deliver({ orderId });
          const delivered = await money(orderId);
          expect(delivered.journals).toBe('ORDER_DELIVERED');
          expect(delivered.lines).toBeGreaterThan(0);
          expect(delivered.remittance).toBe('MATCHED');
          expect(delivered.states).toBe('AVAILABLE');

          const refused = await refuse();
          const refusedMoney = await money(refused);
          expect(refusedMoney.journals).toBe('ORDER_REFUSED');
          expect(refusedMoney.lines).toBe(2);

          expect(await failures()).toBe(0);
          const factWarnings = warn.mock.calls
            .map(([message]) => String(message))
            .filter((m) => m.startsWith('order_fact '));
          expect(factWarnings).toHaveLength(2);
          expect(factWarnings[0]).toContain(`order_fact ${orderId} yozilmadi`);
          expect(factWarnings[1]).toContain(`order_fact ${refused} yozilmadi`);
          expect(factWarnings[0]).toContain('does not exist');
        } finally {
          // jadval va indeks migratsiyaning o‘zi bilan qayta yaratiladi (keyingi testlar uchun)
          const migration = new CreateOrderFact1799280000000();
          const runner = ds.createQueryRunner();
          try {
            await migration.down(runner);
            await runner.startTransaction();
            await migration.up(runner);
            await runner.commitTransaction();
          } finally {
            await runner.release();
          }
        }
        expect(
          await ds.query(`SELECT count(*)::int AS n FROM finance.order_fact`),
        ).toEqual([{ n: 0 }]);
      });
    });
  },
);
