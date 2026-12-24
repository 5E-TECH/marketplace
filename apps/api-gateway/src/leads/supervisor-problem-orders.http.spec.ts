import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { request } from 'http';
import { AddressInfo } from 'net';
import { of, throwError } from 'rxjs';
import {
  AllExceptionsFilter,
  ErrorCode,
  PROBLEM_ORDERS_RPC,
  ProblemOrderReason,
  RmqClient,
  Role,
  RolesGuard,
} from '@app/common';
import { OperatorOrderAddressController } from './operator-order-address.controller';
import { SupervisorProblemOrdersController } from './supervisor-problem-orders.controller';

/**
 * BE-96 (TZ BUY-7) haqiqiy HTTP orqali: global ValidationPipe main.ts dagi kabi, RolesGuard rolni tekshiradi. checkout —
 * stub (ro‘yxat, «Hal qilindi», tarix va belgi mantiqi Postgres bilan `problem-orders.integration.spec.ts` da).
 */
describe('BE-96: muammoli buyurtmalar — HTTP (rollar, izoh majburiy, aktor tokendan, audit)', () => {
  const calls: Array<{ cmd: string; data: Record<string, any> }> = [];
  const audit: Array<Record<string, any>> = [];
  let checkoutError: {
    status: number;
    message: string;
    errorCode?: string;
  } | null;

  const checkoutSend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      calls.push({ cmd, data });
      if (checkoutError) {
        const error = checkoutError;
        return throwError(() => error);
      }
      switch (cmd) {
        case PROBLEM_ORDERS_RPC.LIST:
          return of({
            items: [],
            total: 0,
            page: data.query.page ?? 1,
            limit: data.query.limit ?? 20,
            totalPages: 0,
            counts: {
              STALE_STATUS: 0,
              ADDRESS_INVALID: 0,
              CUSTOMER_REASKED: 0,
              orders: 0,
            },
            asOf: '2027-01-10T03:00:00.000Z',
          });
        case PROBLEM_ORDERS_RPC.RESOLVE:
          return of({
            id: '1',
            orderId: data.orderId,
            reason: data.reason,
            note: data.note,
            orderStatus: 'IN_TRANSIT',
            resolvedBy: data.actor.id,
            resolvedByName: 'Nodira S.',
            resolvedRole: data.actor.role,
            resolvedAt: '2027-01-10T03:00:00.000Z',
          });
        case PROBLEM_ORDERS_RPC.HISTORY:
          return of({
            orderId: data.orderId,
            orderNumber: `L-${data.orderId}`,
            status: 'IN_TRANSIT',
            resolutions: [],
            signals: [],
          });
        case PROBLEM_ORDERS_RPC.FLAG_ADDRESS:
          return of({
            orderId: data.orderId,
            reason: ProblemOrderReason.ADDRESS_INVALID,
            source: 'OPERATOR',
            at: '2027-01-10T03:00:00.000Z',
          });
      }
      return throwError(() => new Error(`kutilmagan checkout: ${cmd}`));
    },
  );
  const identitySend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      if (cmd === 'identity.audit.log') audit.push(data);
      return of({ id: '1' });
    },
  );

  let app: INestApplication;
  let port: number;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        SupervisorProblemOrdersController,
        OperatorOrderAddressController,
      ],
      providers: [
        { provide: RmqClient.CHECKOUT, useValue: { send: checkoutSend } },
        { provide: RmqClient.IDENTITY, useValue: { send: identitySend } },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    // JwtAuthGuard o‘rnida: foydalanuvchi va rol sarlavhadan (test uchun)
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as Request & { user: unknown }).user = {
        sub: String(req.headers['x-test-user'] ?? '9'),
        role: req.headers['x-test-role'] ?? Role.SUPERVISOR,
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
    audit.length = 0;
    checkoutError = null;
    checkoutSend.mockClear();
    identitySend.mockClear();
  });

  // `agent: false` — keep-alive ulanish qolmasin (ilova yopilgach jest jarayoni toza chiqadi).
  const call = (
    method: string,
    path: string,
    body?: object,
    user: { id?: string; role?: Role } = {},
  ): Promise<{ status: number; body: any }> =>
    new Promise((resolve, reject) => {
      const raw = body === undefined ? undefined : JSON.stringify(body);
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path: `/api/v1/${path}`,
          method,
          agent: false,
          headers: {
            'content-type': 'application/json',
            'x-test-user': user.id ?? '9',
            'x-test-role': user.role ?? Role.SUPERVISOR,
          },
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
      req.end(raw);
    });

  const resolveBody = {
    reason: ProblemOrderReason.STALE_STATUS,
    note: 'Elchi bilan gaplashildi',
  };

  it('ro‘yxat: nazoratchi, admin va superadmin — 200; tab va sahifa checkout ga sonlar bilan', async () => {
    for (const role of [Role.SUPERVISOR, Role.ADMIN, Role.SUPERADMIN]) {
      const res = await call(
        'GET',
        'supervisor/problem-orders?reason=CUSTOMER_REASKED&page=2&limit=50',
        undefined,
        { role },
      );
      expect([role, res.status]).toEqual([role, 200]);
    }
    expect(calls.map((c) => c.data)).toEqual(
      Array(3).fill({
        query: { reason: 'CUSTOMER_REASKED', page: 2, limit: 50 },
      }),
    );
    const bad = await call('GET', 'supervisor/problem-orders?reason=LATE');
    expect(bad.status).toBe(400);
    expect(
      (await call('GET', 'supervisor/problem-orders?limit=101')).status,
    ).toBe(400);
    expect(calls).toHaveLength(3);
  });

  it('TC4: AFFILIATE (va operator, omborchi, moliya, optovik) token → 403; checkout ga so‘rov ketmaydi', async () => {
    for (const role of [
      Role.AFFILIATE,
      Role.OPERATOR_LEAD,
      Role.WAREHOUSE,
      Role.FINANCE,
      Role.WHOLESALER,
    ]) {
      const user = { id: '42', role };
      expect([
        role,
        (await call('GET', 'supervisor/problem-orders', undefined, user))
          .status,
        (
          await call(
            'GET',
            'supervisor/problem-orders/15/history',
            undefined,
            user,
          )
        ).status,
        (
          await call(
            'POST',
            'supervisor/problem-orders/15/resolve',
            resolveBody,
            user,
          )
        ).status,
      ]).toEqual([role, 403, 403, 403]);
    }
    expect(calls).toHaveLength(0);
  });

  it('TC3: «Hal qilindi» izohsiz → 400 (checkout ga ketmaydi); izoh bilan — aktor tokendan, auditda', async () => {
    for (const body of [
      { reason: ProblemOrderReason.STALE_STATUS },
      { ...resolveBody, note: '' },
      { ...resolveBody, note: '    ' },
      { ...resolveBody, note: 'ok' },
      { ...resolveBody, note: 'x'.repeat(1001) },
      { note: 'Elchi bilan gaplashildi' },
      { ...resolveBody, reason: 'LATE' },
    ]) {
      const res = await call(
        'POST',
        'supervisor/problem-orders/15/resolve',
        body,
      );
      expect([body, res.status]).toEqual([body, 400]);
    }
    expect(
      (await call('POST', 'supervisor/problem-orders/abc/resolve', resolveBody))
        .status,
    ).toBe(400);
    expect(calls).toHaveLength(0);

    const ok = await call(
      'POST',
      'supervisor/problem-orders/15/resolve',
      { ...resolveBody, note: '  Elchi bilan gaplashildi  ' },
      { id: '9', role: Role.SUPERVISOR },
    );
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      orderId: '15',
      resolvedBy: '9',
      resolvedRole: 'SUPERVISOR',
      note: 'Elchi bilan gaplashildi',
    });
    expect(calls).toEqual([
      {
        cmd: PROBLEM_ORDERS_RPC.RESOLVE,
        data: {
          orderId: '15',
          reason: ProblemOrderReason.STALE_STATUS,
          note: 'Elchi bilan gaplashildi',
          actor: { id: '9', role: Role.SUPERVISOR },
        },
      },
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(audit).toEqual([
      {
        actorId: '9',
        action: 'order.problem.resolve',
        entityType: 'SalesOrder',
        entityId: '15',
        meta: {
          reason: ProblemOrderReason.STALE_STATUS,
          note: 'Elchi bilan gaplashildi',
          ip: expect.any(String),
        },
      },
    ]);
  });

  it('allaqachon hal qilingan — checkout 409 foydalanuvchiga 409 (errorCode bilan); tarix — 200', async () => {
    checkoutError = {
      status: 409,
      message: 'Buyurtma bu sabab bo‘yicha muammoli ro‘yxatda emas',
      errorCode: ErrorCode.INVALID_STATE,
    };
    const res = await call(
      'POST',
      'supervisor/problem-orders/15/resolve',
      resolveBody,
    );
    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe(ErrorCode.INVALID_STATE);
    expect(audit).toEqual([]);
    checkoutError = null;
    const history = await call(
      'GET',
      'supervisor/problem-orders/15/history',
      undefined,
      { role: Role.ADMIN },
    );
    expect(history.status).toBe(200);
    expect(history.body.orderNumber).toBe('L-15');
  });

  it('«Manzil noto‘g‘ri» belgisi: operator (o‘z buyurtmasi — checkout tekshiradi), nazoratchi, admin; sotuvchi 403; izohsiz 400', async () => {
    const body = { note: 'Mijoz boshqa tumanda yashaydi' };
    for (const [role, kind] of [
      [Role.OPERATOR_LEAD, 'OPERATOR'],
      [Role.SUPERVISOR, 'SUPERVISOR'],
      [Role.ADMIN, 'ADMIN'],
      [Role.SUPERADMIN, 'ADMIN'],
    ] as const) {
      const res = await call(
        'POST',
        'operator/orders/15/address-problem',
        body,
        { id: '41', role },
      );
      expect([role, res.status]).toEqual([role, 200]);
      expect(calls.at(-1)).toEqual({
        cmd: PROBLEM_ORDERS_RPC.FLAG_ADDRESS,
        data: {
          orderId: '15',
          note: body.note,
          actor: { id: '41', role },
          viewer: { kind, userId: '41' },
        },
      });
    }
    calls.length = 0;
    for (const role of [Role.AFFILIATE, Role.WAREHOUSE, Role.WHOLESALER])
      expect(
        (
          await call('POST', 'operator/orders/15/address-problem', body, {
            role,
          })
        ).status,
      ).toBe(403);
    expect(
      (
        await call(
          'POST',
          'operator/orders/15/address-problem',
          {},
          {
            role: Role.OPERATOR_LEAD,
          },
        )
      ).status,
    ).toBe(400);
    expect(calls).toHaveLength(0);
  });
});
