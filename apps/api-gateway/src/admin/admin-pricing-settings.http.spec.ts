import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { request } from 'http';
import { AddressInfo } from 'net';
import { of, throwError } from 'rxjs';
import {
  AllExceptionsFilter,
  IDENTITY_USER_NAMES,
  PRICING_SETTINGS_RPC,
  RmqClient,
  Role,
  RolesGuard,
} from '@app/common';
import { AdminPricingController } from './admin-pricing.controller';

/**
 * BE-25 (FE-14 «Sozlamalar», ADM-2) haqiqiy HTTP orqali: global ValidationPipe main.ts dagi kabi, katalog — holat
 * saqlaydigan stub, identity — xotiradagi audit va ismlar. Tekshiriladi: yo‘llar va rollar (o‘zgartirish — faqat
 * SUPERADMIN; ta’sir hisobi — ADMIN, FINANCE, SUPERADMIN), 204 javoblar, katalogga ketadigan yuklama, audit `meta`
 * shakli (FE `settingsHistory`/`tariffHistory` o‘qiydigan maydonlar), `scheduled[].changedByName`, katalog xatolari.
 */
describe('BE-25 / FE-14: narx sozlamalari — HTTP (rejalashtirish, ta’sir hisobi, kelgusi Elchi tarifi)', () => {
  interface AuditRow {
    actorId: string | null;
    action: string;
    entityType: string | null;
    entityId: string | null;
    meta: Record<string, any>;
  }
  const SCHEDULED = {
    values: { targetMargin: 10000 },
    effectiveFrom: '2026-12-31T19:00:00.000Z',
    changedBy: '1',
    comment: 'Yangi yildan',
    createdAt: '2026-12-19T09:00:00.000Z',
  };
  const VIEW = {
    scope: 'GLOBAL',
    scopeId: null,
    targetMargin: 9000,
    updatedBy: '1',
    updatedAt: '2026-11-20T08:30:00.000Z',
  };

  let audit: AuditRow[];
  let namesDown: boolean;
  let catalogError: { statusCode: number; message: string } | null;

  const identitySend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      if (cmd === 'identity.audit.log') {
        // `writeAudit` IP ni `meta` ga ham qo‘shadi — bu yerda shakl tekshiriladi
        const { ip, ...meta } = data.meta ?? {};
        expect(ip).toBe('127.0.0.1');
        audit.push({
          actorId: data.actorId ?? null,
          action: data.action,
          entityType: data.entityType ?? null,
          entityId: data.entityId ?? null,
          meta,
        });
        return of({ id: String(audit.length) });
      }
      if (cmd === IDENTITY_USER_NAMES) {
        if (namesDown) return throwError(() => new Error('identity yo‘q'));
        return of(
          (data.ids as string[])
            .filter((id) => id === '1')
            .map((id) => ({ id, name: 'Superadmin Shodiyor' })),
        );
      }
      return throwError(() => new Error(`kutilmagan identity: ${cmd}`));
    },
  );

  const catalogSend = jest.fn(
    ({ cmd }: { cmd: string }, data: Record<string, any>) => {
      if (catalogError) {
        const error = catalogError;
        return throwError(() => error);
      }
      switch (cmd) {
        case 'catalog.pricing.policy-get':
          return of({ ...VIEW, scheduled: [SCHEDULED] });
        case 'catalog.pricing.policy-set':
          return of(
            data.dto.effectiveFrom
              ? {
                  before: { targetMargin: 9000 },
                  after: { targetMargin: data.dto.targetMargin },
                  effectiveFrom: new Date(data.dto.effectiveFrom).toISOString(),
                  view: { ...VIEW, scheduled: [SCHEDULED] },
                }
              : {
                  before: { ...VIEW },
                  after: { ...VIEW, ...data.dto },
                  view: { ...VIEW, ...data.dto, scheduled: [] },
                },
          );
        case PRICING_SETTINGS_RPC.POLICY_CANCEL:
          return of({ ...SCHEDULED, effectiveFrom: data.effectiveFrom });
        case PRICING_SETTINGS_RPC.POLICY_PREVIEW:
          return of({ items: data.samples.map(() => ({ ok: true })) });
        case PRICING_SETTINGS_RPC.TARIFF_UPDATE:
          return of({
            before: {
              id: data.id,
              centerBase: 45000,
              baseWeightGrams: 3000,
              perExtraKg: 4000,
              addressExtra: 20000,
              effectiveFrom: '2027-01-31T19:00:00.000Z',
            },
            after: {
              id: data.id,
              ...data.dto,
              effectiveFrom: new Date(data.dto.effectiveFrom).toISOString(),
            },
            fields: ['centerBase', 'effectiveFrom'],
          });
        case PRICING_SETTINGS_RPC.TARIFF_CANCEL:
          return of({
            id: data.id,
            centerBase: 45000,
            baseWeightGrams: 3000,
            perExtraKg: 4000,
            addressExtra: 20000,
            effectiveFrom: '2027-01-31T19:00:00.000Z',
            isDeleted: false,
          });
      }
      return throwError(() => new Error(`kutilmagan catalog: ${cmd}`));
    },
  );

  let app: INestApplication;
  let port: number;
  let logged: jest.SpyInstance;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminPricingController],
      providers: [
        { provide: RmqClient.IDENTITY, useValue: { send: identitySend } },
        { provide: RmqClient.CATALOG, useValue: { send: catalogSend } },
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
    namesDown = false;
    catalogError = null;
    identitySend.mockClear();
    catalogSend.mockClear();
    logged = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });
  afterEach(() => logged.mockRestore());

  // `agent: false` — keep-alive ulanish qolmasin (ilova yopilgach jest jarayoni toza chiqadi).
  const call = (
    method: string,
    path: string,
    body?: object,
    role: Role = Role.SUPERADMIN,
  ): Promise<{ status: number; body: any; raw: string }> =>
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
            'x-test-user': role === Role.SUPERADMIN ? '1' : '8',
            'x-test-role': role,
            ...(raw ? { 'content-length': Buffer.byteLength(raw) } : {}),
          },
        },
        (res) => {
          let text = '';
          res.on('data', (chunk) => (text += chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              body: text ? JSON.parse(text) : null,
              raw: text,
            }),
          );
        },
      );
      req.on('error', reject);
      if (raw) req.write(raw);
      req.end();
    });
  const rpcCalls = (cmd: string) =>
    catalogSend.mock.calls.filter(([pattern]) => pattern.cmd === cmd);

  describe('§1 rejalashtirish', () => {
    it('GET: `scheduled[]` ga xodim ismi qo‘shiladi; identity javob bermasa — null, ekran ochiladi', async () => {
      const res = await call(
        'GET',
        'admin/pricing/policy',
        undefined,
        Role.ADMIN,
      );
      expect(res.status).toBe(200);
      expect(res.body.scheduled).toEqual([
        { ...SCHEDULED, changedByName: 'Superadmin Shodiyor' },
      ]);
      namesDown = true;
      const down = await call('GET', 'admin/pricing/policy');
      expect(down.status).toBe(200);
      expect(down.body.scheduled[0].changedByName).toBeNull();
    });

    it('PUT `effectiveFrom` bilan: katalogga vaqt va izoh ketadi; audit — o‘zgargan maydonlar va kuchga kirish; javob — `scheduled[]` bilan', async () => {
      const res = await call('PUT', 'admin/pricing/policy', {
        targetMargin: 10000,
        effectiveFrom: '2027-01-01T00:00:00+05:00',
        comment: '  Yangi yildan  ',
      });
      expect(res.status).toBe(200);
      expect(res.body.scheduled[0]).toMatchObject({
        changedByName: 'Superadmin Shodiyor',
      });
      expect(rpcCalls('catalog.pricing.policy-set')[0][1]).toEqual({
        scope: 'GLOBAL',
        scopeId: null,
        dto: {
          targetMargin: 10000,
          effectiveFrom: '2027-01-01T00:00:00+05:00',
        },
        actorId: '1',
        comment: 'Yangi yildan',
      });
      expect(audit).toEqual([
        {
          actorId: '1',
          action: 'pricing.policy.update',
          entityType: 'PricePolicy',
          entityId: 'GLOBAL',
          meta: {
            scope: 'GLOBAL',
            before: { targetMargin: 9000 },
            after: { targetMargin: 10000 },
            effectiveFrom: '2026-12-31T19:00:00.000Z',
            comment: 'Yangi yildan',
          },
        },
      ]);
    });

    it('PUT darhol: izoh katalogga ketmaydi (avvalgidek, faqat auditda); noto‘g‘ri vaqt — 400; ADMIN — 403', async () => {
      const res = await call('PUT', 'admin/pricing/policy', {
        targetMargin: 11000,
        comment: 'Darhol o‘zgartirildi',
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ targetMargin: 11000, scheduled: [] });
      expect(rpcCalls('catalog.pricing.policy-set')[0][1]).not.toHaveProperty(
        'comment',
      );
      expect(audit[0].meta).not.toHaveProperty('effectiveFrom');
      expect(
        (
          await call('PUT', 'admin/pricing/policy', {
            targetMargin: 11000,
            effectiveFrom: 'ertaga',
            comment: 'Noto‘g‘ri vaqt',
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await call(
            'PUT',
            'admin/pricing/policy',
            { targetMargin: 11000, comment: 'Admin urinishi' },
            Role.ADMIN,
          )
        ).status,
      ).toBe(403);
      // kategoriya darajasida rejalashtirish yo‘q
      expect(
        (
          await call('PUT', 'admin/pricing/policy/categories/5', {
            targetMargin: 11000,
            effectiveFrom: '2027-01-01T00:00:00+05:00',
            comment: 'Kategoriya',
          })
        ).status,
      ).toBe(400);
      expect(rpcCalls('catalog.pricing.policy-set')).toHaveLength(1);
    });

    it('bekor qilish: 204 bo‘sh javob; audit `pricing.policy.cancel` — `meta.cancelled.values`; izohsiz — 400; ADMIN — 403; topilmasa — 404', async () => {
      const res = await call('POST', 'admin/pricing/policy/scheduled/cancel', {
        effectiveFrom: '2026-12-31T19:00:00.000Z',
        comment: 'Aksiya bekor',
      });
      expect(res.status).toBe(204);
      expect(res.raw).toBe('');
      expect(rpcCalls(PRICING_SETTINGS_RPC.POLICY_CANCEL)[0][1]).toEqual({
        effectiveFrom: '2026-12-31T19:00:00.000Z',
        comment: 'Aksiya bekor',
        actorId: '1',
      });
      expect(audit).toEqual([
        {
          actorId: '1',
          action: 'pricing.policy.cancel',
          entityType: 'PricePolicy',
          entityId: 'GLOBAL',
          meta: {
            scope: 'GLOBAL',
            cancelled: SCHEDULED,
            effectiveFrom: '2026-12-31T19:00:00.000Z',
            comment: 'Aksiya bekor',
          },
        },
      ]);
      const path = 'admin/pricing/policy/scheduled/cancel';
      const body = { effectiveFrom: '2026-12-31T19:00:00.000Z' };
      expect((await call('POST', path, body)).status).toBe(400);
      expect(
        (await call('POST', path, { ...body, comment: 'ab' })).status,
      ).toBe(400);
      expect(
        (await call('POST', path, { ...body, comment: 'Admin' }, Role.ADMIN))
          .status,
      ).toBe(403);
      catalogError = {
        statusCode: 404,
        message:
          'Rejalashtirilgan sozlama topilmadi yoki allaqachon kuchga kirgan',
      };
      const missing = await call('POST', path, { ...body, comment: 'Kech' });
      expect(missing.status).toBe(404);
      expect(audit).toHaveLength(1);
    });
  });

  describe('§2 ta’sir hisobi', () => {
    const samples = [
      {
        basePrice: 140000,
        affiliateFee: 65000,
        weightGrams: 3000,
        deliveryMode: 'SEPARATE',
      },
    ];

    it.each([Role.ADMIN, Role.FINANCE, Role.SUPERADMIN])(
      '%s — 200, auditga yozilmaydi; `params` va namunalar katalogga',
      async (role) => {
        const res = await call(
          'POST',
          'admin/pricing/policy/preview',
          { params: { targetMargin: 12000, deliveryMode: 'FREE' }, samples },
          role,
        );
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ items: [{ ok: true }] });
        expect(rpcCalls(PRICING_SETTINGS_RPC.POLICY_PREVIEW)[0][1]).toEqual({
          params: { targetMargin: 12000, deliveryMode: 'FREE' },
          samples,
        });
        expect(audit).toEqual([]);
      },
    );

    it.each([Role.AFFILIATE, Role.WAREHOUSE, Role.OPERATOR_LEAD])(
      '%s — 403',
      async (role) => {
        expect(
          (
            await call(
              'POST',
              'admin/pricing/policy/preview',
              { samples },
              role,
            )
          ).status,
        ).toBe(403);
      },
    );

    it('namuna 0 ta yoki 21 ta, basePrice ≤ 0, noma’lum maydon — 400 (katalogga bormaydi)', async () => {
      const path = 'admin/pricing/policy/preview';
      for (const body of [
        { samples: [] },
        { samples: Array.from({ length: 21 }, () => ({ basePrice: 1000 })) },
        { samples: [{ basePrice: 0 }] },
        { samples: [{ basePrice: 1000, deliveryMode: 'POST' }] },
        { params: { kSale71: 1 }, samples: [{ basePrice: 1000 }] },
        { params: { taxRate: 0.9 }, samples: [{ basePrice: 1000 }] },
      ])
        expect((await call('POST', path, body)).status).toBe(400);
      expect(rpcCalls(PRICING_SETTINGS_RPC.POLICY_PREVIEW)).toHaveLength(0);
    });
  });

  describe('§3 kelgusi Elchi tarifi', () => {
    const tariff = {
      centerBase: 46000,
      baseWeightGrams: 3000,
      perExtraKg: 4000,
      addressExtra: 20000,
      effectiveFrom: '2027-02-02T00:00:00+05:00',
    };

    it('PUT: 204; izoh katalogga ketmaydi; audit `pricing.elchi-tariff.update` — before, after, fields, effectiveFrom, izoh', async () => {
      const res = await call('PUT', 'admin/pricing/elchi-tariffs/3', {
        ...tariff,
        comment: 'Elchi xati',
      });
      expect(res.status).toBe(204);
      expect(res.raw).toBe('');
      expect(rpcCalls(PRICING_SETTINGS_RPC.TARIFF_UPDATE)[0][1]).toEqual({
        id: '3',
        dto: tariff,
        actorId: '1',
      });
      expect(audit).toEqual([
        {
          actorId: '1',
          action: 'pricing.elchi-tariff.update',
          entityType: 'ElchiTariff',
          entityId: '3',
          meta: {
            before: expect.objectContaining({
              id: '3',
              centerBase: 45000,
              effectiveFrom: '2027-01-31T19:00:00.000Z',
            }),
            after: expect.objectContaining({
              centerBase: 46000,
              effectiveFrom: '2027-02-01T19:00:00.000Z',
            }),
            fields: ['centerBase', 'effectiveFrom'],
            effectiveFrom: '2027-02-01T19:00:00.000Z',
            comment: 'Elchi xati',
          },
        },
      ]);
    });

    it('PUT: izohsiz yoki vaqtsiz — 400; id noto‘g‘ri — 400; ADMIN va FINANCE — 403; kuchga kirgan — 409 (auditsiz)', async () => {
      const path = 'admin/pricing/elchi-tariffs/3';
      expect((await call('PUT', path, tariff)).status).toBe(400);
      const { effectiveFrom: _at, ...noTime } = tariff;
      expect(
        (await call('PUT', path, { ...noTime, comment: 'Vaqtsiz' })).status,
      ).toBe(400);
      expect(
        (
          await call('PUT', 'admin/pricing/elchi-tariffs/abc', {
            ...tariff,
            comment: 'Noto‘g‘ri id',
          })
        ).status,
      ).toBe(400);
      for (const role of [Role.ADMIN, Role.FINANCE])
        expect(
          (await call('PUT', path, { ...tariff, comment: 'Ruxsat' }, role))
            .status,
        ).toBe(403);
      expect(rpcCalls(PRICING_SETTINGS_RPC.TARIFF_UPDATE)).toHaveLength(0);
      catalogError = {
        statusCode: 409,
        message: 'Kuchga kirgan tarif o‘zgartirilmaydi — yangi tarif kiriting',
      };
      const conflict = await call('PUT', path, { ...tariff, comment: 'Kech' });
      expect(conflict.status).toBe(409);
      expect(audit).toEqual([]);
    });

    it('bekor qilish: `{}` (FE izohsiz yuboradi) — 204; audit `pricing.elchi-tariff.cancel` — tarif qiymatlari tekis; ADMIN — 403; kuchga kirgan — 409', async () => {
      const res = await call(
        'POST',
        'admin/pricing/elchi-tariffs/3/cancel',
        {},
      );
      expect(res.status).toBe(204);
      expect(rpcCalls(PRICING_SETTINGS_RPC.TARIFF_CANCEL)[0][1]).toEqual({
        id: '3',
        actorId: '1',
        comment: null,
      });
      expect(audit).toEqual([
        {
          actorId: '1',
          action: 'pricing.elchi-tariff.cancel',
          entityType: 'ElchiTariff',
          entityId: '3',
          meta: {
            centerBase: 45000,
            baseWeightGrams: 3000,
            perExtraKg: 4000,
            addressExtra: 20000,
            effectiveFrom: '2027-01-31T19:00:00.000Z',
            comment: null,
          },
        },
      ]);
      const path = 'admin/pricing/elchi-tariffs/3/cancel';
      expect(
        (await call('POST', path, { comment: 'Elchi kechiktirdi' })).status,
      ).toBe(204);
      expect(audit[1].meta.comment).toBe('Elchi kechiktirdi');
      expect((await call('POST', path, { comment: 'ab' })).status).toBe(400);
      expect((await call('POST', path, {}, Role.ADMIN)).status).toBe(403);
      catalogError = {
        statusCode: 409,
        message: 'Kuchga kirgan tarif bekor qilinmaydi',
      };
      expect((await call('POST', path, {})).status).toBe(409);
      expect(audit).toHaveLength(2);
    });
  });
});
