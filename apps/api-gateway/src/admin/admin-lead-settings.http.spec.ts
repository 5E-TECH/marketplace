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
  LEAD_RULE_SETTINGS_RPC,
  RmqClient,
  Role,
  RolesGuard,
  RpcHttpExceptionFilter,
} from '@app/common';
import { LeadRuleSettingsService } from '../../../lead-service/src/lead-rule-settings.service';
import { AdminAuditController } from './admin-audit.controller';
import { AdminLeadSettingsController } from './admin-lead-settings.controller';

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
 * `lead.lead_rule_setting` xotirada: `LeadRuleSettingsService` yuboradigan to‘rt so‘rov (qulf, o‘qish, qo‘shish,
 * bekor qilish). Servis mantig‘i (chegaralar, oyna, oldingi qiymat) — haqiqiy; PostgreSQL bilan —
 * `lead-rule-settings.integration.spec.ts`.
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
 * BE-48 haqiqiy HTTP orqali (gateway → lead RPC → sozlama servisi): TC3 (ADMIN PUT → 403, GET — ha), TC5 (bron 0 → 400,
 * `details[].field` = kalit), TC6 (audit: kim, qachon, eski, yangi, kuchga kirish, izoh — `GET /admin/audit`).
 * Global ValidationPipe va xato filtri main.ts dagi kabi; RPC xatosi lead-service filtri (`RpcHttpExceptionFilter`) orqali.
 */
describe('BE-48: lid qoidalari sozlamalari — HTTP (rollar, chegaralar, audit)', () => {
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
  let settings: LeadRuleSettingsService;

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
        case LEAD_RULE_SETTINGS_RPC.LIST:
          return rpc(() => settings.list());
        case LEAD_RULE_SETTINGS_RPC.SET:
          return rpc(() => settings.set(data as never));
        case LEAD_RULE_SETTINGS_RPC.CANCEL:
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
      controllers: [AdminAuditController, AdminLeadSettingsController],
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
    // migratsiyadagi boshlang‘ich qator (bron 10 daqiqa)
    table.rows.push({
      key: 'booking_minutes',
      value: 10,
      effectiveFrom: new Date('2026-12-01T00:00:00.000Z'),
      changedBy: null,
      comment: 'Boshlang‘ich qiymat',
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      cancelledAt: null,
      cancelledBy: null,
      cancelComment: null,
    });
    settings = new LeadRuleSettingsService(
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
    const res = await call('GET', 'admin/settings/leads', undefined, ADMIN);
    expect(res.status).toBe(200);
    return (res.body as Array<Record<string, any>>).find((s) => s.key === key)!;
  };
  const userRows = () => table.rows.filter((r) => r.changedBy !== null);

  it('GET: ADMIN va SUPERADMIN ko‘radi — 15 kalit (BE-88), chegara, birlik, amaldagi qiymat; boshqa rollar — 403', async () => {
    const res = await call('GET', 'admin/settings/leads', undefined, ADMIN);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(15); // BE-88: + late_threshold_minutes
    expect(
      res.body.find((s: { key: string }) => s.key === 'booking_minutes'),
    ).toMatchObject({
      rule: 5,
      unit: 'MINUTES',
      min: 1,
      max: 60,
      defaultValue: 10,
      value: 10,
      current: { value: 10, changedBy: null },
      scheduled: [],
      history: [],
    });
    // qatori yo‘q kalit — kod sukuti
    expect(
      res.body.find((s: { key: string }) => s.key === 'call_window_start'),
    ).toMatchObject({ value: 540, current: null });
    // BE-50: 9-qoida yakunlangan buyurtma tarmog‘i — o‘chirib-yoqish (0/1), sukut yoqiq
    expect(
      res.body.find(
        (s: { key: string }) => s.key === 'finished_order_new_lead',
      ),
    ).toMatchObject({
      rule: 9,
      unit: 'FLAG',
      min: 0,
      max: 1,
      defaultValue: 1,
      value: 1,
      current: null,
    });
    expect((await call('GET', 'admin/settings/leads')).status).toBe(200);
    for (const role of [Role.OPERATOR_LEAD, Role.FINANCE, Role.AFFILIATE])
      expect(
        (await call('GET', 'admin/settings/leads', undefined, { role })).status,
      ).toBe(403);
  });

  it('TC3: ADMIN token bilan PUT va bekor qilish — 403, hech narsa o‘zgarmaydi', async () => {
    const put = await call(
      'PUT',
      'admin/settings/leads/booking_minutes',
      { value: 15, comment: 'Admin urinib ko‘rdi' },
      ADMIN,
    );
    expect(put.status).toBe(403);
    const cancel = await call(
      'POST',
      'admin/settings/leads/booking_minutes/cancel',
      { effectiveFrom: '2099-01-01T00:00:00.000Z', comment: 'Admin' },
      ADMIN,
    );
    expect(cancel.status).toBe(403);
    expect(leadSend).not.toHaveBeenCalled();
    expect(userRows()).toEqual([]);
    expect(audit).toEqual([]);
  });

  it('TC6: superadmin bron 10 → 15 — auditda kim, qachon, eski, yangi, kuchga kirish va izoh', async () => {
    const startedAt = Date.now();
    const res = await call('PUT', 'admin/settings/leads/booking_minutes', {
      value: 15,
      comment: '  Operatorlar bo‘limi so‘rovi (Dilnoza)  ',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      key: 'booking_minutes',
      before: 10,
      after: 15,
      laterScheduled: [],
    });
    expect(await stateOf('booking_minutes')).toMatchObject({
      value: 15,
      current: {
        value: 15,
        changedBy: 'user:1',
        changedByName: 'Superadmin Shodiyor',
        comment: 'Operatorlar bo‘limi so‘rovi (Dilnoza)',
      },
      history: [expect.objectContaining({ value: 10 })],
    });

    const log = await call(
      'GET',
      'admin/audit?entityType=LeadSetting&entityId=booking_minutes',
    );
    expect(log.status).toBe(200);
    expect(log.body.items).toHaveLength(1);
    const [entry] = log.body.items;
    expect(entry).toMatchObject({
      actorId: '1',
      actorName: 'Superadmin Shodiyor',
      action: 'lead.setting.update',
      entityType: 'LeadSetting',
      entityId: 'booking_minutes',
      meta: {
        before: 10,
        after: 15,
        effectiveFrom: res.body.effectiveFrom,
        comment: 'Operatorlar bo‘limi so‘rovi (Dilnoza)',
        ip: expect.stringContaining('127.0.0.1'),
      },
    });
    expect(Date.parse(entry.createdAt)).toBeGreaterThanOrEqual(startedAt);
  });

  it('TC5: bron 0 daqiqa — 400, xabar va `details[].field` kalit nomi bilan; saqlanmaydi, auditga tushmaydi', async () => {
    const res = await call('PUT', 'admin/settings/leads/booking_minutes', {
      value: 0,
      comment: 'Sinov',
    });
    expect(res.status).toBe(400);
    expect(res.body.message[0]).toMatch(/^booking_minutes 1–60 daqiqa/);
    expect(res.body.details).toEqual([
      expect.objectContaining({ field: 'booking_minutes' }),
    ]);
    // oyna boshi oxiridan keyin — kalit nomi bilan
    const window = await call('PUT', 'admin/settings/leads/call_window_start', {
      value: 1300,
      comment: 'Sinov',
    });
    expect(window.status).toBe(400);
    expect(window.body.details[0].field).toBe('call_window_start');
    expect(userRows()).toEqual([]);
    expect(audit).toEqual([]);
  });

  it('BE-50: superadmin 9-qoida tarmog‘ini o‘chiradi (0) — 200, auditda; 2 — 400 kalit nomi bilan', async () => {
    const res = await call(
      'PUT',
      'admin/settings/leads/finished_order_new_lead',
      { value: 0, comment: 'Ega javobi: eski tartib (EQ-04)' },
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      key: 'finished_order_new_lead',
      before: 1,
      after: 0,
    });
    expect(await stateOf('finished_order_new_lead')).toMatchObject({
      value: 0,
      current: { value: 0, changedBy: 'user:1' },
    });
    expect(audit).toEqual([
      expect.objectContaining({
        action: 'lead.setting.update',
        entityId: 'finished_order_new_lead',
      }),
    ]);
    const bad = await call(
      'PUT',
      'admin/settings/leads/finished_order_new_lead',
      { value: 2, comment: 'Sinov' },
    );
    expect(bad.status).toBe(400);
    expect(bad.body.message[0]).toMatch(
      /^finished_order_new_lead 0–1 \(0 — o‘chiq, 1 — yoqiq\)/,
    );
    expect(bad.body.details[0].field).toBe('finished_order_new_lead');
  });

  it('DTO: izohsiz, butun bo‘lmagan qiymat, noma’lum kalit, o‘tmish vaqti — 400', async () => {
    const cases: Array<[string, object, string]> = [
      ['booking_minutes', { value: 15 }, 'comment'],
      ['booking_minutes', { value: 15, comment: 'ab' }, 'comment'],
      ['booking_minutes', { value: 12.5, comment: 'Sinov' }, 'value'],
      ['booking_minutes', { value: 5000, comment: 'Sinov' }, 'value'],
      [
        'booking_minutes',
        { value: 15, comment: 'Sinov', effectiveFrom: 'ertaga' },
        'effectiveFrom',
      ],
      [
        'booking_minutes',
        { value: 15, comment: 'Sinov', effectiveFrom: '2020-01-01' },
        'effectiveFrom',
      ],
    ];
    for (const [key, body, field] of cases) {
      const res = await call('PUT', `admin/settings/leads/${key}`, body);
      expect([JSON.stringify(body), res.status]).toEqual([
        JSON.stringify(body),
        400,
      ]);
      expect(res.body.details?.[0]?.field).toBe(field);
    }
    const unknown = await call(
      'PUT',
      'admin/settings/leads/duplicate_window_days',
      { value: 30, comment: 'EQ-04 kutilmoqda' },
    );
    expect(unknown.status).toBe(400);
    expect(userRows()).toEqual([]);
    expect(audit).toEqual([]);
  });

  it('rejalashtirish va bekor qilish: GET da ko‘rinadi, bekor qilish auditda (eski — bekor qilingan, yangi — qolgan)', async () => {
    const scheduled = await call(
      'PUT',
      'admin/settings/leads/booking_minutes',
      { value: 15, effectiveFrom: '2099-01-02', comment: 'Ertadan 15' },
    );
    expect(scheduled.status).toBe(200);
    expect(scheduled.body).toMatchObject({
      before: 10,
      after: 15,
      effectiveFrom: '2099-01-01T19:00:00.000Z',
    });
    expect(await stateOf('booking_minutes')).toMatchObject({
      value: 10,
      scheduled: [
        expect.objectContaining({ value: 15, comment: 'Ertadan 15' }),
      ],
    });
    const again = await call('PUT', 'admin/settings/leads/booking_minutes', {
      value: 20,
      effectiveFrom: '2099-01-02',
      comment: 'Takror',
    });
    expect(again.status).toBe(409);

    const cancel = await call(
      'POST',
      'admin/settings/leads/booking_minutes/cancel',
      { effectiveFrom: '2099-01-01T19:00:00.000Z', comment: 'Xato kiritilgan' },
    );
    expect(cancel.status).toBe(200);
    expect(cancel.body).toMatchObject({
      key: 'booking_minutes',
      value: 15,
      restoredValue: 10,
    });
    expect((await stateOf('booking_minutes')).scheduled).toEqual([]);
    expect(table.rows.find((r) => r.cancelledAt)?.cancelComment).toBe(
      'Xato kiritilgan',
    );
    const missing = await call(
      'POST',
      'admin/settings/leads/booking_minutes/cancel',
      { effectiveFrom: '2099-01-01T19:00:00.000Z', comment: 'Yana' },
    );
    expect(missing.status).toBe(404);

    const log = await call(
      'GET',
      'admin/audit?entityType=LeadSetting&entityId=booking_minutes',
    );
    expect(
      log.body.items.map((i: AuditRow) => [
        i.action,
        i.meta.before,
        i.meta.after,
        i.meta.comment,
      ]),
    ).toEqual([
      ['lead.setting.cancel', 15, 10, 'Xato kiritilgan'],
      ['lead.setting.update', 10, 15, 'Ertadan 15'],
    ]);
  });
});
