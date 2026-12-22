import {
  HttpException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { AddressInfo } from 'net';
import { of } from 'rxjs';
import {
  AllExceptionsFilter,
  PHONE_NUMBER_RPC,
  RmqClient,
  Role,
  RolesGuard,
  RpcHttpExceptionFilter,
} from '@app/common';
import {
  AdminPhoneNumbersController,
  AdminPhoneNumberSettingsController,
  CallReportController,
} from './phone-numbers.controller';

const NUMBER = '+998712000001';
const view = (over: object = {}) => ({
  id: '12',
  number: NUMBER,
  provider: null,
  status: 'ACTIVE',
  usable: true,
  spam: null,
  stats: { calls: 10 },
  ...over,
});
const setting = (over: object = {}) => ({
  minAnswerPercent: 30,
  windowDays: 7,
  minCalls: 50,
  updatedBy: null,
  updatedAt: '2026-12-22T09:00:00.000Z',
  ...over,
});

/** BE-93 haqiqiy HTTP orqali: rollar, tekshiruv (ValidationPipe main.ts dagidek), lead-service ga so‘rov va audit. */
describe('BE-93: raqamlar to‘plami va hisobot — HTTP', () => {
  let app: INestApplication;
  let base: string;
  let replies: Record<string, unknown>;
  const identity = { send: jest.fn(() => of({ ok: true })) };
  const lead = {
    send: jest.fn(({ cmd }: { cmd: string }, _data: unknown) => {
      const reply = replies[cmd];
      return reply instanceof HttpException
        ? new RpcHttpExceptionFilter().catch(reply, undefined as never)
        : of(reply);
    }),
  };

  const call = async (
    method: string,
    path: string,
    { role = Role.SUPERADMIN, body }: { role?: Role; body?: object } = {},
  ) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-test-role': role,
      },
      body: body && JSON.stringify(body),
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  };
  const audited = () =>
    (identity.send.mock.calls as unknown as Array<[unknown, object]>).map(
      ([, data]) => data,
    );

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        CallReportController,
        AdminPhoneNumbersController,
        AdminPhoneNumberSettingsController,
      ],
      providers: [
        { provide: RmqClient.IDENTITY, useValue: identity },
        { provide: RmqClient.LEAD, useValue: lead },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    // JwtAuthGuard o‘rnida: rol sarlavhadan (test uchun)
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as Request & { user: unknown }).user = {
        sub: '1',
        role: req.headers['x-test-role'],
      };
      next();
    });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer() as { address(): AddressInfo }).address().port}`;
  });
  afterAll(() => app?.close());
  beforeEach(() => {
    replies = {
      [PHONE_NUMBER_RPC.LIST]: { items: [], usable: 0 },
      [PHONE_NUMBER_RPC.ADD]: view(),
      [PHONE_NUMBER_RPC.UPDATE]: {
        before: view(),
        after: view({
          usable: false,
          spam: { at: 'x', source: 'ADMIN', reason: 'Mijoz aytdi' },
        }),
      },
      [PHONE_NUMBER_RPC.DELETE]: { deleted: view() },
      [PHONE_NUMBER_RPC.SETTING_GET]: setting(),
      [PHONE_NUMBER_RPC.SETTING_SET]: {
        before: setting(),
        after: setting({ minAnswerPercent: 25, updatedBy: '1' }),
      },
      [PHONE_NUMBER_RPC.REPORT]: { rows: [] },
    };
    lead.send.mockClear();
    identity.send.mockClear();
  });

  it('rollar: hisobot — nazoratchi ham; to‘plam — admin; sozlamani faqat superadmin o‘zgartiradi', async () => {
    const setting = { minAnswerPercent: 25, windowDays: 7, minCalls: 50 };
    const cases: Array<[Role, string, string, number, object?]> = [
      [Role.SUPERVISOR, 'GET', '/calls/report', 200],
      [Role.OPERATOR_LEAD, 'GET', '/calls/report', 403],
      [Role.SUPERVISOR, 'GET', '/admin/phone-numbers', 403],
      [Role.ADMIN, 'GET', '/admin/phone-numbers', 200],
      [Role.ADMIN, 'POST', '/admin/phone-numbers', 201, { number: NUMBER }],
      [Role.ADMIN, 'GET', '/admin/settings/phone-numbers', 200],
      [Role.ADMIN, 'PUT', '/admin/settings/phone-numbers', 403, setting],
      [Role.SUPERADMIN, 'PUT', '/admin/settings/phone-numbers', 200, setting],
    ];
    for (const [role, method, path, status, body] of cases)
      expect([role, path, (await call(method, path, { role, body })).status])
        // rol va yo‘l xato matnida ko‘rinsin
        .toEqual([role, path, status]);
  });

  it('hisobot so‘rovi: raqam `+` siz ham; noto‘g‘ri kun, kesim, raqam va ortiqcha maydon — 400', async () => {
    await call(
      'GET',
      '/calls/report?from=2027-01-08&to=2027-01-14&groupBy=DAY&operatorId=41&number=998712000001',
    );
    expect(lead.send).toHaveBeenLastCalledWith(
      { cmd: PHONE_NUMBER_RPC.REPORT },
      {
        query: {
          from: '2027-01-08',
          to: '2027-01-14',
          groupBy: 'DAY',
          operatorId: '41',
          number: NUMBER,
        },
      },
    );
    // URL dagi `+` bo‘shliqqa aylanadi
    expect((await call('GET', `/calls/report?number=${NUMBER}`)).status).toBe(
      200,
    );
    expect(lead.send).toHaveBeenLastCalledWith(
      { cmd: PHONE_NUMBER_RPC.REPORT },
      { query: { number: NUMBER } },
    );
    lead.send.mockClear();
    for (const bad of [
      'from=2027-02-30',
      'to=14.01.2027',
      'groupBy=HOUR',
      'number=123',
      'operatorId=x',
      'foo=1',
    ])
      expect([bad, (await call('GET', `/calls/report?${bad}`)).status]).toEqual(
        [bad, 400],
      );
    expect(lead.send).not.toHaveBeenCalled();
  });

  it('qo‘shish, o‘zgartirish, o‘chirish — auditda (kim, eski va yangi holat)', async () => {
    const added = await call('POST', '/admin/phone-numbers', {
      body: { number: '+998 71 200-00-01' },
    });
    expect(added).toMatchObject({ status: 201, body: { id: '12' } });
    expect(lead.send).toHaveBeenLastCalledWith(
      { cmd: PHONE_NUMBER_RPC.ADD },
      { dto: { number: NUMBER }, actorId: '1' },
    );
    const updated = await call('PATCH', '/admin/phone-numbers/12', {
      body: { spam: true, reason: 'Mijoz aytdi' },
    });
    expect(updated).toMatchObject({ status: 200, body: { usable: false } });
    expect(await call('DELETE', '/admin/phone-numbers/12')).toEqual({
      status: 200,
      body: { deleted: true },
    });
    expect(lead.send).toHaveBeenLastCalledWith(
      { cmd: PHONE_NUMBER_RPC.DELETE },
      { id: '12' },
    );
    const clean = {
      number: NUMBER,
      provider: null,
      status: 'ACTIVE',
      spam: null,
    };
    const common = { actorId: '1', entityType: 'PhoneNumber', entityId: '12' };
    expect(audited()).toEqual([
      {
        ...common,
        action: 'telephony.number.add',
        meta: { after: clean, ip: expect.any(String) },
      },
      {
        ...common,
        action: 'telephony.number.update',
        meta: {
          before: clean,
          after: { ...clean, spam: { source: 'ADMIN', reason: 'Mijoz aytdi' } },
          reason: 'Mijoz aytdi',
          ip: expect.any(String),
        },
      },
      {
        ...common,
        action: 'telephony.number.delete',
        meta: { before: clean, ip: expect.any(String) },
      },
    ]);
  });

  it('kesilgan emoji sababdan olib tashlanadi; `?replaced=true` yetib boradi', async () => {
    await call('PATCH', '/admin/phone-numbers/12', {
      body: { spam: true, reason: 'Mijoz aytdi 😀'.slice(0, -1) },
    });
    expect(lead.send).toHaveBeenLastCalledWith(
      { cmd: PHONE_NUMBER_RPC.UPDATE },
      { id: '12', dto: { spam: true, reason: 'Mijoz aytdi' } },
    );
    for (const [query, replaced] of [
      ['?replaced=true', true],
      ['?replaced=false', false],
      ['', false],
    ] as const) {
      await call('GET', `/admin/phone-numbers${query}`);
      expect(lead.send).toHaveBeenLastCalledWith(
        { cmd: PHONE_NUMBER_RPC.LIST },
        { replaced },
      );
    }
  });

  it('sozlama auditi: avvalgi va yangi qiymat; chegaradan tashqari — 400', async () => {
    const body = { minAnswerPercent: 25, windowDays: 7, minCalls: 50 };
    expect(
      await call('PUT', '/admin/settings/phone-numbers', { body }),
    ).toMatchObject({ status: 200, body: { minAnswerPercent: 25 } });
    expect(lead.send).toHaveBeenLastCalledWith(
      { cmd: PHONE_NUMBER_RPC.SETTING_SET },
      { dto: body, actorId: '1' },
    );
    expect(audited()).toEqual([
      expect.objectContaining({
        actorId: '1',
        entityType: 'PhoneNumber',
        action: 'telephony.number.settings.update',
        entityId: 'settings',
        meta: expect.objectContaining({
          before: { minAnswerPercent: 30, windowDays: 7, minCalls: 50 },
          after: body,
        }),
      }),
    ]);
    for (const bad of [
      { minAnswerPercent: 91 },
      { minAnswerPercent: -1 },
      { windowDays: 0 },
      { minCalls: 0 },
      { windowDays: 91 },
      { minCalls: 10_001 },
      { minCalls: undefined },
      // bo‘sh maydon 0 («avtomatik belgi o‘chiq») bo‘lib qolmasin
      { minAnswerPercent: '' },
      { minAnswerPercent: false },
      { minAnswerPercent: null },
      { windowDays: '7' },
    ])
      expect(
        (
          await call('PUT', '/admin/settings/phone-numbers', {
            body: { ...body, ...bad },
          })
        ).status,
      ).toBe(400);
  });

  it('noto‘g‘ri tana — 400; lead-service xatosi (409) kodi bilan qaytadi va auditga yozilmaydi', async () => {
    for (const [method, path, body] of [
      ['POST', '/admin/phone-numbers', { number: '+79001234567' }],
      ['POST', '/admin/phone-numbers', {}],
      ['PATCH', '/admin/phone-numbers/12', { status: 'REPLACED' }],
      ['PATCH', '/admin/phone-numbers/12', { status: null }],
      ['PATCH', '/admin/phone-numbers/12', { spam: 'yes' }],
      ['PATCH', '/admin/phone-numbers/x', { spam: true }],
      ['DELETE', '/admin/phone-numbers/x', {}],
      ['PATCH', '/admin/phone-numbers/12', { spam: null }],
      [
        'PATCH',
        '/admin/phone-numbers/12',
        { spam: true, reason: 'x'.repeat(301) },
      ],
      [
        'POST',
        '/admin/phone-numbers',
        { number: NUMBER, provider: 'x'.repeat(51) },
      ],
      // NUL audit jsonb iga yozilmaydi: amal auditsiz o‘tib ketmasin
      ['PATCH', '/admin/phone-numbers/12', { spam: true, reason: 'abc\u0000' }],
      [
        'POST',
        '/admin/phone-numbers',
        { number: NUMBER, provider: 'a\u0000b' },
      ],
    ] as const)
      expect((await call(method, path, { body })).status).toBe(400);
    expect(lead.send).not.toHaveBeenCalled();
    replies[PHONE_NUMBER_RPC.ADD] = new HttpException(
      { message: 'Bu raqam to‘plamda bor', errorCode: 'PHONE_NUMBER_EXISTS' },
      409,
    );
    const conflict = await call('POST', '/admin/phone-numbers', {
      body: { number: NUMBER },
    });
    expect(conflict.status).toBe(409);
    expect(JSON.stringify(conflict.body)).toContain('PHONE_NUMBER_EXISTS');
    expect(identity.send).not.toHaveBeenCalled();
  });
});
