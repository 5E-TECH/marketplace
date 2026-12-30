import { BadRequestException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  DeliverySourceRow,
  INTEGRATION_DELIVERIES_RPC,
  Role,
  ROLES_KEY,
} from '@app/common';
import { AdminIntegrationDeliveriesController } from './admin-integration-deliveries.controller';

const row = (
  id: string,
  channel: DeliverySourceRow['channel'],
  status: DeliverySourceRow['status'],
  createdAt: string,
  affiliateId: string | null = null,
): DeliverySourceRow => ({
  id,
  channel,
  event: 'e',
  orderId: '1071',
  leadId: null,
  streamCode: null,
  affiliateId,
  recipient: null,
  attempts: 1,
  maxAttempts: 5,
  responseCode: null,
  error: null,
  status,
  nextAttemptAt: null,
  createdAt,
  updatedAt: createdAt,
});

const counts = (p: number, f: number, k: number, s: number) => ({
  PENDING: p,
  FAILED: f,
  SKIPPED: k,
  SENT: s,
});

function setup(lead: jest.Mock, sms: jest.Mock) {
  const identity = jest.fn(() => of([{ id: '77', name: 'Sherzod A.' }]));
  return {
    controller: new AdminIntegrationDeliveriesController(
      { send: lead } as never,
      { send: sms } as never,
      { send: identity } as never,
    ),
    identity,
  };
}

describe('AdminIntegrationDeliveriesController (BE-142, FE-37 §4.2)', () => {
  const leadRows = {
    items: [
      row('POSTBACK:2', 'POSTBACK', 'FAILED', '2026-12-28T09:00:00.000Z', '77'),
      row('CAPI:5', 'CAPI', 'SENT', '2026-12-28T12:00:00.000Z', '77'),
    ],
    counts: counts(0, 1, 0, 1),
  };
  const smsRows = {
    items: [
      row('SMS:9', 'SMS', 'PENDING', '2026-12-28T10:00:00.000Z'),
      row('SMS:8', 'SMS', 'SENT', '2026-12-28T11:00:00.000Z'),
    ],
    counts: counts(1, 0, 3, 1),
  };

  it('rollar: ADMIN, SUPERADMIN', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminIntegrationDeliveriesController),
    ).toEqual([Role.ADMIN, Role.SUPERADMIN]);
  });

  it('ikki manba bir tartibda birlashadi: muammolilar tepada, keyin yangisi; sonlar qo‘shiladi; sotuvchi ismi', async () => {
    const lead = jest.fn(() => of(leadRows));
    const sms = jest.fn(() => of(smsRows));
    const { controller } = setup(lead, sms);
    const r = await controller.deliveries({
      page: 1,
      limit: 3,
      search: 'L-1071',
    });
    expect(lead).toHaveBeenCalledWith(
      { cmd: INTEGRATION_DELIVERIES_RPC.LEAD },
      expect.objectContaining({ ref: '1071', take: 3 }),
    );
    expect(sms).toHaveBeenCalledWith(
      { cmd: INTEGRATION_DELIVERIES_RPC.SMS },
      expect.anything(),
    );
    expect(r.items.map((i) => i.id)).toEqual(['SMS:9', 'POSTBACK:2', 'CAPI:5']);
    expect(r.items[1].sellerName).toBe('Sherzod A.');
    expect(r.items[1]).not.toHaveProperty('affiliateId');
    expect(r.counts).toEqual({
      ALL: 7,
      PENDING: 1,
      FAILED: 1,
      SKIPPED: 3,
      SENT: 2,
    });
    expect(r).toMatchObject({ total: 7, totalPages: 3, unavailable: [] });
  });

  it('2-sahifa va holat filtri: total holat soni', async () => {
    const { controller } = setup(
      jest.fn(() => of(leadRows)),
      jest.fn(() => of(smsRows)),
    );
    const r = await controller.deliveries({ page: 2, limit: 3 });
    expect(r.items.map((i) => i.id)).toEqual(['SMS:8']);
    const sent = await controller.deliveries({
      status: 'SENT',
      page: 1,
      limit: 20,
    });
    expect(sent.total).toBe(2);
  });

  it('kanal SMS — faqat notification so‘raladi; boshqa kanal — faqat lead', async () => {
    const lead = jest.fn(() => of(leadRows));
    const sms = jest.fn(() => of(smsRows));
    const { controller } = setup(lead, sms);
    await controller.deliveries({ channel: 'SMS' });
    expect(lead).not.toHaveBeenCalled();
    await controller.deliveries({ channel: 'CAPI' });
    expect(sms).toHaveBeenCalledTimes(1);
  });

  it('bitta manba javob bermasa — qolgani ko‘rinadi, `unavailable` da nomi', async () => {
    const { controller } = setup(
      jest.fn(() => throwError(() => new Error('down'))),
      jest.fn(() => of(smsRows)),
    );
    const r = await controller.deliveries({});
    expect(r.unavailable).toEqual(['LEAD']);
    expect(r.items.map((i) => i.channel)).toEqual(['SMS', 'SMS']);
  });

  it('juda chuqur sahifa — 400, manbalarga so‘rov ketmaydi', async () => {
    const lead = jest.fn();
    const { controller } = setup(lead, jest.fn());
    await expect(
      controller.deliveries({ page: 21, limit: 100 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(lead).not.toHaveBeenCalled();
  });
});
