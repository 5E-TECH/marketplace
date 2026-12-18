import { NEVER, of, throwError } from 'rxjs';
import {
  emitWithin,
  NotificationOutboxRelay,
  OutboxMessage,
  outboxEventTableSql,
  recordOutboxEvent,
} from './outbox-sql';
import { OutboxPermanentError, OutboxService } from './outbox.service';

class TestRelay extends NotificationOutboxRelay {
  constructor(notifications: unknown) {
    super(
      {} as OutboxService,
      notifications as never,
      new Set(['price.decision.orange']),
    );
  }
}

const event = (eventType: string): OutboxMessage => ({
  id: '1',
  aggregateType: 'product',
  aggregateId: '30',
  eventType,
  payload: { eventId: 'price-decision:1' },
  createdAt: new Date(),
});

describe('BE-68 outbox yordamchilari', () => {
  it('jadval SQL i sxema nomi bilan; noto‘g‘ri nom — xato (SQL inyeksiya yo‘q)', () => {
    const [table, index] = outboxEventTableSql('finance');
    expect(table).toContain('CREATE TABLE "finance"."outbox_event"');
    expect(table).toContain('"pk_finance_outbox_event"');
    expect(index).toContain('"idx_finance_outbox_event_status_created"');
    expect(() => outboxEventTableSql('finance"; DROP')).toThrow();
  });

  it('har hodisada eventId: berilgani saqlanadi, yo‘q bo‘lsa — UUID', async () => {
    const query = jest.fn(async () => [{ id: '7' }]);
    const m = { query } as never;
    await expect(
      recordOutboxEvent(m, 'catalog', {
        aggregateType: 'product',
        aggregateId: '30',
        eventType: 'price.decision.orange',
        payload: { eventId: 'price-decision:5', price: 1 },
      }),
    ).resolves.toEqual({ id: '7', eventId: 'price-decision:5' });
    const made = await recordOutboxEvent(m, 'finance', {
      aggregateType: 'withdrawal_request',
      aggregateId: 'x'.repeat(150),
      eventType: 'finance.withdrawal.failed',
      payload: { withdrawalId: '1' },
    });
    expect(made.eventId).toMatch(/^[0-9a-f-]{36}$/);
    const [sql, params] = query.mock.calls[1] as unknown as [string, unknown[]];
    expect(sql).toContain('"finance"."outbox_event"');
    expect(params[1]).toHaveLength(100);
    expect(JSON.parse(params[3] as string)).toEqual({
      withdrawalId: '1',
      eventId: made.eventId,
    });
  });

  it('emitWithin: broker javob bermasa — vaqt tugashi xatosi (relay osilmaydi)', async () => {
    await expect(
      emitWithin({ emit: () => of(undefined) } as never, 'x', {}),
    ).resolves.toBeUndefined();
    await expect(
      emitWithin({ emit: () => NEVER } as never, 'x', {}, 10),
    ).rejects.toThrow();
    await expect(
      emitWithin(
        { emit: () => throwError(() => new Error('RMQ uzilgan')) } as never,
        'x',
        {},
      ),
    ).rejects.toThrow('RMQ uzilgan');
  });

  it('relay: ruxsat etilgan hodisa notification navbatiga; noma’lum — doimiy xato (FAILED, navbatni to‘smaydi)', async () => {
    const emit = jest.fn(() => of(undefined));
    const relay = new TestRelay({ emit });
    await relay.publish(event('price.decision.orange'));
    expect(emit).toHaveBeenCalledWith('price.decision.orange', {
      eventId: 'price-decision:1',
    });
    await expect(relay.publish(event('noma.lum'))).rejects.toBeInstanceOf(
      OutboxPermanentError,
    );
    expect(emit).toHaveBeenCalledTimes(1);
  });
});
