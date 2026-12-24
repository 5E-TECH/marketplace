import { of } from 'rxjs';
import {
  INBOUND_DISPUTE_ANSWERED_EVENT,
  INBOUND_DISPUTE_OPENED_EVENT,
  LOT_EXPIRY_WARNING_EVENT,
  LOT_RETURN_REJECTED_EVENT,
  LOT_RETURN_REQUESTED_EVENT,
  LOT_RETURN_SCHEDULED_EVENT,
  STORAGE_DAILY_EVENT,
  WHOLESALER_RETURN_ACT_CANCELLED_EVENT,
  WHOLESALER_RETURN_ACT_HANDED_EVENT,
  WHOLESALER_RETURN_ACT_READY_EVENT,
} from '@app/common';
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

  it('BE-25 13-tur, BE-57, BE-58: qabul aktiga e’tiroz, so‘rov qarori, optovikka topshirish akti va muddat ogohlantirishi — notification navbatiga (katalogga emas)', async () => {
    for (const eventType of [
      INBOUND_DISPUTE_OPENED_EVENT,
      INBOUND_DISPUTE_ANSWERED_EVENT,
      LOT_RETURN_SCHEDULED_EVENT,
      LOT_RETURN_REJECTED_EVENT,
      WHOLESALER_RETURN_ACT_READY_EVENT,
      WHOLESALER_RETURN_ACT_HANDED_EVENT,
      WHOLESALER_RETURN_ACT_CANCELLED_EVENT,
      // BE-58: sotuvdan chiqishi yaqin partiya — optovik kabinetiga
      LOT_EXPIRY_WARNING_EVENT,
    ]) {
      const event = {
        eventType,
        payload: { disputeId: '12', number: 'E-000012' },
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
        eventType,
        event.payload,
      );
      expect(catalogClient.emit).not.toHaveBeenCalled();
    }
  });

  it('BE-118: saqlash kuni — faqat moliya navbatiga; klient yo‘q — xato, hodisa PENDING da qoladi', async () => {
    const event = {
      eventType: STORAGE_DAILY_EVENT,
      payload: { eventId: 'storage:15:2027-01-05', wholesalerId: '15' },
    };
    const outbox = {
      relayPending: jest.fn(async (publish) => {
        await publish(event);
        return 1;
      }),
    };
    const client = () => ({ emit: jest.fn(() => of(undefined)) });
    const [catalog, notification, finance] = [client(), client(), client()];
    await new InventoryOutboxRelayService(
      outbox as never,
      catalog as never,
      notification as never,
      finance as never,
    ).relayPending();
    expect(finance.emit).toHaveBeenCalledWith(
      STORAGE_DAILY_EVENT,
      event.payload,
    );
    expect(catalog.emit).not.toHaveBeenCalled();
    expect(notification.emit).not.toHaveBeenCalled();
    await expect(
      new InventoryOutboxRelayService(
        outbox as never,
        catalog as never,
        notification as never,
      ).relayPending(),
    ).rejects.toThrow('finance klienti sozlanmagan');
  });
});
