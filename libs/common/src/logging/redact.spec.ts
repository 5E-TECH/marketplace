import { describeError, redactText, redactValue } from './redact';

const PHONE = '+998901234567';
/** TC3: qatorda to‘liq raqam qolmagan (`+` bilan ham, usiz ham). */
const FULL_PHONE = /998[\s().-]*(?:\d[\s().-]*){9}/;

describe('redactText (BE-73 log niqobi)', () => {
  it.each([
    [`Mijoz ${PHONE} topilmadi`, 'Mijoz ****4567 topilmadi'],
    ['998901234567', '****4567'],
    ['tel: +998 90 123-45-67.', 'tel: ****4567.'],
    ['+998 (90) 123 45 67 band', '****4567 band'],
    ['GET /x?a=%2B998901234567&b=1', 'GET /x?a=****4567&b=1'],
    ['raqam 90 123 45 67 xato', 'raqam ****4567 xato'],
    ['(90) 123-45-67', '****4567'],
    ['{"phone":"901234567"}', '{"phone":"****4567"}'],
    [
      '{\\"customer_phone\\":\\"901234567\\"}',
      '{\\"customer_phone\\":\\"****4567\\"}',
    ],
    [
      'Key (phone)=(+998901234567) already exists.',
      'Key (phone)=(****4567) already exists.',
    ],
    ['chet el +79161234567', 'chet el ****4567'],
    ['/x?b=%2B998%2090%20123%2045%2067', '/x?b=****4567'],
    ['/x?b=998+90+123+45+67', '/x?b=****4567'],
    [
      '{"phones":["901234567","935554433"]}',
      '{"phones":["****4567","****4433"]}',
    ],
    [`${PHONE}, +998935554433`, '****4567, ****4433'],
  ])('telefon — oxirgi 4 raqam: %s', (input, expected) => {
    expect(redactText(input)).toBe(expected);
    expect(redactText(input)).not.toMatch(FULL_PHONE);
  });

  it.each([
    ['kod 305918', 'kod ******'],
    ['kod: 305918', 'kod: ******'],
    ['{"code":"305918"}', '{"code":"******"}'],
    ['otp=305918', 'otp=******'],
    ['kodi: 305918', 'kodi: ******'],
    ['tasdiqlash kodi 305918', 'tasdiqlash kodi ******'],
    ['{"otpCode":"305918"}', '{"otpCode":"******"}'],
    [
      '305918 — ro‘yxatdan o‘tish kodi. 5 daqiqa amal qiladi.',
      '****** — ro‘yxatdan o‘tish kodi. 5 daqiqa amal qiladi.',
    ],
  ])('SMS kodi yashiriladi: %s', (input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  const TOKEN = 'eyJjIjoiMSIsInUiOiI3In0.abcDEF_-0123456789';
  const RANDOM_32 = 'Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1ub3A';
  it.each([
    [`GET /api/v1/call-recordings/${TOKEN}`, TOKEN],
    [`"https://api.x.uz/api/v1/signed-files/${TOKEN}"`, TOKEN],
    [`Authorization: Bearer ${TOKEN}`, TOKEN],
    [`authorization: Basic bWFya2V0OnBhcm9s`, 'bWFya2V0OnBhcm9s'],
    ['Authorization: Token abcdef123456', 'abcdef123456'],
    ['"authorization":"ApiKey abcdef123456"', 'abcdef123456'],
    ['authorization: Digest username="u", nonce=x', 'username'],
    ['ELCHI_PARTNER_API_KEY=abcdef123', 'abcdef123'],
    ['elchiApiKey: abcdef123', 'abcdef123'],
    ['MINIO_ACCESS_KEY=abcdef123', 'abcdef123'],
    [
      'Config validation error: "CALL_RECORDING_ENCRYPTION_KEY" with value "4f3cab12" fails to match the required pattern: /x/',
      '4f3cab12',
    ],
    ["/api/v1/products?q=To'lqin", 'lqin'],
    [`{"accessToken":"${TOKEN}"}`, TOKEN],
    [`token olindi ${TOKEN} keyin`, TOKEN],
    [`https://elchimarket.uz/buyurtma/tasdiq/${RANDOM_32}`, RANDOM_32],
    ['x-api-key: elk_AbCdEf123456', 'elk_AbCdEf123456'],
    ['kalit elk_AbCdEf1234567890 bekor', 'AbCdEf1234567890'],
    ['Cookie: access_token=abc; refresh_token=def', 'def'],
    ['password=Maxfiy123!', 'Maxfiy123'],
    ['{"temporaryPassword":"aB3-xyz"}', 'aB3-xyz'],
    ['ELCHI_WEBHOOK_SECRET=qwerty-12345', 'qwerty-12345'],
    ['connect amqp://market:s3cr3t@rabbitmq:5672', 's3cr3t'],
    [
      'https://api.telegram.org/bot123456789:AAEhBOweik6ad9r_QXMENQjcrGbqCr4K-bc/sendMessage',
      'AAEhBOweik6ad9r',
    ],
    [
      'PUT /media/a.mp4?X-Amz-Credential=AKIA1/x&X-Amz-Signature=deadbeef01&partNumber=1',
      'deadbeef01',
    ],
    ['karta 8600 1234 5678 9012', '8600 1234'],
    ['{"pinfl":"31234567890123"}', '31234567890123'],
    ['JShShIR 31234567890123 topilmadi', '3123456789'],
    ['aziza@example.com ga ketmadi', 'aziza@'],
    ['{"customerName":"Aziza Karimova","qty":1}', 'Aziza'],
    ['DETAIL:  Failing row contains (1, Aziza, Turkiston 27).', 'Aziza'],
  ])('maxfiy qiymat yashiriladi: %s', (input, secret) => {
    expect(input).toContain(secret);
    expect(redactText(input)).not.toContain(secret);
  });

  it.each([
    'Buyurtma 501: posilka 88123 yaratildi, 262000 so‘m',
    'So‘rov 7: provayder javobi noma’lum — holat so‘raladi',
    'lead.confirmed e2b7c0de-2f43-4a2e-9d0a-5a8d4f5f1c11 (3-urinish), 10000 ms',
    'duplicate key value violates unique constraint "uq_lead_phone"',
    'QueryFailedError: code 23505',
    'connect ECONNREFUSED 127.0.0.1:5672',
    '2026-12-22T17:00:00.123Z cron tugadi',
    'Tuman kodi 1726266, viloyat 1726',
    'Moliya balans tekshiruvi: farq 901234567 so‘m',
    'GET /api/v1/admin/orders?status=NEW&page=2&dateFrom=2026-12-01 → 200 (12ms)',
    'PAYOUT_SECRET_KEY sozlanmagan — to‘lov hodisasi qabul qilinmadi',
    'Elchi’dan QR token olinmadi — vaqt tugadi',
    'at write (/app/dist/apps/api-gateway/src/exports/csv-stream.js:41:5)',
    "Cannot find module '/app/src/exports/report-file.ts'",
  ])('oddiy log o‘zgarmaydi: %s', (line) => {
    expect(redactText(line)).toBe(line);
  });

  it('takror qo‘llash natijani o‘zgartirmaydi', () => {
    const once = redactText(
      `${PHONE} kod 305918 ?search=Aziza password=x1 a@b.uz Bearer abcdef123 /exports/t.k`,
    );
    expect(redactText(once)).toBe(once);
  });

  // Regressiya: `[\\w-]*secret` kabi regex 16 KB li so‘rov manzilida ~50 ms olardi — ochiq `/health` ga shunday so‘rovlar
  // gateway’ni to‘xtatib qo‘yardi (chiziqli variantda ≤ 4 ms). Eng tezi olinadi: CI yuki natijani buzmasin.
  it.each([
    ...['secret', 'password', 'phone', 'token', 'signature', 'cipher'],
    ...['code', 'otp', 'kod', 'cookie', 'authorization', 'apikey', '&phone='],
    ...['a', 'A', '-', '0', '998 ', '998%20', 'x@', 'a:/', 'a.', '"\\', "'"],
    ...['Failing row contains (', '"address":"', ' with value "', '/exports/'],
  ])('uzun begona matnda ham tez: %s', (word) => {
    const url = `GET /health?${word.repeat(16_384 / word.length)}`;
    const times = [1, 2, 3].map(() => {
      const started = process.hrtime.bigint();
      redactText(url);
      return Number(process.hrtime.bigint() - started) / 1e6;
    });
    expect(Math.min(...times)).toBeLessThan(30);
  });
});

describe('redactValue', () => {
  it('maydon nomi va qiymati bo‘yicha; asl obyekt o‘zgarmaydi', () => {
    const input = {
      phoneE164: PHONE,
      contact: { tel: '901234567', customerName: 'Aziza' },
      headers: { authorization: 'Bearer x', 'x-request-id': 'r-1' },
      code: '305918',
      sqlState: { code: '23505' },
      note: `qo‘ng‘iroq ${PHONE}`,
      raw: 998901234567,
      orderId: '501',
      at: new Date('2026-12-22T00:00:00.000Z'),
      list: [PHONE, 1, null],
      phones: ['901234567', 935554433],
      otpCode: '305918',
      [PHONE]: 1,
    };
    expect(redactValue(input)).toEqual({
      phoneE164: '****4567',
      contact: { tel: '****4567', customerName: '[yashirildi]' },
      headers: { authorization: '[yashirildi]', 'x-request-id': 'r-1' },
      code: '******',
      sqlState: { code: '23505' },
      note: 'qo‘ng‘iroq ****4567',
      raw: '****4567',
      orderId: '501',
      at: '2026-12-22T00:00:00.000Z',
      list: ['****4567', 1, null],
      phones: ['****4567', '****4433'],
      otpCode: '******',
      '****4567': 1,
    });
    expect(input.phoneE164).toBe(PHONE);
  });

  it('aylanma havola, chuqurlik, katta ro‘yxat, Buffer va getter xatosi — yiqilmaydi', () => {
    const loop: Record<string, unknown> = { id: 1n };
    loop.self = loop;
    Object.defineProperty(loop, 'bad', {
      enumerable: true,
      get: () => {
        throw new Error('getter');
      },
    });
    expect(redactValue(loop)).toEqual({
      id: '1',
      self: '[takror]',
      bad: '[o‘qilmadi]',
    });
    expect(redactValue(Buffer.from('maxfiy'))).toBe('[Buffer 6 bayt]');
    expect(redactValue(Array(60).fill(0))).toHaveLength(51);
  });

  it('TypeORM xatosi: so‘rov parametrlari (telefon, ism) va `detail` chiqmaydi, texnik maydonlar qoladi', () => {
    const error = Object.assign(new Error('duplicate key value'), {
      name: 'QueryFailedError',
      query: 'INSERT INTO lead …',
      parameters: [PHONE, 'Aziza', 'Turkiston 27'],
      driverError: {
        code: '23505',
        constraint: 'uq_lead',
        detail: `Key (phone)=(${PHONE}) already exists.`,
      },
    });
    const text = JSON.stringify(describeError(error));
    expect(text).not.toMatch(/Aziza|Turkiston|998901234567|INSERT/);
    expect(describeError(error)).toMatchObject({
      name: 'QueryFailedError',
      message: 'duplicate key value',
      details: { code: '23505', constraint: 'uq_lead' },
    });
  });

  it('`cause` va AggregateError sababi saqlanadi', () => {
    const cause = Object.assign(new Error('connect ECONNREFUSED ::1:5432'), {
      code: 'ECONNREFUSED',
    });
    expect(describeError(new Error('fetch failed', { cause })).stack).toContain(
      'sabab: Error: connect ECONNREFUSED ::1:5432',
    );
    expect(
      describeError(new AggregateError([cause, new Error('v4')])).message,
    ).toBe('connect ECONNREFUSED ::1:5432; v4');
  });
});
