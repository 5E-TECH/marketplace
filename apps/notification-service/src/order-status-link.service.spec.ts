import { ConfigService } from '@nestjs/config';
import { of } from 'rxjs';
import {
  LeadOrderStatus,
  OrderStatusChangedEvent,
  orderStatusToken,
} from '@app/common';
import { NotificationModule } from './notification.module';
import { OrderSmsController } from './order-sms.controller';
import { OrderStatusLinkService } from './order-status-link.service';
import { smsParts, toGsmText } from './sms/sms-text';

const URL = 'https://elchimarket.uz/buyurtma/holat';
const ON = {
  ORDER_STATUS_URL: URL,
  ORDER_STATUS_SECRET: 'be137-sinov-kaliti-0123456789-abcdef',
};

describe('BE-137: buyurtma holati havolasi mijoz SMS ida', () => {
  const event = (
    status: LeadOrderStatus,
    leadId: string | null = '7001',
  ): OrderStatusChangedEvent =>
    ({
      eventId: 'e-1',
      orderId: '1284',
      orderNumber: 'L-1284',
      leadId,
      status,
      previousStatus: LeadOrderStatus.CONFIRMED,
      recipient: { phone: '+998901234567', whereDeliver: 'CENTER' },
      items: [{ name: 'Simsiz quloqchinlar', quantity: 1, salePrice: 262000 }],
      delivery: { mode: 'PARTIAL', cost: 30000 },
      codAmount: 292000,
      parcel: { shipmentId: '1251131', trackingUrl: null },
    }) as unknown as OrderStatusChangedEvent;

  /** Haqiqiy hodisa yo‘li; `SmsAdapter` gacha yetadigan matn. */
  const bodyOf = async (
    settings: Record<string, string>,
    status: LeadOrderStatus,
    leadId?: string | null,
  ): Promise<string> => {
    const create = jest.fn(async () => undefined);
    await new OrderSmsController(
      { create } as never,
      {} as never,
      { send: () => of({ ok: false }) } as never,
      {} as never,
      new OrderStatusLinkService(new ConfigService(settings)),
    ).onOrderStatus(event(status, leadId));
    const [[message]] = create.mock.calls as unknown as [[{ body: string }]];
    return message.body;
  };

  it('sozlanmagan yoki chala sozlama (sukut) — SMS matni avvalgidek', async () => {
    const before = await bodyOf({}, LeadOrderStatus.CONFIRMED);
    expect(before).toMatch(/Buyurtma L-1284\.$/);
    for (const settings of [
      { ORDER_STATUS_URL: URL },
      { ORDER_STATUS_SECRET: ON.ORDER_STATUS_SECRET },
      { ...ON, ORDER_STATUS_URL: '' },
      { ...ON, ORDER_STATUS_URL: 'http://elchimarket.uz/holat' },
      { ...ON, ORDER_STATUS_SECRET: 'qisqa' },
    ] as Array<Record<string, string>>)
      expect(await bodyOf(settings, LeadOrderStatus.CONFIRMED)).toBe(before);
  });

  it('sozlangan — «tasdiqlandi» va «yo‘lda» SMS i oxirida shu arizaning havolasi', async () => {
    const link = `${URL}/${orderStatusToken(new ConfigService<Record<string, string>>(ON) as ConfigService, '7001')}`;
    for (const status of [
      LeadOrderStatus.CONFIRMED,
      LeadOrderStatus.IN_TRANSIT,
    ]) {
      const plain = await bodyOf({}, status);
      const body = await bodyOf(ON, status);
      expect(body).toBe(`${plain} Holati: ${link}`);
      // Eskiz matnni GSM-7 ga keltiradi — havola buzilmaydi, SMS ikki bo‘lakdan oshmaydi
      expect(toGsmText(body)).toContain(link);
      expect(smsParts(toGsmText(body))).toBeLessThanOrEqual(2);
    }
  });

  it('yakuniy holat SMS lari va arizasiz buyurtma — havolasiz', async () => {
    for (const status of [
      LeadOrderStatus.DELIVERED,
      LeadOrderStatus.CANCELLED,
      LeadOrderStatus.RETURN_REQUESTED,
    ])
      expect(await bodyOf(ON, status)).toBe(await bodyOf({}, status));
    expect(await bodyOf(ON, LeadOrderStatus.CONFIRMED, null)).not.toContain(
      URL,
    );
  });

  it('modulda ulangan (controllerda ixtiyoriy — unutilsa havola jim yo‘qolardi)', () => {
    expect(Reflect.getMetadata('providers', NotificationModule)).toContain(
      OrderStatusLinkService,
    );
  });
});
