import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'fs';
import { get, request } from 'http';
import { AddressInfo } from 'net';
import { resolve } from 'path';
import { delay, of, throwError } from 'rxjs';
import {
  JwtAuthGuard,
  RequestIdMiddleware,
  RmqClient,
  TransformInterceptor,
} from '@app/common';
import { OperatorLeadsController } from '../leads/operator-leads.controller';
import { PublicLeadsController } from '../leads/public-leads.controller';
import { HttpMetricsModule } from './http-metrics.module';
import {
  HTTP_DURATION_BUCKETS,
  HTTP_DURATION_METRIC,
} from './http-metrics.service';

const TOKEN = 'monitor-token-0123456789';
const RULES = readFileSync(
  resolve(__dirname, '../../../../deploy/monitoring/alert-rules.yml'),
  'utf8',
);

/**
 * BE-74 haqiqiy HTTP orqali (Express, guard va interceptor — main.ts dagi kabi): davomiylik marshrut SHABLONI bo‘yicha,
 * `/metrics` faqat token bilan. TC1 ning birinchi yarmi: 500 ms kechikish metrikada 300 ms dan yuqori; qoidaning
 * yonishi — `deploy/monitoring/alert-rules.test.yml` (promtool).
 */
describe('BE-74: so‘rov davomiyligi metrikasi', () => {
  let app: INestApplication;
  let port: number;
  const send = jest.fn();

  beforeEach(async () => {
    send.mockReset().mockImplementation(() => of({ leadId: '1' }));
    const moduleRef = await Test.createTestingModule({
      imports: [HttpMetricsModule],
      controllers: [PublicLeadsController, OperatorLeadsController],
      providers: [
        { provide: RmqClient.LEAD, useValue: { send } },
        { provide: JwtService, useValue: new JwtService({ secret: 'x' }) },
        {
          provide: APP_GUARD,
          useFactory: (jwt: JwtService, reflector: Reflector) =>
            new JwtAuthGuard(jwt, reflector),
          inject: [JwtService, Reflector],
        },
      ],
    })
      .useMocker((token) =>
        token === ConfigService
          ? {
              get: (key: string) =>
                key === 'MONITOR_TOKEN' ? TOKEN : undefined,
            }
          : { send },
      )
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    // haqiqiy gatewaydagi kabi boshqa `*` middleware ham bor — uning naqshi marshrut deb olinmasin
    app.use((req: never, res: never, next: () => void) =>
      new RequestIdMiddleware().use(req, res, next),
    );
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer() as { address(): AddressInfo }).address().port;
  });
  afterEach(() => app.close());

  const url = (path: string) => `http://127.0.0.1:${port}${path}`;
  const bearer = new JwtService({ secret: 'x' }).sign({ sub: '7' });
  const scrape = (token: string | null = TOKEN) =>
    fetch(url('/api/v1/metrics'), {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  /** `le` chegarasigacha bo‘lgan so‘rovlar soni; qator yo‘q — null. */
  const bucket = (
    text: string,
    labels: { method: string; route: string; status: string; le: string },
  ): number | null => {
    const line = text
      .split('\n')
      .filter((row) => row.startsWith(`${HTTP_DURATION_METRIC}_bucket{`))
      .find((row) =>
        Object.entries(labels).every(([k, v]) => row.includes(`${k}="${v}"`)),
      );
    return line ? Number(line.split(' ').at(-1)) : null;
  };

  it('TC1: POST /leads ga 500 ms kechikish — 0.3 s dan sekin deb sanaladi', async () => {
    send.mockImplementation(() => of({ leadId: '1' }).pipe(delay(500)));
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(url('/api/v1/leads'), { method: 'POST' }),
      ),
    );
    expect(responses.map((r) => r.status)).toEqual(Array(5).fill(201));
    const text = await (await scrape()).text();
    const lead = { method: 'POST', route: '/api/v1/leads', status: '2xx' };
    expect(bucket(text, { ...lead, le: '0.3' })).toBe(0);
    expect(bucket(text, { ...lead, le: '+Inf' })).toBe(5);
  });

  it('marshrut shabloni: ID va begona URL yangi qator ochmaydi; xato holati alohida', async () => {
    const headers = { authorization: `Bearer ${bearer}` };
    for (const id of ['101', '102', '103'])
      await fetch(url(`/api/v1/operator/leads/${id}`), { headers });
    for (const path of ['/api/v1/yoq/1', '/api/v1/yoq/2', '/wp-admin.php'])
      expect((await fetch(url(path))).status).toBe(404);
    await fetch(url('/api/v1/operator/leads/104')); // tokensiz — guard 401
    send.mockImplementation(() => throwError(() => new Error('rmq')));
    await fetch(url('/api/v1/operator/leads/105'), { headers });

    const text = await (await scrape()).text();
    const card = { method: 'GET', route: '/api/v1/operator/leads/:id' };
    expect(bucket(text, { ...card, status: '2xx', le: '+Inf' })).toBe(3);
    expect(bucket(text, { ...card, status: '4xx', le: '+Inf' })).toBe(1);
    expect(bucket(text, { ...card, status: '5xx', le: '+Inf' })).toBe(1);
    expect(
      bucket(text, {
        method: 'GET',
        route: 'unmatched',
        status: '4xx',
        le: '+Inf',
      }),
    ).toBe(2); // API dan tashqari yo‘l (`/wp-admin.php`) o‘lchanmaydi
    expect(text).not.toMatch(/10[1-5]"|yoq|wp-admin/);
  });

  it('mijoz javobni kutmay uzsa — `aborted` (sekin so‘rov metrikadan tushib qolmaydi)', async () => {
    send.mockImplementation(() => of({ leadId: '1' }).pipe(delay(300)));
    await new Promise<void>((done) => {
      const req = request(url('/api/v1/leads'), { method: 'POST' });
      req.on('error', () => done());
      req.end();
      setTimeout(() => req.destroy(), 100);
    });
    await new Promise((done) => setTimeout(done, 50));
    const text = await (await scrape()).text();
    expect(
      bucket(text, {
        method: 'POST',
        route: '/api/v1/leads',
        status: 'aborted',
        le: '+Inf',
      }),
    ).toBe(1);
  });

  it('/metrics: Bearer MONITOR_TOKEN bilan matn formati; tokensiz yoki noto‘g‘ri — 404', async () => {
    for (const token of [null, 'boshqa', bearer])
      expect((await scrape(token)).status).toBe(404);
    // Bearer bo‘lmagan sarlavha ham 401 emas, 404: yo‘l borligi bilinmasin
    expect(
      await new Promise((done) =>
        get(
          url('/api/v1/metrics'),
          { headers: { authorization: 'Basic x' } },
          (res) => done(res.resume().statusCode),
        ),
      ),
    ).toBe(404);
    const ok = await scrape();
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await ok.text()).toContain(
      `# TYPE ${HTTP_DURATION_METRIC} histogram`,
    );
  });

  it('ogohlantirish qoidalari metrikaga mos: nom, chegaralar va marshrutlar kodda bor', () => {
    expect(RULES).toContain(`${HTTP_DURATION_METRIC}_bucket{`);
    // chegara bucket qirrasida turmasa p95 taxminiy bo‘lardi
    const thresholds = [
      ...RULES.matchAll(/p95_(?:5m\{[^}]*\}|2m) > ([\d.]+)$/gm),
    ].map(([, value]) => Number(value));
    expect(thresholds).toEqual([0.3, 0.3, 1, 1]);
    expect(HTTP_DURATION_BUCKETS).toEqual(expect.arrayContaining(thresholds));

    const routes = new Set(
      (
        app.getHttpAdapter().getInstance() as {
          router: { stack: Array<{ route?: { path: string } }> };
        }
      ).router.stack.flatMap((layer) => layer.route?.path ?? []),
    );
    const [, group] = /route=~"\/api\/v1\/operator\/\(([^)]+)\)"/.exec(RULES)!;
    const used = [
      '/api/v1/leads',
      ...group.split('|').map((path) => `/api/v1/operator/${path}`),
    ];
    expect(RULES).toContain('route="/api/v1/leads"');
    expect(used.filter((path) => !routes.has(path))).toEqual([]);
  });
});
