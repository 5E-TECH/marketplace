import { RmqRecordBuilder } from '@nestjs/microservices';
import { RequestContext } from '../context/request-context';
import {
  attachRequestId,
  outboxPayloadTransformer,
  runInEventContext,
} from '../outbox/outbox-request-id';
import { RequestIdSerializer } from './request-id.serializer';
import { rmqOptions } from './rmq.util';

describe('so‘rov ID si RMQ xabarida (BE-73)', () => {
  const serializer = new RequestIdSerializer();
  const headersOf = (packet: object) =>
    (serializer.serialize(packet).options as { headers?: object } | undefined)
      ?.headers;

  it('rmqOptions — hamma klient shu serializator bilan', () => {
    expect(rmqOptions(['amqp://x'], 'q').options?.serializer).toBeInstanceOf(
      RequestIdSerializer,
    );
  });

  it('joriy kontekstdagi ID sarlavhaga; xabar tanasi o‘zgarmaydi', () => {
    const packet = { pattern: { cmd: 'a' }, data: { x: 1 }, id: '9' };
    RequestContext.run({ requestId: 'r-1' }, () => {
      expect(serializer.serialize(packet)).toEqual({
        ...packet,
        options: { headers: { 'x-request-id': 'r-1' } },
      });
    });
    // kontekstsiz (cron) — sarlavhasiz, avvalgidek
    expect(serializer.serialize(packet)).toEqual(packet);
  });

  it('RmqRecord sozlamalari saqlanadi', () => {
    const data = new RmqRecordBuilder({ x: 1 })
      .setOptions({ priority: 3, headers: { a: '1' } })
      .build();
    const out = RequestContext.run({ requestId: 'r-2' }, () =>
      serializer.serialize({ pattern: 'e', data }),
    );
    expect(out.data).toEqual({ x: 1 });
    expect(out.options).toEqual({
      priority: 3,
      headers: { a: '1', 'x-request-id': 'r-2' },
    });
  });

  it('outbox: ID hodisa bilan saqlanadi va relay boshqa so‘rovda ishlasa ham o‘z so‘rovinikicha ketadi', () => {
    const event = { eventId: 'e1' };
    const stored = RequestContext.run({ requestId: 'yozgan' }, () =>
      outboxPayloadTransformer.to(event),
    );
    expect(stored).toEqual({ eventId: 'e1', _requestId: 'yozgan' });
    expect(event).toEqual({ eventId: 'e1' });

    RequestContext.run({ requestId: 'relay' }, () => {
      const out = serializer.serialize({ pattern: 'e', data: stored });
      // qabul qiluvchi xizmat kalitini ko‘rmaydi — hodisa shartnomasi o‘zgarmagan
      expect(out.data).toEqual({ eventId: 'e1' });
      expect(out.options?.headers).toEqual({ 'x-request-id': 'yozgan' });
      // holat yangilanganda (PROCESSED) asl ID almashmaydi
      expect(attachRequestId(stored)).toBe(stored);
      expect(
        runInEventContext({ payload: stored }, () =>
          RequestContext.requestId(),
        ),
      ).toBe('yozgan');
    });
  });

  it('kontekstsiz yozilgan hodisa, obyekt bo‘lmagan payload va buzilgan ID', () => {
    expect(attachRequestId({ a: 1 })).toEqual({ a: 1 });
    RequestContext.run({ requestId: 'r' }, () => {
      expect(attachRequestId(null)).toBeNull();
      expect(attachRequestId([1])).toEqual([1]);
    });
    const data = { a: 1, _requestId: 'yomon\nqiymat' };
    expect(serializer.serialize({ data }).data).toEqual({ a: 1 });
    expect(headersOf({ data })).toBeUndefined();
  });
});
