import {
  HttpException,
  INestApplication,
  Logger,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { request } from 'http';
import { AddressInfo } from 'net';
import { catchError, from, of, throwError } from 'rxjs';
import {
  AllExceptionsFilter,
  FRAUD_SETTINGS_RPC,
  RmqClient,
  Role,
  RolesGuard,
  RpcHttpExceptionFilter,
} from '@app/common';
import { FraudSettingsService } from '../../../lead-service/src/fraud-settings.service';
import { AdminAuditController } from './admin-audit.controller';
import { AdminFraudSettingsController } from './admin-fraud-settings.controller';

interface StoredRow {
  key: string;
  value: number;
  effectiveFrom: Date;
  changedBy: string | null;
  comment: string;
  createdAt: Date;
  cancelledAt: Date | null;
  cancelledBy: string | null;
  cancelComment: string | null;
}

/**
 * `lead.fraud_setting` xotirada: `FraudSettingsService` yuboradigan to‘rt so‘rov (qulf, o‘qish, qo‘shish, bekor
 * qilish). Servis mantig‘i (chegaralar, oldingi qiymat) — haqiqiy; PostgreSQL bilan — `fraud-settings.integration.spec.ts`.
 */
class MemoryRuleTable {
  rows: StoredRow[] = [];

  readonly query = async (sql: string, params: unknown[] = []) => {
    const text = sql.trim();
    if (text.includes('pg_advisory_xact_lock')) return [];
    if (text.startsWith('SELECT key'))
      return this.rows
        .filter((r) => !r.cancelledAt)
        .map(
          ({ key, value, effectiveFrom, changedBy, comment, createdAt }) => ({
            key,
            value,
            effectiveFrom,
            changedBy,
            comment,
            createdAt,
          }),
        );
    if (text.startsWith('INSERT')) {
      const [key, value, at, changedBy, comment] = params as [
        string,
        number,
        Date,
        string,
        string,
      ];
      if (
        this.rows.some(
          (r) =>
            !r.cancelledAt &&
            r.key === key &&
            r.effectiveFrom.getTime() === at.getTime(),
        )
      )
        return [];
      this.rows.push({
        key,
        value,
        effectiveFrom: at,
        changedBy,
        comment,
        createdAt: new Date(),
        cancelledAt: null,
        cancelledBy: null,
        cancelComment: null,
      });
      return [{ id: String(this.rows.length) }];
    }
    if (text.startsWith('UPDATE')) {
      const [key, at, by, why] = params as [string, Date, string, string];
      for (const r of this.rows)
        if (
          !r.cancelledAt &&
          r.key === key &&
          r.effectiveFrom.getTime() === at.getTime()
        )
          Object.assign(r, {
            cancelledAt: new Date(),
            cancelledBy: by,
            cancelComment: why,
          });
      return [];
    }
    throw new Error(`kutilmagan SQL: ${text.slice(0, 60)}`);
  };

  readonly transaction = async <T>(
    work: (m: { query: MemoryRuleTable['query'] }) => Promise<T>,
  ): Promise<T> => work({ query: this.query });
}

/**
 * BE-65 haqiqiy HTTP orqali (gateway → lead RPC → sozlama servisi): admin ko‘radi, o‘zgartira olmaydi (403); chegaradan
 * tashqari — 400 (`details[].field` = kalit); audit (kim, qachon, eski, yangi, kuchga kirish, izoh — `GET /admin/audit`);
 * rejalashtirish va bekor qilish.
 * Global ValidationPipe va xato filtri main.ts dagi kabi; RPC xatosi lead-service filtri (`RpcHttpExceptionFilter`) orqali.
 */
describe('BE-65: firibgarlik qoidalari sozlamalari — HTTP (rollar, chegaralar, audit)', () => {
  interface AuditRow {
    id: string;
    actorId: string | null;
    action: string;
    entityType: string | null;
    entityId: string | null;
    meta: Record<string, any>;
    createdAt: string;
  }
  const NAMES: Record<string, string> = {
    '1': 'Superadmin Shodiyor',
    '8': 'Admin Nodira',
  };

  let audit: AuditRow[];
  let table: MemoryRuleTable;
  let settings: FraudSettingsService;

  const identitySend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      if (cmd === 'identity.audit.log') {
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
              (!q.entityId || row.entityId === q.entityId),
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
      return throwError(() => new Error(`kutilmagan identity: ${cmd}`));
    },
  );

  /** lead-service controlleri kabi: servis xatosi RPC filtri orqali (status, xabar, `details`). */
  const rpc = (work: () => Promise<unknown>) =>
    from(work()).pipe(
      catchError((error: HttpException) =>
        new RpcHttpExceptionFilter().catch(error, undefined as never),
      ),
    );
  const leadSend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      switch (cmd) {
        case FRAUD_SETTINGS_RPC.LIST:
          return rpc(() => settings.list());
        case FRAUD_SETTINGS_RPC.SET:
          return rpc(() => settings.set(data as never));
        case FRAUD_SETTINGS_RPC.CANCEL:
          return rpc(() => settings.cancel(data as never));
      }
      return throwError(() => new Error(`kutilmagan lead: ${cmd}`));
    },
  );

  let app: INestApplication;
  let port: number;
  let logged: jest.SpyInstance;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminAuditController, AdminFraudSettingsController],
      providers: [
        { provide: RmqClient.IDENTITY, useValue: { send: identitySend } },
        { provide: RmqClient.LEAD, useValue: { send: leadSend } },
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
    table = new MemoryRuleTable();
    // migratsiyadagi boshlang‘ich qator (yaroqli lid ≥ 60%)
    table.rows.push({
      key: 'quality_min_valid_percent',
      value: 60,
      effectiveFrom: new Date('2026-12-01T00:00:00.000Z'),
      changedBy: null,
      comment: 'Boshlang‘ich qiymat',
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      cancelledAt: null,
      cancelledBy: null,
      cancelComment: null,
    });
    settings = new FraudSettingsService(
      table as never,
      {
        resolve: async () => (id: string) => NAMES[id] ?? `#${id}`,
      } as never,
    );
    identitySend.mockClear();
    leadSend.mockClear();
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

  const ADMIN = { id: '8', role: Role.ADMIN };
  const stateOf = async (key: string) => {
    const res = await call('GET', 'admin/settings/fraud', undefined, ADMIN);
    expect(res.status).toBe(200);
    return (res.body as Array<Record<string, any>>).find((s) => s.key === key)!;
  };
  const userRows = () => table.rows.filter((r) => r.changedBy !== null);

  const KEY = 'quality_min_valid_percent';
  const PATH = `admin/settings/fraud/${KEY}`;

  it('GET: ADMIN va SUPERADMIN ko‘radi — 22 kalit (BE-53: +2 qurilma, BE-83: +1 sotilish %), guruh, birlik, chegara, amaldagi qiymat; boshqa rollar — 403', async () => {
    const res = await call('GET', 'admin/settings/fraud', undefined, ADMIN);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(22);
    // BE-53: qurilma chegarasi IP chegarasi yonida (SPAM_IP guruhi), sukut IP bilan bir xil
    expect(
      res.body.filter((s: { group: string }) => s.group === 'SPAM_IP'),
    ).toEqual([
      expect.objectContaining({ key: 'spam_ip_max_leads', defaultValue: 5 }),
      expect.objectContaining({
        key: 'spam_ip_window_minutes',
        defaultValue: 10,
      }),
      expect.objectContaining({
        key: 'spam_device_max_leads',
        unit: 'COUNT',
        min: 1,
        max: 1000,
        defaultValue: 5,
      }),
      expect.objectContaining({
        key: 'spam_device_window_minutes',
        unit: 'MINUTES',
        min: 1,
        max: 1440,
        defaultValue: 10,
      }),
    ]);
    expect(res.body.find((s: { key: string }) => s.key === KEY)).toMatchObject({
      group: 'QUALITY',
      unit: 'PERCENT',
      min: 0,
      max: 100,
      defaultValue: 60,
      value: 60,
      current: { value: 60, changedBy: null },
      scheduled: [],
      history: [],
    });
    // qatori yo‘q kalit — kod sukuti
    expect(
      res.body.find((s: { key: string }) => s.key === 'fee_hold_auto_release'),
    ).toMatchObject({ unit: 'FLAG', value: 0, current: null });
    expect((await call('GET', 'admin/settings/fraud')).status).toBe(200);
    for (const role of [
      Role.OPERATOR_LEAD,
      Role.FINANCE,
      Role.AFFILIATE,
      Role.WAREHOUSE,
    ])
      expect(
        (await call('GET', 'admin/settings/fraud', undefined, { role })).status,
      ).toBe(403);
  });

  it('ADMIN token bilan PUT va bekor qilish — 403, hech narsa o‘zgarmaydi', async () => {
    const put = await call(
      'PUT',
      PATH,
      { value: 50, comment: 'Admin urinib ko‘rdi' },
      ADMIN,
    );
    expect(put.status).toBe(403);
    const cancel = await call(
      'POST',
      `${PATH}/cancel`,
      { effectiveFrom: '2099-01-01T00:00:00.000Z', comment: 'Admin' },
      ADMIN,
    );
    expect(cancel.status).toBe(403);
    expect(leadSend).not.toHaveBeenCalled();
    expect(userRows()).toEqual([]);
    expect(audit).toEqual([]);
  });

  it('superadmin 60 → 55 — auditda kim, qachon, eski, yangi, kuchga kirish va izoh', async () => {
    const startedAt = Date.now();
    const res = await call('PUT', PATH, {
      value: 55,
      comment: '  Yangi sotuvchilar ko‘p — EQ-17 kutilguncha  ',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      key: KEY,
      before: 60,
      after: 55,
      laterScheduled: [],
    });
    expect(await stateOf(KEY)).toMatchObject({
      value: 55,
      current: {
        value: 55,
        changedBy: 'user:1',
        changedByName: 'Superadmin Shodiyor',
        comment: 'Yangi sotuvchilar ko‘p — EQ-17 kutilguncha',
      },
      history: [expect.objectContaining({ value: 60 })],
    });
    const log = await call(
      'GET',
      `admin/audit?entityType=FraudSetting&entityId=${KEY}`,
    );
    expect(log.status).toBe(200);
    expect(log.body.items).toHaveLength(1);
    const [entry] = log.body.items;
    expect(entry).toMatchObject({
      actorId: '1',
      actorName: 'Superadmin Shodiyor',
      action: 'fraud.setting.update',
      entityType: 'FraudSetting',
      entityId: KEY,
      meta: {
        before: 60,
        after: 55,
        effectiveFrom: res.body.effectiveFrom,
        comment: 'Yangi sotuvchilar ko‘p — EQ-17 kutilguncha',
        ip: expect.stringContaining('127.0.0.1'),
      },
    });
    expect(Date.parse(entry.createdAt)).toBeGreaterThanOrEqual(startedAt);
  });

  it('chegaradan tashqari — 400, xabar va `details[].field` kalit nomi bilan; saqlanmaydi, auditga tushmaydi', async () => {
    const res = await call('PUT', PATH, { value: 101, comment: 'Sinov' });
    expect(res.status).toBe(400);
    expect(res.body.message[0]).toMatch(/^quality_min_valid_percent 0–100 %/);
    expect(res.body.details).toEqual([expect.objectContaining({ field: KEY })]);
    const flag = await call(
      'PUT',
      'admin/settings/fraud/fee_hold_auto_release',
      {
        value: 2,
        comment: 'Sinov',
      },
    );
    expect(flag.status).toBe(400);
    expect(flag.body.details[0].field).toBe('fee_hold_auto_release');
    expect(userRows()).toEqual([]);
    expect(audit).toEqual([]);
  });

  it('DTO: izohsiz, butun bo‘lmagan qiymat, noma’lum kalit, o‘tmish vaqti — 400', async () => {
    const cases: Array<[object, string]> = [
      [{ value: 50 }, 'comment'],
      [{ value: 50, comment: 'ab' }, 'comment'],
      [{ value: 12.5, comment: 'Sinov' }, 'value'],
      [{ value: 20000, comment: 'Sinov' }, 'value'],
      [
        { value: 50, comment: 'Sinov', effectiveFrom: 'ertaga' },
        'effectiveFrom',
      ],
      [
        { value: 50, comment: 'Sinov', effectiveFrom: '2020-01-01' },
        'effectiveFrom',
      ],
    ];
    for (const [body, field] of cases) {
      const res = await call('PUT', PATH, body);
      expect([JSON.stringify(body), res.status]).toEqual([
        JSON.stringify(body),
        400,
      ]);
      expect(res.body.details?.[0]?.field).toBe(field);
    }
    const unknown = await call('PUT', 'admin/settings/fraud/booking_minutes', {
      value: 30,
      comment: 'Boshqa sozlama kaliti',
    });
    expect(unknown.status).toBe(400);
    expect(userRows()).toEqual([]);
    expect(audit).toEqual([]);
  });

  it('rejalashtirish va bekor qilish: GET da ko‘rinadi, bekor qilish auditda (eski — bekor qilingan, yangi — qolgan)', async () => {
    const scheduled = await call('PUT', PATH, {
      value: 55,
      effectiveFrom: '2099-01-02',
      comment: 'Ertadan 55',
    });
    expect(scheduled.status).toBe(200);
    expect(scheduled.body).toMatchObject({
      before: 60,
      after: 55,
      effectiveFrom: '2099-01-01T19:00:00.000Z',
    });
    expect(await stateOf(KEY)).toMatchObject({
      value: 60,
      scheduled: [
        expect.objectContaining({ value: 55, comment: 'Ertadan 55' }),
      ],
    });
    const again = await call('PUT', PATH, {
      value: 50,
      effectiveFrom: '2099-01-02',
      comment: 'Takror',
    });
    expect(again.status).toBe(409);

    const cancel = await call('POST', `${PATH}/cancel`, {
      effectiveFrom: '2099-01-01T19:00:00.000Z',
      comment: 'Xato kiritilgan',
    });
    expect(cancel.status).toBe(200);
    expect(cancel.body).toMatchObject({
      key: KEY,
      value: 55,
      restoredValue: 60,
    });
    expect((await stateOf(KEY)).scheduled).toEqual([]);
    expect(table.rows.find((r) => r.cancelledAt)?.cancelComment).toBe(
      'Xato kiritilgan',
    );
    const missing = await call('POST', `${PATH}/cancel`, {
      effectiveFrom: '2099-01-01T19:00:00.000Z',
      comment: 'Yana',
    });
    expect(missing.status).toBe(404);
    const noComment = await call('POST', `${PATH}/cancel`, {
      effectiveFrom: '2099-01-01T19:00:00.000Z',
    });
    expect(noComment.status).toBe(400);

    const log = await call(
      'GET',
      `admin/audit?entityType=FraudSetting&entityId=${KEY}`,
    );
    expect(
      log.body.items.map((i: AuditRow) => [
        i.action,
        i.meta.before,
        i.meta.after,
        i.meta.comment,
      ]),
    ).toEqual([
      ['fraud.setting.cancel', 55, 60, 'Xato kiritilgan'],
      ['fraud.setting.update', 60, 55, 'Ertadan 55'],
    ]);
  });
});
