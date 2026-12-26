import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AddressInfo } from 'net';
import { NEVER, of, throwError } from 'rxjs';
import {
  JwtAuthGuard,
  RmqClient,
  SMS_DELIVERY_STATUS_EVENT,
  TransformInterceptor,
} from '@app/common';
import {
  EskizSmsWebhookController,
  parseEskizStatus,
} from './eskiz-sms-webhook.controller';

const SECRET = 'eskiz_callback_secret_0123456789_ab';
const ID = '59bf10a2-aba8-4694-8fd5-0be20102a580';
/** Eskiz hujjatidagi callback misoli. */
const body = {
  request_id: ID,
  message_id: '4385062',
  user_sms_id: 'vash_ID_zdes',
  country: 'UZ',
  phone_number: '998991234567',
  sms_count: '1',
  status: 'DELIVRD',
  status_date: '2021-04-02 00:39:36',
};

describe('EskizSmsWebhookController (BE-71)', () => {
  let app: INestApplication;
  let url: string;
  let secret: string | undefined;
  let warn: jest.SpyInstance;
  const notifications = { emit: jest.fn() };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        JwtModule.register({ secret: 'be71-test-secret' }),
        // chegara 1 — webhook undan tashqarida ekani ko‘rinsin
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1 }]),
      ],
      controllers: [EskizSmsWebhookController],
      providers: [
        { provide: RmqClient.NOTIFICATION, useValue: notifications },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              key === 'ESKIZ_CALLBACK_SECRET' ? secret : undefined,
          },
        },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/webhooks/sms/eskiz`;
  });
  beforeEach(() => {
    secret = SECRET;
    notifications.emit.mockReset().mockReturnValue(of(undefined));
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => app.close());

  const post = (payload: BodyInit, key = SECRET, type?: string) =>
    fetch(`${url}/${key}`, {
      method: 'POST',
      headers: type ? { 'content-type': type } : {},
      body: payload,
    });
  const json = (payload: unknown, key?: string) =>
    post(JSON.stringify(payload), key, 'application/json');

  it('holat navbatga yoziladi — faqat ID, holat va vaqt (telefon yo‘q)', async () => {
    const response = await json(body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
    expect(notifications.emit.mock.calls).toEqual([
      [
        SMS_DELIVERY_STATUS_EVENT,
        {
          provider: 'eskiz',
          messageId: ID,
          status: 'DELIVRD',
          receivedAt: expect.any(String),
        },
      ],
    ]);
  });

  it('form shakli ham qabul qilinadi; IP chegarasi to‘smaydi', async () => {
    for (let i = 0; i < 3; i += 1)
      expect((await post(new URLSearchParams(body))).status).toBe(200);
    expect(notifications.emit).toHaveBeenCalledTimes(3);
  });

  it('sir noto‘g‘ri, sozlanmagan yoki qisqa — 401, navbatga hech narsa tushmaydi', async () => {
    expect((await json(body, `${SECRET}x`)).status).toBe(401);
    secret = undefined;
    expect((await json(body)).status).toBe(401);
    expect((await json(body, 'undefined')).status).toBe(401);
    secret = 'qisqa';
    expect((await json(body, 'qisqa')).status).toBe(401);
    expect(notifications.emit).not.toHaveBeenCalled();
  });

  it('tushunarsiz tana — 200 va ogohlantirish (Eskiz shakli o‘zgarsa logda ko‘rinsin)', async () => {
    for (const payload of [
      {},
      [],
      { ...body, request_id: undefined },
      { ...body, request_id: "1' OR 1=1" },
      { ...body, status: { a: 1 } },
      { ...body, status: 'x'.repeat(31) },
    ])
      expect((await json(payload)).status).toBe(200);
    expect(notifications.emit).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(6);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('998991234567');
  });

  it('navbatga yozilmadi — 503', async () => {
    notifications.emit.mockReturnValue(throwError(() => new Error('uzildi')));
    expect((await json(body)).status).toBe(503);
  });

  it('RabbitMQ javob bermasa 5 s da 503', async () => {
    notifications.emit.mockReturnValue(NEVER);
    expect((await json(body)).status).toBe(503);
  }, 10_000);

  it('parseEskizStatus: holat katta harfda', () => {
    expect(
      parseEskizStatus(
        { request_id: ID, status: ' undeliv ' },
        new Date('2026-12-22T10:00:00Z'),
      ),
    ).toEqual({
      provider: 'eskiz',
      messageId: ID,
      status: 'UNDELIV',
      receivedAt: '2026-12-22T10:00:00.000Z',
    });
    expect(
      parseEskizStatus({ request_id: 4385062, status: 'DELIVRD' })?.messageId,
    ).toBe('4385062');
    expect(parseEskizStatus(null)).toBeNull();
  });
});
