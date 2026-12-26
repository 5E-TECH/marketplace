import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  AllExceptionsFilter,
  LEAD_CAPTCHA_TOKEN_MAX,
  LeadErrorCode,
  RmqClient,
} from '@app/common';
import { AddressInfo } from 'net';
import { of, throwError } from 'rxjs';
import { PublicLeadsController } from './public-leads.controller';

const lead = {
  code: 'k7Qm2x',
  name: 'Aziza',
  phone: '+998901234567',
  regionSoato: '1726',
  districtSoato: '1726266',
  addressLine: 'Turkiston ko‘chasi, 27-uy',
  whereDeliver: 'ADDRESS',
  consentVersion: '2026-11-16',
};

/** BE-86: `POST /leads` HTTP shartnomasi — captcha maydonlari va lead-service xatolari (428, 400). */
describe('BE-86 POST /leads captcha (HTTP)', () => {
  let app: INestApplication;
  let url: string;
  const send = jest.fn();

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PublicLeadsController],
      providers: [{ provide: RmqClient.LEAD, useValue: { send } }],
    }).compile();
    app = module.createNestApplication();
    // main.ts dagi global pipe va filtr bilan bir xil
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    url = `http://127.0.0.1:${port}/leads`;
  });
  afterAll(() => app.close());
  beforeEach(() => {
    send.mockReset().mockReturnValue(of({ leadId: '7001', duplicate: false }));
  });

  const post = async (extra: Record<string, unknown> = {}) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...lead, ...extra }),
    });
    return { status: response.status, body: await response.json() };
  };

  it('lead-service xatosi mijozgacha: 428 CAPTCHA_REQUIRED va 400 CAPTCHA_INVALID', async () => {
    for (const [statusCode, errorCode] of [
      [428, LeadErrorCode.CAPTCHA_REQUIRED],
      [400, LeadErrorCode.CAPTCHA_INVALID],
    ] as const) {
      send.mockReturnValue(
        throwError(() => ({ statusCode, message: 'xabar', errorCode })),
      );
      const { status, body } = await post();
      expect(status).toBe(statusCode);
      expect(body).toMatchObject({ statusCode, errorCode, message: 'xabar' });
    }
  });

  it('maydonlar ixtiyoriy; token kesiladi, bo‘sh token — yuborilmagan', async () => {
    const sent = () => send.mock.calls.at(-1)![1].lead;
    expect((await post()).status).toBe(201);
    expect(sent().captchaToken).toBeUndefined();
    await post({ captchaToken: ' tok.en_1 ' });
    expect(sent().captchaToken).toBe('tok.en_1');
    await post({ captchaToken: '  ', captchaUnavailable: true });
    expect(sent().captchaToken).toBeUndefined();
    expect(sent().captchaUnavailable).toBe(true);
  });

  it('noto‘g‘ri tur yoki uzunlik — 400, lead-service ga bormaydi', async () => {
    for (const bad of [
      { captchaToken: 5 },
      { captchaToken: 'a'.repeat(LEAD_CAPTCHA_TOKEN_MAX + 1) },
      { captchaUnavailable: 'true' },
    ])
      expect((await post(bad)).status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });
});
