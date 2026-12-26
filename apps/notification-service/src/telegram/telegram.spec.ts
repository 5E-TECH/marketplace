import { ConfigService } from '@nestjs/config';
import { TelegramTopic } from '@app/common';
import { TelegramAdapter } from '../adapters/telegram.adapter';
import { SELLER_MESSAGES } from '../order-sms';
import {
  TelegramApiError,
  telegramBotEnabled,
  telegramConfigProblems,
} from './telegram-api';
import { withoutFreeText } from './telegram-text';
import { TELEGRAM_TOPICS, TELEGRAM_TYPE_MAP } from './telegram-topics';

const TOKEN = 'stub-bot-token';
const configOf = (env: Record<string, string>) =>
  ({ get: (key: string) => env[key] }) as unknown as ConfigService;

describe('withoutFreeText', () => {
  it.each([
    [
      'Sizga ogohlantirish berildi. Sabab: Dilnoza, Chilonzor 5, tel-90 123 45 67. Takrorlansa sahifa to‘xtatilishi mumkin.',
      null,
      'Sizga ogohlantirish berildi. Sabab — kabinetda.',
    ],
    [
      'So‘rovingiz rad etildi. Izoh: ko‘p\nqatorli\nmatn',
      null,
      'So‘rovingiz rad etildi. Sabab — kabinetda.',
    ],
    // admin shablonni «Sabab:» siz qayta yozgan
    [
      'Termos yashirildi (Dilnoza shikoyati)',
      'Dilnoza shikoyati',
      'Termos yashirildi ( Sabab — kabinetda.',
    ],
  ])('%s', (body, reason, expected) => {
    expect(withoutFreeText(body, reason)).toBe(expected);
  });

  it('tizim matni o‘zgarmaydi: summa, sana, SKU va seriya', () => {
    for (const text of [
      'Elchi Market: 2026-11-16 – 2026-11-22 davri uchun 1 250 000 so‘m o‘tkazildi (akt OPT-2026-48).',
      '«Vitamin D3» (901234567), partiya PS-000101, seriya 202611001: 40 dona sotuvdan chiqarildi.',
    ])
      expect(withoutFreeText(text, null)).toBe(text);
  });
});

describe('Telegram turlari', () => {
  it('har tur bitta guruhda; hamma guruh ta’riflangan', () => {
    const types = TELEGRAM_TYPE_MAP.map(({ type }) => type);
    expect(new Set(types).size).toBe(types.length);
    expect(Object.keys(TELEGRAM_TOPICS).sort()).toEqual(
      Object.values(TelegramTopic).sort(),
    );
  });

  it('sotuvchi va optovik oladigan tirik xabar turlari — hammasi bor; xodim va mijoz turlari — yo‘q', () => {
    const types = TELEGRAM_TYPE_MAP.map(({ type }) => type);
    expect(types).toEqual(
      expect.arrayContaining([
        ...Object.values(SELLER_MESSAGES).map(({ type }) => type),
        'withdrawal_paid',
        'offer_out_of_stock',
        'fraud_measure',
        'wholesaler_paid',
        'product_hidden',
      ]),
    );
    for (const type of [
      'lead_callback_reminder',
      'order_confirmed',
      'customer_marketing',
      'fraud_measure_sms',
      'broadcast',
      'order_refunded',
      'return_rejected',
    ])
      expect(types).not.toContain(type);
  });
});

describe('telegramBotEnabled', () => {
  const full = {
    TELEGRAM_BOT_TOKEN: TOKEN,
    TELEGRAM_WEBHOOK_URL: 'https://x/api/v1/webhooks/telegram',
    TELEGRAM_WEBHOOK_SECRET: 's'.repeat(32),
  };
  it('uchalasi bo‘lsa yoqiq; bittasi yo‘q yoki bo‘sh — o‘chiq', () => {
    expect(telegramBotEnabled(configOf(full))).toBe(true);
    expect(telegramBotEnabled(configOf({}))).toBe(false);
    for (const key of Object.keys(full))
      expect(telegramBotEnabled(configOf({ ...full, [key]: ' ' }))).toBe(false);
  });

  it('noto‘g‘ri shakl — bot o‘chiq, sozlama nomi aytiladi (qiymati emas)', () => {
    const problems = (over: Record<string, string>) =>
      telegramConfigProblems(configOf({ ...full, ...over }));
    expect(problems({})).toEqual([]);
    // `openssl rand -base64` — Telegram bunday kalitni qabul qilmaydi
    expect(
      problems({ TELEGRAM_WEBHOOK_SECRET: `${'a'.repeat(40)}+/=` }),
    ).toEqual(['TELEGRAM_WEBHOOK_SECRET']);
    expect(problems({ TELEGRAM_WEBHOOK_SECRET: 'qisqa' })).toHaveLength(1);
    expect(
      problems({
        TELEGRAM_WEBHOOK_URL: 'http://x/api/v1/webhooks/telegram',
        TELEGRAM_BOT_TOKEN: 'a/b',
      }),
    ).toEqual(['TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_URL']);
    expect(problems({ TELEGRAM_API_URL: 'http://stub' })).toEqual([]);
    expect(
      problems({ TELEGRAM_API_URL: 'http://stub', NODE_ENV: 'production' }),
    ).toEqual(['TELEGRAM_API_URL']);
  });
});

describe('TelegramAdapter', () => {
  const adapter = new TelegramAdapter(
    configOf({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_API_URL: 'http://stub/' }),
  );
  const message = { recipient: '7', title: 'A & B', body: '<b>x</b>' };
  let fetchMock: jest.SpyInstance;
  beforeEach(() => (fetchMock = jest.spyOn(global, 'fetch')));
  afterEach(() => fetchMock.mockRestore());
  const respond = (status: number, body: unknown) =>
    fetchMock.mockResolvedValue(
      new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status,
      }),
    );
  const failure = async (): Promise<TelegramApiError> => {
    const error: unknown = await adapter.send(message).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TelegramApiError);
    return error as TelegramApiError;
  };

  it('HTML zararsizlantiriladi, uzun matn Telegram chegarasiga sig‘diriladi', async () => {
    respond(200, { ok: true, result: {} });
    await adapter.send({ ...message, body: `<${'a'.repeat(5000)}` });
    const [url, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(url).toBe(`http://stub/bot${TOKEN}/sendMessage`);
    const { text } = JSON.parse(init.body) as { text: string };
    expect(text.startsWith('<b>A &amp; B</b>\n&lt;aaa')).toBe(true);
    expect(text.endsWith('a…')).toBe(true);
    expect(text.length).toBeLessThan(4096);
  });

  it.each([
    [
      403,
      { ok: false, error_code: 403, description: 'Forbidden: x' },
      'BLOCKED',
    ],
    [
      400,
      {
        ok: false,
        error_code: 400,
        description: 'Bad Request: chat not found',
      },
      'BLOCKED',
    ],
    [
      400,
      {
        ok: false,
        error_code: 400,
        description: "Bad Request: can't parse entities",
      },
      'REJECTED',
    ],
    [401, { ok: false, error_code: 401 }, 'UNAVAILABLE'],
    [500, { ok: false, error_code: 500 }, 'UNAVAILABLE'],
    // Telegram emas, oradagi proksi javobi — hamma ulanishni uzib yubormasin
    [403, '<html>Forbidden</html>', 'UNAVAILABLE'],
    [200, '<html>captive portal</html>', 'UNAVAILABLE'],
  ])('HTTP %s %j → %s', async (status, body, kind) => {
    respond(status, body);
    expect((await failure()).kind).toBe(kind);
  });

  it('429 — kutish vaqti bilan', async () => {
    respond(429, {
      ok: false,
      error_code: 429,
      parameters: { retry_after: 12 },
    });
    await expect(failure()).resolves.toMatchObject({
      kind: 'RATE_LIMITED',
      retryAfterSeconds: 12,
    });
  });

  it('tarmoq xatosi matnida token yo‘q', async () => {
    fetchMock.mockRejectedValue(
      new TypeError(`Failed to parse URL from http://stub/bot${TOKEN}/x`),
    );
    const error = await failure();
    expect(error.kind).toBe('UNAVAILABLE');
    expect(`${error.message}${error.stack}`).not.toContain(TOKEN);
  });
});
