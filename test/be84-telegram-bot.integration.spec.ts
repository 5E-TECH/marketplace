import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { ConfigService } from '@nestjs/config';
import { Client } from 'pg';
import { from, of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  FraudActionType,
  JwtUser,
  LeadOrderStatus,
  OrderStatusChangedEvent,
  Role,
  TELEGRAM_BOT_RPC,
  TelegramConnectionStatus,
  TelegramDisconnectReason,
  TelegramTopic,
  WholesalerChangeDecision,
  WholesalerChangeKind,
} from '@app/common';
import { TelegramNotificationsController } from '../apps/api-gateway/src/notifications/telegram-notifications.controller';
import { TelegramWebhookController } from '../apps/api-gateway/src/webhooks/telegram-webhook.controller';
import { TelegramAdapter } from '../apps/notification-service/src/adapters/telegram.adapter';
import { CabinetMessagesController } from '../apps/notification-service/src/cabinet-messages.controller';
import { NOTIFICATION_DB } from '../apps/notification-service/src/database';
import { NotificationDelivery } from '../apps/notification-service/src/entities/notification-delivery.entity';
import { Notification } from '../apps/notification-service/src/entities/notification.entity';
import { LeadMessagesController } from '../apps/notification-service/src/lead-messages.controller';
import { NotificationEventsController } from '../apps/notification-service/src/notification-events.controller';
import { NotificationTemplateService } from '../apps/notification-service/src/notification-template.service';
import { NotificationTemplate } from '../apps/notification-service/src/entities/notification-template.entity';
import { NotificationService } from '../apps/notification-service/src/notification.service';
import { OrderSmsController } from '../apps/notification-service/src/order-sms.controller';
import { TelegramBotService } from '../apps/notification-service/src/telegram/telegram-bot.service';
import { TelegramConnectionService } from '../apps/notification-service/src/telegram/telegram-connection.service';
import { TelegramDispatchService } from '../apps/notification-service/src/telegram/telegram-dispatch.service';
import { TelegramWebhookService } from '../apps/notification-service/src/telegram/telegram-webhook.service';
import { TelegramController } from '../apps/notification-service/src/telegram/telegram.controller';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** notification sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const NOTIFICATION_SCHEMA_TEST_LOCK = 2_304_024;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const BOT_TOKEN = 'stub-bot-token';
const WEBHOOK_SECRET = 'stub_webhook_secret_0123456789abcdef';
const CHAT = '700000001';

interface BotCall {
  path: string;
  body: Record<string, unknown>;
}

/** Soxta Bot API: so‘rovlarni yozib oladi, `sendMessage` javobini test belgilaydi. */
class StubBotApi {
  readonly calls: BotCall[] = [];
  /** `sendMessage` javoblari navbati; bo‘sh — muvaffaqiyat. */
  failures: Array<{ status: number; body: unknown }> = [];
  url = '';
  private server: Server;

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) =>
      this.server.listen(0, '127.0.0.1', resolve),
    );
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): Promise<unknown> {
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(resolve));
  }

  reset(): void {
    this.calls.length = 0;
    this.failures = [];
  }

  sent(): Array<{ chat: string; text: string }> {
    return this.calls
      .filter((call) => call.path.endsWith('/sendMessage'))
      .map(({ body }) => ({
        chat: String(body.chat_id),
        text: String(body.text),
      }));
  }

  private async handle(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    let raw = '';
    for await (const chunk of req) raw += String(chunk);
    const path = req.url ?? '';
    this.calls.push({ path, body: JSON.parse(raw || '{}') as never });
    const failure = path.endsWith('/sendMessage')
      ? this.failures.shift()
      : undefined;
    const result = path.endsWith('/getMe')
      ? { id: 1, is_bot: true, username: 'elchi_stub_bot' }
      : true;
    res.writeHead(failure?.status ?? 200, {
      'content-type': 'application/json',
    });
    res.end(JSON.stringify(failure?.body ?? { ok: true, result }));
  }
}

const blocked = {
  status: 403,
  body: {
    ok: false,
    error_code: 403,
    description: 'Forbidden: bot was blocked by the user',
  },
};

/** BE-84 (SOT-10, TZ 6.12): kabinet → bot → chat, xabar, uzish — haqiqiy PostgreSQL va soxta Bot API. */
describeWithPostgres('BE-84 Telegram bot (PostgreSQL)', () => {
  const api = new StubBotApi();
  let env: Record<string, string>;
  let ds: DataSource;
  let schemaLock: Client;
  let orders: OrderSmsController;
  let cabinet: CabinetMessagesController;
  let leads: LeadMessagesController;
  let events: NotificationEventsController;
  let dispatch: TelegramDispatchService;
  let telegram: TelegramNotificationsController;
  let webhook: TelegramWebhookController;

  const config = () =>
    ({ get: (key: string) => env[key] }) as unknown as ConfigService;
  const seller = (sub = '77') => ({ sub, role: Role.AFFILIATE }) as JwtUser;
  const wholesaler = { sub: '501', role: Role.WHOLESALER } as JwtUser;

  const orderEvent = (
    status: LeadOrderStatus,
    over: Partial<OrderStatusChangedEvent> = {},
  ) =>
    ({
      eventId: `e-${status}`,
      orderId: '1284',
      orderNumber: 'L-1284',
      source: 'LANDING',
      affiliateId: '77',
      status,
      recipient: {
        name: 'Dilnoza',
        phone: '+998901234567',
        addressLine: 'Chilonzor 5-mavze, 12-uy',
        whereDeliver: 'CENTER',
        regionSoato: '1730',
        districtSoato: '1730401',
      },
      items: [
        {
          name: 'Simsiz quloqchin <Pro>',
          quantity: 1,
          salePrice: 262000,
          split: { affiliateFee: 65000 },
        },
      ],
      delivery: { mode: 'PARTIAL', cost: 30000 },
      codAmount: 292000,
      parcel: null,
      ...over,
    }) as unknown as OrderStatusChangedEvent;

  /** Telegram → gateway webhooki. */
  const bot = (body: unknown, key = WEBHOOK_SECRET) =>
    webhook.receive({ body } as never, key) as Promise<{ text?: string }>;
  const say = (text: string, chat = CHAT, username = 'ali_savdo') =>
    bot({
      update_id: 1,
      message: {
        chat: { id: Number(chat), type: 'private', username },
        text,
      },
    });
  const tokenOf = (url: string) => new URL(url).searchParams.get('start')!;
  const connect = async (user = seller(), chat = CHAT) => {
    const { url } = await telegram.link(user);
    return say(`/start ${tokenOf(url)}`, chat);
  };
  /** Kutayotgan qayta urinishlar vaqti kelgan deb. */
  const makeDue = () =>
    ds.query(
      `UPDATE notification.telegram_delivery SET next_attempt_at = now() WHERE status = 'PENDING'`,
    );
  const waitSeconds = async () =>
    (
      (await ds.query(
        `SELECT extract(epoch FROM next_attempt_at - now())::float AS wait
           FROM notification.telegram_delivery WHERE status = 'PENDING' ORDER BY notification_id LIMIT 1`,
      )) as Array<{ wait: number }>
    )[0].wait;
  const deliveries = () =>
    ds.query(
      `SELECT status, attempts, last_error AS "lastError" FROM notification.telegram_delivery ORDER BY notification_id`,
    ) as Promise<
      Array<{ status: string; attempts: number; lastError: string | null }>
    >;

  beforeAll(async () => {
    if (!new URL(testDatabaseUrl!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    schemaLock = new Client({ connectionString: testDatabaseUrl });
    await schemaLock.connect();
    await schemaLock.query('SELECT pg_advisory_lock($1)', [
      NOTIFICATION_SCHEMA_TEST_LOCK,
    ]);
    await schemaLock.query('DROP SCHEMA IF EXISTS notification CASCADE');
    await schemaLock.query('CREATE SCHEMA notification');
    ds = await new DataSource({
      type: 'postgres',
      url: testDatabaseUrl,
      schema: 'notification',
      entities: NOTIFICATION_DB.entities,
      migrations: NOTIFICATION_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    await api.start();
    env = {
      TELEGRAM_BOT_TOKEN: BOT_TOKEN,
      TELEGRAM_API_URL: api.url,
      TELEGRAM_WEBHOOK_URL: 'https://api.test.uz/api/v1/webhooks/telegram',
      TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    };
  }, 120_000);

  beforeEach(async () => {
    api.reset();
    await ds.query(
      'TRUNCATE notification.telegram_connection, notification.telegram_delivery, notification.notification_delivery, notification.notification, notification.processed_event CASCADE',
    );
    const notifications = new NotificationService(
      ds.getRepository(Notification),
      ds.getRepository(NotificationDelivery),
      [],
    );
    orders = new OrderSmsController(
      notifications,
      {} as never,
      { send: () => of({ ok: true, districtName: 'Qo‘qon shahri' }) } as never,
      { send: () => of({ id: '77', phone: '+998907776655' }) } as never,
    );
    cabinet = new CabinetMessagesController(
      notifications,
      {
        send: () =>
          of({ id: '15', name: 'Gadget', phone: null, ownerUserId: '501' }),
      } as never,
      { send: () => of([]) } as never,
      { send: () => of([]) } as never,
    );
    leads = new LeadMessagesController(notifications, config(), {
      send: () => of([]),
    } as never);
    events = new NotificationEventsController(
      notifications,
      new NotificationTemplateService(ds.getRepository(NotificationTemplate)),
      { send: () => of([]) } as never,
    );
    const connections = new TelegramConnectionService(ds);
    const service = new TelegramController(
      new TelegramBotService(config(), connections),
    );
    dispatch = new TelegramDispatchService(
      ds,
      config(),
      connections,
      new TelegramAdapter(config()),
    );
    dispatch.paceMs = 0;
    // gateway → notification-service (RMQ o‘rnida to‘g‘ridan-to‘g‘ri)
    const handlers: Record<string, (data: never) => Promise<unknown>> = {
      [TELEGRAM_BOT_RPC.STATUS]: (data) => service.status(data),
      [TELEGRAM_BOT_RPC.LINK]: (data) => service.link(data),
      [TELEGRAM_BOT_RPC.UNLINK]: (data) => service.unlink(data),
      [TELEGRAM_BOT_RPC.SET_TOPIC]: (data) => service.setTopic(data),
      [TELEGRAM_BOT_RPC.UPDATE]: (data) => service.update(data),
    };
    const client = {
      send: (pattern: { cmd: string }, data: unknown) =>
        from(handlers[pattern.cmd](JSON.parse(JSON.stringify(data)) as never)),
    };
    telegram = new TelegramNotificationsController(client as never);
    webhook = new TelegramWebhookController(client as never, config());
  });

  afterAll(async () => {
    await api.stop();
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS notification CASCADE');
      await ds.destroy();
    }
    await schemaLock.query('SELECT pg_advisory_unlock($1)', [
      NOTIFICATION_SCHEMA_TEST_LOCK,
    ]);
    await schemaLock.end();
  });

  it('TC7: kabinetdagi havola → bot → chat bog‘landi; token bazada ochiq saqlanmaydi', async () => {
    await expect(telegram.status(seller())).resolves.toMatchObject({
      available: true,
      status: TelegramConnectionStatus.NOT_LINKED,
      username: null,
    });
    const { url, expiresAt } = await telegram.link(seller());
    expect(url).toMatch(
      /^https:\/\/t\.me\/elchi_stub_bot\?start=[A-Za-z0-9_-]{43}$/,
    );
    const ttl = new Date(expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(9 * 60_000);
    expect(ttl).toBeLessThanOrEqual(10 * 60_000 + 1_000);
    expect(
      JSON.stringify(
        await ds.query('SELECT * FROM notification.telegram_connection'),
      ),
    ).not.toContain(tokenOf(url));

    const reply = await say(`/start ${tokenOf(url)}`);
    expect(reply).toMatchObject({ method: 'sendMessage', chat_id: CHAT });
    expect(reply.text).toMatch(/^Ulandi/);
    await expect(telegram.status(seller())).resolves.toMatchObject({
      status: TelegramConnectionStatus.ACTIVE,
      username: 'ali_savdo',
      disconnectReason: null,
    });
  });

  it('TC2: token qayta ishlatildi — boshqa chatga rad; webhook takrori (o‘sha chat) hech narsani o‘zgartirmaydi', async () => {
    const { url } = await telegram.link(seller());
    const start = `/start ${tokenOf(url)}`;
    await say(start);
    expect((await say(start)).text).toMatch(/allaqachon ulangan/);
    expect((await say(start, '700000002')).text).toMatch(/ishlatilgan/);
    // uzilgandan keyin eski havola qayta ulamaydi
    await telegram.unlink(seller());
    expect((await say(start)).text).toMatch(/ishlatilgan/);
    await expect(telegram.status(seller())).resolves.toMatchObject({
      status: TelegramConnectionStatus.DISCONNECTED,
      disconnectReason: TelegramDisconnectReason.CABINET,
    });
  });

  it('TC2: bitta token ikki chatda bir vaqtda — faqat bittasi ulanadi', async () => {
    const { url } = await telegram.link(seller());
    const start = `/start ${tokenOf(url)}`;
    const replies = await Promise.all(
      ['700000011', '700000012', '700000013'].map((chat) => say(start, chat)),
    );
    expect(replies.filter((r) => /^Ulandi/.test(r.text!))).toHaveLength(1);
    expect(replies.filter((r) => /ishlatilgan/.test(r.text!))).toHaveLength(2);
  });

  it('TC6: eskirgan token ulamaydi; yangi havola eskisini bekor qiladi; begona token — rad', async () => {
    const first = await telegram.link(seller());
    const second = await telegram.link(seller());
    expect((await say(`/start ${tokenOf(first.url)}`)).text).toMatch(
      /eskirgan/,
    );
    await ds.query(
      `UPDATE notification.telegram_connection SET token_expires_at = now() - interval '1 second'`,
    );
    expect((await say(`/start ${tokenOf(second.url)}`)).text).toMatch(
      /eskirgan/,
    );
    expect((await say('/start taxminiy-token')).text).toMatch(/eskirgan/);
    await expect(telegram.status(seller())).resolves.toMatchObject({
      status: TelegramConnectionStatus.NOT_LINKED,
    });
  });

  it('TC1/TC5/TC8: ulangan sotuvchiga yangi sotuv va yetkazildi — mijoz ismi, raqami va manzilisiz', async () => {
    await connect();
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.CONFIRMED));
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.DELIVERED));
    await dispatch.tick();
    // bir foydalanuvchi xabarlari tartib bilan; HTML belgilar zararsiz
    expect(api.sent()).toEqual([
      {
        chat: CHAT,
        text: '<b>Yangi sotuv</b>\nL-1284 · Simsiz quloqchin &lt;Pro&gt; ×1. Sotuvchi haqi: 65 000 so‘m',
      },
      {
        chat: CHAT,
        text: '<b>Yetkazildi</b>\nL-1284 · Simsiz quloqchin &lt;Pro&gt; ×1. Sotuvchi haqi: 65 000 so‘m',
      },
    ]);
    expect(JSON.stringify(api.sent())).not.toMatch(
      /998|1234567|Chilonzor|Dilnoza/,
    );
    expect((await deliveries()).map((row) => row.status)).toEqual([
      'SENT',
      'SENT',
    ]);
    // BE-127: Telegram jadvallarida mijoz ma’lumoti yo‘q — niqoblash jarayoniga kirmaydi
    const stored = JSON.stringify([
      await ds.query('SELECT * FROM notification.telegram_connection'),
      await ds.query('SELECT * FROM notification.telegram_delivery'),
    ]);
    expect(stored).not.toMatch(/901234567|Chilonzor|Dilnoza/);
  });

  it('TC4: bir hodisa ikki marta, ish ikki marta va ikki nusxada — bitta xabar', async () => {
    await connect();
    const event = orderEvent(LeadOrderStatus.CONFIRMED);
    await Promise.all([
      orders.onOrderStatus(event),
      orders.onOrderStatus(event),
    ]);
    await Promise.all([dispatch.run(), dispatch.run()]);
    await orders.onOrderStatus(event);
    await dispatch.run();
    expect(api.sent()).toHaveLength(1);
  });

  it('TC9: ulanmagan foydalanuvchiga yuborilmaydi; ulanishdan oldingi xabarlar keyin ham ketmaydi', async () => {
    await connect(seller('78'), '700000078');
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.CONFIRMED));
    await dispatch.run();
    expect(api.sent()).toEqual([]);
    expect(await deliveries()).toEqual([]);
    await connect();
    await dispatch.run();
    expect(api.sent()).toEqual([]);
  });

  it('TC3: foydalanuvchi botni blokladi (403) — ulanish «uzildi», keyingi xabar yuborilmaydi', async () => {
    await connect();
    api.failures = [blocked];
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.CONFIRMED));
    await dispatch.run();
    await expect(telegram.status(seller())).resolves.toMatchObject({
      status: TelegramConnectionStatus.DISCONNECTED,
      disconnectReason: TelegramDisconnectReason.BLOCKED,
      username: null,
    });
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.DELIVERED));
    await makeDue();
    await dispatch.run();
    expect(api.sent()).toHaveLength(1); // faqat bloklangan urinish
    expect(await deliveries()).toEqual([
      {
        status: 'SKIPPED',
        attempts: 1,
        lastError: 'telegram 403: Forbidden: bot was blocked by the user',
      },
    ]);
  });

  it('TC3: Telegram «bloklandi» yangilanishini yuborsa — xabar kutmasdan uziladi', async () => {
    await connect();
    await expect(
      bot({
        update_id: 2,
        my_chat_member: {
          chat: { id: Number(CHAT), type: 'private' },
          new_chat_member: { status: 'kicked' },
        },
      }),
    ).resolves.not.toHaveProperty('text');
    await expect(telegram.status(seller())).resolves.toMatchObject({
      status: TelegramConnectionStatus.DISCONNECTED,
      disconnectReason: TelegramDisconnectReason.BLOCKED,
    });
  });

  it.each([
    ['kabinetdan', () => telegram.unlink(seller())],
    ['botda /stop', () => say('/stop')],
  ])(
    'uzilgan chatga yuborilmaydi (%s) — navbatda kutayotgani ham, qayta ulangandan keyin ham',
    async (_, unlink) => {
      await connect();
      api.failures = [{ status: 502, body: 'bad gateway' }];
      await orders.onOrderStatus(orderEvent(LeadOrderStatus.CONFIRMED));
      await dispatch.run();
      expect(await deliveries()).toMatchObject([{ status: 'PENDING' }]);
      await unlink();
      await orders.onOrderStatus(orderEvent(LeadOrderStatus.DELIVERED));
      await makeDue();
      await connect(); // qayta ulandi — eski navbat baribir ketmaydi
      await dispatch.run();
      expect(api.sent()).toHaveLength(1); // faqat 502 olgan urinish
      expect((await deliveries()).map((row) => row.status)).toEqual([
        'SKIPPED',
      ]);
    },
  );

  it('vaqtinchalik xato — 10 s dan keyin qayta; uzoq uzilishda ham xabar yo‘qolmaydi, 24 soatdan keyin FAILED; token jurnalda yo‘q', async () => {
    await connect();
    api.failures = [{ status: 500, body: { ok: false, error_code: 500 } }];
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.CONFIRMED));
    await dispatch.run();
    expect(await waitSeconds()).toBeGreaterThan(5);
    expect(await waitSeconds()).toBeLessThanOrEqual(10);
    await dispatch.run(); // vaqti kelmagan — yuborilmaydi
    expect(api.sent()).toHaveLength(1);

    env.TELEGRAM_API_URL = 'http://127.0.0.1:1'; // hech kim tinglamaydi
    try {
      for (let i = 0; i < 7; i++) {
        await makeDue();
        await dispatch.run();
      }
    } finally {
      env.TELEGRAM_API_URL = api.url;
    }
    const [waiting] = await deliveries();
    expect(waiting).toMatchObject({ status: 'PENDING', attempts: 8 });
    expect(waiting.lastError).not.toContain(BOT_TOKEN);
    expect(await waitSeconds()).toBeLessThanOrEqual(60);
    await makeDue();
    await dispatch.run(); // uzilish tugadi
    expect(await deliveries()).toMatchObject([{ status: 'SENT' }]);

    api.failures = [{ status: 500, body: { ok: false, error_code: 500 } }];
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.DELIVERED));
    await dispatch.run();
    await ds.query(
      `UPDATE notification.telegram_delivery SET created_at = now() - interval '25 hours' WHERE status = 'PENDING'`,
    );
    await dispatch.run();
    expect((await deliveries()).map((row) => row.status)).toEqual([
      'SENT',
      'FAILED',
    ]);
  });

  it('birinchi xabar xato olsa, keyingisi undan oldin ketmaydi (tartib)', async () => {
    await connect();
    api.failures = [{ status: 500, body: { ok: false, error_code: 500 } }];
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.CONFIRMED));
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.DELIVERED));
    await dispatch.run();
    expect(api.sent()).toHaveLength(1);
    await makeDue();
    await dispatch.run();
    expect(
      api.sent().map((message) => /<b>(.*)<\/b>/.exec(message.text)![1]),
    ).toEqual(['Yangi sotuv', 'Yangi sotuv', 'Yetkazildi']);
  });

  it('429 bitta chatda — faqat o‘sha chat kutadi; ikki chatda — umumiy chegara, boshqa nusxa ham yubormaydi', async () => {
    const flood = (retry: number) => ({
      status: 429,
      body: {
        ok: false,
        error_code: 429,
        description: `Too Many Requests: retry after ${retry}`,
        parameters: { retry_after: retry },
      },
    });
    const sale = (affiliateId: string, orderId: string) =>
      orders.onOrderStatus(
        orderEvent(LeadOrderStatus.CONFIRMED, { affiliateId, orderId }),
      );
    for (const id of ['77', '78', '79'])
      await connect(seller(id), `7000000${id}`);

    api.failures = [flood(300)];
    await sale('77', '1');
    await sale('77', '2');
    await dispatch.run();
    expect(api.sent()).toHaveLength(1); // ikkinchisi ham kutadi
    expect(await waitSeconds()).toBeGreaterThan(290);
    await sale('78', '3');
    await dispatch.run();
    expect(api.sent().at(-1)!.chat).toBe('700000078');
    await expect(telegram.status(seller())).resolves.toMatchObject({
      status: TelegramConnectionStatus.ACTIVE,
    });

    api.failures = [flood(300)];
    await sale('78', '4');
    await dispatch.run();
    const calls = api.sent().length;
    await sale('79', '5');
    const replica = new TelegramDispatchService(
      ds,
      config(),
      new TelegramConnectionService(ds),
      new TelegramAdapter(config()),
    );
    await replica.run();
    expect(api.sent()).toHaveLength(calls);
    await makeDue(); // Telegram aytgan vaqt o‘tdi
    await replica.run();
    expect((await deliveries()).every((row) => row.status === 'SENT')).toBe(
      true,
    );
  });

  it('tur navbatdagi xabar kutayotganda o‘chirilsa — qayta urinish ham ketmaydi', async () => {
    await connect();
    api.failures = [{ status: 500, body: { ok: false, error_code: 500 } }];
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.CONFIRMED));
    await dispatch.run();
    await telegram.setTopic(seller(), TelegramTopic.NEW_SALE, {
      enabled: false,
    });
    await makeDue();
    await dispatch.run();
    expect(api.sent()).toHaveLength(1);
    expect(await deliveries()).toMatchObject([{ status: 'SKIPPED' }]);
  });

  it('tur sozlamasi: o‘chirilgan tur Telegramga ketmaydi (kabinetda bor), yoqilganda eskisi ham ketmaydi; begona rol turi — 404', async () => {
    await connect();
    const muted = await telegram.setTopic(seller(), TelegramTopic.NEW_SALE, {
      enabled: false,
    });
    expect(muted.topics).toContainEqual({
      key: TelegramTopic.NEW_SALE,
      title: 'Yangi sotuv',
      enabled: false,
    });
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.CONFIRMED));
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.DELIVERED));
    await dispatch.run();
    expect(api.sent().map((m) => m.text)).toEqual([
      expect.stringContaining('Yetkazildi'),
    ]);
    const on = await telegram.setTopic(seller(), TelegramTopic.NEW_SALE, {
      enabled: true,
    });
    expect(on.topics.every((topic) => topic.enabled)).toBe(true);
    await dispatch.run();
    expect(api.sent()).toHaveLength(1);
    const [{ count }] = (await ds.query(
      'SELECT count(*)::int AS count FROM notification.notification WHERE user_id = 77',
    )) as Array<{ count: number }>;
    expect(count).toBe(2);
    await expect(
      telegram.setTopic(seller(), TelegramTopic.INBOUND, { enabled: false }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('optovik: to‘lov xabari keladi; bir Telegram ikki kabinetga ulanmaydi, /stop dan keyin o‘sha havola ishlaydi', async () => {
    await connect();
    const { url } = await telegram.link(wholesaler);
    const start = `/start ${tokenOf(url)}`;
    expect((await say(start)).text).toMatch(/boshqa kabinetga ulangan/);
    await say('/stop');
    expect((await say(start)).text).toMatch(/^Ulandi/);
    await cabinet.onSettlementPaid({
      settlementId: '12',
      number: 'OPT-2026-48',
      wholesalerId: '15',
      amount: 1_250_000,
      periodStart: '2026-11-16',
      periodEnd: '2026-11-22',
    });
    await dispatch.run();
    expect(api.sent()).toEqual([
      {
        chat: CHAT,
        text: '<b>Pul o‘tkazildi</b>\nElchi Market: 2026-11-16 – 2026-11-22 davri uchun 1 250 000 so‘m o‘tkazildi (akt OPT-2026-48).',
      },
    ]);
  });

  it('admin yozgan sabab (mijoz ismi, raqami, manzili bo‘lishi mumkin) Telegramga ketmaydi — kabinetda qoladi', async () => {
    await connect();
    await connect(wholesaler, '700000501');
    const reason =
      'Mijoz Dilnoza Karimova, Chilonzor 5-mavze 12-uy, tel 8-90-123-45-67 shikoyat qildi';
    await leads.onFraudMeasure({
      eventId: 'm-1',
      affiliateId: '77',
      action: FraudActionType.WARN,
      reason,
      streamId: null,
      streamCode: null,
    } as never);
    await cabinet.onWholesalerChangeReviewed({
      requestId: '3',
      wholesalerId: '15',
      ownerUserId: '501',
      kind: WholesalerChangeKind.REQUISITES,
      decision: WholesalerChangeDecision.REJECT,
      note: reason,
    } as never);
    await events.productHidden({
      sellerUserId: '501',
      productId: '42',
      productName: 'Termos',
      shopId: '15',
      reason,
    });
    await dispatch.run();
    // turli foydalanuvchilarga bir vaqtda — tartibi muhim emas
    expect(
      api
        .sent()
        .map((message) => message.text)
        .sort(),
    ).toEqual([
      '<b>Mahsulot yashirildi</b>\nTermos mahsulotingiz ko‘rinishdan olib tashlandi. Sabab — kabinetda.',
      '<b>Ogohlantirish</b>\nSizga ogohlantirish berildi. Sabab — kabinetda.',
      '<b>Rekvizit so‘rovi rad etildi</b>\nRekvizitlarni o‘zgartirish so‘rovingiz rad etildi — avvalgi rekvizitlar amal qiladi. Sabab — kabinetda.',
    ]);
    const cabinetTexts = (await ds.query(
      'SELECT body FROM notification.notification',
    )) as Array<{ body: string }>;
    expect(cabinetTexts.every(({ body }) => body.includes(reason))).toBe(true);
  });

  it('xodim xabari ro‘yxatda yo‘q — ulangan bo‘lsa ham Telegramga ketmaydi', async () => {
    await connect();
    await leads.onCallbackReminder({
      eventId: 'c-1',
      leadId: '15',
      operatorId: '77',
      callbackAt: new Date().toISOString(),
    } as never);
    await dispatch.run();
    expect(api.sent()).toEqual([]);
  });

  it('bot sozlanmagan (sukut): havola 503, hech narsa yuborilmaydi, bazaga ham bormaydi, kabinet xabari yoziladi', async () => {
    await connect();
    await orders.onOrderStatus(orderEvent(LeadOrderStatus.CONFIRMED));
    const saved = env.TELEGRAM_BOT_TOKEN;
    env.TELEGRAM_BOT_TOKEN = '';
    const query = jest.spyOn(ds, 'createQueryRunner');
    try {
      api.reset();
      await dispatch.tick();
      expect(query).not.toHaveBeenCalled();
      const registrar = new TelegramWebhookService(config());
      registrar.onApplicationBootstrap();
      await registrar.register();
      await expect(telegram.link(seller())).rejects.toMatchObject({
        status: 503,
      });
      await expect(telegram.status(seller())).resolves.toMatchObject({
        available: false,
      });
      expect(api.calls).toEqual([]);
    } finally {
      query.mockRestore();
      env.TELEGRAM_BOT_TOKEN = saved;
    }
  });

  it('webhook ro‘yxatdan bir marta o‘tadi: manzil, maxfiy kalit va kerakli yangilanishlar bilan', async () => {
    const registrar = new TelegramWebhookService(config());
    await registrar.register();
    await registrar.register();
    expect(api.calls).toEqual([
      {
        path: `/bot${BOT_TOKEN}/setWebhook`,
        body: {
          url: 'https://api.test.uz/api/v1/webhooks/telegram',
          secret_token: WEBHOOK_SECRET,
          allowed_updates: ['message', 'my_chat_member'],
        },
      },
    ]);
  });
});
