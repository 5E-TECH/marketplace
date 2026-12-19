import { ConfigService } from '@nestjs/config';
import { of, throwError } from 'rxjs';
import { FraudActionType, FraudMeasureEvent } from '@app/common';
import { NotificationChannel } from './entities/notification-delivery.entity';
import {
  LEAD_MESSAGE_CONSUMERS,
  LeadMessagesController,
} from './lead-messages.controller';

describe('BE-66 LeadMessagesController', () => {
  const measure = (over: Partial<FraudMeasureEvent> = {}) =>
    ({
      eventId: 'e-1',
      incidentId: '12',
      affiliateId: '42',
      streamId: '9',
      streamCode: 'k7Qm2x',
      action: FraudActionType.STOP_STREAM,
      reason: 'Aldovli reklama',
      at: '2026-12-18T09:00:00.000Z',
      ...over,
    }) as FraudMeasureEvent;

  const setup = (flag?: string, phone: unknown = '+998901234567') => {
    const notifications = {
      createOnce: jest.fn(
        async (_event: unknown, _inputs: Array<Record<string, unknown>>) => [
          { id: '1' },
        ],
      ),
    };
    const identity = {
      send: jest.fn(() =>
        phone instanceof Error ? throwError(() => phone) : of({ phone }),
      ),
    };
    const controller = new LeadMessagesController(
      notifications as never,
      new ConfigService(flag === undefined ? {} : { FRAUD_MEASURE_SMS: flag }),
      identity as never,
    );
    return { controller, notifications, identity };
  };

  it('TC1/TC6: chora — sotuvchiga kabinet xabari; SMS sukutda o‘chiq', async () => {
    const { controller, notifications, identity } = setup();
    await controller.onFraudMeasure(measure());
    expect(identity.send).not.toHaveBeenCalled();
    expect(notifications.createOnce).toHaveBeenCalledWith(
      { consumer: LEAD_MESSAGE_CONSUMERS.FRAUD_MEASURE, eventId: 'e-1' },
      [
        expect.objectContaining({
          recipient: { userId: '42', channels: [] },
          type: 'fraud_measure',
          title: 'Sahifa to‘xtatildi',
          body: expect.stringContaining('Sabab: Aldovli reklama'),
          data: {
            action: FraudActionType.STOP_STREAM,
            streamId: '9',
            streamCode: 'k7Qm2x',
          },
        }),
      ],
    );
  });

  it('TC4: FRAUD_MEASURE_SMS=on va bloklash — kirish raqamiga alohida SMS xabari (user_id siz)', async () => {
    const { controller, notifications, identity } = setup('on');
    await controller.onFraudMeasure(
      measure({ action: FraudActionType.BLOCK_AFFILIATE, streamId: null }),
    );
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.user.admin-get' },
      { userId: '42' },
    );
    const [, inputs] = notifications.createOnce.mock.calls[0];
    expect(inputs).toHaveLength(2);
    expect(inputs[1]).toMatchObject({
      recipient: {
        userId: null,
        phone: '+998901234567',
        channels: [NotificationChannel.SMS],
      },
      type: 'fraud_measure_sms',
      data: { affiliateId: '42', action: FraudActionType.BLOCK_AFFILIATE },
    });
    expect(String(inputs[1].body)).not.toContain('Aldovli');
  });

  it('SMS yoqilgan bo‘lsa ham ogohlantirishga SMS yo‘q; raqam olinmasa — faqat kabinet', async () => {
    const warn = setup('on');
    await warn.controller.onFraudMeasure(
      measure({ action: FraudActionType.WARN }),
    );
    expect(warn.identity.send).not.toHaveBeenCalled();
    expect(warn.notifications.createOnce.mock.calls[0][1]).toHaveLength(1);

    const down = setup('true', new Error('identity timeout'));
    await down.controller.onFraudMeasure(measure());
    expect(down.notifications.createOnce.mock.calls[0][1]).toHaveLength(1);

    const badPhone = setup('on', '901234567');
    await badPhone.controller.onFraudMeasure(measure());
    expect(badPhone.notifications.createOnce.mock.calls[0][1]).toHaveLength(1);
  });

  it('noto‘g‘ri hodisa — xabar yaratilmaydi (tashlanadi)', async () => {
    const { controller, notifications } = setup('on');
    await controller.onFraudMeasure(measure({ eventId: '' }));
    await controller.onFraudMeasure(measure({ affiliateId: 'abc' }));
    await controller.onFraudMeasure(
      measure({ action: FraudActionType.HOLD_FEE }),
    );
    await controller.onFraudMeasure(undefined as never);
    await controller.onCallbackReminder({
      eventId: 'r-1',
      leadId: '1277',
      operatorId: null as never,
      callbackAt: '2026-12-18T09:05:00.000Z',
    });
    expect(notifications.createOnce).not.toHaveBeenCalled();
  });

  it('TC3: qayta qo‘ng‘iroq eslatmasi — operatorga panel xabari, bir marta (eventId)', async () => {
    const { controller, notifications } = setup();
    await controller.onCallbackReminder({
      eventId: 'r-1',
      leadId: '1277',
      operatorId: '41',
      callbackAt: '2026-12-18T09:05:00.000Z',
    });
    expect(notifications.createOnce).toHaveBeenCalledWith(
      { consumer: LEAD_MESSAGE_CONSUMERS.CALLBACK_REMINDER, eventId: 'r-1' },
      [
        expect.objectContaining({
          recipient: { userId: '41', channels: [] },
          type: 'lead_callback_reminder',
          title: 'Qayta qo‘ng‘iroq vaqti yaqin',
          body: expect.stringContaining('Lid #1277'),
          data: { leadId: '1277', callbackAt: '2026-12-18T09:05:00.000Z' },
        }),
      ],
    );
  });

  describe('BE-65 fraud.fee.overdue', () => {
    const overdue = {
      eventId: 'ov-1',
      mode: 'REMIND',
      maxDays: 30,
      holds: [
        {
          leadId: '1277',
          affiliateId: '42',
          incidentId: '7',
          heldAt: '2026-11-01T00:00:00.000Z',
          days: 31,
        },
      ],
      at: '2026-12-02T00:00:00.000Z',
    } as const;
    const admins = (byRole: Record<string, Array<{ id: string }>>) => {
      const notifications = {
        createOnce: jest.fn(
          async (_event: unknown, _inputs: Array<Record<string, unknown>>) => [
            { id: '1' },
          ],
        ),
      };
      const identity = {
        send: jest.fn((_pattern: unknown, data: { role: string }) =>
          of(byRole[data.role] ?? []),
        ),
      };
      const controller = new LeadMessagesController(
        notifications as never,
        new ConfigService({}),
        identity as never,
      );
      return { controller, notifications, identity };
    };

    it('har faol admin va superadminga bitta panel xabari (takror ID — bir marta), eventId bo‘yicha bir marta', async () => {
      const { controller, notifications, identity } = admins({
        ADMIN: [{ id: '3' }, { id: '5' }],
        SUPERADMIN: [{ id: '1' }, { id: '5' }],
      });
      await controller.onFeeOverdue(overdue as never);
      expect(identity.send).toHaveBeenCalledWith(
        { cmd: 'identity.user.active-by-role' },
        { role: 'SUPERADMIN' },
      );
      const [event, inputs] = notifications.createOnce.mock.calls[0];
      expect(event).toEqual({
        consumer: LEAD_MESSAGE_CONSUMERS.FEE_OVERDUE,
        eventId: 'ov-1',
      });
      expect(
        inputs.map((i) => (i.recipient as { userId: string }).userId),
      ).toEqual(['3', '5', '1']);
      expect(inputs[0]).toMatchObject({
        recipient: { userId: '3', channels: [] },
        type: 'fraud_fee_overdue',
        title: 'Ushlangan haq muddati o‘tdi',
        data: { mode: 'REMIND', maxDays: 30, leadIds: ['1277'] },
      });
    });

    it('noto‘g‘ri hodisa yoki faol admin yo‘q — xabar yaratilmaydi', async () => {
      const { controller, notifications, identity } = admins({});
      await controller.onFeeOverdue({ ...overdue, eventId: '' } as never);
      expect(identity.send).not.toHaveBeenCalled();
      await controller.onFeeOverdue(overdue as never);
      expect(notifications.createOnce).not.toHaveBeenCalled();
    });
  });
});
