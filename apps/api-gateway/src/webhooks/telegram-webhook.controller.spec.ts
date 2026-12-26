import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AddressInfo } from 'net';
import { of, throwError } from 'rxjs';
import {
  JwtAuthGuard,
  RmqClient,
  TELEGRAM_BOT_RPC,
  TransformInterceptor,
} from '@app/common';
import {
  parseTelegramUpdate,
  TelegramWebhookController,
} from './telegram-webhook.controller';

const SECRET = 'telegram_webhook_secret_0123456789';
const chat = { id: 700000001, type: 'private', username: 'ali_savdo' };

describe('TelegramWebhookController (BE-84)', () => {
  let app: INestApplication;
  let url: string;
  let secret: string | undefined;
  const notifications = { send: jest.fn() };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        JwtModule.register({ secret: 'be84-test-secret' }),
        // chegara 1 — webhook undan tashqarida ekani ko‘rinsin
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1 }]),
      ],
      controllers: [TelegramWebhookController],
      providers: [
        { provide: RmqClient.NOTIFICATION, useValue: notifications },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              key === 'TELEGRAM_WEBHOOK_SECRET' ? secret : undefined,
          },
        },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/webhooks/telegram`;
  });

  afterAll(() => app.close());

  beforeEach(() => {
    secret = SECRET;
    notifications.send.mockReset().mockReturnValue(of({ text: 'Ulandi' }));
  });

  const post = async (body: unknown, key: string | null = SECRET) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(key === null ? {} : { 'x-telegram-bot-api-secret-token': key }),
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const start = {
    update_id: 1,
    message: {
      message_id: 5,
      date: 1,
      from: { id: 700000001, first_name: 'Ali', phone: 'x' },
      chat: { ...chat, first_name: 'Ali' },
      text: '/start tok_en-1',
    },
  };

  it('kalit yo‘q, noto‘g‘ri yoki serverda sozlanmagan — 401, navbatga hech narsa', async () => {
    expect((await post(start, null)).status).toBe(401);
    expect((await post(start, `${SECRET}x`)).status).toBe(401);
    secret = '';
    expect((await post(start, '')).status).toBe(401);
    secret = undefined;
    expect((await post(start)).status).toBe(401);
    expect(notifications.send).not.toHaveBeenCalled();
  });

  it('to‘g‘ri kalit — faqat kerakli maydonlar navbatga, javob Telegram shaklida (qobiqsiz)', async () => {
    await expect(post(start)).resolves.toEqual({
      status: 200,
      body: { method: 'sendMessage', chat_id: '700000001', text: 'Ulandi' },
    });
    expect(notifications.send).toHaveBeenCalledWith(
      { cmd: TELEGRAM_BOT_RPC.UPDATE },
      {
        kind: 'START',
        chatId: '700000001',
        token: 'tok_en-1',
        username: 'ali_savdo',
      },
    );
  });

  it('javob matni yo‘q yoki yangilanish keraksiz — { ok: true }', async () => {
    notifications.send.mockReturnValue(of({ text: null }));
    await expect(post(start)).resolves.toEqual({
      status: 200,
      body: { ok: true },
    });
    notifications.send.mockClear();
    await expect(
      post({ update_id: 2, edited_message: {} }),
    ).resolves.toMatchObject({ status: 200 });
    expect(notifications.send).not.toHaveBeenCalled();
  });

  it('notification-service xatosi — 5xx: Telegram qayta yuboradi', async () => {
    notifications.send.mockReturnValue(
      throwError(() => new Error('baza yo‘q')),
    );
    expect((await post(start)).status).toBe(500);
  });
});

describe('parseTelegramUpdate', () => {
  const message = (text: unknown, over = {}) =>
    parseTelegramUpdate({ message: { chat: { ...chat, ...over }, text } });

  it('buyruqlar', () => {
    expect(message('/start')).toMatchObject({ kind: 'START', token: null });
    expect(message('/start@elchi_bot abc')).toMatchObject({
      kind: 'START',
      token: 'abc',
    });
    expect(message('/start abc$%')).toMatchObject({ token: null });
    expect(message(`/start ${'a'.repeat(65)}`)).toMatchObject({ token: null });
    expect(message('/STOP ')).toMatchObject({ kind: 'STOP' });
    expect(message('salom')).toMatchObject({ kind: 'OTHER' });
    expect(message(undefined)).toMatchObject({ kind: 'OTHER' });
  });

  it('guruh, kanal, noto‘g‘ri chat va bo‘sh tana — e’tiborsiz', () => {
    expect(message('/start abc', { id: -100, type: 'supergroup' })).toBeNull();
    expect(message('/start abc', { type: 'group' })).toBeNull();
    expect(message('/start abc', { id: '1; DROP' })).toBeNull();
    for (const body of [undefined, null, 'x', [], {}, { message: null }])
      expect(parseTelegramUpdate(body)).toBeNull();
  });

  it('botni bloklash — BLOCKED; qayta ochish — e’tiborsiz', () => {
    const member = (status: string) =>
      parseTelegramUpdate({
        my_chat_member: { chat, new_chat_member: { status } },
      });
    expect(member('kicked')).toMatchObject({
      kind: 'BLOCKED',
      chatId: '700000001',
    });
    expect(member('member')).toBeNull();
  });
});
