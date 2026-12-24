import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { request } from 'http';
import { AddressInfo } from 'net';
import { of, throwError } from 'rxjs';
import {
  AllExceptionsFilter,
  FINANCE_SETTINGS_RPC,
  FINANCE_SETTLEMENT_RPC,
  FINANCE_WITHDRAWAL_RPC,
  OPERATOR_BONUS_RPC,
  RmqClient,
  Role,
  RolesGuard,
} from '@app/common';
import { AdminAuditController } from './admin-audit.controller';
import { AdminPricingController } from './admin-pricing.controller';
import { AdminOperatorBonusController } from '../leads/admin-operator-bonus.controller';
import { AdminFinanceSettingsController } from '../withdrawals/admin-finance-settings.controller';
import { AdminSettlementsController } from '../withdrawals/admin-settlements.controller';
import { AdminWithdrawalsController } from '../withdrawals/admin-withdrawals.controller';

/**
 * BE-27 (TC1, ADM-6; QA 2026-12-16): har sozlama yo‘li va pul yechish amali haqiqiy HTTP orqali — qiymat o‘zgaradi →
 * `GET /admin/audit?entityType=…` da kim (actorId, actorName), qachon (createdAt), eski, yangi va izoh; izohsiz — 400
 * va hech narsa o‘zgarmaydi. Global ValidationPipe main.ts dagi kabi; servislar — holat saqlaydigan stublar, identity —
 * xotiradagi audit jurnali (`identity.audit.log` / `identity.audit.list`).
 */
describe('BE-27: sozlama va pul amallari auditi — HTTP (izoh majburiy, kim/qachon/eski/yangi/izoh)', () => {
  interface AuditRow {
    id: string;
    actorId: string | null;
    action: string;
    entityType: string | null;
    entityId: string | null;
    meta: Record<string, unknown>;
    createdAt: string;
  }
  const NAMES: Record<string, string> = {
    '1': 'Superadmin Shodiyor',
    '6': 'Moliya Dilnoza',
    '8': 'Admin Nodira',
  };

  let audit: AuditRow[];
  let auditFailures: number;
  let settlement: Record<string, unknown>;
  let policies: Map<string, Record<string, unknown>>;
  let tariffs: Array<Record<string, unknown>>;
  let bonus: {
    upsellBonus: number;
    saleBonus: number;
    updatedBy: string | null;
  };
  let financeSettings: Record<string, number>;
  let withdrawals: Map<string, Record<string, unknown>>;

  const identitySend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      if (cmd === 'identity.audit.log') {
        if (auditFailures > 0) {
          auditFailures--;
          return throwError(() => new Error('identity javob bermadi'));
        }
        const row = {
          id: String(audit.length + 1),
          actorId: data.actorId ?? null,
          action: data.action,
          entityType: data.entityType ?? null,
          entityId: data.entityId ?? null,
          meta: data.meta,
          createdAt: new Date().toISOString(),
        };
        audit.push(row);
        return of(row);
      }
      if (cmd === 'identity.audit.list') {
        const q = data.query ?? {};
        const items = audit
          .filter(
            (row) =>
              (!q.entityType || row.entityType === q.entityType) &&
              (!q.entityId || row.entityId === q.entityId) &&
              (!q.action || row.action === q.action),
          )
          .reverse()
          .map((row) => ({
            ...row,
            actorName: row.actorId ? (NAMES[row.actorId] ?? null) : null,
          }));
        return of({
          items,
          total: items.length,
          page: 1,
          limit: 20,
          totalPages: 1,
        });
      }
      if (cmd === 'identity.affiliate.profile.get')
        return of({ firstName: 'Jasur', lastName: 'Tursunov' });
      return throwError(() => new Error(`kutilmagan identity: ${cmd}`));
    },
  );

  const financeSend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      switch (cmd) {
        case FINANCE_SETTLEMENT_RPC.SETTINGS_GET:
          return of({ ...settlement });
        case FINANCE_SETTLEMENT_RPC.SETTINGS_UPDATE:
          for (const [key, value] of Object.entries(data.dto))
            if (value !== undefined) settlement[key] = value;
          return of({ ...settlement });
        case FINANCE_SETTINGS_RPC.SET: {
          const before = financeSettings[data.key];
          financeSettings[data.key] = data.value;
          return of({
            key: data.key,
            before,
            after: data.value,
            effectiveFrom: '2026-12-19T00:00:00.000Z',
          });
        }
        case FINANCE_WITHDRAWAL_RPC.GET:
          return of({ ...withdrawals.get(data.id) });
        case FINANCE_WITHDRAWAL_RPC.APPROVE: {
          const row = withdrawals.get(data.id)!;
          (row.approvals as unknown[]).push({ approvedBy: data.approverId });
          if (
            (row.approvals as unknown[]).length >= Number(row.requiredApprovals)
          )
            row.status = 'APPROVED';
          return of({ ...row });
        }
        case FINANCE_WITHDRAWAL_RPC.REJECT: {
          const row = withdrawals.get(data.id)!;
          Object.assign(row, { status: 'REJECTED', rejectReason: data.reason });
          return of({ ...row });
        }
        case FINANCE_WITHDRAWAL_RPC.PAID: {
          // takror «To‘landi» — o‘sha natija (finance-service kabi)
          const row = withdrawals.get(data.id)!;
          Object.assign(row, { status: 'PAID', payoutMode: 'MANUAL' });
          return of({ ...row });
        }
      }
      return throwError(() => new Error(`kutilmagan finance: ${cmd}`));
    },
  );

  const catalogSend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      switch (cmd) {
        case 'catalog.pricing.policy-set': {
          const key = `${data.scope}:${data.scopeId ?? ''}`;
          const before = { ...(policies.get(key) ?? {}) };
          const after = { ...before, ...data.dto };
          policies.set(key, after);
          return of({ before, after });
        }
        case 'catalog.pricing.tariff-list':
          return of(
            [...tariffs].sort(
              (a, b) =>
                Date.parse(String(b.effectiveFrom)) -
                  Date.parse(String(a.effectiveFrom)) ||
                Number(b.id) - Number(a.id),
            ),
          );
        case 'catalog.pricing.tariff-add': {
          const row = {
            id: String(tariffs.length + 1),
            ...data.dto,
            effectiveFrom: new Date(
              data.dto.effectiveFrom ?? Date.now(),
            ).toISOString(),
            createdBy: data.actorId,
          };
          tariffs.push(row);
          return of(row);
        }
      }
      return throwError(() => new Error(`kutilmagan catalog: ${cmd}`));
    },
  );

  const leadSend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      if (cmd === OPERATOR_BONUS_RPC.SETTINGS_GET)
        return of({ ...bonus, updatedAt: null });
      if (cmd === OPERATOR_BONUS_RPC.SETTINGS_SET) {
        // BE-51: yuborilgan summa o‘zgaradi, yuborilmagani qoladi
        bonus = {
          upsellBonus: data.upsellBonus ?? bonus.upsellBonus,
          saleBonus: data.saleBonus ?? bonus.saleBonus,
          updatedBy: data.actorId,
        };
        return of({ ...bonus, updatedAt: '2026-12-19T09:00:00.000Z' });
      }
      return throwError(() => new Error(`kutilmagan lead: ${cmd}`));
    },
  );

  let app: INestApplication;
  let port: number;
  let logged: jest.SpyInstance;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        AdminAuditController,
        AdminPricingController,
        AdminSettlementsController,
        AdminFinanceSettingsController,
        AdminOperatorBonusController,
        AdminWithdrawalsController,
      ],
      providers: [
        { provide: RmqClient.IDENTITY, useValue: { send: identitySend } },
        { provide: RmqClient.FINANCE, useValue: { send: financeSend } },
        { provide: RmqClient.CATALOG, useValue: { send: catalogSend } },
        { provide: RmqClient.LEAD, useValue: { send: leadSend } },
        {
          provide: RmqClient.NOTIFICATION,
          useValue: { emit: jest.fn(() => of(undefined)) },
        },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    // JwtAuthGuard o‘rnida: foydalanuvchi va rol sarlavhadan (test uchun)
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as Request & { user: unknown }).user = {
        sub: String(req.headers['x-test-user'] ?? '1'),
        role: req.headers['x-test-role'] ?? Role.SUPERADMIN,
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
    audit = [];
    auditFailures = 0;
    settlement = {
      returnWindowDays: 10,
      payerName: 'Elchi Marketplace MChJ',
      payerTin: '305000000',
      payerAccount: '20208000900100000001',
      payerMfo: '00450',
      payerBankName: 'Ipoteka bank',
      paymentPurposeCode: '00668',
    };
    policies = new Map([
      ['GLOBAL:', { kSale70: 29688, targetMargin: 9000 }],
      ['CATEGORY:5', { kSale70: null, targetMargin: null }],
      ['PRODUCT:42', { deliveryMode: null, visibleCenter: null }],
    ]);
    tariffs = [
      {
        id: '1',
        centerBase: 35000,
        baseWeightGrams: 3000,
        perExtraKg: 3500,
        addressExtra: 15000,
        effectiveFrom: '2026-10-01T00:00:00.000Z',
      },
      {
        id: '2',
        centerBase: 40000,
        baseWeightGrams: 3000,
        perExtraKg: 4000,
        addressExtra: 20000,
        effectiveFrom: '2026-11-30T19:00:00.000Z',
      },
    ];
    bonus = { upsellBonus: 10000, saleBonus: 0, updatedBy: null };
    financeSettings = { refusal_fee: 20000, withdrawal_min: 50000 };
    withdrawals = new Map(
      [
        { id: '12', amount: 1_000_000, requiredApprovals: 1 },
        { id: '13', amount: 6_000_000, requiredApprovals: 2 },
        { id: '14', amount: 700_000, requiredApprovals: 1 },
      ].map((row) => [
        row.id,
        {
          ...row,
          affiliateId: '42',
          taxAmount: row.amount / 100,
          netAmount: row.amount - row.amount / 100,
          status: 'REQUESTED',
          approvals: [],
          payoutMode: null,
          rejectReason: null,
        },
      ]),
    );
    for (const send of [identitySend, financeSend, catalogSend, leadSend])
      send.mockClear();
    logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });
  afterEach(() => logged.mockRestore());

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
            'x-test-user': user.id ?? '1',
            'x-test-role': user.role ?? Role.SUPERADMIN,
            // trust proxy yo‘q — @Ip() socket manzili; IP auditga tushishi meta.ip bilan tekshiriladi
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

  /** `GET /admin/audit?entityType=…` — superadmin ko‘radigan yozuvlar (yangisi tepada). */
  const auditOf = async (entityType: string, entityId?: string) => {
    const query = new URLSearchParams({ entityType });
    if (entityId) query.set('entityId', entityId);
    const res = await call('GET', `admin/audit?${query.toString()}`);
    expect(res.status).toBe(200);
    return res.body.items as Array<AuditRow & { actorName: string | null }>;
  };

  /** TC1: kim, qachon, eski, yangi va izoh. */
  const expectEntry = (
    entry: AuditRow & { actorName: string | null },
    expected: {
      actorId: string;
      action: string;
      entityId: string;
      before: unknown;
      after: unknown;
      comment?: string;
    },
    startedAt: number,
  ) => {
    expect(entry).toMatchObject({
      actorId: expected.actorId,
      actorName: NAMES[expected.actorId],
      action: expected.action,
      entityId: expected.entityId,
    });
    const at = Date.parse(entry.createdAt);
    expect(at).toBeGreaterThanOrEqual(startedAt);
    expect(at).toBeLessThanOrEqual(Date.now());
    expect(entry.meta.before).toEqual(expected.before);
    expect(entry.meta.after).toEqual(expected.after);
    if (expected.comment !== undefined)
      expect(entry.meta.comment).toBe(expected.comment);
    expect(entry.meta.ip).toEqual(expect.stringContaining('127.0.0.1'));
  };

  /** Sozlama yo‘llari: [nom, usul, yo‘l, tana (izohsiz), audit entityType, entityId, rol, o‘zgaradigan servis]. */
  const SETTINGS_ROUTES = [
    [
      'hisob-kitob sozlamalari',
      'PUT',
      'admin/finance/settlements/settings',
      { payerAccount: '20208000900100000002', returnWindowDays: 14 },
      'SettlementSettings',
      'settlement',
      Role.SUPERADMIN,
      financeSend,
    ],
    [
      'global narx sozlamasi',
      'PUT',
      'admin/pricing/policy',
      { kSale70: 30000 },
      'PricePolicy',
      'GLOBAL',
      Role.SUPERADMIN,
      catalogSend,
    ],
    [
      'kategoriya narx sozlamasi',
      'PUT',
      'admin/pricing/policy/categories/5',
      { targetMargin: 9500 },
      'PricePolicy',
      '5',
      Role.SUPERADMIN,
      catalogSend,
    ],
    [
      'mahsulot narx sozlamasi (admin)',
      'PUT',
      'admin/products/42/price-policy',
      { deliveryMode: 'FREE', visibleCenter: 25000 },
      'Product',
      '42',
      Role.ADMIN,
      catalogSend,
    ],
    [
      'Elchi tarifi',
      'POST',
      'admin/pricing/elchi-tariffs',
      {
        centerBase: 42000,
        baseWeightGrams: 3000,
        perExtraKg: 4500,
        addressExtra: 21000,
        effectiveFrom: '2027-01-01T00:00:00+05:00',
      },
      'ElchiTariff',
      '3',
      Role.SUPERADMIN,
      catalogSend,
    ],
    [
      'operator upsell bonusi',
      'PUT',
      'admin/operator-bonus',
      { upsellBonus: 12000 },
      'OperatorBonusSetting',
      '1',
      Role.SUPERADMIN,
      leadSend,
    ],
    [
      'moliya sozlamasi (rad to‘lovi)',
      'PUT',
      'admin/finance/settings/refusal_fee',
      { value: 25000 },
      'FinanceSetting',
      'refusal_fee',
      Role.SUPERADMIN,
      financeSend,
    ],
  ] as const;

  it.each(SETTINGS_ROUTES)(
    '%s: izohsiz, bo‘sh yoki 3 belgidan qisqa izoh — 400; qiymat o‘zgarmaydi, auditga hech narsa',
    async (_name, method, path, body, entityType, _entityId, role, service) => {
      const user = { id: role === Role.ADMIN ? '8' : '1', role };
      for (const comment of [undefined, '', '   ', 'ab']) {
        const res = await call(
          method,
          path,
          comment === undefined ? body : { ...body, comment },
          user,
        );
        expect(res.status).toBe(400);
        expect(res.body.details).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ field: 'comment' }),
          ]),
        );
      }
      expect(service).not.toHaveBeenCalled();
      expect(await auditOf(entityType)).toEqual([]);
    },
  );

  it('hisob-kitob sozlamalari: rekvizit va qaytarish muddati → auditda faqat berilgan maydonlar, eski va yangi, izoh', async () => {
    const startedAt = Date.now();
    const comment = 'Moliya bo‘limi so‘rovi (Dilnoza): bank hisobi almashdi';
    const res = await call('PUT', 'admin/finance/settlements/settings', {
      payerAccount: '20208000900100000002',
      returnWindowDays: 14,
      comment,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      payerAccount: '20208000900100000002',
      returnWindowDays: 14,
      payerName: 'Elchi Marketplace MChJ',
    });
    // izoh moliyaga ketmaydi
    expect(financeSend).toHaveBeenCalledWith(
      { cmd: FINANCE_SETTLEMENT_RPC.SETTINGS_UPDATE },
      {
        dto: { payerAccount: '20208000900100000002', returnWindowDays: 14 },
        changedBy: '1',
      },
    );
    const [entry, ...rest] = await auditOf('SettlementSettings');
    expect(rest).toEqual([]);
    expectEntry(
      entry,
      {
        actorId: '1',
        action: 'finance.settlement-settings.update',
        entityId: 'settlement',
        before: { payerAccount: '20208000900100000001', returnWindowDays: 10 },
        after: { payerAccount: '20208000900100000002', returnWindowDays: 14 },
        comment,
      },
      startedAt,
    );
  });

  it('hisob-kitob sozlamalari: izoh bor, lekin maydon yo‘q — 400, moliyaga va auditga hech narsa', async () => {
    const res = await call('PUT', 'admin/finance/settlements/settings', {
      comment: 'Hech narsa o‘zgarmaydi',
    });
    expect(res.status).toBe(400);
    expect(financeSend).not.toHaveBeenCalled();
    expect(await auditOf('SettlementSettings')).toEqual([]);
  });

  it.each([
    [
      'global',
      'admin/pricing/policy',
      { kSale70: 30000 },
      'PricePolicy',
      'GLOBAL',
      { kSale70: 29688, targetMargin: 9000 },
      { kSale70: 30000, targetMargin: 9000 },
      Role.SUPERADMIN,
    ],
    [
      'kategoriya',
      'admin/pricing/policy/categories/5',
      { targetMargin: 9500 },
      'PricePolicy',
      '5',
      { kSale70: null, targetMargin: null },
      { kSale70: null, targetMargin: 9500 },
      Role.SUPERADMIN,
    ],
    [
      'mahsulot (admin)',
      'admin/products/42/price-policy',
      { deliveryMode: 'FREE', visibleCenter: 25000 },
      'Product',
      '42',
      { deliveryMode: null, visibleCenter: null },
      { deliveryMode: 'FREE', visibleCenter: 25000 },
      Role.ADMIN,
    ],
  ] as const)(
    'narx sozlamasi (%s) → auditda kim, qachon, eski, yangi, izoh; izoh katalogga ketmaydi',
    async (_name, path, body, entityType, entityId, before, after, role) => {
      const startedAt = Date.now();
      const actorId = role === Role.ADMIN ? '8' : '1';
      const comment = '  Superadmin so‘rovi (Shodiyor): Elchi tarifi oshdi  ';
      const res = await call(
        'PUT',
        path,
        { ...body, comment },
        { id: actorId, role },
      );
      expect(res.status).toBe(200);
      expect(res.body).toEqual(after);
      expect(catalogSend).toHaveBeenCalledWith(
        { cmd: 'catalog.pricing.policy-set' },
        expect.objectContaining({ dto: body, actorId }),
      );
      const [entry] = await auditOf(entityType, entityId);
      expectEntry(
        entry,
        {
          actorId,
          action: 'pricing.policy.update',
          entityId,
          before,
          after,
          comment: comment.trim(),
        },
        startedAt,
      );
    },
  );

  it('Elchi tarifi → auditda eski tarif (yangisi kuchga kirgan paytdagi) va yangi tarif, izoh', async () => {
    const startedAt = Date.now();
    const comment = 'Elchi xati 2026-12-18: tarif oshdi';
    const res = await call('POST', 'admin/pricing/elchi-tariffs', {
      centerBase: 42000,
      baseWeightGrams: 3000,
      perExtraKg: 4500,
      addressExtra: 21000,
      effectiveFrom: '2027-01-01T00:00:00+05:00',
      comment,
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: '3', centerBase: 42000 });
    expect(catalogSend).toHaveBeenCalledWith(
      { cmd: 'catalog.pricing.tariff-add' },
      {
        dto: {
          centerBase: 42000,
          baseWeightGrams: 3000,
          perExtraKg: 4500,
          addressExtra: 21000,
          effectiveFrom: '2027-01-01T00:00:00+05:00',
        },
        actorId: '1',
      },
    );
    const [entry] = await auditOf('ElchiTariff', '3');
    expectEntry(
      entry,
      {
        actorId: '1',
        action: 'pricing.elchi-tariff.add',
        entityId: '3',
        before: {
          id: '2',
          centerBase: 40000,
          baseWeightGrams: 3000,
          perExtraKg: 4000,
          addressExtra: 20000,
          effectiveFrom: '2026-11-30T19:00:00.000Z',
        },
        after: {
          id: '3',
          centerBase: 42000,
          baseWeightGrams: 3000,
          perExtraKg: 4500,
          addressExtra: 21000,
          effectiveFrom: '2026-12-31T19:00:00.000Z',
        },
        comment,
      },
      startedAt,
    );
  });

  it('Elchi tarifi o‘tgan sanaga (2-tarifdan oldin) — eski tarif o‘sha paytdagi (1-tarif); birinchi tarifda eski — null', async () => {
    const comment = 'Kechikkan kiritish (Dilshod)';
    await call('POST', 'admin/pricing/elchi-tariffs', {
      centerBase: 36000,
      baseWeightGrams: 3000,
      perExtraKg: 3600,
      addressExtra: 16000,
      effectiveFrom: '2026-11-01T00:00:00+05:00',
      comment,
    });
    expect((await auditOf('ElchiTariff', '3'))[0].meta.before).toMatchObject({
      id: '1',
      centerBase: 35000,
    });
    tariffs = [];
    await call('POST', 'admin/pricing/elchi-tariffs', {
      centerBase: 40000,
      baseWeightGrams: 3000,
      perExtraKg: 4000,
      addressExtra: 20000,
      comment,
    });
    expect((await auditOf('ElchiTariff', '1'))[0].meta.before).toBeNull();
  });

  it('operator upsell bonusi → auditda eski va yangi summa, izoh', async () => {
    const startedAt = Date.now();
    const comment = 'Ega qarori (2026-12-19): bonus 12 000';
    const res = await call('PUT', 'admin/operator-bonus', {
      upsellBonus: 12000,
      comment,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ upsellBonus: 12000, updatedBy: '1' });
    expect(leadSend).toHaveBeenCalledWith(
      { cmd: OPERATOR_BONUS_RPC.SETTINGS_SET },
      { actorId: '1', upsellBonus: 12000 },
    );
    const [entry] = await auditOf('OperatorBonusSetting');
    expectEntry(
      entry,
      {
        actorId: '1',
        action: 'operator-bonus.settings',
        entityId: '1',
        before: 10000,
        after: 12000,
        comment,
      },
      startedAt,
    );
  });

  it('BE-51: sotuv bonusi → faqat `saleBonus` yuboriladi (upsell o‘zgarmaydi), auditda `field`, eski, yangi, izoh', async () => {
    const startedAt = Date.now();
    const comment = 'Ega qarori (EQ-04 taklifi): sotuv bonusi 5 000';
    const res = await call('PUT', 'admin/operator-bonus', {
      saleBonus: 5000,
      comment,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ saleBonus: 5000, upsellBonus: 10000 });
    expect(leadSend).toHaveBeenCalledWith(
      { cmd: OPERATOR_BONUS_RPC.SETTINGS_SET },
      { actorId: '1', saleBonus: 5000 },
    );
    const entries = await auditOf('OperatorBonusSetting');
    expect(entries).toHaveLength(1);
    expectEntry(
      entries[0],
      {
        actorId: '1',
        action: 'operator-bonus.settings',
        entityId: '1',
        before: 0,
        after: 5000,
        comment,
      },
      startedAt,
    );
    expect(entries[0].meta.field).toBe('saleBonus');

    // ikkala summa — ikkita yozuv; summasiz (faqat izoh) yoki manfiy — 400, hech narsa o‘zgarmaydi
    const both = await call('PUT', 'admin/operator-bonus', {
      upsellBonus: 12000,
      saleBonus: 6000,
      comment,
    });
    expect(both.status).toBe(200);
    expect(
      (await auditOf('OperatorBonusSetting')).map((e) => e.meta.field).sort(),
    ).toEqual(['saleBonus', 'saleBonus', 'upsellBonus']);
    leadSend.mockClear();
    for (const body of [{ comment }, { saleBonus: -1, comment }])
      expect((await call('PUT', 'admin/operator-bonus', body)).status).toBe(
        400,
      );
    expect(leadSend).not.toHaveBeenCalledWith(
      { cmd: OPERATOR_BONUS_RPC.SETTINGS_SET },
      expect.anything(),
    );
  });

  it('moliya sozlamasi (rad to‘lovi) → auditda eski, yangi, izoh (TC1 qayta)', async () => {
    const startedAt = Date.now();
    const comment = 'QA: rad to‘lovi 25 000 (sinov)';
    const res = await call('PUT', 'admin/finance/settings/refusal_fee', {
      value: 25000,
      comment,
    });
    expect(res.status).toBe(200);
    const [entry] = await auditOf('FinanceSetting', 'refusal_fee');
    expectEntry(
      entry,
      {
        actorId: '1',
        action: 'finance.setting.update',
        entityId: 'refusal_fee',
        before: 20000,
        after: 25000,
        comment,
      },
      startedAt,
    );
  });

  it('audit kutib yoziladi: birinchi urinish o‘tmasa — qayta urinib yoziladi', async () => {
    auditFailures = 1;
    const res = await call('PUT', 'admin/pricing/policy', {
      kSale70: 30000,
      comment: 'Qayta urinish sinovi',
    });
    expect(res.status).toBe(200);
    expect(await auditOf('PricePolicy', 'GLOBAL')).toHaveLength(1);
    expect(
      identitySend.mock.calls.filter(
        ([pattern]) => pattern.cmd === 'identity.audit.log',
      ),
    ).toHaveLength(2);
  });

  it('identity ikki marta javob bermasa — sozlama saqlangan javob qaytadi, xato logda (amal qaytarilmaydi)', async () => {
    auditFailures = 2;
    const res = await call('PUT', 'admin/operator-bonus', {
      upsellBonus: 15000,
      comment: 'Log sinovi',
    });
    expect(res.status).toBe(200);
    expect(res.body.upsellBonus).toBe(15000);
    expect(await auditOf('OperatorBonusSetting')).toEqual([]);
    expect(
      logged.mock.calls.some(([message]) =>
        String(message).startsWith(
          'Audit yozilmadi (operator-bonus.settings OperatorBonusSetting#1)',
        ),
      ),
    ).toBe(true);
  });

  it('pul yechish: tasdiq, rad va «To‘landi» → auditda kim, qachon, eski va yangi holat; takror «To‘landi» — yangi yozuv yo‘q', async () => {
    const startedAt = Date.now();
    const finance = { id: '6', role: Role.FINANCE };
    // 12: tasdiq → «To‘landi»; takror «To‘landi» — o‘sha natija
    expect(
      (await call('POST', 'admin/finance/withdrawals/12/approve', {}, finance))
        .status,
    ).toBe(200);
    expect(
      (await call('POST', 'admin/finance/withdrawals/12/paid', {}, finance))
        .status,
    ).toBe(200);
    expect(
      (await call('POST', 'admin/finance/withdrawals/12/paid', {}, finance))
        .status,
    ).toBe(200);
    // 14: rad (sabab bilan)
    expect(
      (
        await call(
          'POST',
          'admin/finance/withdrawals/14/reject',
          { reason: 'Karta ma’lumoti noto‘g‘ri' },
          { id: '1', role: Role.SUPERADMIN },
        )
      ).status,
    ).toBe(200);

    const [paid, approve, ...rest] = await auditOf('WithdrawalRequest', '12');
    expect(rest).toEqual([]);
    expectEntry(
      approve,
      {
        actorId: '6',
        action: 'withdrawal.approve',
        entityId: '12',
        before: 'REQUESTED',
        after: 'APPROVED',
      },
      startedAt,
    );
    expect(approve.meta).toMatchObject({
      affiliateId: '42',
      amount: 1_000_000,
      approvals: 1,
      requiredApprovals: 1,
    });
    expectEntry(
      paid,
      {
        actorId: '6',
        action: 'withdrawal.paid',
        entityId: '12',
        before: 'APPROVED',
        after: 'PAID',
      },
      startedAt,
    );
    expect(paid.meta).toMatchObject({
      affiliateId: '42',
      amount: 1_000_000,
      taxAmount: 10_000,
      netAmount: 990_000,
      payoutMode: 'MANUAL',
    });
    const [reject] = await auditOf('WithdrawalRequest', '14');
    expectEntry(
      reject,
      {
        actorId: '1',
        action: 'withdrawal.reject',
        entityId: '14',
        before: 'REQUESTED',
        after: 'REJECTED',
      },
      startedAt,
    );
    expect(reject.meta).toMatchObject({
      amount: 700_000,
      reason: 'Karta ma’lumoti noto‘g‘ri',
    });
  });

  it('pul yechish: 5 mln dan katta so‘rov — har tasdiq alohida yozuv (birinchisida holat o‘zgarmaydi)', async () => {
    await call(
      'POST',
      'admin/finance/withdrawals/13/approve',
      {},
      { id: '6', role: Role.FINANCE },
    );
    await call('POST', 'admin/finance/withdrawals/13/approve', {});
    const [second, first] = await auditOf('WithdrawalRequest', '13');
    expect(first).toMatchObject({
      actorId: '6',
      action: 'withdrawal.approve',
      meta: expect.objectContaining({
        before: 'REQUESTED',
        after: 'REQUESTED',
        approvals: 1,
        requiredApprovals: 2,
      }),
    });
    expect(second).toMatchObject({
      actorId: '1',
      action: 'withdrawal.approve',
      meta: expect.objectContaining({
        before: 'REQUESTED',
        after: 'APPROVED',
        approvals: 2,
      }),
    });
  });

  it('rad sababisiz — 400, moliyaga va auditga hech narsa', async () => {
    const res = await call(
      'POST',
      'admin/finance/withdrawals/14/reject',
      {},
      { id: '6', role: Role.FINANCE },
    );
    expect(res.status).toBe(400);
    expect(financeSend).not.toHaveBeenCalled();
    expect(await auditOf('WithdrawalRequest')).toEqual([]);
  });
});
