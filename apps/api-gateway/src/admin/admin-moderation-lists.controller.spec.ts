import { HttpException, NotFoundException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { MODERATION_RULES_RPC, Role, ROLES_KEY } from '@app/common';
import { AdminModerationListsController } from './admin-moderation-lists.controller';

const BANNED = {
  id: '3',
  name: 'Tamaki',
  reason: 'Reklama qonuni',
  sourceDocument: '18-modda',
  scope: 'Sigaret, vape',
  createdBy: '7',
  categoryId: '12',
  categoryName: 'Tamaki mahsulotlari',
  isDeleted: false,
  deletedAt: null,
  createdAt: '2026-12-20T09:00:00.000Z',
  updatedAt: '2026-12-20T09:00:00.000Z',
};
const CHECK = {
  id: '1',
  code: 'NOT_MEDICINE',
  title: '«Dori vositasi emas» yozuvi bor',
  description: null,
  scope: 'BAD',
  sortOrder: 4,
  places: ['PRODUCT'],
  createdBy: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

describe('BE-25 FE-45: admin taqiqlangan ro‘yxat va reklama qoidalari (gateway)', () => {
  const admin = { sub: '7', role: Role.ADMIN } as never;
  const make = (catalogReply: (cmd: string, data: unknown) => unknown) => {
    const catalog = {
      send: jest.fn(({ cmd }: { cmd: string }, data: unknown) =>
        catalogReply(cmd, data) instanceof Error
          ? throwError(() => catalogReply(cmd, data))
          : of(catalogReply(cmd, data)),
      ),
    };
    const identity = {
      send: jest.fn(({ cmd }: { cmd: string }) =>
        of(
          cmd === 'identity.user.names'
            ? [{ id: '7', name: 'Dilshod Urozov', role: Role.ADMIN }]
            : null,
        ),
      ),
    };
    return {
      catalog,
      identity,
      controller: new AdminModerationListsController(
        catalog as never,
        identity as never,
      ),
    };
  };

  it('faqat ADMIN va SUPERADMIN', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminModerationListsController),
    ).toEqual([Role.ADMIN, Role.SUPERADMIN]);
  });

  it('taqiqlangan tovar: frontend nomlari, qo‘shishda reason yozuvga, audit ModerationList', async () => {
    const { controller, catalog, identity } = make(() => BANNED);
    const view = await controller.createBannedGoods(
      {
        name: 'Tamaki',
        scope: 'Sigaret, vape',
        basis: '18-modda',
        categoryId: '12',
        reason: 'Reklama qonuni',
      },
      admin,
      '1.2.3.4',
    );
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: MODERATION_RULES_RPC.BANNED_CREATE },
      {
        dto: {
          name: 'Tamaki',
          reason: 'Reklama qonuni',
          sourceDocument: '18-modda',
          scope: 'Sigaret, vape',
          categoryId: '12',
        },
        actorId: '7',
      },
    );
    expect(view).toEqual({
      id: '3',
      name: 'Tamaki',
      scope: 'Sigaret, vape',
      basis: '18-modda',
      categoryId: '12',
      categoryName: 'Tamaki mahsulotlari',
      createdAt: '2026-12-20T09:00:00.000Z',
      createdBy: '7',
      createdByName: 'Dilshod U.',
      updatedAt: '2026-12-20T09:00:00.000Z',
    });
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        action: 'moderation.banned.create',
        entityType: 'ModerationList',
        entityId: '3',
        meta: expect.objectContaining({ reason: 'Reklama qonuni' }),
      }),
    );
  });

  it('tahrirda reason faqat auditga, BE-64 sababi o‘zgarmaydi; toifa topilmadi — 404', async () => {
    const { controller, catalog } = make((cmd) =>
      cmd === MODERATION_RULES_RPC.BANNED_LIST ? { items: [BANNED] } : BANNED,
    );
    await controller.updateBannedGoods(
      '3',
      { basis: '19-modda', reason: 'Yurist tuzatdi' },
      admin,
      '1.2.3.4',
    );
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: MODERATION_RULES_RPC.BANNED_UPDATE },
      { id: '3', dto: { sourceDocument: '19-modda' }, actorId: '7' },
    );
    const missing = make((cmd) =>
      cmd === MODERATION_RULES_RPC.BANNED_LIST
        ? { items: [BANNED] }
        : new HttpException('Toifa topilmadi', 400),
    );
    await expect(
      missing.controller.updateBannedGoods(
        '3',
        { categoryId: '99', reason: 'x' },
        admin,
        '1.2.3.4',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('o‘chirish — { deleted: true }', async () => {
    const { controller } = make(() => BANNED);
    await expect(
      controller.deleteBannedGoods(
        '3',
        { reason: 'Ro‘yxatdan chiqdi' },
        admin,
        '1.2.3.4',
      ),
    ).resolves.toEqual({ deleted: true });
  });

  it('reklama qoidasi: badOnly ↔ BAD, position ↔ sortOrder, yangisi ro‘yxat oxiriga', async () => {
    const { controller, catalog } = make((cmd) =>
      cmd === MODERATION_RULES_RPC.CHECKLIST_LIST
        ? { items: [CHECK] }
        : {
            ...CHECK,
            id: '5',
            code: null,
            scope: 'ALL',
            sortOrder: 5,
            places: ['CREATIVE'],
          },
    );
    const list = await controller.listAdRules();
    expect(list.items[0]).toMatchObject({
      code: 'NOT_MEDICINE',
      badOnly: true,
      position: 4,
      places: ['PRODUCT'],
      createdByName: null,
    });
    const created = await controller.createAdRule(
      {
        title: 'Chegirma yolg‘oni yo‘q',
        places: ['CREATIVE'] as never,
        reason: 'Yangi qoida',
      },
      admin,
      '1.2.3.4',
    );
    expect(catalog.send).toHaveBeenCalledWith(
      { cmd: MODERATION_RULES_RPC.CHECKLIST_CREATE },
      {
        dto: {
          title: 'Chegirma yolg‘oni yo‘q',
          description: null,
          scope: 'ALL',
          places: ['CREATIVE'],
          sortOrder: 5,
        },
        actorId: '7',
      },
    );
    expect(created).toMatchObject({ id: '5', badOnly: false, position: 5 });
  });
});
