import { AffiliateCapiEvent } from '@app/common';
import { capiRequestLog, buildCapiEvent } from './capi.service';
import {
  appendAttempt,
  capBody,
  DELIVERY_LOG_RULES,
  deliveryDetail,
  isDeliveryId,
  journalPaging,
} from './delivery-journal';

describe('BE-25 / FE-28: jurnal yordamchilari', () => {
  it('urinish raqami davom etadi («Qayta yuborish»dan keyin ham), oxirgi 20 tasi qoladi', () => {
    let log = appendAttempt([], {
      at: '2027-01-14T09:40:00.000Z',
      responseCode: 503,
      error: 'HTTP 503',
    });
    expect(log).toEqual([
      {
        number: 1,
        at: '2027-01-14T09:40:00.000Z',
        responseCode: 503,
        error: 'HTTP 503',
      },
    ]);
    for (let i = 0; i < 24; i++)
      log = appendAttempt(log, { at: 'x', responseCode: null, error: null });
    expect(log).toHaveLength(DELIVERY_LOG_RULES.maxAttemptLog);
    expect(log[0].number).toBe(6);
    expect(log.at(-1)!.number).toBe(25);
    // eski (raqamsiz) yozuv bo‘lsa ham buzilmaydi
    expect(
      appendAttempt(null, { at: 'x', responseCode: 200, error: null }),
    ).toHaveLength(1);
  });

  it('javob boshi: 1 KB gacha, NUL belgisiz, kesilgan ko‘p baytli belgi tashlanadi; bo‘sh — null', () => {
    expect(capBody(null)).toBeNull();
    expect(capBody('')).toBeNull();
    expect(capBody(Buffer.alloc(0))).toBeNull();
    expect(capBody('OK\u0000')).toBe('OK');
    const long = capBody('a'.repeat(5000))!;
    expect(Buffer.byteLength(long)).toBe(1024);
    // 1023 bayt + «o‘» dagi ‘ (3 bayt) — chegaradan o‘tadi, yarim belgi qolmaydi
    const cut = capBody(`${'a'.repeat(1023)}‘xyz`)!;
    expect(cut).toBe('a'.repeat(1023));
  });

  it('tafsilot: sarlavha nomlari odatiy ko‘rinishda; urinishsiz qatorda javob yo‘q', () => {
    expect(
      deliveryDetail({
        attempts: 1,
        responseCode: 200,
        responseBody: 'OK',
        attemptLog: [
          {
            number: 1,
            at: '2027-01-14T09:40:00.000Z',
            responseCode: 200,
            error: null,
          },
        ],
        request: {
          method: 'GET',
          url: 'https://t.example.com/pb?s=lead',
          headers: {
            'user-agent': 'Elchi-Postback/1.0',
            'x-elchi-timestamp': '1799999999',
            'x-elchi-signature': 'sha256=abc',
          },
          body: null,
        },
      }),
    ).toEqual({
      attempts: [
        {
          number: 1,
          at: '2027-01-14T09:40:00.000Z',
          responseCode: 200,
          error: null,
        },
      ],
      request: {
        method: 'GET',
        url: 'https://t.example.com/pb?s=lead',
        headers: {
          'User-Agent': 'Elchi-Postback/1.0',
          'X-Elchi-Timestamp': '1799999999',
          'X-Elchi-Signature': 'sha256=abc',
        },
        body: null,
      },
      response: { status: 200, body: 'OK' },
    });
    expect(
      deliveryDetail({
        attempts: 0,
        responseCode: null,
        responseBody: null,
        attemptLog: [],
        request: null,
      }),
    ).toEqual({ attempts: [], request: null, response: null });
  });

  it('sahifalash va ID tekshiruvi', () => {
    expect(journalPaging({})).toEqual({ page: 1, limit: 20 });
    expect(journalPaging({ page: 0, limit: 500 })).toEqual({
      page: 1,
      limit: 100,
    });
    expect(isDeliveryId('12')).toBe(true);
    for (const bad of [
      '0',
      '-1',
      'abc',
      '1; DROP',
      '',
      undefined,
      '12345678901234567890',
    ])
      expect(isDeliveryId(bad)).toBe(false);
  });

  it('CAPI so‘rovi jurnalda: token yo‘q, mijoz IP si yashirilgan, telefon faqat xesh', () => {
    const event = buildCapiEvent({
      event: AffiliateCapiEvent.LEAD,
      leadId: '7001',
      orderId: null,
      productId: '501',
      quantity: 1,
      eventTime: new Date('2027-01-14T09:32:00.000Z'),
      sourceUrl: 'https://land.example.uz/k7Qm2x',
      ip: '203.0.113.7',
      userAgent: 'Mozilla/5.0',
      fbp: null,
      fbc: undefined,
      phoneE164: '+998901234567',
      sendPhone: true,
      value: null,
    });
    const log = capiRequestLog('https://graph.facebook.com/v26.0/1/events', {
      data: [event],
      access_token: 'EAAtoken-secret',
      test_event_code: 'TEST1',
    });
    expect(log.method).toBe('POST');
    expect(log.headers).toEqual({ 'content-type': 'application/json' });
    expect(log.body).not.toContain('EAAtoken-secret');
    expect(log.body).not.toContain('access_token');
    expect(log.body).not.toContain('203.0.113.7');
    expect(log.body).not.toContain('998901234567');
    const parsed = JSON.parse(log.body!) as {
      data: Array<{ user_data: Record<string, unknown> }>;
      test_event_code: string;
    };
    expect(parsed.data[0].user_data).toMatchObject({
      client_ip_address: '***',
      client_user_agent: 'Mozilla/5.0',
      ph: [expect.stringMatching(/^[0-9a-f]{64}$/)],
    });
    expect(parsed.test_event_code).toBe('TEST1');
  });
});
