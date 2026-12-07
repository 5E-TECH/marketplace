import { of } from 'rxjs';
import { LOT_RETURN_REQUESTED_EVENT } from '@app/common';
import { InventoryOutboxRelayService } from './inventory-outbox-relay.service';

describe('InventoryOutboxRelayService', () => {
  it('PENDING eventni catalog queue’ga yuboradi', async () => {
    const event = {
      eventType: 'inventory.stock_depleted',
      payload: { variantId: '101', status: 'OUT_OF_STOCK' },
    };
    const outbox = {
      relayPending: jest.fn(async (publish) => {
        await publish(event);
        return 1;
      }),
    };
    const catalogClient = {
      emit: jest.fn(() => of(undefined)),
    };
    const relay = new InventoryOutboxRelayService(
      outbox as never,
      catalogClient as never,
    );

    await expect(relay.relayPending()).resolves.toBe(1);
    expect(catalogClient.emit).toHaveBeenCalledWith(
      'inventory.stock_depleted',
      event.payload,
    );
  });

  it('BE-25: partiyani qaytarib olish so‘rovi — notification navbatiga (katalogga emas); klient yo‘q — xato, hodisa PENDING da qoladi', async () => {
    const event = {
      eventType: LOT_RETURN_REQUESTED_EVENT,
      payload: { requestId: '1', number: 'RR-000001' },
    };
    const outbox = {
      relayPending: jest.fn(async (publish) => {
        await publish(event);
        return 1;
      }),
    };
    const catalogClient = { emit: jest.fn(() => of(undefined)) };
    const notificationClient = { emit: jest.fn(() => of(undefined)) };
    await new InventoryOutboxRelayService(
      outbox as never,
      catalogClient as never,
      notificationClient as never,
    ).relayPending();
    expect(notificationClient.emit).toHaveBeenCalledWith(
      LOT_RETURN_REQUESTED_EVENT,
      event.payload,
    );
    expect(catalogClient.emit).not.toHaveBeenCalled();
    await expect(
      new InventoryOutboxRelayService(
        outbox as never,
        catalogClient as never,
      ).relayPending(),
    ).rejects.toThrow('notification klienti sozlanmagan');
  });
});
