import { Logger } from '@nestjs/common';
import { throwError } from 'rxjs';
import { RequestContext } from '../context/request-context';
import { RMQ_ATTEMPT_HEADER, ReliableRmqServer } from './reliable-rmq.server';

/** Brokersiz: tasdiq qarorlari (BE-02). Haqiqiy broker bilan — reliable-rmq.integration.spec.ts. */
describe('ReliableRmqServer (BE-02)', () => {
  const make = (maxAttempts?: number) => {
    const server = new ReliableRmqServer(
      { urls: ['amqp://x'], queue: 'q_v2' },
      { maxAttempts, retryDelayMs: 1000 },
    );
    const failing = jest.fn(async () => {
      throw new Error('baza yo‘q');
    });
    server.addHandler('probe.fail', failing as never, true);
    server.addHandler(
      'probe.ok',
      jest.fn(async () => undefined) as never,
      true,
    );
    return { server, failing };
  };
  const channel = () => ({
    ack: jest.fn(),
    nack: jest.fn(),
    sendToQueue: jest.fn(() => true),
    assertQueue: jest.fn(),
  });
  const message = (
    pattern: string,
    opts: { redelivered?: boolean; attempt?: number } = {},
  ) => ({
    content: Buffer.from(JSON.stringify({ pattern, data: { id: 1 } })),
    properties: {
      headers:
        opts.attempt === undefined
          ? {}
          : { [RMQ_ATTEMPT_HEADER]: opts.attempt },
    },
    fields: { redelivered: opts.redelivered ?? false, deliveryTag: 1 },
  });

  it('iste’molchi o‘lib qayta yetkazilgan (redelivered) xabar urinish hisoblanmaydi — DLQ ga emas, qayta urinishga', async () => {
    const { server } = make();
    const ch = channel();
    await server.handleMessage(
      message('probe.fail', { redelivered: true }),
      ch,
    );
    expect(ch.sendToQueue).toHaveBeenCalledWith(
      'q_v2.retry',
      expect.any(Buffer),
      expect.objectContaining({
        persistent: true,
        headers: {
          [RMQ_ATTEMPT_HEADER]: 1,
          // BE-73: qayta urinish shu so‘rov ID si bilan qidiriladi
          'x-request-id': expect.any(String),
        },
      }),
    );
    expect(ch.ack).toHaveBeenCalledTimes(1);
    expect(ch.nack).not.toHaveBeenCalled();
  });

  describe('so‘rov ID si va kirish logi (BE-73)', () => {
    const lines: Array<{ requestId?: string; text: string }> = [];
    const capture = (text: unknown) =>
      lines.push({ requestId: RequestContext.requestId(), text: String(text) });
    beforeEach(() => {
      lines.length = 0;
      jest.spyOn(Logger.prototype, 'log').mockImplementation(capture);
      jest.spyOn(Logger.prototype, 'debug').mockImplementation(capture);
    });
    afterEach(() => jest.restoreAllMocks());

    const request = (cmd: string, headers: Record<string, unknown>) => ({
      content: Buffer.from(
        JSON.stringify({ pattern: { cmd }, data: {}, id: '1' }),
      ),
      properties: { headers, replyTo: 'r', correlationId: 'c' },
      fields: { redelivered: false, deliveryTag: 1 },
    });
    const settled = async (ch: { ack: jest.Mock }) => {
      while (!ch.ack.mock.calls.length)
        await new Promise((resolve) => setImmediate(resolve));
    };

    it('hodisa: handler sarlavhadagi ID bilan ishlaydi, bitta qator log', async () => {
      const { server } = make();
      let seen: string | undefined;
      server.addHandler(
        'probe.trace',
        (async () => {
          seen = RequestContext.requestId();
        }) as never,
        true,
      );
      const event = message('probe.trace');
      event.properties.headers = { 'x-request-id': 'req-7' } as never;
      await server.handleMessage(event, channel());
      expect(seen).toBe('req-7');
      expect(lines).toEqual([
        {
          requestId: 'req-7',
          text: expect.stringMatching(/^Hodisa probe\.trace → ok \(\d+ms\)$/),
        },
      ]);
    });

    it('sarlavhasiz yoki yaroqsiz ID — yangisi beriladi', async () => {
      const { server } = make();
      for (const id of [undefined, 'yomon\nid', 42]) {
        const event = message('probe.ok');
        event.properties.headers = { 'x-request-id': id } as never;
        await server.handleMessage(event, channel());
      }
      for (const { requestId } of lines)
        expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
      expect(new Set(lines.map((l) => l.requestId)).size).toBe(3);
    });

    it('so‘rov: javobda status va kod (xato matnisiz); sog‘liq so‘rovi — debug', async () => {
      const { server } = make();
      server.addHandler('{"cmd":"a.b"}', (async () => ({ ok: 1 })) as never);
      server.addHandler('{"cmd":"a.fail"}', (() =>
        throwError(() => ({
          statusCode: 409,
          errorCode: 'BAND',
          message: 'Mijoz Aziza',
        }))) as never);
      server.addHandler('{"cmd":"system.health"}', (async () => ({})) as never);
      for (const cmd of ['a.b', 'a.fail', 'system.health', 'a.yoq']) {
        const ch = channel();
        await server.handleMessage(request(cmd, { 'x-request-id': cmd }), ch);
        await settled(ch);
      }
      expect(lines.map((l) => [l.requestId, l.text.split(' (')[0]])).toEqual([
        ['a.b', 'RPC a.b → ok'],
        ['a.fail', 'RPC a.fail → 409 BAND'],
        ['system.health', 'RPC system.health → ok'],
        ['a.yoq', 'RPC a.yoq → xato'],
      ]);
      expect(Logger.prototype.debug).toHaveBeenCalledTimes(1);
    });
  });

  it('oxirgi urinish — DLQ (nack, qayta navbatsiz)', async () => {
    const { server } = make();
    const ch = channel();
    await server.handleMessage(message('probe.fail', { attempt: 2 }), ch);
    expect(ch.sendToQueue).not.toHaveBeenCalled();
    expect(ch.nack).toHaveBeenCalledWith(expect.anything(), false, false);
  });

  it('bildirishnoma (maxAttempts 1) — qayta urinishsiz DLQ', async () => {
    const { server } = make(1);
    const ch = channel();
    await server.handleMessage(message('probe.fail'), ch);
    expect(ch.sendToQueue).not.toHaveBeenCalled();
    expect(ch.nack).toHaveBeenCalledWith(expect.anything(), false, false);
  });

  it('kanal yopilgan (ack/nack xato tashlaydi) — jarayon yiqilmaydi', async () => {
    const { server } = make();
    const closed = channel();
    closed.ack.mockImplementation(() => {
      throw new Error('Channel closed');
    });
    closed.nack.mockImplementation(() => {
      throw new Error('Channel closed');
    });
    closed.sendToQueue.mockImplementation(() => {
      throw new Error('Channel closed');
    });
    await expect(
      server.handleMessage(message('probe.ok'), closed),
    ).resolves.toBeUndefined();
    await expect(
      server.handleMessage(message('probe.fail'), closed),
    ).resolves.toBeUndefined();
  });

  it('handleri yo‘q hodisa — tasdiqlanadi (DLQ ga emas)', async () => {
    const { server } = make();
    const ch = channel();
    await server.handleMessage(message('probe.unknown'), ch);
    expect(ch.ack).toHaveBeenCalledTimes(1);
    expect(ch.nack).not.toHaveBeenCalled();
  });

  it('tasdiqli kanal: retry nusxasi broker tasdiqlagach asl xabar tasdiqlanadi; tasdiq xatosi — asl xabar qayta navbatga', async () => {
    const { server } = make();
    const confirmed = {
      ...channel(),
      waitForConfirms: jest.fn(),
      sendToQueue: jest.fn(
        (_q: string, _c: Buffer, _o: unknown, cb: (e: unknown) => void) => {
          cb(null);
          return true;
        },
      ),
    };
    await server.handleMessage(message('probe.fail'), confirmed);
    expect(confirmed.ack).toHaveBeenCalledTimes(1);

    const rejected = {
      ...channel(),
      waitForConfirms: jest.fn(),
      sendToQueue: jest.fn(
        (_q: string, _c: Buffer, _o: unknown, cb: (e: unknown) => void) => {
          cb(new Error('nack'));
          return true;
        },
      ),
    };
    await server.handleMessage(message('probe.fail'), rejected);
    expect(rejected.ack).not.toHaveBeenCalled();
    expect(rejected.nack).toHaveBeenCalledWith(expect.anything(), false, true);
  });
});
