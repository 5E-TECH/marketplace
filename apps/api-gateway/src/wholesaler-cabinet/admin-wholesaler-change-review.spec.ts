import {
  BadRequestException,
  HttpException,
  HttpStatus,
  ValidationPipe,
} from '@nestjs/common';
import {
  HTTP_CODE_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { Observable, of, throwError, TimeoutError } from 'rxjs';
import {
  ReviewWholesalerChangeDto,
  Role,
  ROLES_KEY,
  ShopStatus,
  WholesalerChangeDecision,
  WholesalerChangeKind,
} from '@app/common';
import { AdminWholesalersController } from '../admin/admin-wholesalers.controller';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { AdminWholesalerCabinetController } from './admin-wholesaler-cabinet.controller';
import { SignedLinkService } from './signed-link';
import {
  WHOLESALER_BANK_CHANGE_EXAMPLE,
  WHOLESALER_REQUISITES_CHANGE_EXAMPLE,
} from './wholesaler.examples';

/**
 * BE-25 13-tur (FE-25 §8, FE-23 §10): admin — kabinetdan so‘ralgan bank hisobi va rekvizitga qaror; admin javobida
 * tekshiruvdagi so‘rovlar (omborchiga chiqmaydi). catalog va identity — soxta ClientProxy.
 */
const admin = { sub: '901', role: Role.ADMIN } as never;
const superadmin = { sub: '1', role: Role.SUPERADMIN } as never;
const warehouse = { sub: '905', role: Role.WAREHOUSE } as never;

/** catalog admin yozuvi: ichki `statusChangedById` bilan, ikkala so‘rov kaliti doim. */
const record = (extra: Record<string, unknown> = {}) => ({
  id: '15',
  name: 'Gadget Trade MChJ',
  status: ShopStatus.ACTIVE,
  tin: '305999001',
  bankName: 'Kapitalbank',
  bankMfo: '00873',
  bankAccount: '20208000405128739001',
  contractNumber: 'K-1',
  contractDate: '2026-11-20',
  ownerUserId: '501',
  statusChangedBy: null,
  statusChangedById: '7',
  requisitesChangeRequest: null,
  bankChangeRequest: null,
  ...extra,
});

const audit = (extra: Record<string, unknown> = {}) => ({
  requestId: '13',
  kind: WholesalerChangeKind.BANK,
  decision: WholesalerChangeDecision.APPROVE,
  note: null,
  fields: [],
  fromLast4: '9001',
  toLast4: '0042',
  mfo: '00444',
  ...extra,
});

type Handler = (data: any) => Observable<unknown>;

const identityMock = () => ({
  send: jest.fn((pattern: { cmd: string }, data: any) =>
    pattern.cmd === 'identity.user.names'
      ? of(
          (data.ids as string[]).map((id) => ({
            id,
            name: `Xodim ${id}`,
            role: Role.ADMIN,
          })),
        )
      : pattern.cmd === 'identity.wholesaler.cabinet-info'
        ? of([])
        : of(undefined),
  ),
});
const callsOf = (client: { send: jest.Mock }, cmd: string) =>
  client.send.mock.calls.filter(([pattern]) => pattern.cmd === cmd);

const links = () =>
  new SignedLinkService(
    new ConfigService({ JWT_SECRET: 'test-secret-0123456789abcdef' }),
  );

function make(review: Handler) {
  const catalog = {
    send: jest.fn((pattern: { cmd: string }, data: any) =>
      pattern.cmd === 'catalog.wholesaler.change-request.review'
        ? review(data)
        : throwError(() => new Error(`kutilmagan ${pattern.cmd}`)),
    ),
  };
  const identity = identityMock();
  return {
    controller: new AdminWholesalerCabinetController(
      catalog as never,
      identity as never,
      links(),
    ),
    catalog,
    identity,
  };
}

const statusOf = (error: unknown) =>
  error instanceof HttpException ? error.getStatus() : undefined;

describe('BE-25 13-tur (FE-25 §8): POST /admin/wholesalers/{id}/bank-change/{requestId}/review', () => {
  it('tasdiq: catalogga tur, so‘rov, qaror, izoh va admin ID; javob — admin yozuvi (ism, ID yo‘q, so‘rov null); audit `wholesaler.bank.review`', async () => {
    const { controller, catalog, identity } = make(() =>
      of({
        wholesaler: record({
          bankAccount: '20208000405128730042',
          requisitesChangeRequest: WHOLESALER_REQUISITES_CHANGE_EXAMPLE,
        }),
        audit: audit(),
      }),
    );
    const result = await controller.reviewBankChange(
      '15',
      '13',
      { decision: WholesalerChangeDecision.APPROVE },
      admin,
      '10.0.0.1',
    );
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: 'catalog.wholesaler.change-request.review' },
      {
        wholesalerId: '15',
        kind: WholesalerChangeKind.BANK,
        requestId: '13',
        decision: 'APPROVE',
        note: null,
        actorId: '901',
      },
    );
    // frontend `reviewBankChange` javobni Wholesaler deb o‘qiydi (REQUIRED kalitlar)
    for (const key of [
      'id',
      'name',
      'status',
      'tin',
      'contractNumber',
      'contractDate',
    ])
      expect(result).toHaveProperty(key);
    expect(result).toMatchObject({
      bankAccount: '20208000405128730042',
      bankChangeRequest: null,
      requisitesChangeRequest: WHOLESALER_REQUISITES_CHANGE_EXAMPLE,
      statusChangedBy: 'Xodim 7',
    });
    expect(result).not.toHaveProperty('statusChangedById');
    const audits = callsOf(identity, 'identity.audit.log');
    expect(audits).toEqual([
      [
        { cmd: 'identity.audit.log' },
        {
          actorId: '901',
          action: 'wholesaler.bank.review',
          entityType: 'Wholesaler',
          entityId: '15',
          meta: {
            // CardTabs historyText `meta.decision` ni o‘qiydi
            decision: 'APPROVE',
            requestId: '13',
            note: null,
            fromLast4: '9001',
            toLast4: '0042',
            mfo: '00444',
            ip: '10.0.0.1',
          },
        },
      ],
    ]);
    // to‘liq hisob raqami auditga tushmaydi
    expect(JSON.stringify(audits)).not.toMatch(/\d{20}/);
  });

  it('rad izoh bilan (superadmin ham): izoh catalogga, auditda — catalog qirqgan izoh', async () => {
    const { controller, catalog, identity } = make((data) =>
      of({
        wholesaler: record(),
        audit: audit({ decision: data.decision, note: 'Muhr yo‘q' }),
      }),
    );
    await controller.reviewBankChange(
      '15',
      '13',
      { decision: WholesalerChangeDecision.REJECT, note: 'Muhr yo‘q' },
      superadmin,
      '',
    );
    expect(catalog.send.mock.calls[0][1]).toMatchObject({
      decision: 'REJECT',
      note: 'Muhr yo‘q',
      actorId: '1',
    });
    expect(callsOf(identity, 'identity.audit.log')[0][1].meta).toMatchObject({
      decision: 'REJECT',
      note: 'Muhr yo‘q',
    });
  });

  it('catalog 404 (so‘rov boshqa optovikniki yoki boshqa tur), 409 (ko‘rib chiqilgan, rekvizit o‘zgargan) — o‘zgarmay, audit yo‘q', async () => {
    for (const [status, message, errorCode] of [
      [404, 'So‘rov topilmadi', undefined],
      [404, 'Optovik topilmadi', undefined],
      [
        409,
        'So‘rov allaqachon ko‘rib chiqilgan yoki bekor qilingan',
        'CHANGE_REQUEST_CLOSED',
      ],
      [
        409,
        'Rekvizit so‘rovdan keyin o‘zgargan — rad eting, optovik qayta so‘rasin',
        'CHANGE_REQUEST_STALE',
      ],
    ] as const) {
      const { controller, identity } = make(() =>
        throwError(() => ({ statusCode: status, message, errorCode })),
      );
      const error = await controller
        .reviewBankChange(
          '15',
          '13',
          { decision: WholesalerChangeDecision.APPROVE },
          admin,
          '',
        )
        .catch((e: unknown) => e);
      expect(statusOf(error)).toBe(status);
      expect(JSON.stringify((error as HttpException).getResponse())).toContain(
        message,
      );
      expect(identity.send).not.toHaveBeenCalled();
    }
  });
});

describe('BE-25 13-tur: qaror — catalog javob bermasa (504 vaqt, 500) «noma’lum» audit, 503 va 4xx — auditsiz', () => {
  const review = (
    controller: AdminWholesalerCabinetController,
    kind: WholesalerChangeKind,
    decision: WholesalerChangeDecision,
  ) =>
    (kind === WholesalerChangeKind.BANK
      ? controller.reviewBankChange('15', '13', { decision }, admin, '10.0.0.1')
      : controller.reviewRequisitesChange(
          '15',
          '13',
          { decision },
          admin,
          '10.0.0.1',
        )
    ).catch((e: unknown) => e);

  it('bank va rekvizit: asl xato o‘zgarmay qaytadi, audit {requestId, decision, unknown: true, ip}; audit xatosi asl xatoni yashirmaydi', async () => {
    for (const [kind, action, decision] of [
      [
        WholesalerChangeKind.BANK,
        'wholesaler.bank.review',
        WholesalerChangeDecision.APPROVE,
      ],
      [
        WholesalerChangeKind.REQUISITES,
        'wholesaler.requisites.review',
        WholesalerChangeDecision.REJECT,
      ],
    ] as const)
      for (const [fail, status, message] of [
        [
          () => throwError(() => new TimeoutError()),
          504,
          'Mikroservis belgilangan vaqtda javob bermadi',
        ],
        [
          () => throwError(() => ({ statusCode: 500, message: 'uzildi' })),
          500,
          'Ichki xato. Birozdan so‘ng qayta urinib ko‘ring',
        ],
      ] as const) {
        const { controller, identity } = make(fail);
        const error = await review(controller, kind, decision);
        expect(statusOf(error)).toBe(status);
        expect((error as HttpException).message).toBe(message);
        expect(callsOf(identity, 'identity.audit.log')).toEqual([
          [
            { cmd: 'identity.audit.log' },
            {
              actorId: '901',
              action,
              entityType: 'Wholesaler',
              entityId: '15',
              meta: {
                requestId: '13',
                decision,
                unknown: true,
                ip: '10.0.0.1',
              },
            },
          ],
        ]);
        // ism so‘ralmaydi (javob yo‘q)
        expect(callsOf(identity, 'identity.user.names')).toEqual([]);

        // audit yozilmasa ham — asl xato
        const failing = make(fail);
        failing.identity.send.mockImplementation(() =>
          throwError(() => ({ statusCode: 500, message: 'audit yo‘q' })),
        );
        const masked = await review(failing.controller, kind, decision);
        expect(statusOf(masked)).toBe(status);
        expect((masked as HttpException).message).toBe(message);
      }
  });

  it('503 (yozilmagani aniq) va 4xx — rad: audit yo‘q', async () => {
    for (const kind of [
      WholesalerChangeKind.BANK,
      WholesalerChangeKind.REQUISITES,
    ])
      for (const status of [503, 400, 404, 409]) {
        const { controller, identity } = make(() =>
          throwError(() => ({ statusCode: status, message: 'Rad etildi' })),
        );
        const error = await review(
          controller,
          kind,
          WholesalerChangeDecision.APPROVE,
        );
        expect(statusOf(error)).toBe(status);
        expect(identity.send).not.toHaveBeenCalled();
      }
  });
});

describe('BE-25 13-tur (FE-23 §10): POST /admin/wholesalers/{id}/requisites-change/{requestId}/review', () => {
  it('tur REQUISITES; audit `wholesaler.requisites.review` — o‘zgargan maydon nomlari, hisob raqamisiz', async () => {
    const { controller, catalog, identity } = make((data) =>
      of({
        wholesaler: record({ name: 'Gadget Trade Group MChJ' }),
        audit: audit({
          requestId: data.requestId,
          kind: WholesalerChangeKind.REQUISITES,
          fields: ['name', 'address'],
          fromLast4: null,
          toLast4: null,
          mfo: null,
        }),
      }),
    );
    const result = await controller.reviewRequisitesChange(
      '15',
      '12',
      { decision: WholesalerChangeDecision.APPROVE },
      admin,
      '10.0.0.1',
    );
    expect(catalog.send.mock.calls[0][1]).toEqual({
      wholesalerId: '15',
      kind: WholesalerChangeKind.REQUISITES,
      requestId: '12',
      decision: 'APPROVE',
      note: null,
      actorId: '901',
    });
    expect(result).toMatchObject({
      name: 'Gadget Trade Group MChJ',
      requisitesChangeRequest: null,
    });
    expect(callsOf(identity, 'identity.audit.log')[0][1]).toEqual({
      actorId: '901',
      action: 'wholesaler.requisites.review',
      entityType: 'Wholesaler',
      entityId: '15',
      meta: {
        decision: 'APPROVE',
        requestId: '12',
        note: null,
        fields: ['name', 'address'],
        ip: '10.0.0.1',
      },
    });
  });
});

describe('BE-25 13-tur: qaror yo‘llari — rollar, 200, ID va tana tekshiruvi', () => {
  const handlers = ['reviewBankChange', 'reviewRequisitesChange'] as const;

  it('faqat ADMIN va SUPERADMIN (FINANCE, WAREHOUSE emas) [taklif]; javob 200', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminWholesalerCabinetController),
    ).toEqual([Role.ADMIN, Role.SUPERADMIN]);
    for (const handler of handlers) {
      const fn = AdminWholesalerCabinetController.prototype[handler];
      expect(Reflect.getMetadata(ROLES_KEY, fn)).toBeUndefined();
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, fn)).toBe(HttpStatus.OK);
    }
  });

  it('`id` va `requestId` — ParseLeadIdPipe: musbat son emas yoki BIGINT dan katta — 400 (bazaga yetmaydi)', () => {
    for (const handler of handlers) {
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        AdminWholesalerCabinetController,
        handler,
      ) as Record<string, { data?: string; pipes?: unknown[] }>;
      const params = Object.values(args).filter(
        (arg) => arg.data === 'id' || arg.data === 'requestId',
      );
      expect(params.map((arg) => arg.data).sort()).toEqual(['id', 'requestId']);
      for (const arg of params) expect(arg.pipes).toEqual([ParseLeadIdPipe]);
    }
    const pipe = new ParseLeadIdPipe();
    for (const bad of ['0', 'abc', 'BC-1', '9999999999999999999', '1.5'])
      expect(() => pipe.transform(bad)).toThrow(BadRequestException);
    expect(pipe.transform('13')).toBe('13');
  });

  it('tana: qaror APPROVE yoki REJECT, izoh ixtiyoriy (bo‘sh — null), ortiqcha maydon — 400', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const meta = { type: 'body' as const, metatype: ReviewWholesalerChangeDto };
    await expect(
      pipe.transform({ decision: 'APPROVE' }, meta),
    ).resolves.toMatchObject({ decision: 'APPROVE' });
    await expect(
      pipe.transform({ decision: 'REJECT', note: '   ' }, meta),
    ).resolves.toMatchObject({ decision: 'REJECT', note: null });
    for (const body of [
      {},
      { decision: 'REQUEST_DOCUMENTS' },
      { decision: 'APPROVE', bankAccount: '20208000405128739001' },
      { decision: 'REJECT', note: 'x'.repeat(1001) },
    ])
      await expect(pipe.transform(body, meta)).rejects.toBeInstanceOf(
        BadRequestException,
      );
  });
});

describe('BE-25 13-tur (FE-25 §8): admin karta va ro‘yxatida so‘rovlar, omborchiga yo‘q', () => {
  const pending = record({
    bankChangeRequest: WHOLESALER_BANK_CHANGE_EXAMPLE,
    requisitesChangeRequest: WHOLESALER_REQUISITES_CHANGE_EXAMPLE,
  });
  const make = () => {
    const catalog = {
      send: jest.fn((pattern: { cmd: string }) =>
        of(
          pattern.cmd === 'catalog.wholesaler.admin-list'
            ? {
                items: [pending, record({ id: '16' })],
                total: 2,
                page: 1,
                limit: 20,
                totalPages: 1,
              }
            : pending,
        ),
      ),
    };
    return new AdminWholesalersController(
      catalog as never,
      identityMock() as never,
      {} as never,
    );
  };

  it('karta: tekshiruvdagi bank so‘rovi (FE-25 §8 shakli: id, requestedAt, bankName, bankMfo, bankAccount, file) va rekvizit so‘rovi', async () => {
    const card = await make().get('15');
    expect(card.bankChangeRequest).toMatchObject({
      id: '13',
      requestedAt: expect.any(String),
      bankName: 'Kapitalbank',
      bankMfo: '00873',
      bankAccount: '20208000405128739001',
      file: { id: '18', fileName: 'bank-xati.pdf' },
    });
    expect(card.requisitesChangeRequest).toMatchObject({ id: '12' });
  });

  it('ro‘yxat: admin — kalitlar (yo‘q — null); omborchi — faqat ruxsat etilgan maydonlar, so‘rovlar yo‘q', async () => {
    const page = await make().list({}, admin);
    expect(
      page.items.map((item: any) => [
        item.id,
        item.bankChangeRequest?.id ?? null,
        item.requisitesChangeRequest?.id ?? null,
      ]),
    ).toEqual([
      ['15', '13', '12'],
      ['16', null, null],
    ]);
    for (const item of page.items) {
      expect(item).toHaveProperty('bankChangeRequest');
      expect(item).toHaveProperty('requisitesChangeRequest');
    }
    const short = await make().list({}, warehouse);
    for (const item of short.items) {
      expect(item).not.toHaveProperty('bankChangeRequest');
      expect(item).not.toHaveProperty('requisitesChangeRequest');
      expect(item).not.toHaveProperty('bankAccount');
    }
  });
});
