import {
  ExecutionContext,
  ForbiddenException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of } from 'rxjs';
import {
  AllExceptionsFilter,
  ApproveProductDto,
  CreateBannedItemDto,
  CreateModerationCheckItemDto,
  MODERATION_RULES_RPC,
  ModerationCheckScope,
  Role,
  ROLES_KEY,
  RolesGuard,
} from '@app/common';
import { AffiliateAdRulesController } from '../affiliate-account/affiliate-ad-rules.controller';
import { AdminModerationRulesController } from './admin-moderation-rules.controller';

const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});
const check = (metatype: unknown, value: unknown) =>
  pipe
    .transform(value, { type: 'body', metatype: metatype as never })
    .catch((e: unknown) => e);
const fields = (error: unknown) => {
  const json = jest.fn();
  new AllExceptionsFilter().catch(error, {
    switchToHttp: () => ({
      getResponse: () => ({ status: () => ({ json }) }),
      getRequest: () => ({ method: 'POST', url: '/admin/moderation/banned' }),
    }),
  } as never);
  const body = json.mock.calls[0][0] as {
    statusCode: number;
    details?: Array<{ field: string }>;
  };
  return [body.statusCode, [...new Set(body.details?.map((d) => d.field))]];
};

const guard = new RolesGuard(new Reflector());
const allowed = (controller: unknown, handler: unknown, role: Role) => {
  try {
    return guard.canActivate({
      getHandler: () => handler,
      getClass: () => controller,
      switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
    } as unknown as ExecutionContext);
  } catch (error) {
    if (error instanceof ForbiddenException) return false;
    throw error;
  }
};

const admin = { sub: '7', role: Role.ADMIN } as never;

function setup(reply: unknown) {
  const catalog = jest.fn(() => of(reply));
  const identity = jest.fn(() => of({}));
  return {
    controller: new AdminModerationRulesController(
      { send: catalog } as never,
      { send: identity } as never,
    ),
    catalog,
    identity,
  };
}

describe('BE-64: taqiqlangan ro‘yxat va tekshiruv bandlari (admin)', () => {
  const banned = {
    id: '3',
    name: 'Retseptli dori vositalari',
    reason: 'Reklamasi taqiqlangan',
    sourceDocument: 'Reklama to‘g‘risidagi qonun, 22-modda',
    categoryId: '12',
  };

  it('TC1: tovar turi qo‘shildi → catalog ga RPC, auditda amal, nom va manba', async () => {
    const { controller, catalog, identity } = setup(banned);
    const dto = {
      name: banned.name,
      reason: banned.reason,
      sourceDocument: banned.sourceDocument,
      categoryId: '12',
    };
    await expect(
      controller.createBanned(dto, admin, '10.0.0.1'),
    ).resolves.toEqual(banned);
    expect(catalog).toHaveBeenCalledWith(
      { cmd: MODERATION_RULES_RPC.BANNED_CREATE },
      { dto, actorId: '7' },
    );
    expect(identity).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '7',
        action: 'moderation.banned.create',
        entityType: 'BannedItem',
        entityId: '3',
        meta: {
          name: banned.name,
          reason: banned.reason,
          sourceDocument: banned.sourceDocument,
          categoryId: '12',
          ip: '10.0.0.1',
        },
      },
    );
  });

  it('har o‘zgarish auditda: tahrir, o‘chirish, band qo‘shish/tahrir/o‘chirish', async () => {
    const { controller, catalog, identity } = setup(banned);
    await controller.updateBanned('3', { reason: 'Yangi' }, admin, '');
    await controller.deleteBanned('3', admin, '');
    catalog.mockReturnValue(
      of({ id: '5', title: 'Davolash va’dasi yo‘q', scope: 'ALL' }) as never,
    );
    await controller.createCheck(
      { title: 'Davolash va’dasi yo‘q', scope: ModerationCheckScope.ALL },
      admin,
      '',
    );
    await controller.updateCheck('5', { sortOrder: 2 }, admin, '');
    await controller.deleteCheck('5', admin, '');

    expect(catalog.mock.calls.map((c) => c as unknown[])).toEqual([
      [
        { cmd: MODERATION_RULES_RPC.BANNED_UPDATE },
        { id: '3', dto: { reason: 'Yangi' }, actorId: '7' },
      ],
      [{ cmd: MODERATION_RULES_RPC.BANNED_DELETE }, { id: '3', actorId: '7' }],
      [
        { cmd: MODERATION_RULES_RPC.CHECKLIST_CREATE },
        {
          dto: { title: 'Davolash va’dasi yo‘q', scope: 'ALL' },
          actorId: '7',
        },
      ],
      [
        { cmd: MODERATION_RULES_RPC.CHECKLIST_UPDATE },
        { id: '5', dto: { sortOrder: 2 }, actorId: '7' },
      ],
      [
        { cmd: MODERATION_RULES_RPC.CHECKLIST_DELETE },
        { id: '5', actorId: '7' },
      ],
    ]);
    expect(
      identity.mock.calls.map((c) => {
        const body = (c as unknown[])[1] as {
          action: string;
          entityType: string;
          entityId: string;
          meta: { ip: unknown };
        };
        return [body.action, body.entityType, body.entityId, body.meta.ip];
      }),
    ).toEqual([
      ['moderation.banned.update', 'BannedItem', '3', null],
      ['moderation.banned.delete', 'BannedItem', '3', null],
      ['moderation.checklist.create', 'ModerationCheckItem', '5', null],
      ['moderation.checklist.update', 'ModerationCheckItem', '5', null],
      ['moderation.checklist.delete', 'ModerationCheckItem', '5', null],
    ]);
  });

  it('audit ishlamasa ham amal qaytadi (best-effort)', async () => {
    const { controller, identity } = setup(banned);
    identity.mockImplementation(() => {
      throw new Error('identity yo‘q');
    });
    await expect(controller.deleteBanned('3', admin, '')).resolves.toEqual(
      banned,
    );
  });

  it('ro‘yxatlar: GET banned query bilan, GET checklist; o‘qish audit yozmaydi', async () => {
    const { controller, catalog, identity } = setup({ items: [] });
    await controller.listBanned({ includeDeleted: true });
    await controller.checklist();
    expect(catalog).toHaveBeenCalledWith(
      { cmd: MODERATION_RULES_RPC.BANNED_LIST },
      { query: { includeDeleted: true } },
    );
    expect(catalog).toHaveBeenCalledWith(
      { cmd: MODERATION_RULES_RPC.CHECKLIST_LIST },
      {},
    );
    expect(identity).not.toHaveBeenCalled();
  });

  it('TC6: ADMIN/SUPERADMIN dan boshqa rol — 403 (sotuvchi ham)', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminModerationRulesController),
    ).toEqual([Role.ADMIN, Role.SUPERADMIN]);
    const handlers = [
      AdminModerationRulesController.prototype.listBanned,
      AdminModerationRulesController.prototype.createBanned,
      AdminModerationRulesController.prototype.updateBanned,
      AdminModerationRulesController.prototype.deleteBanned,
      AdminModerationRulesController.prototype.checklist,
      AdminModerationRulesController.prototype.createCheck,
      AdminModerationRulesController.prototype.updateCheck,
      AdminModerationRulesController.prototype.deleteCheck,
    ];
    for (const handler of handlers) {
      for (const role of Object.values(Role)) {
        expect([
          role,
          allowed(AdminModerationRulesController, handler, role),
        ]).toEqual([role, role === Role.ADMIN || role === Role.SUPERADMIN]);
      }
    }
  });

  it('TC3: sotuvchi qoidalarni o‘qiydi (faqat GET), boshqa rol — 403', async () => {
    const catalog = jest.fn(() => of({ checklist: [], banned: [] }));
    const controller = new AffiliateAdRulesController({
      send: catalog,
    } as never);
    await controller.rules();
    expect(catalog).toHaveBeenCalledWith(
      { cmd: MODERATION_RULES_RPC.AD_RULES },
      {},
    );
    // o‘zgartirish yo‘li yo‘q: controllerda faqat bitta (GET) handler
    expect(
      Object.getOwnPropertyNames(AffiliateAdRulesController.prototype).filter(
        (name) => name !== 'constructor',
      ),
    ).toEqual(['rules']);
    for (const role of Object.values(Role)) {
      expect([
        role,
        allowed(
          AffiliateAdRulesController,
          AffiliateAdRulesController.prototype.rules,
          role,
        ),
      ]).toEqual([role, role === Role.AFFILIATE]);
    }
  });

  it('DTO: bo‘sh nom/sabab/manba — 400; matn tozalanadi; noto‘g‘ri toifa ID — 400', async () => {
    expect(fields(await check(CreateBannedItemDto, {}))).toEqual([
      400,
      ['name', 'reason', 'sourceDocument'],
    ]);
    expect(
      fields(
        await check(CreateBannedItemDto, {
          name: '  ',
          reason: 'x',
          sourceDocument: 'y',
          categoryId: 'abc',
        }),
      ),
    ).toEqual([400, ['name', 'categoryId']]);
    expect(
      await check(CreateBannedItemDto, {
        name: '  Nikotin\n  mahsulotlari\u200e ',
        reason: 'Taqiqlangan',
        sourceDocument: 'EQ-10',
        categoryId: null,
      }),
    ).toEqual({
      name: 'Nikotin mahsulotlari',
      reason: 'Taqiqlangan',
      sourceDocument: 'EQ-10',
      categoryId: null,
    });
    expect(
      fields(
        await check(CreateModerationCheckItemDto, {
          title: 'Sharhlar ishlatilmagan',
          scope: 'OTHER',
        }),
      ),
    ).toEqual([400, ['scope']]);
  });

  it('TC2: tasdiq tekshiruv ro‘yxatisiz — 400 (checklist), bo‘sh massiv DTO dan o‘tadi (talab catalog da)', async () => {
    expect(fields(await check(ApproveProductDto, {}))).toEqual([
      400,
      ['checklist'],
    ]);
    expect(
      fields(await check(ApproveProductDto, { checklist: ['1', '1'] })),
    ).toEqual([400, ['checklist']]);
    expect(
      fields(await check(ApproveProductDto, { checklist: ['abc'] })),
    ).toEqual([400, ['checklist']]);
    expect(await check(ApproveProductDto, { checklist: [] })).toEqual({
      checklist: [],
    });
    expect(await check(ApproveProductDto, { checklist: ['1', '2'] })).toEqual({
      checklist: ['1', '2'],
    });
  });
});
