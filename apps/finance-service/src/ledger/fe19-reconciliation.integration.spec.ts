import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  LeadOrderStatus,
  OrderStatusChangedEvent,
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
