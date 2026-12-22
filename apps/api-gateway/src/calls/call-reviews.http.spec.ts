import {
  ForbiddenException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { request } from 'http';
import { AddressInfo } from 'net';
import { of, throwError } from 'rxjs';
import {
  AllExceptionsFilter,
  CALL_REVIEW_RPC,
  RmqClient,
  Role,
  RolesGuard,
} from '@app/common';
import {
  AdminCallReviewTemplateController,
  CallReviewCreateController,
  CallReviewsController,
  OperatorCallReviewsController,
} from './call-reviews.controller';

/**
 * BE-89 (TZ TEL-12) haqiqiy HTTP orqali: global ValidationPipe main.ts dagi kabi, RolesGuard rolni tekshiradi. lead —
 * stub (baho, kvota va 403 mantiqi Postgres bilan `call-review.integration.spec.ts` da).
 */
describe('BE-89: qo‘ng‘iroq baholari — HTTP (rollar, aktor tokendan, validatsiya, audit)', () => {
  const calls: Array<{ cmd: string; data: Record<string, any> }> = [];
  const audit: Array<Record<string, any>> = [];
  const review = {
    id: '12',
    callId: '901',
    leadId: '5501',
    operatorId: '41',
    reviewerId: '7',
    templateId: '3',
    templateVersion: 3,
    scores: [],
    total: 81,
    comment: null,
    weekStart: '2026-12-21',
    createdAt: '2026-12-22T09:00:00.000Z',
    callAt: null,
  };
  const leadSend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      calls.push({ cmd, data });
      switch (cmd) {
        case CALL_REVIEW_RPC.GET:
          // lead-service tekshiruvi (TC3): operator — faqat o‘ziniki
          return data.actor.role === Role.OPERATOR_LEAD &&
            data.actor.userId !== review.operatorId
            ? throwError(
                () =>
                  new ForbiddenException(
                    'Faqat o‘z baholaringizni ko‘ra olasiz',
                  ),
              )
            : of(review);
        case CALL_REVIEW_RPC.CREATE:
          return of({
            ...review,
            callId: data.callId,
            reviewerId: data.actorId,
          });
        case CALL_REVIEW_RPC.TEMPLATE_SET:
          return of({
            id: '4',
            version: 4,
            criteria: data.dto.criteria,
            totalWeight: 100,
            current: true,
            createdBy: data.actorId,
            createdAt: '2026-12-22T09:00:00.000Z',
          });
        case CALL_REVIEW_RPC.LIST:
          return of({ items: [], total: 0, page: 1, limit: 20, totalPages: 0 });
        case CALL_REVIEW_RPC.QUOTA:
          return of({ weekStart: '2026-12-21', operators: [] });
        case CALL_REVIEW_RPC.TEMPLATE_GET:
        case CALL_REVIEW_RPC.TEMPLATE_VERSIONS:
          return of([]);
      }
      return throwError(() => new Error(`kutilmagan lead: ${cmd}`));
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
        AdminCallReviewTemplateController,
        CallReviewsController,
        CallReviewCreateController,
        OperatorCallReviewsController,
      ],
      providers: [
        { provide: RmqClient.LEAD, useValue: { send: leadSend } },
        { provide: RmqClient.IDENTITY, useValue: { send: identitySend } },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    // JwtAuthGuard o‘rnida: foydalanuvchi va rol sarlavhadan (test uchun)
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as Request & { user: unknown }).user = {
        sub: String(req.headers['x-test-user'] ?? '7'),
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
    leadSend.mockClear();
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
            'x-test-user': user.id ?? '7',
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

  const operator = (id: string) => ({ id, role: Role.OPERATOR_LEAD });

  it('TC3: operator boshqa operator bahosini — 403; o‘ziniki — 200; aktor tokendan', async () => {
    expect(
      (await call('GET', 'call-reviews/12', undefined, operator('40'))).status,
    ).toBe(403);
    expect(
      (await call('GET', 'call-reviews/12', undefined, operator('41'))).status,
    ).toBe(200);
    expect(calls.map((c) => c.data.actor)).toEqual([
      { userId: '40', role: Role.OPERATOR_LEAD },
      { userId: '41', role: Role.OPERATOR_LEAD },
    ]);
    // ro‘yxat, kvota, varaqa va baholash — operatorga yopiq (lead ga so‘rov ketmaydi)
    calls.length = 0;
    for (const [method, path, body] of [
      ['GET', 'call-reviews?operatorId=42'],
      ['GET', 'call-reviews/quota'],
      ['GET', 'call-reviews/template'],
      ['POST', 'calls/901/review', { scores: [{ key: 'greeting', score: 1 }] }],
      ['PUT', 'admin/call-review-template', { criteria: [] }],
    ] as Array<[string, string, object?]>)
      expect([
        path,
        (await call(method, path, body, operator('41'))).status,
      ]).toEqual([path, 403]);
    expect(calls).toEqual([]);
  });

  it('operator o‘z ro‘yxati: ID tokendan, so‘rovdagi operatorId qabul qilinmaydi (400)', async () => {
    const res = await call(
      'GET',
      'operator/call-reviews?week=2026-12-21&page=2',
      undefined,
      operator('41'),
    );
    expect(res.status).toBe(200);
    expect(calls[0]).toEqual({
      cmd: CALL_REVIEW_RPC.LIST,
      data: { query: { week: '2026-12-21', page: 2 }, ownerId: '41' },
    });
    expect(
      (
        await call(
          'GET',
          'operator/call-reviews?operatorId=42',
          undefined,
          operator('41'),
        )
      ).status,
    ).toBe(400);
    for (const role of [Role.ADMIN, Role.AFFILIATE, Role.WAREHOUSE])
      expect(
        (await call('GET', 'operator/call-reviews', undefined, { role }))
          .status,
      ).toBe(403);
  });

  it('baholash: nazoratchi, admin, superadmin — 201 va audit; validatsiya 400; boshqa rollar 403', async () => {
    const body = {
      templateId: '3',
      scores: [{ key: 'greeting', score: 4 }],
      comment: 'Yaxshi',
    };
    for (const role of [Role.SUPERVISOR, Role.ADMIN, Role.SUPERADMIN]) {
      const res = await call('POST', 'calls/901/review', body, {
        id: '7',
        role,
      });
      expect([role, res.status]).toEqual([role, 201]);
    }
    expect(calls[0]).toEqual({
      cmd: CALL_REVIEW_RPC.CREATE,
      data: { callId: '901', actorId: '7', dto: body },
    });
    expect(audit[0]).toMatchObject({
      actorId: '7',
      action: 'call.review.create',
      entityType: 'Call',
      entityId: '901',
      meta: { reviewId: '12', operatorId: '41', templateVersion: 3, total: 81 },
    });
    calls.length = 0;
    for (const bad of [
      {},
      { scores: [] },
      { scores: [{ key: 'greeting', score: 1 }] }, // templateId majburiy
      { scores: [{ key: 'greeting', score: 11 }] },
      { scores: [{ key: 'Greeting', score: 1 }] },
      { scores: [{ key: 'greeting', score: 1 }], comment: 'x'.repeat(1001) },
      { scores: [{ key: 'greeting', score: 1 }], templateId: 'abc' },
      { scores: [{ key: 'greeting', score: 1 }], operatorId: '41' },
    ])
      expect([
        bad,
        (await call('POST', 'calls/901/review', bad)).status,
      ]).toEqual([bad, 400]);
    expect((await call('POST', 'calls/abc/review', body)).status).toBe(400);
    for (const role of [
      Role.FINANCE,
      Role.WAREHOUSE,
      Role.AFFILIATE,
      Role.WHOLESALER,
    ])
      expect(
        (await call('POST', 'calls/901/review', body, { role })).status,
      ).toBe(403);
    expect(calls).toEqual([]);
  });

  it('varaqa: faqat admin va superadmin saqlaydi (audit, versiya); nazoratchi faqat o‘qiydi', async () => {
    const criteria = [
      { key: 'greeting', title: 'Salomlashish', weight: 100, maxScore: 5 },
    ];
    const res = await call(
      'PUT',
      'admin/call-review-template',
      { criteria },
      { id: '3', role: Role.ADMIN },
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ version: 4, createdBy: '3' });
    expect(audit[0]).toMatchObject({
      actorId: '3',
      action: 'call_review.template.update',
      entityType: 'CallReviewTemplate',
      entityId: '4',
      meta: { version: 4, criteria },
    });
    expect(
      (
        await call(
          'PUT',
          'admin/call-review-template',
          { criteria },
          { role: Role.SUPERVISOR },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call('GET', 'admin/call-review-template/versions', undefined, {
          role: Role.SUPERVISOR,
        })
      ).status,
    ).toBe(403);
    expect((await call('GET', 'call-reviews/template')).status).toBe(200);
    for (const bad of [
      { criteria: [] },
      { criteria: [{ ...criteria[0], weight: 0 }] },
      { criteria: [{ ...criteria[0], maxScore: 11 }] },
      { criteria: [{ ...criteria[0], title: 'x' }] },
      {
        criteria: Array.from({ length: 21 }, (_, i) => ({
          ...criteria[0],
          key: `k${i}`,
        })),
      },
    ])
      expect(
        (
          await call('PUT', 'admin/call-review-template', bad, {
            role: Role.SUPERADMIN,
          })
        ).status,
      ).toBe(400);
  });

  it('kvota: nazoratchi, admin, superadmin; hafta formati tekshiriladi', async () => {
    for (const role of [Role.SUPERVISOR, Role.ADMIN, Role.SUPERADMIN])
      expect(
        (
          await call('GET', 'call-reviews/quota?week=2026-12-21', undefined, {
            role,
          })
        ).status,
      ).toBe(200);
    expect(calls[0]).toEqual({
      cmd: CALL_REVIEW_RPC.QUOTA,
      data: { query: { week: '2026-12-21' } },
    });
    expect(
      (await call('GET', 'call-reviews/quota?week=21.12.2026')).status,
    ).toBe(400);
    expect(
      (
        await call('GET', 'call-reviews/quota', undefined, {
          role: Role.FINANCE,
        })
      ).status,
    ).toBe(403);
  });
});
