import { ConfigService } from '@nestjs/config';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { SmsAdapter } from '../adapters/sms.adapter';

const ESKIZ = {
  SMS_PROVIDER: 'eskiz',
  ESKIZ_EMAIL: 'test@example.uz',
  ESKIZ_PASSWORD: 'mock',
};
const make = (env: Record<string, string>) =>
  new SmsAdapter(new ConfigService(env));

describe('BE-71: SMS provayderini tanlash (SMS_PROVIDER)', () => {
  it('SMS_PROVIDER berilmagan — avvalgidek: SMS_WEBHOOK_URL bor bo‘lsa webhook, yo‘q bo‘lsa o‘chiq', async () => {
    expect(make({}).isConfigured()).toBe(false);
    await expect(
      make({}).send({ recipient: '+998901234567', title: 't', body: 'b' }),
    ).rejects.toThrow('sozlanmagan');

    const bodies: string[] = [];
    const server = createServer((request, response) => {
      request.on('data', (chunk) => bodies.push(String(chunk)));
      request.on('end', () => response.end());
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const sms = make({
      SMS_WEBHOOK_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/sms`,
    });
    expect(sms.isConfigured()).toBe(true);
    const message = {
      recipient: '+998901234567',
      title: 'Elchi',
      body: 'To‘lov — o‘zgarmagan matn',
    };
    // webhook shakli va matni o‘zgarmaydi, yetkazish ID si yo‘q
    await expect(sms.send(message)).resolves.toBeUndefined();
    expect(JSON.parse(bodies.join(''))).toEqual(message);
    await new Promise((done) => server.close(done));
  });

  it.each([
    [500, true],
    [429, false],
  ])(
    'BE-109: webhook HTTP %i — qayta uriniladi, natija noma’lum: %s',
    async (status, outcomeUnknown) => {
      const server = createServer((_, response) => {
        response.statusCode = status;
        response.end();
      });
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      await expect(
        make({
          SMS_WEBHOOK_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/sms`,
        }).send({ recipient: '+998901234567', title: 't', body: 'b' }),
      ).rejects.toMatchObject({
        message: `sms provider HTTP ${status}`,
        retryable: true,
        outcomeUnknown,
      });
      await new Promise((done) => server.close(done));
    },
  );

  it('stub — SMS_WEBHOOK_URL bo‘lsa ham o‘chiq; eskiz — SMS_WEBHOOK_URL dan ustun', () => {
    const SMS_WEBHOOK_URL = 'https://sms.example.uz/send';
    expect(make({ SMS_PROVIDER: 'stub', SMS_WEBHOOK_URL }).isConfigured()).toBe(
      false,
    );
    expect(make({ ...ESKIZ, SMS_WEBHOOK_URL }).isConfigured()).toBe(true);
    expect(
      make({ SMS_PROVIDER: 'webhook', SMS_WEBHOOK_URL }).isConfigured(),
    ).toBe(true);
  });

  it.each([
    [{ SMS_PROVIDER: 'eskis' }, 'SMS_PROVIDER noma’lum'],
    [{ SMS_PROVIDER: 'webhook' }, 'SMS_WEBHOOK_URL'],
    [{ SMS_PROVIDER: 'eskiz' }, 'ESKIZ_EMAIL, ESKIZ_PASSWORD'],
    [{ ...ESKIZ, ESKIZ_FROM: 'JudaUzunNom12' }, 'ESKIZ_FROM'],
    [{ ...ESKIZ, ESKIZ_API_URL: 'notify.eskiz.uz' }, 'ESKIZ_API_URL'],
    [
      {
        ...ESKIZ,
        NODE_ENV: 'production',
        ESKIZ_API_URL: 'http://notify.eskiz.uz/api',
      },
      'ESKIZ_API_URL',
    ],
  ])('chala yoki noto‘g‘ri sozlama — servis ko‘tarilmaydi: %j', (env, name) => {
    expect(() => make(env as never)).toThrow(name);
  });

  it('callback sozlamasi chala — SMS ishlaydi, holat so‘ralmaydi; xato matnida qiymat yo‘q', () => {
    expect(
      make({ ...ESKIZ, ESKIZ_CALLBACK_SECRET: 'qisqa' }).isConfigured(),
    ).toBe(true);
    expect(() =>
      make({ ...ESKIZ, ESKIZ_EMAIL: '', ESKIZ_PASSWORD: 'maxfiy-qiymat' }),
    ).toThrow(expect.not.stringContaining('maxfiy') as never);
  });
});
