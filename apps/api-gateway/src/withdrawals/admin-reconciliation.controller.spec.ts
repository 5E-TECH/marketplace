import {
  BadRequestException,
  ForbiddenException,
  Global,
  HttpException,
  INestApplication,
  Logger,
  Module,
  ServiceUnavailableException,
  StreamableFile,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { NextFunction, Request, Response } from 'express';
import { request } from 'http';
import { AddressInfo } from 'net';
import { NEVER, of, throwError } from 'rxjs';
import {
  AllExceptionsFilter,
  AwaitingItemsQueryDto,
  ELCHI_CHECK_RPC,
  ElchiCheckReason,
  ErrorCode,
  FINANCE_RECONCILIATION_RPC,
  IDENTITY_USER_NAMES,
  RemittanceExportFormat,
  RemittanceExportPart,
  RemittanceExportQueryDto,
  RmqClient,
  Role,
} from '@app/common';
import {
  gatewayThrottlerModule,
  RATE_LIMIT_MESSAGE,
} from '../rate-limit/gateway-throttler.module';
import { RateLimitModule } from '../rate-limit/rate-limit.module';
import { AdminReconciliationController } from './admin-reconciliation.controller';
import {
  RECONCILIATION_TIMEOUT_MESSAGE,
  RECONCILIATION_TIMEOUT_RETRY_MESSAGE,
} from './reconciliation-timeout';

/** BE-46 TC3: Elchi bilan avtomatik tekshiruv — gateway yo‘llari moliyaga uzatadi va amallarni auditga yozadi. */
describe('AdminReconciliationController — Elchi tekshiruvi (BE-46)', () => {
  const financeSend = jest.fn();
  const identitySend = jest.fn(() => of(undefined));
  const controller = new AdminReconciliationController(
    { send: financeSend } as never,
    { send: identitySend } as never,
  );
  const user = { sub: '6', role: Role.FINANCE } as never;

  beforeEach(() => {
    financeSend.mockReset();
    identitySend.mockClear();
  });

  it('natija va ro‘yxat so‘rovlari moliyaga o‘zgarishsiz boradi', async () => {
    financeSend.mockReturnValueOnce(of({ id: '41' }));
    await expect(
      controller.elchiCheck({ date: '2026-12-03' }),
    ).resolves.toEqual({
      id: '41',
    });
    expect(financeSend).toHaveBeenLastCalledWith(
      { cmd: ELCHI_CHECK_RPC.GET },
      { date: '2026-12-03' },
    );
    financeSend.mockReturnValueOnce(of({ items: [] }));
    const query = { runId: '41', state: undefined, page: 2, limit: 50 };
    await controller.elchiCheckItems(query as never);
    expect(financeSend).toHaveBeenLastCalledWith(
      { cmd: ELCHI_CHECK_RPC.ITEMS },
      { query },
    );
  });

  it('qo‘lda ishga tushirish: kim ishga tushirgani moliyaga va auditga', async () => {
    financeSend.mockReturnValueOnce(of({ accepted: true }));
    await expect(
      controller.elchiCheckRun(user, '203.0.113.7'),
    ).resolves.toEqual({
      accepted: true,
    });
    expect(financeSend).toHaveBeenCalledWith(
      { cmd: ELCHI_CHECK_RPC.RUN },
      { userId: '6' },
    );
    expect(identitySend).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        actorId: '6',
        action: 'finance.elchi-check.run',
        meta: { ip: '203.0.113.7' },
      }),
    );
  });

  it('farqni yopish: izoh moliyaga, audit — buyurtma, sabablar va izoh bilan', async () => {
    financeSend.mockReturnValueOnce(
      of({ id: '905', orderId: '1042', reasons: [ElchiCheckReason.STATUS] }),
    );
    await controller.elchiCheckResolve(
      '905',
      { comment: 'Elchi webhookni qayta yuboradi' },
      user,
      '203.0.113.7',
    );
    expect(financeSend).toHaveBeenCalledWith(
      { cmd: ELCHI_CHECK_RPC.RESOLVE },
      { id: '905', comment: 'Elchi webhookni qayta yuboradi', userId: '6' },
    );
    expect(identitySend).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '6',
        action: 'finance.elchi-check.resolve',
        entityType: 'ElchiCheckItem',
        entityId: '905',
        meta: {
          orderId: '1042',
          reasons: [ElchiCheckReason.STATUS],
          comment: 'Elchi webhookni qayta yuboradi',
          ip: '203.0.113.7',
        },
      },
    );
  });
});

/** FE-19 §6: kun eksporti — fayl moliyadan, audit majburiy (yozilmasa fayl yo‘q), faqat API mijozidan. */
describe('AdminReconciliationController — kun eksporti (FE-19 §6)', () => {
  const financeSend = jest.fn();
  const identitySend = jest.fn();
  const controller = new AdminReconciliationController(
    { send: financeSend } as never,
    { send: identitySend } as never,
  );
  const user = { sub: '6', role: Role.FINANCE } as never;
  const query = {
    format: RemittanceExportFormat.CSV,
    parts: [
      RemittanceExportPart.ITEMS,
      RemittanceExportPart.TOTALS,
      RemittanceExportPart.DIFFS,
    ],
  };
  const csv = '\uFEFFKunlik sverka;13.01.2027\r\n';
  const file = {
    fileName: 'sverka_2027-01-13.csv',
    contentType: 'text/csv; charset=utf-8',
    base64: Buffer.from(csv, 'utf8').toString('base64'),
    rows: 16,
  };
  const panel = { headers: { 'x-requested-with': 'XMLHttpRequest' } } as never;
  const response = () => ({ setHeader: jest.fn() });

  beforeEach(() => {
    financeSend.mockReset();
    identitySend.mockReset();
  });

  it('fayl: nom, tur, Cache-Control; audit — kun, format, qismlar, qatorlar, IP', async () => {
    financeSend.mockReturnValueOnce(of(file));
    identitySend.mockReturnValueOnce(of(undefined));
    const res = response();
    const out = await controller.exportDay(
      '2027-01-13',
      query,
      user,
      '203.0.113.7',
      panel,
      res as never,
    );
    expect(financeSend).toHaveBeenCalledWith(
      { cmd: FINANCE_RECONCILIATION_RPC.EXPORT },
      { day: '2027-01-13', format: 'csv', parts: ['items', 'totals', 'diffs'] },
    );
    expect(identitySend).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '6',
        action: 'finance.reconciliation.export',
        entityType: 'RemittanceDay',
        entityId: '2027-01-13',
        meta: {
          day: '2027-01-13',
          format: 'csv',
          parts: ['items', 'totals', 'diffs'],
          rows: 16,
          ip: '203.0.113.7',
        },
      },
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-store',
    );
    expect(out).toBeInstanceOf(StreamableFile);
    expect(out.getHeaders()).toEqual({
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="sverka_2027-01-13.csv"',
      length: Buffer.byteLength(csv, 'utf8'),
    });
  });

  it('Authorization bilan (Swagger, token) — X-Requested-With shart emas', async () => {
    financeSend.mockReturnValueOnce(of({ ...file, rows: 0 }));
    identitySend.mockReturnValueOnce(of(undefined));
    await expect(
      controller.exportDay(
        '2027-01-13',
        query,
        user,
        '',
        { headers: { authorization: 'Bearer x' } } as never,
        response() as never,
      ),
    ).resolves.toBeInstanceOf(StreamableFile);
    expect(identitySend.mock.calls[0][1].meta.ip).toBeNull();
  });

  it('cookie bilan, sarlavhasiz (boshqa saytdan <img>, havola) — 403; moliya va audit chaqirilmaydi', async () => {
    for (const headers of [
      {},
      { 'x-requested-with': 'fetch' },
      { cookie: 'accessToken=x' },
    ])
      await expect(
        controller.exportDay(
          '2027-01-13',
          query,
          user,
          '203.0.113.7',
          { headers } as never,
          response() as never,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    expect(financeSend).not.toHaveBeenCalled();
    expect(identitySend).not.toHaveBeenCalled();
  });

  it('moliya 400 (kelajak kun, chegara) — audit yozilmaydi, xabar o‘tadi', async () => {
    financeSend.mockReturnValueOnce(
      throwError(() => ({
        statusCode: 400,
        message: 'day: kelajakdagi kun bo‘lmaydi',
      })),
    );
    const error = await controller
      .exportDay(
        '2099-01-01',
        query,
        user,
        '203.0.113.7',
        panel,
        response() as never,
      )
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as BadRequestException).getStatus()).toBe(400);
    expect((error as BadRequestException).message).toBe(
      'day: kelajakdagi kun bo‘lmaydi',
    );
    expect(identitySend).not.toHaveBeenCalled();
  });

  it('audit yozilmadi (identity xato) — 503, fayl berilmaydi', async () => {
    financeSend.mockReturnValueOnce(of(file));
    identitySend.mockReturnValueOnce(
      throwError(() => ({ statusCode: 500, message: 'db down' })),
    );
    const res = response();
    await expect(
      controller.exportDay(
        '2027-01-13',
        query,
        user,
        '203.0.113.7',
        panel,
        res as never,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(res.setHeader).not.toHaveBeenCalled();
  });

  it('so‘rov: parts — vergul bilan ro‘yxat (takrorsiz), kamida bittasi, faqat items/totals/diffs; format — csv/pdf', async () => {
    const parse = async (raw: Record<string, unknown>) => {
      const dto = plainToInstance(RemittanceExportQueryDto, raw);
      const errors = await validate(dto, {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      return { dto, fields: errors.map((e) => e.property) };
    };
    const ok = await parse({ format: 'pdf', parts: 'diffs,items,diffs' });
    expect(ok.fields).toEqual([]);
    expect(ok.dto.parts).toEqual(['diffs', 'items']);
    expect(
      (await parse({ format: 'csv', parts: ['items', 'totals'] })).dto.parts,
    ).toEqual(['items', 'totals']);
    for (const parts of ['', ',', 'items,rows', undefined])
      expect((await parse({ format: 'csv', parts })).fields).toEqual(['parts']);
    for (const format of ['xlsx', 'CSV', undefined])
      expect((await parse({ format, parts: 'items' })).fields).toEqual([
        'format',
      ]);
  });

  it('cheklov: 10 so‘rov / daqiqa (PDF moliya servisida quriladi)', () => {
    const handler = AdminReconciliationController.prototype.exportDay;
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(10);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60_000);
  });
});

/**
 * G3 (FE-19 review 2): eksport cheklovi haqiqiy HTTP da — app.module dagi kabi gateway throttler moduli (xotira
 * saqlagichi), global `ThrottlerGuard` va `AllExceptionsFilter`. 11-so‘rov daqiqa ichida — 429: matn o‘zbekcha
 * (kutubxona sukuti «ThrottlerException: Too Many Requests» emas — frontend server matnini ko‘rsatadi), errorCode
 * RATE_LIMITED, `Retry-After`; moliya va auditga bormaydi.
 */
describe('AdminReconciliationController — eksport cheklovi HTTP da (G3)', () => {
  const financeSend = jest.fn();
  const identitySend = jest.fn();
  const file = {
    fileName: 'sverka_2027-01-13.csv',
    contentType: 'text/csv; charset=utf-8',
    base64: Buffer.from('\uFEFFKunlik sverka;13.01.2027\r\n', 'utf8').toString(
      'base64',
    ),
    rows: 0,
  };
  let app: INestApplication;
  let port: number;

  beforeAll(async () => {
    @Global()
    @Module({
      providers: [
        {
          provide: ConfigService,
          // RATE_LIMIT_* — sukut (300 / 60 s), REDIS_URL yo‘q — xotira saqlagichi
          useValue: { get: (_key: string, fallback?: unknown) => fallback },
        },
      ],
      exports: [ConfigService],
    })
    class TestConfigModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [TestConfigModule, RateLimitModule, gatewayThrottlerModule()],
      controllers: [AdminReconciliationController],
      providers: [
        { provide: RmqClient.FINANCE, useValue: { send: financeSend } },
        { provide: RmqClient.IDENTITY, useValue: { send: identitySend } },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    // JwtAuthGuard o‘rnida: kirgan foydalanuvchi (rol tekshiruvi bu testda emas)
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as Request & { user: unknown }).user = {
        sub: '6',
        role: Role.FINANCE,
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
    port = (app.getHttpServer().address() as AddressInfo).port;
  });
  afterAll(async () => {
    await app?.close();
  });

  // `agent: false` — keep-alive ulanish qolmasin (ilova yopilgach jest jarayoni toza chiqadi).
  const exportCall = (): Promise<{
    status: number;
    retryAfter: string | undefined;
    body: string;
  }> =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path: '/api/v1/admin/finance/reconciliation/days/2027-01-13/export?format=csv&parts=items',
          agent: false,
          headers: { 'x-requested-with': 'XMLHttpRequest' },
        },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (body += chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode!,
              retryAfter: res.headers['retry-after'] as string | undefined,
              body,
            }),
          );
        },
      );
      req.on('error', reject);
      req.end();
    });

  it('11-eksport daqiqa ichida — 429, o‘zbekcha matn, RATE_LIMITED, Retry-After; moliya va audit chaqirilmaydi', async () => {
    financeSend.mockImplementation(() => of(file));
    identitySend.mockImplementation(() => of(undefined));
    for (let k = 0; k < 10; k++) expect((await exportCall()).status).toBe(200);
    expect(financeSend).toHaveBeenCalledTimes(10);
    expect(identitySend).toHaveBeenCalledTimes(10);

    const blocked = await exportCall();
    expect(blocked.status).toBe(429);
    expect(JSON.parse(blocked.body)).toEqual({
      statusCode: 429,
      message: 'Juda ko‘p so‘rov — birozdan so‘ng qayta urinib ko‘ring',
      errorCode: ErrorCode.RATE_LIMITED,
    });
    expect(RATE_LIMIT_MESSAGE).toBe(JSON.parse(blocked.body).message);
    expect(Number(blocked.retryAfter)).toBeGreaterThan(0);
    expect(Number(blocked.retryAfter)).toBeLessThanOrEqual(60);
    expect(financeSend).toHaveBeenCalledTimes(10);
    expect(identitySend).toHaveBeenCalledTimes(10);
  });
});

/**
 * FE-19 §3–4: kutilayotgan kunlar va kechikkanlar — moliyaga o‘zgarishsiz uzatiladi. §2 (R9): yopilgan farqda yopgan
 * xodimning ismi (`resolution.byName`) — identity’dan, sahifaga bitta so‘rov; topilmasa yoki javob bo‘lmasa — null.
 */
describe('AdminReconciliationController — kutilayotgan kunlar, kechikkanlar, yopgan xodim ismi (FE-19 §2–4)', () => {
  const financeSend = jest.fn();
  const names = [
    { id: '17', name: 'Gulnora Saidova', role: Role.FINANCE },
    { id: '18', name: '', role: Role.FINANCE },
    { id: '6', name: 'Dilnoza Karimova', role: Role.FINANCE },
  ];
  const identitySend = jest.fn((pattern: { cmd: string }) =>
    pattern.cmd === IDENTITY_USER_NAMES ? of(names) : of(undefined),
  );
  const controller = new AdminReconciliationController(
    { send: financeSend } as never,
    { send: identitySend } as never,
  );
  const user = { sub: '6', role: Role.FINANCE } as never;
  const at = '2027-01-14T06:20:00.000Z';
  const resolved = (id: string, by: string) => ({
    id,
    orderId: `90${id}`,
    state: 'RESOLVED',
    diff: -4000,
    resolution: { comment: 'Elchi bilan kelishildi', by, at },
  });
  const open = (id: string) => ({
    id,
    orderId: `90${id}`,
    state: 'DIFF',
    diff: -4000,
    resolution: null,
  });
  const nameCalls = () =>
    identitySend.mock.calls.filter(
      ([pattern]) => pattern.cmd === IDENTITY_USER_NAMES,
    );

  beforeEach(() => {
    financeSend.mockReset();
    identitySend.mockClear();
  });

  it('awaiting, awaiting/items, late — moliyaga o‘zgarishsiz; javob o‘zgarmaydi, identity so‘ralmaydi', async () => {
    const days = [
      {
        day: '2027-01-15',
        finishedOn: '2027-01-14',
        missed: true,
        orders: 1,
        delivered: 1,
        refused: 0,
        collected: null,
        elchiFee: null,
        refusalFee: 0,
        expectedTotal: 251000,
        lateCount: 0,
        lateAmount: 0,
      },
    ];
    financeSend.mockReturnValueOnce(of(days));
    await expect(
      controller.awaiting({ from: '2027-01-13', to: '2027-01-16' }),
    ).resolves.toEqual(days);
    expect(financeSend).toHaveBeenLastCalledWith(
      { cmd: FINANCE_RECONCILIATION_RPC.AWAITING },
      { from: '2027-01-13', to: '2027-01-16' },
    );

    const page = {
      items: [{ id: 'awaiting-9004', state: 'PENDING', resolution: null }],
      total: 1,
      page: 1,
      limit: 10,
      totalPages: 1,
    };
    financeSend.mockReturnValueOnce(of(page));
    const query = { day: '2027-01-15', search: 'L-9004', page: 1, limit: 10 };
    await expect(controller.awaitingItems(query)).resolves.toEqual(page);
    expect(financeSend).toHaveBeenLastCalledWith(
      { cmd: FINANCE_RECONCILIATION_RPC.AWAITING_ITEMS },
      { query },
    );

    financeSend.mockReturnValueOnce(of({ count: 2, amount: 379000 }));
    await expect(controller.late()).resolves.toEqual({
      count: 2,
      amount: 379000,
    });
    expect(financeSend).toHaveBeenLastCalledWith(
      { cmd: FINANCE_RECONCILIATION_RPC.LATE },
      {},
    );
    expect(identitySend).not.toHaveBeenCalled();
  });

  it('moliya 400 (davr 366 kundan oshgan) — xabar o‘zgarishsiz o‘tadi', async () => {
    financeSend.mockReturnValueOnce(
      throwError(() => ({
        statusCode: 400,
        message: 'Davr 366 kundan oshmasin',
      })),
    );
    const error = (await controller
      .awaiting({ from: '2025-01-01', to: '2027-01-16' })
      .catch((e: unknown) => e)) as BadRequestException;
    expect(error.getStatus()).toBe(400);
    expect(error.message).toBe('Davr 366 kundan oshmasin');
  });

  it('awaiting/items so‘rovi: day majburiy, state yo‘q (forbidNonWhitelisted), sahifa son', async () => {
    const parse = async (raw: Record<string, unknown>) => {
      const dto = plainToInstance(AwaitingItemsQueryDto, raw);
      const errors = await validate(dto, {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      return { dto, fields: errors.map((e) => e.property) };
    };
    const ok = await parse({ day: '2027-01-15', page: '2', limit: '20' });
    expect(ok.fields).toEqual([]);
    expect([ok.dto.page, ok.dto.limit]).toEqual([2, 20]);
    expect((await parse({})).fields).toEqual(['day']);
    expect((await parse({ day: '15.01.2027' })).fields).toEqual(['day']);
    expect(
      (await parse({ day: '2027-01-15', state: 'PENDING' })).fields,
    ).toEqual(['state']);
    expect((await parse({ day: '2027-01-15', limit: '101' })).fields).toEqual([
      'limit',
    ]);
  });

  it('posilkalar: yopilgan qatorda byName — bir so‘rov, takrorsiz ID; bo‘sh yoki topilmagan ism — null', async () => {
    const page = {
      items: [
        resolved('311', '17'),
        open('312'),
        resolved('313', '18'),
        resolved('314', '99'),
        resolved('315', '17'),
      ],
      total: 5,
      page: 1,
      limit: 10,
      totalPages: 1,
    };
    financeSend.mockReturnValueOnce(of(page));
    const query = { day: '2027-01-14' };
    const out = await controller.items(query);
    expect(financeSend).toHaveBeenCalledWith(
      { cmd: FINANCE_RECONCILIATION_RPC.ITEMS },
      { query },
    );
    expect(out).toEqual({
      ...page,
      items: [
        {
          ...resolved('311', '17'),
          resolution: {
            ...resolved('311', '17').resolution,
            byName: 'Gulnora Saidova',
          },
        },
        open('312'),
        {
          ...resolved('313', '18'),
          resolution: { ...resolved('313', '18').resolution, byName: null },
        },
        {
          ...resolved('314', '99'),
          resolution: { ...resolved('314', '99').resolution, byName: null },
        },
        {
          ...resolved('315', '17'),
          resolution: {
            ...resolved('315', '17').resolution,
            byName: 'Gulnora Saidova',
          },
        },
      ],
    });
    expect(nameCalls()).toEqual([
      [{ cmd: IDENTITY_USER_NAMES }, { ids: ['17', '18', '99'] }],
    ]);
  });

  it('yopilgan qator yo‘q (yoki `by` bo‘sh) — identity so‘ralmaydi', async () => {
    const page = {
      items: [open('312')],
      total: 1,
      page: 1,
      limit: 10,
      totalPages: 1,
    };
    financeSend.mockReturnValueOnce(of(page));
    await expect(controller.items({})).resolves.toEqual(page);
    financeSend.mockReturnValueOnce(
      of({ run: null, items: [], total: 0, page: 1, limit: 10 }),
    );
    await controller.elchiCheckItems({} as never);
    financeSend.mockReturnValueOnce(
      of({ ...page, items: [resolved('316', '')] }),
    );
    const legacy = await controller.items({});
    expect(legacy.items[0].resolution).toEqual({
      ...resolved('316', '').resolution,
      byName: null,
    });
    expect(identitySend).not.toHaveBeenCalled();
  });

  it('identity javob bermasa (1,5 s) — byName null, ro‘yxat baribir qaytadi', async () => {
    jest.useFakeTimers();
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    identitySend.mockImplementationOnce(() => NEVER);
    try {
      financeSend.mockReturnValueOnce(
        of({
          items: [resolved('311', '17')],
          total: 1,
          page: 1,
          limit: 10,
          totalPages: 1,
        }),
      );
      let settled = false;
      const pending = controller.items({}).then((page) => {
        settled = true;
        return page;
      });
      await jest.advanceTimersByTimeAsync(1_499);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      const page = await pending;
      expect(page.items[0].resolution).toEqual({
        ...resolved('311', '17').resolution,
        byName: null,
      });
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      jest.useRealTimers();
    }
  });

  it('farqni yopish javobida ham byName; audit o‘zgarmaydi', async () => {
    financeSend.mockReturnValueOnce(of(resolved('311', '6')));
    const item = await controller.resolve(
      '311',
      { comment: 'Elchi bilan kelishildi' },
      user,
      '203.0.113.7',
    );
    expect(item.resolution).toEqual({
      comment: 'Elchi bilan kelishildi',
      by: '6',
      at,
      byName: 'Dilnoza Karimova',
    });
    expect(identitySend).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        action: 'finance.reconciliation.resolve',
        entityId: '311',
        meta: {
          orderId: '90311',
          diff: -4000,
          comment: 'Elchi bilan kelishildi',
          ip: '203.0.113.7',
        },
      }),
    );
    expect(nameCalls()).toEqual([
      [{ cmd: IDENTITY_USER_NAMES }, { ids: ['6'] }],
    ]);
  });

  it('Elchi tekshiruvi: farqlar ro‘yxati va yopish javobida byName (ko‘chgan izoh ham)', async () => {
    const carried = {
      id: '905',
      orderId: '1042',
      reasons: [ElchiCheckReason.STATUS],
      resolution: { comment: 'Webhook qayta', by: '17', at, carried: true },
    };
    financeSend.mockReturnValueOnce(
      of({
        run: { id: '41' },
        items: [carried, { id: '906', orderId: '1043', resolution: null }],
        total: 2,
        page: 1,
        limit: 10,
      }),
    );
    const page = await controller.elchiCheckItems({ runId: '41' } as never);
    expect(page.items.map((item) => item.resolution)).toEqual([
      { ...carried.resolution, byName: 'Gulnora Saidova' },
      null,
    ]);
    expect(page).toMatchObject({ run: { id: '41' }, total: 2 });

    financeSend.mockReturnValueOnce(
      of({ ...carried, resolution: { ...carried.resolution, by: '99' } }),
    );
    const item = await controller.elchiCheckResolve(
      '905',
      { comment: 'Webhook qayta' },
      user,
      '203.0.113.7',
    );
    expect(item.resolution).toEqual({
      ...carried.resolution,
      by: '99',
      byName: null,
    });
    expect(nameCalls()).toEqual([
      [{ cmd: IDENTITY_USER_NAMES }, { ids: ['17'] }],
      [{ cmd: IDENTITY_USER_NAMES }, { ids: ['99'] }],
    ]);
  });
});

/**
 * FE-19 review (F4): moliya sverka o‘qishi muddatdan oshsa (503, errorCode RECONCILIATION_TIMEOUT) — `sendRpc` 5xx
 * matnini «Ichki xato» ga almashtiradi; gateway foydalanuvchiga «davrni qisqartiring» deydi. PDF bandligi — 409, matni
 * o‘zgarishsiz o‘tadi. Yakuniy HTTP javob gateway’ning global filtri (AllExceptionsFilter) orqali tekshiriladi.
 */
describe('AdminReconciliationController — moliya muddati tugashi (503) va eksport bandligi (409) (FE-19 review, F4)', () => {
  const financeSend = jest.fn();
  const identitySend = jest.fn(() => of(undefined));
  const controller = new AdminReconciliationController(
    { send: financeSend } as never,
    { send: identitySend } as never,
  );
  const user = { sub: '6', role: Role.FINANCE } as never;
  const panel = { headers: { 'x-requested-with': 'XMLHttpRequest' } } as never;
  const pdf = {
    format: RemittanceExportFormat.PDF,
    parts: [RemittanceExportPart.ITEMS, RemittanceExportPart.TOTALS],
  };
  const response = () => ({ setHeader: jest.fn() });
  /** Moliyadagi RpcHttpExceptionFilter `readTimeoutError()` ni shunday yuboradi. */
  const financeTimeout = () =>
    throwError(() => ({
      statusCode: 503,
      message:
        'Sverka so‘rovi juda uzoq davom etdi — davrni qisqartirib, qayta urinib ko‘ring',
      errorCode: 'RECONCILIATION_TIMEOUT',
    }));
  const BUSY =
    'Eksport band — boshqa PDF tayyorlanmoqda, birozdan so‘ng urinib ko‘ring';
  let logged: jest.SpyInstance;

  /** Gateway’ning global filtri bergan HTTP status va tana. */
  const http = (error: unknown) => {
    const json = jest.fn((body: unknown) => body);
    const status = jest.fn((code: number) => ({ json, code }));
    new AllExceptionsFilter().catch(error, {
      switchToHttp: () => ({
        getResponse: () => ({ status, setHeader: jest.fn() }),
        getRequest: () => ({ method: 'GET', url: '/api/v1/admin/finance' }),
      }),
    } as never);
    return { status: status.mock.calls[0][0], body: json.mock.calls[0][0] };
  };

  beforeEach(() => {
    financeSend.mockReset();
    identitySend.mockClear();
    logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });
  afterEach(() => logged.mockRestore());

  it('muddat tugadi → 503, errorCode RECONCILIATION_TIMEOUT: davr yo‘llarida (days, awaiting) «davrni qisqartiring», qolganida (items, awaiting/items, late, eksport) «birozdan so‘ng qayta urinib ko‘ring»; eksportda audit yo‘q', async () => {
    const res = response();
    const range = RECONCILIATION_TIMEOUT_MESSAGE;
    const retry = RECONCILIATION_TIMEOUT_RETRY_MESSAGE;
    const routes: Array<[string, string, () => Promise<unknown>]> = [
      [
        'days',
        range,
        () => controller.days({ from: '2026-01-17', to: '2027-01-16' }),
      ],
      ['items', retry, () => controller.items({ day: '2027-01-14' })],
      ['items search', retry, () => controller.items({ search: 'L-1284' })],
      [
        'awaiting',
        range,
        () => controller.awaiting({ from: '2026-01-17', to: '2027-01-16' }),
      ],
      [
        'awaiting/items',
        retry,
        () => controller.awaitingItems({ day: '2027-01-15' }),
      ],
      ['late', retry, () => controller.late()],
      [
        'export',
        retry,
        () =>
          controller.exportDay(
            '2027-01-13',
            pdf,
            user,
            '203.0.113.7',
            panel,
            res as never,
          ),
      ],
    ];
    for (const [route, message, call] of routes) {
      financeSend.mockReturnValueOnce(financeTimeout());
      const error = await call().catch((e: unknown) => e);
      expect({ route, error }).toEqual({
        route,
        error: expect.any(ServiceUnavailableException),
      });
      expect({ route, ...http(error) }).toEqual({
        route,
        status: 503,
        body: {
          statusCode: 503,
          message,
          errorCode: 'RECONCILIATION_TIMEOUT',
        },
      });
    }
    expect(financeSend).toHaveBeenCalledTimes(routes.length);
    expect(identitySend).not.toHaveBeenCalled();
    expect(res.setHeader).not.toHaveBeenCalled();
  });

  it('boshqa 5xx (kodsiz yoki boshqa kod) — avvalgidek umumiy «Ichki xato», matn almashtirilmaydi', async () => {
    financeSend.mockReturnValueOnce(
      throwError(() => ({
        statusCode: 503,
        message: 'Moliya ishlamayapti',
        errorCode: 'INTERNAL_ERROR',
      })),
    );
    const coded = (await controller
      .late()
      .catch((e: unknown) => e)) as HttpException;
    expect(coded).not.toBeInstanceOf(ServiceUnavailableException);
    expect(http(coded)).toEqual({
      status: 503,
      body: {
        statusCode: 503,
        message: 'Ichki xato. Birozdan so‘ng qayta urinib ko‘ring',
        errorCode: 'INTERNAL_ERROR',
      },
    });
    financeSend.mockReturnValueOnce(
      throwError(() => ({
        statusCode: 500,
        message: 'relation "finance.order_fact" does not exist',
      })),
    );
    const plain = (await controller
      .days({ from: '2027-01-13', to: '2027-01-16' })
      .catch((e: unknown) => e)) as HttpException;
    expect(plain.getStatus()).toBe(500);
    expect(plain.getResponse()).toBe(
      'Ichki xato. Birozdan so‘ng qayta urinib ko‘ring',
    );
  });

  it('PDF band — 409 o‘z matni bilan (errorCode CONFLICT), audit va fayl yo‘q, xato sifatida log’ga yozilmaydi', async () => {
    financeSend.mockReturnValueOnce(
      throwError(() => ({
        statusCode: 409,
        message: BUSY,
        errorCode: 'CONFLICT',
      })),
    );
    const res = response();
    const error = await controller
      .exportDay('2027-01-13', pdf, user, '203.0.113.7', panel, res as never)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect(http(error)).toEqual({
      status: 409,
      body: { statusCode: 409, message: BUSY, errorCode: 'CONFLICT' },
    });
    expect(financeSend).toHaveBeenCalledWith(
      { cmd: FINANCE_RECONCILIATION_RPC.EXPORT },
      { day: '2027-01-13', format: 'pdf', parts: ['items', 'totals'] },
    );
    expect(identitySend).not.toHaveBeenCalled();
    expect(res.setHeader).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalled();
  });
});
