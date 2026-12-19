import dns, { LookupAddress } from 'dns';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { AffiliatePostbackEvent } from '@app/common';
import {
  buildPostbackUrl,
  httpErrorText,
  postbackErrorText,
  postbackRetryAt,
  requestPostback,
  sendPostback,
  testMacros,
} from './postback.service';

describe('Postback (BE-14)', () => {
  const lead = {
    id: '7001',
    clickId: '90311',
    productId: '501',
    sub1: 'kampaniya 1',
    sub2: null,
    sub3: null,
    sub4: null,
    sub5: null,
  };

  it('makrolar almashtiriladi va kodlanadi; noma’lumi qoladi; variant yo‘q', () => {
    expect(
      buildPostbackUrl(
        'https://t.example.com/pb?s={status}&l={lead_id}&c={click_id}&p={product_id}&a={sub1}&b={sub2}&x={variant}',
        lead,
        AffiliatePostbackEvent.CONFIRMED,
      ),
    ).toBe(
      'https://t.example.com/pb?s=confirmed&l=7001&c=90311&p=501&a=kampaniya%201&b=&x={variant}',
    );
  });

  it('qayta urinish: 1, 2, 4, 8 daqiqa (notification-service namunasi)', () => {
    const now = new Date('2026-12-10T10:00:00.000Z');
    expect(
      [1, 2, 3, 4].map(
        (n) => (postbackRetryAt(n, now).getTime() - now.getTime()) / 60_000,
      ),
    ).toEqual([1, 2, 4, 8]);
  });
});

describe('BE-25 / FE-28: sinov postback va yuborish', () => {
  const stream = {
    productId: '501',
    sub1: 'kampaniya-1',
    sub2: null,
    sub3: null,
    sub4: null,
    sub5: null,
  };

  it('sinov makrolari: status=test, lid va klik bo‘sh, mahsulot va sub — sahifadan', () => {
    expect(
      buildPostbackUrl(
        'https://t.example.com/pb?s={status}&l={lead_id}&c={click_id}&p={product_id}&a={sub1}&b={sub2}',
        testMacros(stream),
        AffiliatePostbackEvent.TEST,
      ),
    ).toBe('https://t.example.com/pb?s=test&l=&c=&p=501&a=kampaniya-1&b=');
  });

  it('xato matni sotuvchiga tushunarli (§4)', () => {
    const err = (code: string, message = 'x') =>
      Object.assign(new Error(message), { code });
    expect(postbackErrorText(err('ETIMEDOUT', 'timeout'))).toBe(
      'Javob kelmadi (10 soniya)',
    );
    expect(postbackErrorText(err('ENOTFOUND'))).toBe('Domen topilmadi');
    expect(postbackErrorText(err('EAI_AGAIN'))).toBe('Domen topilmadi');
    expect(postbackErrorText(err('ESSRF', 'SSRF: ichki manzil'))).toContain(
      'SSRF',
    );
    expect(
      postbackErrorText(
        new Error("Ichki/xususiy manzilga so'rov taqiqlangan (SSRF)"),
      ),
    ).toContain('SSRF');
    expect(postbackErrorText(err('ECONNREFUSED'))).toBe('Ulanish rad etildi');
    expect(postbackErrorText(err('ECONNRESET'))).toBe('Ulanish uzildi');
    expect(postbackErrorText(err('CERT_HAS_EXPIRED'))).toBe(
      'SSL sertifikati yaroqsiz',
    );
    expect(postbackErrorText(err('EWHATEVER', 'g‘alati'))).toBe(
      'Tarmoq: g‘alati',
    );
    expect(httpErrorText(500)).toBe('HTTP 500');
    expect(httpErrorText(302)).toBe('HTTP 302 (yo‘naltirish kuzatilmaydi)');
  });

  describe('sendPostback: haqiqiy HTTP va SSRF (BE-14)', () => {
    let server: Server;
    let port: number;
    const hits: string[] = [];

    beforeAll(async () => {
      server = createServer((req, res) => {
        hits.push(req.url ?? '');
        res.end('OK');
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      port = (server.address() as AddressInfo).port;
    });
    afterAll(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    );
    beforeEach(() => {
      hits.length = 0;
    });
    afterEach(() => jest.restoreAllMocks());

    it('ichki IP li manzilga so‘rov umuman yuborilmaydi', async () => {
      for (const url of [
        `http://127.0.0.1:${port}/pb`,
        `http://localhost:${port}/pb`,
        `http://[::1]:${port}/pb`,
      ])
        await expect(sendPostback(url, {})).rejects.toThrow(/SSRF/);
      expect(hits).toEqual([]);
    });

    it('tashqi domen ichki IP ga ochilsa — ulanishdan oldin rad (DNS rebinding yo‘q)', async () => {
      jest
        .spyOn(dns, 'lookup')
        .mockImplementation(((
          _host: string,
          _opts: unknown,
          cb: (err: null, addresses: LookupAddress[]) => void,
        ) => cb(null, [{ address: '127.0.0.1', family: 4 }])) as never);
      const err = await sendPostback(
        `http://tracker.example.com:${port}/pb`,
        {},
      ).catch((e: unknown) => e);
      expect(postbackErrorText(err)).toContain('SSRF');
      expect(hits).toEqual([]);
    });

    /** Testda: har domen mahalliy serverga ochiladi (SSRF tekshiruvi `sendPostback` da — yuqoridagi testlar). */
    const toLocal = ((
      _host: string,
      opts: { all?: boolean },
      cb: (
        err: null,
        address: string | LookupAddress[],
        family?: number,
      ) => void,
    ) =>
      opts?.all
        ? cb(null, [{ address: '127.0.0.1', family: 4 }])
        : cb(null, '127.0.0.1', 4)) as never;

    it('javob kodi va tananing boshi (1 KB) qaytadi; sarlavhalar yetib boradi', async () => {
      let seen: Record<string, unknown> = {};
      server.removeAllListeners('request');
      server.on('request', (req, res) => {
        hits.push(req.url ?? '');
        seen = req.headers;
        res.statusCode = 503;
        res.end('x'.repeat(4000));
      });
      const res = await requestPostback(
        `http://tracker.test:${port}/pb?s=test`,
        { 'user-agent': 'Elchi-Postback/1.0', 'x-elchi-signature': 'sha256=a' },
        toLocal,
      );
      expect(res.status).toBe(503);
      expect(res.body).toHaveLength(1024);
      expect(hits).toEqual(['/pb?s=test']);
      expect(seen['x-elchi-signature']).toBe('sha256=a');
    });

    it('treker javob bermasa — umumiy muddatdan keyin «Javob kelmadi»', async () => {
      server.removeAllListeners('request');
      server.on('request', () => undefined); // javob yo‘q
      const err = await requestPostback(
        `http://tracker.test:${port}/sekin`,
        {},
        toLocal,
        200,
      ).catch((e: unknown) => e);
      expect(postbackErrorText(err)).toBe('Javob kelmadi (10 soniya)');
    });

    it('kod kelib, tana osilib qolsa — muddat tugaganda kod bilan natija', async () => {
      server.removeAllListeners('request');
      server.on('request', (_req, res) => {
        res.writeHead(200);
        res.write('qisman');
      });
      await expect(
        requestPostback(`http://tracker.test:${port}/drip`, {}, toLocal, 200),
      ).resolves.toEqual({ status: 200, body: 'qisman' });
    });
  });
});
