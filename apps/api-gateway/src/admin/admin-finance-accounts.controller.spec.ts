import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  INestApplication,
  Logger,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { NextFunction, Request, Response } from 'express';
import { request } from 'http';
import { AddressInfo } from 'net';
import { of, throwError } from 'rxjs';
import {
  AllExceptionsFilter,
  ElchiAccountQueryDto,
  ElchiParcelsQueryDto,
  ElchiTariffGapsQueryDto,
  ErrorCode,
  FINANCE_ACCOUNT_OWNER_INVALID,
  FINANCE_ACCOUNT_TYPE_INVALID,
  FINANCE_ACCOUNTS_RPC,
  FinanceAccountEntriesQueryDto,
  FinanceAccountsQueryDto,
  FinanceAccountType,
  RmqClient,
  Role,
  ROLES_KEY,
  RolesGuard,
} from '@app/common';
import {
  RECONCILIATION_TIMEOUT_MESSAGE,
  RECONCILIATION_TIMEOUT_RETRY_MESSAGE,
} from '../withdrawals/reconciliation-timeout';
import {
  ACCOUNTS_TIMEOUT_MESSAGE,
  AdminFinanceAccountsController,
} from './admin-finance-accounts.controller';

type Handler =
  'accounts' | 'entries' | 'elchiAccount' | 'elchiParcels' | 'elchiTariffGaps';
const HANDLERS: Handler[] = [
  'accounts',
  'entries',
  'elchiAccount',
  'elchiParcels',
  'elchiTariffGaps',
];
const ALLOWED = [Role.FINANCE, Role.SUPERADMIN];

/** Moliyadagi RpcHttpExceptionFilter `readTimeoutError()` ni shunday yuboradi. */
const financeTimeout = () =>
  throwError(() => ({
    statusCode: 503,
    message:
      'Sverka so‘rovi juda uzoq davom etdi — davrni qisqartirib, qayta urinib ko‘ring',
    errorCode: ErrorCode.RECONCILIATION_TIMEOUT,
  }));

/**
 * BE-62: moliya hisoblari va Elchi hisobi — gateway yo‘llari. Rollar klass darajasida (FINANCE, SUPERADMIN — TC5),
 * so‘rov moliyaga o‘zgarishsiz boradi, yo‘l qiymatlari gatewayda ham tekshiriladi, muddat tugashi (503) — o‘z matni.
 */
describe('AdminFinanceAccountsController (BE-62)', () => {
  const financeSend = jest.fn();
  const controller = new AdminFinanceAccountsController({
    send: financeSend,
  } as never);
  let logged: jest.SpyInstance;

  beforeEach(() => {
    financeSend.mockReset();
    logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });
  afterEach(() => logged.mockRestore());

  it('TC5: rollar klass darajasida — faqat FINANCE va SUPERADMIN; handlerlarda o‘z @Roles yo‘q (ADMIN ataylab yo‘q)', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminFinanceAccountsController),
    ).toEqual([Role.FINANCE, Role.SUPERADMIN]);
    for (const name of HANDLERS)
      expect([
        name,
        Reflect.getMetadata(
          ROLES_KEY,
          AdminFinanceAccountsController.prototype[name],
        ),
      ]).toEqual([name, undefined]);
  });

  describe.each(HANDLERS)('TC5: haqiqiy RolesGuard — %s', (name) => {
    const guard = new RolesGuard(new Reflector());
    const context = (user: unknown) =>
      ({
        getHandler: () => AdminFinanceAccountsController.prototype[name],
        getClass: () => AdminFinanceAccountsController,
        switchToHttp: () => ({ getRequest: () => ({ user }) }),
      }) as unknown as ExecutionContext;

    it.each(Object.values(Role))('%s', (role) => {
      if (ALLOWED.includes(role))
        expect(guard.canActivate(context({ role }))).toBe(true);
      else
        expect(() => guard.canActivate(context({ role }))).toThrow(
          new ForbiddenException('Bu amal uchun ruxsat yetarli emas'),
        );
    });

    it('foydalanuvchisiz — 403', () => {
      expect(() => guard.canActivate(context(undefined))).toThrow(
        ForbiddenException,
      );
    });
  });

  it('so‘rovlar moliyaga o‘zgarishsiz boradi, javob o‘zgarmaydi', async () => {
    const reply = { generatedAt: '2027-01-17T06:00:00.000Z' };
    const calls: Array<[Handler, () => Promise<unknown>, string, unknown]> = [
      [
        'accounts',
        () =>
          controller.accounts({
            type: FinanceAccountType.AFFILIATE,
            ownerId: '42',
            page: 1,
            limit: 20,
          }),
        FINANCE_ACCOUNTS_RPC.OVERVIEW,
        {
          query: {
            type: FinanceAccountType.AFFILIATE,
            ownerId: '42',
            page: 1,
            limit: 20,
          },
        },
      ],
      [
        'entries',
        () =>
          controller.entries(FinanceAccountType.AFFILIATE, '42', {
            search: 'L-1183',
          }),
        FINANCE_ACCOUNTS_RPC.ENTRIES,
        { type: 'AFFILIATE', ownerId: '42', query: { search: 'L-1183' } },
      ],
      [
        'entries',
        () => controller.entries(FinanceAccountType.ELCHI, '-', {}),
        FINANCE_ACCOUNTS_RPC.ENTRIES,
        { type: 'ELCHI', ownerId: '-', query: {} },
      ],
      [
        'elchiAccount',
        () => controller.elchiAccount({ from: '2026-12-19', to: '2027-01-17' }),
        FINANCE_ACCOUNTS_RPC.ELCHI,
        { query: { from: '2026-12-19', to: '2027-01-17' } },
      ],
      [
        'elchiParcels',
        () => controller.elchiParcels({ bucket: 'D3_7' as never, page: 2 }),
        FINANCE_ACCOUNTS_RPC.ELCHI_PARCELS,
        { query: { bucket: 'D3_7', page: 2 } },
      ],
      [
        'elchiTariffGaps',
        () => controller.elchiTariffGaps({ state: 'OPEN' as never, limit: 50 }),
        FINANCE_ACCOUNTS_RPC.ELCHI_TARIFF_GAPS,
        { query: { state: 'OPEN', limit: 50 } },
      ],
    ];
    for (const [name, call, cmd, data] of calls) {
      financeSend.mockReturnValueOnce(of(reply));
      await expect(call()).resolves.toBe(reply);
      expect([name, ...financeSend.mock.lastCall!]).toEqual([
        name,
        { cmd },
        data,
      ]);
    }
    expect(financeSend).toHaveBeenCalledTimes(calls.length);
  });

  it('yo‘l: ownerId gatewayda ham tekshiriladi — tizim hisobi faqat «-», optovik/sotuvchi faqat raqam; moliyaga bormaydi', () => {
    for (const [type, ownerId] of [
      [FinanceAccountType.ELCHI, '42'],
      [FinanceAccountType.COD_CLEARING, ''],
      [FinanceAccountType.AFFILIATE, '-'],
      [FinanceAccountType.AFFILIATE, '4a'],
      [FinanceAccountType.WHOLESALER, ''],
      [FinanceAccountType.WHOLESALER, '1'.repeat(20)],
    ] as const)
      expect(() => controller.entries(type, ownerId, {})).toThrow(
        new BadRequestException(FINANCE_ACCOUNT_OWNER_INVALID),
      );
    expect(financeSend).not.toHaveBeenCalled();
  });

  it('muddat tugadi → 503 RECONCILIATION_TIMEOUT: hisoblar/yozuvlar — o‘z matni, posilkalar — «birozdan so‘ng», davr yo‘llari — «davrni qisqartiring»', async () => {
    const routes: Array<[Handler, string, () => Promise<unknown>]> = [
      ['accounts', ACCOUNTS_TIMEOUT_MESSAGE, () => controller.accounts({})],
      [
        'entries',
        ACCOUNTS_TIMEOUT_MESSAGE,
        () => controller.entries(FinanceAccountType.PLATFORM_SERVICE, '-', {}),
      ],
      [
        'elchiAccount',
        RECONCILIATION_TIMEOUT_MESSAGE,
        () => controller.elchiAccount({}),
      ],
      [
        'elchiParcels',
        RECONCILIATION_TIMEOUT_RETRY_MESSAGE,
        () => controller.elchiParcels({}),
      ],
      [
        'elchiTariffGaps',
        RECONCILIATION_TIMEOUT_MESSAGE,
        () => controller.elchiTariffGaps({}),
      ],
    ];
    for (const [name, message, call] of routes) {
      financeSend.mockReturnValueOnce(financeTimeout());
      const error = (await call().catch((e: unknown) => e)) as HttpException;
      expect([name, error]).toEqual([
        name,
        expect.any(ServiceUnavailableException),
      ]);
      expect([name, error.getResponse()]).toEqual([
        name,
        { message, errorCode: ErrorCode.RECONCILIATION_TIMEOUT },
      ]);
    }
    expect(ACCOUNTS_TIMEOUT_MESSAGE).toBe(
      'Hisoblar so‘rovi juda uzoq davom etdi — birozdan so‘ng qayta urinib ko‘ring',
    );
  });

  it('moliya 400 va boshqa 5xx — o‘zgarishsiz (matn almashtirilmaydi)', async () => {
    financeSend.mockReturnValueOnce(
      throwError(() => ({
        statusCode: 400,
        message: 'ownerId faqat WHOLESALER yoki AFFILIATE bilan',
      })),
    );
    const bad = (await controller
      .accounts({ ownerId: '42' })
      .catch((e: unknown) => e)) as HttpException;
    expect(bad.getStatus()).toBe(400);
    expect(bad.message).toBe('ownerId faqat WHOLESALER yoki AFFILIATE bilan');

    financeSend.mockReturnValueOnce(
      throwError(() => ({
        statusCode: 503,
        message: 'Moliya ishlamayapti',
        errorCode: 'INTERNAL_ERROR',
      })),
    );
    const other = (await controller
      .elchiAccount({})
      .catch((e: unknown) => e)) as HttpException;
    expect(other).not.toBeInstanceOf(ServiceUnavailableException);
    expect(other.getResponse()).toEqual({
      message: 'Ichki xato. Birozdan so‘ng qayta urinib ko‘ring',
      errorCode: 'INTERNAL_ERROR',
    });
  });

  it('so‘rov DTO lari (whitelist + forbidNonWhitelisted): sahifa, enumlar, kunlar, qidiruv, noma’lum parametr', async () => {
    const fields = async (
      cls: new () => object,
      raw: Record<string, unknown>,
    ) => {
      const errors = await validate(plainToInstance(cls, raw), {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      return errors.map((e) => e.property);
    };
    const ok = plainToInstance(FinanceAccountsQueryDto, {
      type: 'AFFILIATE',
      ownerId: '42',
      page: '2',
      limit: '100',
    });
    expect(await validate(ok)).toEqual([]);
    expect([ok.page, ok.limit]).toEqual([2, 100]);

    const cases: Array<[new () => object, Record<string, unknown>, string]> = [
      [FinanceAccountsQueryDto, { limit: '101' }, 'limit'],
      [FinanceAccountsQueryDto, { page: '0' }, 'page'],
      [FinanceAccountsQueryDto, { type: 'SHOP' }, 'type'],
      [FinanceAccountsQueryDto, { ownerId: '4a' }, 'ownerId'],
      [FinanceAccountsQueryDto, { sotuvchi: '1' }, 'sotuvchi'],
      [FinanceAccountEntriesQueryDto, { state: 'FOO' }, 'state'],
      [FinanceAccountEntriesQueryDto, { journalKind: 'X' }, 'journalKind'],
      [FinanceAccountEntriesQueryDto, { from: '2026-1-1' }, 'from'],
      [FinanceAccountEntriesQueryDto, { search: 'x'.repeat(65) }, 'search'],
      [ElchiAccountQueryDto, { to: '17.01.2027' }, 'to'],
      [ElchiAccountQueryDto, { page: '1' }, 'page'],
      [ElchiParcelsQueryDto, { bucket: '8+' }, 'bucket'],
      [ElchiParcelsQueryDto, { search: 'x'.repeat(65) }, 'search'],
      [ElchiTariffGapsQueryDto, { state: 'PENDING' }, 'state'],
      [ElchiTariffGapsQueryDto, { limit: '101' }, 'limit'],
    ];
    for (const [cls, raw, field] of cases)
      expect([cls.name, raw, await fields(cls, raw)]).toEqual([
        cls.name,
        raw,
        [field],
      ]);
    expect(
      await fields(FinanceAccountEntriesQueryDto, {
        state: 'REVERSED',
        journalKind: 'ORDER_REVERSAL',
        from: '2027-01-01',
        to: '2027-01-17',
        search: 'withdrawal:15',
      }),
    ).toEqual([]);
    expect(
      await fields(ElchiTariffGapsQueryDto, {
        from: '2026-12-19',
        to: '2027-01-17',
        state: 'MATCHED',
        search: 'L-1184',
      }),
    ).toEqual([]);
  });
});

/**
 * Haqiqiy HTTP: global ValidationPipe (main.ts dagi kabi), RolesGuard va AllExceptionsFilter. Yo‘l tartibi
 * (`elchi-account/parcels` `elchi-account` ga tushmaydi), yo‘l qiymatlari 400 o‘zbekcha matn bilan, ADMIN 403.
 */
describe('AdminFinanceAccountsController — HTTP (yo‘llar, 400, 403, 503)', () => {
  const financeSend = jest.fn();
  let app: INestApplication;
  let port: number;
  let logged: jest.SpyInstance;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminFinanceAccountsController],
      providers: [
        { provide: RmqClient.FINANCE, useValue: { send: financeSend } },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    // JwtAuthGuard o‘rnida: rol sarlavhadan (test uchun)
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as Request & { user: unknown }).user = {
        sub: '6',
        role: req.headers['x-test-role'] ?? Role.FINANCE,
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
  beforeEach(() => {
    financeSend.mockReset();
    financeSend.mockImplementation(() => of({ ok: true }));
    logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });
  afterEach(() => logged.mockRestore());

  // `agent: false` — keep-alive ulanish qolmasin (ilova yopilgach jest jarayoni toza chiqadi).
  const get = (
    path: string,
    role: Role = Role.FINANCE,
  ): Promise<{ status: number; body: Record<string, unknown> }> =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path: `/api/v1/admin/finance/${path}`,
          agent: false,
          headers: { 'x-test-role': role },
        },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (body += chunk));
          res.on('end', () =>
            resolve({ status: res.statusCode!, body: JSON.parse(body) }),
          );
        },
      );
      req.on('error', reject);
      req.end();
    });

  it('5 yo‘l o‘z RPC siga boradi (elchi-account/parcels va tariff-gaps soyalanmaydi); so‘rov raqamlari son bo‘ladi', async () => {
    const cases: Array<[string, string, unknown]> = [
      [
        'accounts?type=AFFILIATE&ownerId=42&page=2&limit=5',
        FINANCE_ACCOUNTS_RPC.OVERVIEW,
        { query: { type: 'AFFILIATE', ownerId: '42', page: 2, limit: 5 } },
      ],
      [
        'accounts/AFFILIATE/42/entries?state=HOLD&journalKind=ORDER_DELIVERED&from=2027-01-01&to=2027-01-17&search=L-1183&page=1',
        FINANCE_ACCOUNTS_RPC.ENTRIES,
        {
          type: 'AFFILIATE',
          ownerId: '42',
          query: {
            state: 'HOLD',
            journalKind: 'ORDER_DELIVERED',
            from: '2027-01-01',
            to: '2027-01-17',
            search: 'L-1183',
            page: 1,
          },
        },
      ],
      [
        'accounts/ELCHI/-/entries',
        FINANCE_ACCOUNTS_RPC.ENTRIES,
        { type: 'ELCHI', ownerId: '-', query: {} },
      ],
      [
        'elchi-account?from=2026-12-19&to=2027-01-17',
        FINANCE_ACCOUNTS_RPC.ELCHI,
        { query: { from: '2026-12-19', to: '2027-01-17' } },
      ],
      [
        'elchi-account/parcels?bucket=D3_7&search=L-1183&limit=10',
        FINANCE_ACCOUNTS_RPC.ELCHI_PARCELS,
        { query: { bucket: 'D3_7', search: 'L-1183', limit: 10 } },
      ],
      [
        'elchi-account/tariff-gaps?state=MATCHED&from=2026-12-19',
        FINANCE_ACCOUNTS_RPC.ELCHI_TARIFF_GAPS,
        { query: { state: 'MATCHED', from: '2026-12-19' } },
      ],
    ];
    for (const [path, cmd, data] of cases) {
      financeSend.mockClear();
      const res = await get(path);
      expect([path, res.status, res.body]).toEqual([path, 200, { ok: true }]);
      expect([path, financeSend.mock.calls]).toEqual([path, [[{ cmd }, data]]]);
    }
  });

  it('yo‘l qiymatlari: noma’lum tur — 400 «Hisob turi noto‘g‘ri»; tizim hisobida raqam, sotuvchida «-» — 400; moliyaga bormaydi', async () => {
    const cases: Array<[string, string]> = [
      ['accounts/FOO/-/entries', FINANCE_ACCOUNT_TYPE_INVALID],
      ['accounts/affiliate/42/entries', FINANCE_ACCOUNT_TYPE_INVALID],
      ['accounts/ELCHI/42/entries', FINANCE_ACCOUNT_OWNER_INVALID],
      ['accounts/AFFILIATE/-/entries', FINANCE_ACCOUNT_OWNER_INVALID],
      ['accounts/WHOLESALER/4a/entries', FINANCE_ACCOUNT_OWNER_INVALID],
    ];
    for (const [path, message] of cases)
      expect([path, await get(path)]).toEqual([
        path,
        {
          status: 400,
          body: {
            statusCode: 400,
            message,
            errorCode: ErrorCode.VALIDATION_ERROR,
          },
        },
      ]);
    expect(financeSend).not.toHaveBeenCalled();
  });

  it('so‘rov tekshiruvi: noma’lum parametr (`sotuvchi`), limit > 100, `bucket=8+` — 400; moliyaga bormaydi', async () => {
    for (const path of [
      'accounts?sotuvchi=42',
      'accounts?limit=101',
      'accounts/ELCHI/-/entries?state=FOO',
      'elchi-account?from=2026-1-1',
      'elchi-account/parcels?bucket=8%2B',
      'elchi-account/tariff-gaps?state=PENDING',
    ])
      expect([path, (await get(path)).status]).toEqual([path, 400]);
    expect(financeSend).not.toHaveBeenCalled();
  });

  it('TC5 HTTP da: ADMIN, AFFILIATE, WAREHOUSE — 403 har 5 yo‘lda; SUPERADMIN — 200', async () => {
    const paths = [
      'accounts',
      'accounts/AFFILIATE/42/entries',
      'elchi-account',
      'elchi-account/parcels',
      'elchi-account/tariff-gaps',
    ];
    for (const path of paths) {
      for (const role of [Role.ADMIN, Role.AFFILIATE, Role.WAREHOUSE])
        expect([path, role, await get(path, role)]).toEqual([
          path,
          role,
          {
            status: 403,
            body: {
              statusCode: 403,
              message: 'Bu amal uchun ruxsat yetarli emas',
              errorCode: ErrorCode.FORBIDDEN,
            },
          },
        ]);
      expect([path, (await get(path, Role.SUPERADMIN)).status]).toEqual([
        path,
        200,
      ]);
    }
    expect(financeSend).toHaveBeenCalledTimes(paths.length);
  });

  it('moliya muddati tugadi — 503, errorCode RECONCILIATION_TIMEOUT, yo‘lga mos matn', async () => {
    const cases: Array<[string, string]> = [
      ['accounts', ACCOUNTS_TIMEOUT_MESSAGE],
      ['accounts/CALL_CENTER/-/entries', ACCOUNTS_TIMEOUT_MESSAGE],
      ['elchi-account', RECONCILIATION_TIMEOUT_MESSAGE],
      ['elchi-account/parcels', RECONCILIATION_TIMEOUT_RETRY_MESSAGE],
      ['elchi-account/tariff-gaps', RECONCILIATION_TIMEOUT_MESSAGE],
    ];
    for (const [path, message] of cases) {
      financeSend.mockImplementationOnce(financeTimeout);
      expect([path, await get(path)]).toEqual([
        path,
        {
          status: 503,
          body: {
            statusCode: 503,
            message,
            errorCode: ErrorCode.RECONCILIATION_TIMEOUT,
          },
        },
      ]);
    }
  });
});
