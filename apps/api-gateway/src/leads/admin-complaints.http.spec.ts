import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { request } from 'http';
import { AddressInfo } from 'net';
import { of, throwError } from 'rxjs';
import {
  AllExceptionsFilter,
  ComplaintErrorCode,
  ComplaintMeasure,
  ComplaintSource,
  ComplaintStatus,
  CREATIVE_RPC,
  FraudActionType,
  LEAD_COMPLAINT_RPC,
  REMOTE_ACCESS_RPC,
  RmqClient,
  Role,
  RolesGuard,
} from '@app/common';
import { AdminComplaintsController } from './admin-complaints.controller';

/**
 * BE-67 (TC1–TC5): mijoz shikoyatlari haqiqiy HTTP orqali — global ValidationPipe main.ts dagi kabi, RolesGuard rolni
 * tekshiradi. lead-service — holat saqlaydigan stub (shikoyatlar va choralar tarixi; servis mantiqi Postgres bilan
 * `complaint.integration.spec.ts` da), katalog — mahsulot kreativlari (offer), identity — audit jurnali va bloklash.
 */
describe('BE-67: mijoz shikoyatlari — HTTP (rollar, izoh majburiy, kreativni o‘chirish, bloklash, audit)', () => {
  interface Stored {
    id: string;
    status: ComplaintStatus;
    source: ComplaintSource;
    text: string;
    leadId: string;
    orderId: string | null;
    customerName: string;
    customerPhone: string;
    productId: string;
    affiliateId: string;
    stream: { id: string; code: string } | null;
    creativeId: string | null;
    createdBy: string;
    closedBy: string | null;
    closeComment: string | null;
    measures: ComplaintMeasure[];
    fraudIncidentId: string | null;
  }
  interface AuditRow {
    actorId: string;
    action: string;
    entityType: string;
    entityId: string;
    meta: Record<string, unknown>;
  }

  let complaints: Map<string, Stored>;
  let fraudHistory: Array<{
    action: string;
    affiliateId: string;
    target: string;
  }>;
  let offerCreatives: Map<string, Map<string, string>>; // mahsulot → kreativ → fayl kaliti
  let removedFiles: string[];
  let audit: AuditRow[];
  let blocked: string[];
  let identityDown: boolean;
  let blockedRole: Role;
  let catalogDown: boolean;
  const calls: string[] = [];

  const leadSend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      calls.push(cmd);
      switch (cmd) {
        case LEAD_COMPLAINT_RPC.CREATE: {
          const id = String(complaints.size + 15);
          const row: Stored = {
            id,
            status: ComplaintStatus.NEW,
            source: data.source,
            text: data.text,
            leadId: data.leadId ?? '1242',
            orderId: data.orderId ?? null,
            customerName: 'Aziza',
            customerPhone: '****4567',
            productId: '501',
            affiliateId: '42',
            stream: { id: '9', code: 'k7Qm2x' },
            creativeId: data.creativeId ?? null,
            createdBy: data.actorId,
            closedBy: null,
            closeComment: null,
            measures: [],
            fraudIncidentId: null,
          };
          complaints.set(id, row);
          return of({ ...row });
        }
        case LEAD_COMPLAINT_RPC.LIST: {
          const items = [...complaints.values()]
            .filter(
              (c) => !data.query?.status || c.status === data.query.status,
            )
            .reverse();
          return of({
            items,
            total: items.length,
            page: 1,
            limit: 20,
            totalPages: 1,
          });
        }
        case LEAD_COMPLAINT_RPC.GET: {
          const row = complaints.get(data.id);
          return row
            ? of({ ...row })
            : throwError(() => ({
                status: 404,
                message: 'Shikoyat topilmadi',
              }));
        }
        case LEAD_COMPLAINT_RPC.REVIEW: {
          const row = complaints.get(data.id)!;
          row.status = ComplaintStatus.IN_REVIEW;
          return of({ ...row });
        }
        case LEAD_COMPLAINT_RPC.CLOSE: {
          const row = complaints.get(data.id)!;
          if (row.status === ComplaintStatus.CLOSED)
            return throwError(() => ({
              status: 409,
              message: 'Shikoyat allaqachon yopilgan',
              errorCode: ComplaintErrorCode.COMPLAINT_STATUS_CONFLICT,
            }));
          Object.assign(row, {
            status: ComplaintStatus.CLOSED,
            closedBy: data.actorId,
            closeComment: data.comment,
            measures: data.measures,
            fraudIncidentId: data.measures.length ? '77' : null,
          });
          if (data.measures.includes(ComplaintMeasure.REMOVE_CREATIVE))
            fraudHistory.push({
              action: FraudActionType.REMOVE_CREATIVE,
              affiliateId: row.affiliateId,
              target: row.creativeId!,
            });
          if (data.measures.includes(ComplaintMeasure.BLOCK_AFFILIATE))
            fraudHistory.push({
              action: FraudActionType.BLOCK_AFFILIATE,
              affiliateId: row.affiliateId,
              target: row.affiliateId,
            });
          return of({ ...row });
        }
        case REMOTE_ACCESS_RPC.RELEASE_OPERATOR:
          return of({ released: 1 });
      }
      return throwError(() => new Error(`kutilmagan lead: ${cmd}`));
    },
  );

  const catalogSend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      calls.push(cmd);
      if (cmd === CREATIVE_RPC.DELETE) {
        if (catalogDown)
          return throwError(() => new Error('katalog ishlamayapti'));
        const creatives = offerCreatives.get(data.productId);
        const objectKey = creatives?.get(data.creativeId);
        if (!objectKey)
          return throwError(() => ({
            status: 404,
            message: 'Kreativ topilmadi',
          }));
        creatives!.delete(data.creativeId);
        return of({ id: data.creativeId, objectKey, type: 'VIDEO' });
      }
      return throwError(() => new Error(`kutilmagan catalog: ${cmd}`));
    },
  );

  const fileSend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      calls.push(cmd);
      if (cmd === CREATIVE_RPC.REMOVE) {
        removedFiles.push(data.objectKey);
        return of({ removed: true });
      }
      return throwError(() => new Error(`kutilmagan file: ${cmd}`));
    },
  );

  const identitySend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      calls.push(cmd);
      if (cmd === 'identity.audit.log') {
        audit.push(data as AuditRow);
        return of({ id: String(audit.length) });
      }
      if (cmd === 'identity.user.set-blocked') {
        if (identityDown)
          return throwError(() => new Error('identity ishlamayapti'));
        blocked.push(data.userId);
        return of({ id: data.userId, role: blockedRole, isBlocked: true });
      }
      return throwError(() => new Error(`kutilmagan identity: ${cmd}`));
    },
  );

  let app: INestApplication;
  let port: number;
  let logged: jest.SpyInstance[];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminComplaintsController],
      providers: [
        { provide: RmqClient.LEAD, useValue: { send: leadSend } },
        { provide: RmqClient.CATALOG, useValue: { send: catalogSend } },
        { provide: RmqClient.FILE, useValue: { send: fileSend } },
        { provide: RmqClient.IDENTITY, useValue: { send: identitySend } },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    // JwtAuthGuard o‘rnida: foydalanuvchi va rol sarlavhadan (test uchun)
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as Request & { user: unknown }).user = {
        sub: String(req.headers['x-test-user'] ?? '7'),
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
    complaints = new Map();
    fraudHistory = [];
    offerCreatives = new Map([
      [
        '501',
        new Map([
          ['31', 'creatives/501/31.mp4'],
          ['32', 'creatives/501/32.jpg'],
        ]),
      ],
    ]);
    removedFiles = [];
    audit = [];
    blocked = [];
    identityDown = false;
    blockedRole = Role.AFFILIATE;
    catalogDown = false;
    calls.length = 0;
    for (const send of [leadSend, catalogSend, fileSend, identitySend])
      send.mockClear();
    logged = [
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
    ];
  });
  afterEach(() => logged.forEach((spy) => spy.mockRestore()));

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
            'x-test-role': user.role ?? Role.ADMIN,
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

  const operator = { id: '41', role: Role.OPERATOR_LEAD };
  const affiliate = { id: '42', role: Role.AFFILIATE };
  const write = (body: object = {}, user = operator) =>
    call(
      'POST',
      'admin/complaints',
      {
        leadId: '1242',
        creativeId: '31',
        text: 'Reklamada «3 ta oling — 1 tasi bepul» deyilgan, sahifada yo‘q',
        ...body,
      },
      user,
    );

  it('TC1: operator lid kartasidan shikoyat yozdi → admin ro‘yxatida, sotuvchi sahifasi bilan', async () => {
    // operator manbani tanlay olmaydi — doim OPERATOR_CALL
    const created = await write({ source: ComplaintSource.SITE_FORM });
    expect(created.status).toBe(201);
    expect(leadSend).toHaveBeenCalledWith(
      { cmd: LEAD_COMPLAINT_RPC.CREATE },
      {
        actorId: '41',
        source: ComplaintSource.OPERATOR_CALL,
        leadId: '1242',
        orderId: undefined,
        creativeId: '31',
        text: 'Reklamada «3 ta oling — 1 tasi bepul» deyilgan, sahifada yo‘q',
      },
    );
    const list = await call(
      'GET',
      'admin/complaints?status=NEW&affiliateId=42',
    );
    expect(list.status).toBe(200);
    expect(leadSend).toHaveBeenLastCalledWith(
      { cmd: LEAD_COMPLAINT_RPC.LIST },
      { query: { status: ComplaintStatus.NEW, affiliateId: '42' } },
    );
    expect(list.body.items).toEqual([
      expect.objectContaining({
        id: created.body.id,
        source: ComplaintSource.OPERATOR_CALL,
        affiliateId: '42',
        stream: { id: '9', code: 'k7Qm2x' },
        customerPhone: '****4567',
      }),
    ]);
  });

  it('manba rolga qarab: nazoratchi — SUPERVISOR, admin — tanlagani yoki SUPERVISOR; lid yoki buyurtma', async () => {
    await write(
      { orderId: '8801', leadId: undefined, creativeId: undefined },
      { id: '5', role: Role.SUPERVISOR },
    );
    await write(
      { source: ComplaintSource.SITE_FORM },
      { id: '7', role: Role.ADMIN },
    );
    await write({}, { id: '1', role: Role.SUPERADMIN });
    const sources = leadSend.mock.calls
      .filter(([p]) => p.cmd === LEAD_COMPLAINT_RPC.CREATE)
      .map(([, d]) => [d.actorId, d.source, d.orderId ?? null]);
    expect(sources).toEqual([
      ['5', ComplaintSource.SUPERVISOR, '8801'],
      ['7', ComplaintSource.SITE_FORM, null],
      ['1', ComplaintSource.SUPERVISOR, null],
    ]);
    for (const body of [
      { text: '  ' },
      { leadId: 'abc' },
      { creativeId: '0' },
      { source: 'EMAIL' },
      { extra: 1 },
    ])
      expect((await write(body)).status).toBe(400);
  });

  it('TC2: admin «Kreativni o‘chirish» bilan yopdi → kreativ offerdan chiqdi, chora tarixda, auditda', async () => {
    const { body: c } = await write();
    const closed = await call('POST', `admin/complaints/${c.id}/close`, {
      comment: 'Yozuv tinglandi: reklamadagi aksiya sahifada yo‘q',
      measures: [ComplaintMeasure.REMOVE_CREATIVE],
    });
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({
      status: ComplaintStatus.CLOSED,
      measures: [ComplaintMeasure.REMOVE_CREATIVE],
      fraudIncidentId: '77',
    });
    // kreativ katalogda o‘chdi (offerdan chiqdi) va fayli o‘chirildi — yopishdan OLDIN
    expect(catalogSend).toHaveBeenCalledWith(
      { cmd: CREATIVE_RPC.DELETE },
      { productId: '501', creativeId: '31' },
    );
    expect([...offerCreatives.get('501')!.keys()]).toEqual(['32']);
    expect(removedFiles).toEqual(['creatives/501/31.mp4']);
    expect(calls.indexOf(CREATIVE_RPC.DELETE)).toBeLessThan(
      calls.indexOf(LEAD_COMPLAINT_RPC.CLOSE),
    );
    // chora sotuvchining firibgarlik tarixida (lead-service)
    expect(fraudHistory).toEqual([
      {
        action: FraudActionType.REMOVE_CREATIVE,
        affiliateId: '42',
        target: '31',
      },
    ]);
    // audit: mahsulot auditida kreativ o‘chirilgani va shikoyat yopilgani (BE-27 writeAudit)
    expect(audit).toEqual([
      expect.objectContaining({
        actorId: '7',
        action: 'creative.delete',
        entityType: 'Product',
        entityId: '501',
        meta: expect.objectContaining({
          creativeId: '31',
          complaintId: c.id,
          reason: `Mijoz shikoyati #${c.id}: Yozuv tinglandi: reklamadagi aksiya sahifada yo‘q`,
          ip: expect.stringContaining('127.0.0.1'),
        }),
      }),
      expect.objectContaining({
        actorId: '7',
        action: 'complaint.close',
        entityType: 'Complaint',
        entityId: c.id,
        meta: expect.objectContaining({
          comment: 'Yozuv tinglandi: reklamadagi aksiya sahifada yo‘q',
          measures: [ComplaintMeasure.REMOVE_CREATIVE],
          affiliateId: '42',
          streamId: '9',
          creativeId: '31',
          fraudIncidentId: '77',
          ip: expect.stringContaining('127.0.0.1'),
        }),
      }),
    ]);
    // takror yopish — 409, katalogga tegilmaydi
    catalogSend.mockClear();
    const again = await call('POST', `admin/complaints/${c.id}/close`, {
      comment: 'yana',
      measures: [ComplaintMeasure.REMOVE_CREATIVE],
    });
    expect(again.status).toBe(409);
    expect(again.body.errorCode).toBe(
      ComplaintErrorCode.COMPLAINT_STATUS_CONFLICT,
    );
    expect(catalogSend).not.toHaveBeenCalled();
  });

  it('TC2: katalog ishlamasa shikoyat ochiq qoladi (chora tarixga yozilmaydi); kreativ allaqachon o‘chirilgan bo‘lsa — yopiladi', async () => {
    const { body: c } = await write();
    catalogDown = true;
    const failed = await call('POST', `admin/complaints/${c.id}/close`, {
      comment: 'Kreativ o‘chirilsin',
      measures: [ComplaintMeasure.REMOVE_CREATIVE],
    });
    expect(failed.status).toBe(502);
    expect(failed.body.message).toContain('shikoyat yopilmadi');
    expect(calls).not.toContain(LEAD_COMPLAINT_RPC.CLOSE);
    expect(complaints.get(c.id)!.status).toBe(ComplaintStatus.NEW);
    expect(fraudHistory).toEqual([]);

    catalogDown = false;
    offerCreatives.get('501')!.delete('31'); // admin kreativlar bo‘limida o‘chirib ulgurgan
    const closed = await call('POST', `admin/complaints/${c.id}/close`, {
      comment: 'Kreativ o‘chirilsin',
      measures: [ComplaintMeasure.REMOVE_CREATIVE],
    });
    expect(closed.status).toBe(200);
    expect(removedFiles).toEqual([]);
    expect(audit.map((a) => a.action)).toEqual(['complaint.close']);
  });

  it('kreativsiz shikoyatda «Kreativni o‘chirish» — 400, katalogga va yopishga tegilmaydi', async () => {
    const { body: c } = await write({ creativeId: undefined });
    const res = await call('POST', `admin/complaints/${c.id}/close`, {
      comment: 'Kreativ o‘chirilsin',
      measures: [ComplaintMeasure.REMOVE_CREATIVE],
    });
    expect(res.status).toBe(400);
    expect(res.body.errorCode).toBe(
      ComplaintErrorCode.COMPLAINT_MEASURE_NOT_APPLICABLE,
    );
    expect(calls).not.toContain(CREATIVE_RPC.DELETE);
    expect(calls).not.toContain(LEAD_COMPLAINT_RPC.CLOSE);
  });

  it('TC3: AFFILIATE token bilan shikoyatlar ro‘yxati → 403', async () => {
    const res = await call('GET', 'admin/complaints', undefined, affiliate);
    expect(res.status).toBe(403);
    expect(leadSend).not.toHaveBeenCalled();
  });

  it('TC4: izohsiz yopish → 400, hech narsa o‘zgarmaydi', async () => {
    const { body: c } = await write();
    calls.length = 0;
    for (const body of [
      { measures: [ComplaintMeasure.REMOVE_CREATIVE] },
      { comment: '', measures: [ComplaintMeasure.BLOCK_AFFILIATE] },
      { comment: '    ' },
      { comment: 42 },
      { comment: 'izoh', measures: ['WARN'] },
      { comment: 'izoh', measures: 'MISLEADING_AD' },
      { comment: 'izoh', measures: ['MISLEADING_AD', 'MISLEADING_AD'] },
    ]) {
      const res = await call('POST', `admin/complaints/${c.id}/close`, body);
      expect([JSON.stringify(body), res.status]).toEqual([
        JSON.stringify(body),
        400,
      ]);
    }
    expect(calls).toEqual([]); // lead, katalog, identity — hech biriga so‘rov yo‘q
    expect(complaints.get(c.id)!.status).toBe(ComplaintStatus.NEW);
    expect(audit).toEqual([]);
  });

  it('TC5: AFFILIATE → 403 (har bir shikoyat yo‘li); operator va nazoratchi faqat yozadi', async () => {
    const { body: c } = await write();
    leadSend.mockClear();
    const routes: Array<[string, string, object?]> = [
      ['POST', 'admin/complaints', { leadId: '1242', text: 'x' }],
      ['GET', 'admin/complaints'],
      ['GET', `admin/complaints/${c.id}`],
      ['POST', `admin/complaints/${c.id}/review`],
      ['POST', `admin/complaints/${c.id}/close`, { comment: 'izoh' }],
    ];
    for (const [method, path, body] of routes)
      expect([
        method,
        path,
        (await call(method, path, body, affiliate)).status,
      ]).toEqual([method, path, 403]);
    for (const role of [Role.OPERATOR_LEAD, Role.SUPERVISOR])
      for (const [method, path, body] of routes.slice(1))
        expect([
          role,
          path,
          (await call(method, path, body, { id: '41', role })).status,
        ]).toEqual([role, path, 403]);
    for (const role of [Role.WAREHOUSE, Role.FINANCE, Role.WHOLESALER])
      expect(
        (
          await call(
            'POST',
            'admin/complaints',
            { leadId: '1242', text: 'x' },
            { role },
          )
        ).status,
      ).toBe(403);
    expect(leadSend).not.toHaveBeenCalled();
    // admin va superadmin — ko‘radi va ko‘rib chiqishga oladi
    expect((await call('GET', `admin/complaints/${c.id}`)).status).toBe(200);
    const review = await call(
      'POST',
      `admin/complaints/${c.id}/review`,
      undefined,
      {
        id: '1',
        role: Role.SUPERADMIN,
      },
    );
    expect(review.status).toBe(200);
    expect(leadSend).toHaveBeenLastCalledWith(
      { cmd: LEAD_COMPLAINT_RPC.REVIEW },
      { id: c.id, actorId: '1' },
    );
    expect((await call('GET', 'admin/complaints/abc')).status).toBe(400);
  });

  it('BLOCK_AFFILIATE: avval qaror (sahifalar, tarix), keyin akkaunt bloki va audit; identity xatosi — 502, yopish auditda qoladi', async () => {
    const { body: c } = await write({ creativeId: undefined });
    const res = await call('POST', `admin/complaints/${c.id}/close`, {
      comment: 'Uchinchi aldovli reklama',
      measures: [
        ComplaintMeasure.MISLEADING_AD,
        ComplaintMeasure.BLOCK_AFFILIATE,
      ],
    });
    expect(res.status).toBe(200);
    expect(blocked).toEqual(['42']);
    expect(identitySend).toHaveBeenCalledWith(
      { cmd: 'identity.user.set-blocked' },
      { actorId: '7', userId: '42', blocked: true },
    );
    expect(calls.indexOf(LEAD_COMPLAINT_RPC.CLOSE)).toBeLessThan(
      calls.indexOf('identity.user.set-blocked'),
    );
    expect(audit.map((a) => [a.action, a.entityType, a.entityId])).toEqual([
      ['complaint.close', 'Complaint', c.id],
      ['user.block', 'User', '42'],
    ]);
    expect(audit[1].meta).toMatchObject({
      reason: `Mijoz shikoyati #${c.id}: Uchinchi aldovli reklama`,
      complaintId: c.id,
    });
    expect(fraudHistory.map((h) => h.action)).toEqual([
      FraudActionType.BLOCK_AFFILIATE,
    ]);

    // sahifalari bor eski sotuvchi endi operator bo‘lsa — bronlari ham navbatga
    expect(calls).not.toContain(REMOTE_ACCESS_RPC.RELEASE_OPERATOR);
    blockedRole = Role.OPERATOR_LEAD;
    const { body: staff } = await write({ creativeId: undefined });
    expect(
      (
        await call('POST', `admin/complaints/${staff.id}/close`, {
          comment: 'Bloklash',
          measures: [ComplaintMeasure.BLOCK_AFFILIATE],
        })
      ).status,
    ).toBe(200);
    expect(leadSend).toHaveBeenLastCalledWith(
      { cmd: REMOTE_ACCESS_RPC.RELEASE_OPERATOR },
      { operatorId: '42', actorId: '7', reason: 'ACCOUNT_BLOCKED' },
    );

    const { body: next } = await write({ creativeId: undefined });
    identityDown = true;
    audit = [];
    const failed = await call('POST', `admin/complaints/${next.id}/close`, {
      comment: 'Bloklash',
      measures: [ComplaintMeasure.BLOCK_AFFILIATE],
    });
    expect(failed.status).toBe(502);
    expect(failed.body.message).toContain('akkaunt bloklanmadi');
    expect(complaints.get(next.id)!.status).toBe(ComplaintStatus.CLOSED);
    expect(audit.map((a) => a.action)).toEqual(['complaint.close']);
  });
});
