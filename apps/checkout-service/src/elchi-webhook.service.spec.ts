import { of } from 'rxjs';
import { CheckoutPaymentMethod } from '@app/common';
import { ElchiWebhookService } from './elchi-webhook.service';

describe('ElchiWebhookService (C2.4)', () => {
  const event = (
    status:
      | 'on_the_road'
      | 'received'
      | 'returned'
      | 'sold'
      | 'cancelled'
      | 'settled'
      | 'paid'
      | 'partly_paid'
      | 'closed' = 'on_the_road',
  ) => ({
    eventId: `evt_${status}`,
    type: 'shipment.status_changed',
    shipmentId: '77012',
    externalOrderId: '55',
    status,
    occurredAt: new Date().toISOString(),
  });

  function setup(
    options: {
      duplicate?: boolean;
      paymentMethod?: CheckoutPaymentMethod;
      /** BE-21: posilkaning joriy holati (sukut — Elchi’da yaratilgan). */
      current?: string;
    } = {},
  ) {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const manager = {
      query: jest.fn(async (sql: string, params: unknown[]) => {
        queries.push({ sql, params });
        if (sql.includes('SELECT event_id')) {
          return options.duplicate ? [{ event_id: 'evt' }] : [];
        }
        if (sql.includes('FROM checkout.parcel s')) {
          return [
            {
              id: '55',
              sales_order_id: '10',
              shop_id: '7',
              subtotal: '499000',
              status: options.current ?? 'SHIPMENT_CREATED',
              payment_id: '91',
              elchi_shipment_id: '77012',
              payment_method:
                options.paymentMethod ?? CheckoutPaymentMethod.COD,
            },
          ];
        }
        if (sql.includes('FROM checkout.sales_order_item')) {
          return [{ variantId: '88', quantity: 2 }];
        }
        return [];
      }),
    };
    const dataSource = {
      transaction: jest.fn(async (run) => run(manager)),
    };
    const inventory = { send: jest.fn(() => of({ operation: 'INBOUND' })) };
    const payment = { send: jest.fn(() => of({ status: 'REFUNDED' })) };
    // BE-21: lid buyurtmasi (`mp-order:`) alohida servisga
    const leadWebhook = {
      orderIdOf: jest.fn((e: { externalOrderId: string }) =>
        e.externalOrderId.startsWith('mp-order:') ? '5' : null,
      ),
      process: jest.fn(async () => ({ received: true, result: 'APPLIED' })),
    };
    return {
      service: new ElchiWebhookService(
        dataSource as never,
        inventory as never,
        payment as never,
        leadWebhook as never,
      ),
      leadWebhook,
      inventory,
      payment,
      manager,
      queries,
    };
  }

  it('TC1: statusni seller orderga mirror qiladi', async () => {
    const { service, queries } = setup();
    await expect(service.process(event())).resolves.toEqual({
      received: true,
      result: 'APPLIED',
    });
    const update = queries.find((entry) =>
      entry.sql.includes('UPDATE checkout.parcel'),
    );
    expect(update?.params).toEqual(['ON_THE_ROAD', '55']);
  });

  it('C1.45 TC6: skaner received eventi buyurtmani RECEIVED qiladi', async () => {
    const { service, queries } = setup();
    await service.process(event('received'));
    const update = queries.find((entry) =>
      entry.sql.includes('UPDATE checkout.parcel'),
    );
    expect(update?.params).toEqual(['RECEIVED', '55']);
  });

  it('TC3: returned event inventory inbound oqimini chaqiradi', async () => {
    const { service, inventory } = setup();
    await service.process(event('returned'));
    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: 'inventory.return-order-items' },
      expect.objectContaining({
        orderRef: '10',
        items: [{ variantId: '88', quantity: 2 }],
        idempotencyKey: 'elchi-return:evt_returned',
      }),
    );
  });

  it('TC4: bir event ikkinchi marta kelganda side effect qilmaydi', async () => {
    const { service, inventory, payment, queries } = setup({
      duplicate: true,
    });
    await expect(service.process(event())).resolves.toEqual({
      received: true,
      duplicate: true,
    });
    expect(inventory.send).not.toHaveBeenCalled();
    expect(payment.send).not.toHaveBeenCalled();
    expect(
      queries.some((entry) => entry.sql.includes('UPDATE checkout.parcel')),
    ).toBe(false);
  });

  it('C3.6 TC1-TC3: online returned payment va inventory refund qiladi', async () => {
    const { service, inventory, payment } = setup({
      paymentMethod: CheckoutPaymentMethod.ONLINE,
    });
    await service.process(event('returned'));

    expect(inventory.send).toHaveBeenCalledWith(
      { cmd: 'inventory.return-order-items' },
      expect.objectContaining({ idempotencyKey: 'elchi-return:evt_returned' }),
    );
    expect(payment.send).toHaveBeenCalledWith(
      { cmd: 'payment.refund' },
      expect.objectContaining({
        paymentId: '91',
        salesOrderId: '10',
        sellerOrderId: '55',
        idempotencyKey: 'elchi-refund:evt_returned',
      }),
    );
  });

  it('C3.6: online cancelled paymentni refund qiladi, inbound qilmaydi', async () => {
    const { service, inventory, payment } = setup({
      paymentMethod: CheckoutPaymentMethod.ONLINE,
    });
    await service.process(event('cancelled'));

    expect(payment.send).toHaveBeenCalledWith(
      { cmd: 'payment.refund' },
      expect.objectContaining({ idempotencyKey: 'elchi-refund:evt_cancelled' }),
    );
    expect(inventory.send).not.toHaveBeenCalled();
  });

  it('BE-70: eski yo‘l eski moliyaga (payout, COD sverka v1) hodisa yozmaydi', async () => {
    for (const [status, paymentMethod] of [
      ['sold', CheckoutPaymentMethod.ONLINE],
      ['settled', CheckoutPaymentMethod.COD],
    ] as const) {
      const { service, queries } = setup({ paymentMethod });
      await expect(
        service.process({ ...event(status), codCollected: 499000 }),
      ).resolves.toEqual({ received: true, result: 'APPLIED' });
      expect(queries.some((entry) => entry.sql.includes('outbox_event'))).toBe(
        false,
      );
    }
  });

  describe('BE-21: faqat oldinga, pul holatlari, lid buyurtmasi', () => {
    const updated = (queries: Array<{ sql: string }>) =>
      queries.some((entry) => entry.sql.includes('UPDATE checkout.parcel'));
    const journaled = (queries: Array<{ sql: string; params: unknown[] }>) =>
      queries.find((entry) =>
        entry.sql.includes('INSERT INTO checkout.elchi_webhook_event'),
      )?.params;

    it('TC1: «Yetkazildi» dan keyin «Yo‘lda» — o‘zgarmaydi, jurnalda REJECTED', async () => {
      const { service, queries } = setup({ current: 'DELIVERED' });
      await expect(service.process(event('on_the_road'))).resolves.toEqual({
        received: true,
        result: 'REJECTED',
      });
      expect(updated(queries)).toBe(false);
      expect(journaled(queries)?.[6]).toBe('REJECTED');
    });

    it('takroriy «qaytarildi» (yangi event_id) — qoldiq ikkinchi marta qaytmaydi', async () => {
      const { service, inventory, queries } = setup({ current: 'RETURNED' });
      await expect(service.process(event('returned'))).resolves.toEqual({
        received: true,
        result: 'NOOP',
      });
      expect(inventory.send).not.toHaveBeenCalled();
      expect(updated(queries)).toBe(false);
    });

    it('T9-7: Elchi `paid` — `collected_from_customer` bilan qabul qilinadi (BE-70: moliyaga hodisa yo‘q)', async () => {
      const { service, queries } = setup({ current: 'DELIVERED' });
      await expect(
        service.process({ ...event('paid'), collectedFromCustomer: 499000 }),
      ).resolves.toEqual({ received: true, result: 'APPLIED' });
      expect(queries.some((entry) => entry.sql.includes('outbox_event'))).toBe(
        false,
      );
    });

    it('bekor → qaytarildi: tovar omborga qaytadi, pul ikkinchi marta qaytarilmaydi (Elchi: cancelled → returned_to_market)', async () => {
      const { service, inventory, payment } = setup({
        current: 'CANCELLED',
        paymentMethod: CheckoutPaymentMethod.ONLINE,
      });
      await expect(service.process(event('returned'))).resolves.toEqual({
        received: true,
        result: 'APPLIED',
      });
      expect(inventory.send).toHaveBeenCalled();
      expect(payment.send).not.toHaveBeenCalled();
    });

    it('`partly_paid` va `closed` — holatga ta’sir yo‘q, jurnalda IGNORED', async () => {
      for (const status of ['partly_paid', 'closed'] as const) {
        const { service, queries } = setup({ current: 'DELIVERED' });
        await expect(service.process(event(status))).resolves.toEqual({
          received: true,
          result: 'IGNORED',
        });
        expect(updated(queries)).toBe(false);
      }
    });

    it('`mp-order:` — lid buyurtmasi servisiga, eski jadvalga tegilmaydi', async () => {
      const { service, leadWebhook, manager } = setup();
      await service.process({
        ...event('sold'),
        externalOrderId: 'mp-order:5',
      });
      expect(leadWebhook.process).toHaveBeenCalled();
      expect(manager.query).not.toHaveBeenCalled();
    });
  });
});
