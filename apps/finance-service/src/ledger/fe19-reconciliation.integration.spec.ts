import {
  BadRequestException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  LeadOrderStatus,
  OrderStatusChangedEvent,
  RemittanceItemFilter,
  RemittanceViewState,
} from '@app/common';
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
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import { readWithTimeout, RemittanceService } from './remittance.service';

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

      it('days: o‘tkazmaga kirmagan yetkazilgan shu kunda; qisman — farq emas; tizim ustunlari hamma qator bo‘yicha (R1–R3)', async () => {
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
          systemCollected: 582000,
          systemElchiFee: 80000,
          systemRefusalFee: 0,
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

      it('eski buyurtma (fakt yo‘q) va jurnalsiz qator: tavsif null, kun tizim summasi null; rad to‘lovi null bo‘lmaydi', async () => {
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
        expect(await day14()).toMatchObject({
          systemCollected: null,
          systemElchiFee: null,
          systemRefusalFee: 0,
          systemTotal: 502000,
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

      it('R8: o‘qish tranzaksiyada 8 s chegarasi bilan; vaqt tugasa — 503', async () => {
        expect(
          await readWithTimeout(ds, (m) => m.query('SHOW statement_timeout')),
        ).toEqual([{ statement_timeout: '8s' }]);
        await expect(
          readWithTimeout(ds, (m) => m.query('SELECT pg_sleep(2)'), '50ms'),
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
