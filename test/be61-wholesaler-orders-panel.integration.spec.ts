import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { OrderStatusChangedEvent } from '@app/common';
import {
  addLeadOrder,
  FixtureOrder,
  PATH,
} from '../apps/checkout-service/test/lead-order.fixture';
import { CHECKOUT_DB } from '../apps/checkout-service/src/database';
import { WholesalerOrdersService } from '../apps/checkout-service/src/wholesaler-orders.service';
import { FINANCE_DB } from '../apps/finance-service/src/database';
import { LedgerService } from '../apps/finance-service/src/ledger/ledger.service';
import { orderEvent } from '../apps/finance-service/src/ledger/order-events.samples';
import { WholesalerBalanceService } from '../apps/finance-service/src/ledger/wholesaler-balance.service';

const checkoutUrl = process.env.TEST_DATABASE_URL;
const financeUrl = process.env.FINANCE_TEST_DATABASE_URL;
const describeBoth = checkoutUrl && financeUrl ? describe : describe.skip;
/** Sxema qulflari — checkout va moliya integratsion testlari bilan bir xil (ketma-ket). */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;
const W = '15';
const OTHER = '16';
const DAY = '2027-01-10T10:00:00.000Z';
type Item = OrderStatusChangedEvent['items'][number];

/**
 * BE-61 TC4 haqiqiy PostgreSQL da (checkout va moliya — har biri o‘z bazasida, prod kabi): panel «sotilgan»
 * (`finance.wholesaler.sold-units` — panel aynan shu RPC ni chaqiradi) = «Buyurtmalar» ro‘yxatidagi yetkazilganlar donasi
 * (`units.DELIVERED`). Buyurtma checkout da holat jurnali bilan, moliyada — hodisalar (yetkazildi, Elchi puli, mijoz
 * qaytarishi) ledger ga haqiqiy `LedgerService` orqali yoziladi.
 */
describeBoth(
  'BE-61 TC4: panel «sotilgan» = ro‘yxatdagi yetkazilganlar (checkout + moliya, PostgreSQL)',
  () => {
    let checkoutLock: Client | undefined;
    let financeLock: Client | undefined;
    let checkout: DataSource;
    let finance: DataSource;
    let orders: WholesalerOrdersService;
    let ledger: LedgerService;
    let balances: WholesalerBalanceService;
    let seq = 0;

    const item = (
      productId: string,
      quantity: number,
      wholesalerId = W,
      base = 140000,
    ): Item => ({
      productId,
      wholesalerId,
      sku: `SKU-${productId}`,
      name: `Mahsulot ${productId}`,
      quantity,
      weightGrams: 350,
      approvedPrice: base + 111000,
      basePrice: base,
      salePrice: base + 111000,
      split: { affiliateFee: 65000, callCenterFee: 12000, hiddenDelivery: 0 },
    });

    /** Checkout dagi buyurtma va (yetkazilgan bo‘lsa) moliyadagi yozuv — bir xil qatorlar bilan. */
    const order = async (
      path: keyof typeof PATH,
      status: string,
      items: Item[],
      options: { shop?: string; delivered?: boolean } = {},
    ) => {
      const shop = options.shop ?? W;
      const spec: FixtureOrder = {
        shop,
        status,
        createdAt: DAY,
        history: PATH[path](DAY),
        lines: items.map((i) => ({
          productId: String(i.productId),
          quantity: i.quantity,
          basePrice: i.basePrice,
          wholesalerId: String(i.wholesalerId),
        })),
      };
      const orderId = await addLeadOrder(checkout, spec, ++seq);
      if (options.delivered)
        await ledger.onOrderStatusChanged({
          ...orderEvent({
            eventId: `d-${orderId}`,
            orderId,
            orderNumber: `L-${orderId}`,
            leadId: String(9000 + seq),
            affiliateId: '42',
            wholesalerId: shop,
            occurredAt: DAY,
          }),
          items,
        });
      return orderId;
    };

    beforeAll(async () => {
      for (const url of [checkoutUrl!, financeUrl!])
        if (!new URL(url).pathname.toLowerCase().includes('test'))
          throw new Error('Test bazasi nomida "test" bo‘lishi kerak');
      if (!new URL(financeUrl!).pathname.endsWith('_finance_test'))
        throw new Error(
          'FINANCE_TEST_DATABASE_URL nomi _finance_test bilan tugashi kerak',
        );
      // qulflar tartibi doim bir xil (moliya, keyin checkout) — boshqa testlar bittasini oladi
      financeLock = new Client({ connectionString: financeUrl });
      await financeLock.connect();
      await financeLock.query('SELECT pg_advisory_lock($1)', [
        FINANCE_SCHEMA_TEST_LOCK,
      ]);
      checkoutLock = new Client({ connectionString: checkoutUrl });
      await checkoutLock.connect();
      await checkoutLock.query('SELECT pg_advisory_lock($1)', [
        CHECKOUT_SCHEMA_TEST_LOCK,
      ]);
      await financeLock.query('DROP SCHEMA IF EXISTS finance CASCADE');
      await financeLock.query('CREATE SCHEMA finance');
      await checkoutLock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
      await checkoutLock.query('CREATE SCHEMA checkout');
      finance = await new DataSource({
        type: 'postgres',
        url: financeUrl,
        schema: 'finance',
        migrations: FINANCE_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
      checkout = await new DataSource({
        type: 'postgres',
        url: checkoutUrl,
        schema: 'checkout',
        entities: CHECKOUT_DB.entities as never,
        migrations: CHECKOUT_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
      orders = new WholesalerOrdersService(checkout);
      ledger = new LedgerService(finance);
      balances = new WholesalerBalanceService(finance);
    }, 90_000);

    afterAll(async () => {
      if (checkout?.isInitialized) await checkout.destroy();
      if (finance?.isInitialized) await finance.destroy();
      if (checkoutLock) {
        await checkoutLock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
        await checkoutLock.end();
      }
      if (financeLock) {
        await financeLock.query('DROP SCHEMA IF EXISTS finance CASCADE');
        await financeLock.end();
      }
    });

    it('TC4: filtrsiz va mahsulot bo‘yicha units.DELIVERED = sold-units (HOLD, AVAILABLE, qaytarish so‘ralgan; mijoz qaytargani, rad, yo‘ldagi va boshqa optovik kirmaydi)', async () => {
      await order('DELIVERED', 'DELIVERED', [item('42', 2)], {
        delivered: true,
      });
      const remitted = await order('REMITTED', 'REMITTED', [item('42', 1)], {
        delivered: true,
      });
      await ledger.onRemittance({
        schemaVersion: 2,
        eventId: `rem-${remitted}`,
        orderId: remitted,
        shipmentId: `s-${remitted}`,
        elchiStatus: 'paid',
        collectedFromCustomer: 291000,
        elchiFee: 40000,
        marketPaidAmount: 251000,
        occurredAt: DAY,
      });
      await order('SETTLED', 'SETTLED', [item('43', 3)], { delivered: true });
      await order('RETURN_REQUESTED', 'RETURN_REQUESTED', [item('42', 1)], {
        delivered: true,
      });
      // yetkazilgandan keyin mijoz qaytardi — moliyada teskari yozilgan, ro‘yxatda RETURNED
      const returned = await order(
        'CUSTOMER_GRADED',
        'RETURNED_GRADED',
        [item('42', 4)],
        { delivered: true },
      );
      await ledger.onOrderReturned({
        eventId: `ret-${returned}`,
        orderId: returned,
        returnRequestId: `RR-${returned}`,
        items: [{ productId: '42', quantity: 4 }],
        occurredAt: DAY,
      });
      await order('REFUSED_GRADED', 'RETURNED_GRADED', [item('42', 5)]);
      await order('IN_TRANSIT', 'IN_TRANSIT', [item('42', 6)]);
      // boshqa optovik buyurtmasida W ning upsell qatori (W ga — 2 dona) va boshqa optovikning o‘z sotuvi
      await order(
        'DELIVERED',
        'DELIVERED',
        [item('77', 1, OTHER, 300000), item('42', 2)],
        { shop: OTHER, delivered: true },
      );
      await order('DELIVERED', 'DELIVERED', [item('77', 7, OTHER, 300000)], {
        shop: OTHER,
        delivered: true,
      });

      const sold = await balances.soldUnits({ wholesalerId: W });
      const panelSold = sold.reduce((sum, row) => sum + row.quantity, 0);
      const list = await orders.orders({ wholesalerId: W });
      expect(panelSold).toBe(2 + 1 + 3 + 1 + 2);
      expect(list.units.DELIVERED).toBe(panelSold);
      expect(list.units.RETURNED).toBe(4);
      expect(list.units.REFUSED).toBe(5);
      expect(list.units.TRANSIT).toBe(6);
      for (const row of sold)
        expect(
          (await orders.orders({ wholesalerId: W, productId: row.productId }))
            .units.DELIVERED,
        ).toBe(row.quantity);
      // boshqa optovik ham o‘z panelidagi son bilan
      const otherSold = await balances.soldUnits({ wholesalerId: OTHER });
      expect(
        (await orders.orders({ wholesalerId: OTHER })).units.DELIVERED,
      ).toBe(otherSold.reduce((sum, row) => sum + row.quantity, 0));
      // yetkazilganlar summasi = moliyada ushlab turilgan + to‘lanadigan (to‘lov hali yo‘q)
      const money = await balances.balance({ wholesalerId: W });
      const page = await orders.orders({
        wholesalerId: W,
        status: 'DELIVERED',
        limit: 100,
      });
      expect(page.items.reduce((sum, row) => sum + (row.amount ?? 0), 0)).toBe(
        money.held + money.payable,
      );
    });
  },
);
