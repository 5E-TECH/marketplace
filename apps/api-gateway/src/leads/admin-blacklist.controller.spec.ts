import {
  ExecutionContext,
  ForbiddenException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of, throwError } from 'rxjs';
import {
  BlacklistQueryDto,
  LEAD_BLACKLIST_RPC,
  ReleaseBlacklistDto,
  Role,
  ROLES_KEY,
  RolesGuard,
} from '@app/common';
import { AdminBlacklistController } from './admin-blacklist.controller';

const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});
const check = (metatype: unknown, value: unknown, type = 'body') =>
  pipe
    .transform(value, { type: type as never, metatype: metatype as never })
    .catch((e: unknown) => e);

const admin = { sub: '7', role: Role.ADMIN } as never;
const released = {
  id: '1',
  leadId: '42',
  phoneMasked: '****4321',
  rejections: 2,
  releasedLeadIds: ['40', '42'],
  reason: 'Rad etishlar xato kiritilgan',
  releasedAt: '2026-12-19T00:00:00.000Z',
};

function setup(reply: unknown = released) {
  const lead = jest.fn(() => of(reply));
  const identity = jest.fn(() => of({}));
  return {
    controller: new AdminBlacklistController(
      { send: lead } as never,
      { send: identity } as never,
    ),
    lead,
    identity,
  };
}

describe('BE-64: qora ro‘yxat (admin)', () => {
  it('ro‘yxat: query lead servisiga uzatiladi', async () => {
    const { controller, lead } = setup({ items: [], total: 0 });
    await controller.list({ page: 2, limit: 10 });
    expect(lead).toHaveBeenCalledWith(
      { cmd: LEAD_BLACKLIST_RPC.LIST },
      { query: { page: 2, limit: 10 } },
    );
  });

  it('TC5: qo‘lda chiqarish → RPC (actor, sabab), auditda niqoblangan raqam, chiqarilgan lidlar va sabab', async () => {
    const { controller, lead, identity } = setup();
    await expect(
      controller.release('42', { reason: released.reason }, admin, '10.0.0.2'),
    ).resolves.toEqual(released);
    expect(lead).toHaveBeenCalledWith(
      { cmd: LEAD_BLACKLIST_RPC.RELEASE },
      { leadId: '42', actorId: '7', reason: released.reason },
    );
    expect(identity).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '7',
        action: 'lead.blacklist.release',
        entityType: 'Lead',
        entityId: '42',
        meta: {
          phone: '****4321',
          rejections: 2,
          releasedLeadIds: ['40', '42'],
          reason: released.reason,
          releaseId: '1',
          ip: '10.0.0.2',
        },
      },
    );
  });

  it('chiqarish xato bo‘lsa (409) — audit yozilmaydi', async () => {
    const { controller, lead, identity } = setup();
    lead.mockReturnValue(
      throwError(() => ({
        statusCode: 409,
        message: 'Raqam qora ro‘yxatda emas',
      })) as never,
    );
    await expect(
      controller.release('42', { reason: 'Sabab' }, admin, ''),
    ).rejects.toBeDefined();
    expect(identity).not.toHaveBeenCalled();
  });

  it('TC6: faqat ADMIN va SUPERADMIN, boshqa rol — 403', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminBlacklistController)).toEqual([
      Role.ADMIN,
      Role.SUPERADMIN,
    ]);
    const guard = new RolesGuard(new Reflector());
    const allowed = (handler: unknown, role: Role) => {
      try {
        return guard.canActivate({
          getHandler: () => handler,
          getClass: () => AdminBlacklistController,
          switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
        } as unknown as ExecutionContext);
      } catch (error) {
        if (error instanceof ForbiddenException) return false;
        throw error;
      }
    };
    for (const handler of [
      AdminBlacklistController.prototype.list,
      AdminBlacklistController.prototype.release,
    ]) {
      for (const role of Object.values(Role)) {
        expect([role, allowed(handler, role)]).toEqual([
          role,
          role === Role.ADMIN || role === Role.SUPERADMIN,
        ]);
      }
    }
  });

  it('DTO: sabab majburiy (3..500, tozalanadi); telefon +998XXXXXXXXX, bo‘shliqlar olib tashlanadi', async () => {
    expect(await check(ReleaseBlacklistDto, {})).toMatchObject({
      status: 400,
    });
    expect(
      await check(ReleaseBlacklistDto, { reason: ' \n ab \t ' }),
    ).toMatchObject({ status: 400 });
    expect(
      await check(ReleaseBlacklistDto, { reason: '  Xato\n  kiritilgan ' }),
    ).toEqual({ reason: 'Xato kiritilgan' });
    expect(
      await check(BlacklistQueryDto, { phone: '+998 97 765-43-21' }, 'query'),
    ).toMatchObject({ phone: '+998977654321' });
    expect(
      await check(BlacklistQueryDto, { phone: '977654321' }, 'query'),
    ).toMatchObject({ status: 400 });
  });
});
