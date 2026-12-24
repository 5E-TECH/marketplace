import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { request } from 'http';
import { AddressInfo } from 'net';
import { of, throwError } from 'rxjs';
import {
  AllExceptionsFilter,
  ELCHI_FORECAST_RPC,
  RmqClient,
  Role,
  RolesGuard,
} from '@app/common';
import { AdminElchiForecastController } from './admin-elchi-forecast.controller';

/**
 * BE-101 (TZ ELC-7) haqiqiy HTTP orqali: global ValidationPipe main.ts dagi kabi, RolesGuard rolni tekshiradi. checkout —
 * stub (prognoz va yuborish mantiqi Postgres bilan `elchi-forecast.integration.spec.ts` da).
 */
describe('BE-101: Elchi prognozi — admin HTTP (rollar, sahifa)', () => {
  const calls: Array<{ cmd: string; data: Record<string, any> }> = [];
  let fail = false;
  const checkoutSend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      calls.push({ cmd, data });
      if (fail)
        return throwError(() => ({ status: 503, message: 'checkout yo‘q' }));
      if (cmd === ELCHI_FORECAST_RPC.PREVIEW)
        return of({
          key: 'elchi-forecast:2027-01-12',
          asOfDate: '2027-01-12',
          generatedAt: '2027-01-12T13:00:00.000Z',
          method: 'PENDING_PLUS_WEEKDAY_AVG_4W',
          weeks: 4,
          days: [],
        });
      if (cmd === ELCHI_FORECAST_RPC.DISPATCHES)
        return of({
          items: [],
          total: 0,
          page: data.query.page ?? 1,
          limit: data.query.limit ?? 20,
          totalPages: 0,
        });
      return throwError(() => new Error(`kutilmagan: ${cmd}`));
    },
  );

  let app: INestApplication;
  let port: number;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminElchiForecastController],
      providers: [
        { provide: RmqClient.CHECKOUT, useValue: { send: checkoutSend } },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as Request & { user: unknown }).user = {
        sub: '9',
        role: req.headers['x-test-role'] ?? Role.ADMIN,
      };
      next();
    });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer() as { address(): AddressInfo }).address().port;
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    calls.length = 0;
    fail = false;
  });

  const get = (path: string, role: Role = Role.ADMIN) =>
    new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path: `/api/v1/${path}`,
          method: 'GET',
          agent: false,
          headers: { 'x-test-role': role },
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (data += chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode!,
              body: data ? JSON.parse(data) : null,
            }),
          );
        },
      );
      req.on('error', reject);
      req.end();
    });

  it('admin va superadmin — 200: prognoz va tarix (sahifa sonlari checkout ga)', async () => {
    for (const role of [Role.ADMIN, Role.SUPERADMIN]) {
      const res = await get('admin/elchi-forecast', role);
      expect([role, res.status]).toEqual([role, 200]);
      expect(res.body.key).toBe('elchi-forecast:2027-01-12');
    }
    const res = await get('admin/elchi-forecast/dispatches?page=2&limit=50');
    expect(res.status).toBe(200);
    expect(calls.map((c) => [c.cmd, c.data])).toEqual([
      [ELCHI_FORECAST_RPC.PREVIEW, {}],
      [ELCHI_FORECAST_RPC.PREVIEW, {}],
      [ELCHI_FORECAST_RPC.DISPATCHES, { query: { page: 2, limit: 50 } }],
    ]);
  });

  it('boshqa rollar — 403; noto‘g‘ri sahifa — 400; checkout xatosi uzatiladi', async () => {
    for (const role of [
      Role.SUPERVISOR,
      Role.OPERATOR_LEAD,
      Role.FINANCE,
      Role.AFFILIATE,
      Role.WAREHOUSE,
    ]) {
      expect((await get('admin/elchi-forecast', role)).status).toBe(403);
      expect((await get('admin/elchi-forecast/dispatches', role)).status).toBe(
        403,
      );
    }
    expect(calls).toEqual([]);
    for (const q of ['limit=101', 'page=0', 'limit=abc', 'foo=1'])
      expect((await get(`admin/elchi-forecast/dispatches?${q}`)).status).toBe(
        400,
      );
    expect(calls).toEqual([]);
    fail = true;
    expect((await get('admin/elchi-forecast')).status).toBe(503);
  });
});
