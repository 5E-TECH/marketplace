import { LeadOrderStatus, OrderStatusChangedEvent } from '@app/common';
import { CUSTOMER_SMS_STATUSES, customerSmsText } from './order-sms';

const event = (over: Partial<OrderStatusChangedEvent> = {}) =>
  ({
    orderId: '1284',
    orderNumber: 'L-1284',
    status: LeadOrderStatus.CANCELLED,
    previousStatus: LeadOrderStatus.CONFIRMED,
    recipient: { phone: '+998901234567', whereDeliver: 'CENTER' },
    items: [{ name: 'Simsiz quloqchinlar', quantity: 1, salePrice: 262000 }],
    delivery: { mode: 'PARTIAL', cost: 30000 },
    codAmount: 292000,
    parcel: null,
    ...over,
  }) as unknown as OrderStatusChangedEvent;

describe('BE-126: mijoz SMS matnlari [taklif]', () => {
  it('bekor qilindi va qaytarish — mijoz SMS holatlarida', () => {
    expect(CUSTOMER_SMS_STATUSES.has(LeadOrderStatus.CANCELLED)).toBe(true);
    expect(CUSTOMER_SMS_STATUSES.has(LeadOrderStatus.RETURN_REQUESTED)).toBe(
      true,
    );
    // rad etildi, qaytmoqda — SMS yo‘q (karta doirasidan tashqari)
    expect(CUSTOMER_SMS_STATUSES.has(LeadOrderStatus.REFUSED)).toBe(false);
  });

  it('bekor qilindi — brend, buyurtma raqami va tovar bilan', () => {
    expect(customerSmsText(event(), null)).toEqual({
      type: 'order_cancelled',
      title: 'Buyurtma bekor qilindi',
      body: 'Elchi Market: L-1284 buyurtmangiz bekor qilindi (Simsiz quloqchinlar). Siz hech narsa to‘lamaysiz.',
    });
  });

  it('bekor qilindi — uchta tovar, tovarsiz; oldingi holatsiz — null', () => {
    const three = event({
      items: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] as never,
    });
    expect(customerSmsText(three, null)?.body).toContain(
      '(A va yana 2 ta tovar)',
    );
    expect(customerSmsText(event({ items: [] }), null)?.body).toBe(
      'Elchi Market: L-1284 buyurtmangiz bekor qilindi. Siz hech narsa to‘lamaysiz.',
    );
    expect(customerSmsText(event({ previousStatus: null }), null)).toBeNull();
  });

  it('qaytarish so‘rovi qabul qilindi', () => {
    expect(
      customerSmsText(
        event({
          status: LeadOrderStatus.RETURN_REQUESTED,
          previousStatus: LeadOrderStatus.DELIVERED,
          items: [{ name: 'A' }, { name: 'B' }] as never,
        }),
        null,
      ),
    ).toEqual({
      type: 'order_return_requested',
      title: 'Qaytarish so‘rovi qabul qilindi',
      body: 'Elchi Market: L-1284 buyurtma bo‘yicha qaytarish so‘rovingiz qabul qilindi (A va B). Ko‘rib chiqib, siz bilan bog‘lanamiz.',
    });
  });
});
