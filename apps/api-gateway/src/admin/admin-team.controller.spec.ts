import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of, throwError } from 'rxjs';
import { REMOTE_ACCESS_RPC, Role, ROLES_KEY, RolesGuard } from '@app/common';
import { AdminTeamController } from './admin-team.controller';

describe('AdminTeamController (C6.1)', () => {
  function setup() {
    const send = jest.fn(() => of({}));
    const leadSend = jest.fn(() => of({ released: 1 }));
    return {
      send,
      leadSend,
      controller: new AdminTeamController(
        { send } as never,
        { send: leadSend } as never,
      ),
    };
  }

  it('TC1/TC2/TC3: barcha amallar identity servisiga actor bilan uzatiladi', async () => {
    const { send, controller } = setup();
    const actor = { sub: '1', role: Role.SUPERADMIN } as never;
    const createDto = {
      name: 'Admin',
      phone: '+998901112233',
      role: Role.ADMIN,
      password: 'Secret123',
    } as const;

    await controller.list(actor);
    await controller.create(actor, createDto, '1.2.3.4');
    await controller.updateRole(
      actor,
      '7',
      { role: Role.SUPERADMIN },
      '1.2.3.4',
    );
    await controller.remove(actor, '7', '1.2.3.4');

    expect(send.mock.calls).toEqual([
      [{ cmd: 'identity.admin-team.list' }, { actorId: '1' }],
      [
        { cmd: 'identity.admin-team.create' },
        { actorId: '1', dto: createDto, ip: '1.2.3.4' },
      ],
      [
        { cmd: 'identity.admin-team.role.update' },
        {
          actorId: '1',
          memberId: '7',
          dto: { role: Role.SUPERADMIN },
          ip: '1.2.3.4',
        },
      ],
      [
        { cmd: 'identity.admin-team.delete' },
        { actorId: '1', memberId: '7', ip: '1.2.3.4' },
      ],
    ]);
  });

  it('rol lid bilan ishlamaydigan rolga almashsa — bronlar navbatga; operator, nazoratchi, superadminda — tegilmaydi', async () => {
    const { leadSend, controller } = setup();
    const actor = { sub: '1', role: Role.SUPERADMIN } as never;
    for (const role of [Role.OPERATOR_LEAD, Role.SUPERVISOR, Role.SUPERADMIN])
      await controller.updateRole(actor, '7', { role } as never, '1.2.3.4');
    expect(leadSend).not.toHaveBeenCalled();
    await controller.updateRole(
      actor,
      '7',
      { role: Role.WAREHOUSE },
      '1.2.3.4',
    );
    expect(leadSend.mock.calls).toEqual([
      [
        { cmd: REMOTE_ACCESS_RPC.RELEASE_OPERATOR },
        { operatorId: '7', actorId: '1', reason: 'ROLE_CHANGED' },
      ],
    ]);
  });

  it('o‘chirilgan a’zo lid bilan ishlagan bo‘lsa — bronlar navbatga (lead xatosi so‘rovni yiqitmaydi); boshqa rolda lead ga murojaat yo‘q', async () => {
    const { send, leadSend, controller } = setup();
    const actor = { sub: '1', role: Role.SUPERADMIN } as never;
    const removed = (role?: Role) =>
      send.mockReturnValueOnce(of({ id: '7', removed: true, role }) as never);
    const remove = () => controller.remove(actor, '7', '1.2.3.4');

    for (const role of [Role.WAREHOUSE, Role.FINANCE, Role.ADMIN]) {
      removed(role);
      // rol ichki RPC da qoladi — API javobi avvalgidek
      await expect(remove()).resolves.toEqual({ id: '7', removed: true });
    }
    expect(leadSend).not.toHaveBeenCalled();

    // rolsiz javob — deploy paytidagi eski identity: o‘chirishni takrorlab bo‘lmaydi, shuning uchun bronlar baribir qaytadi
    for (const role of [
      Role.OPERATOR_LEAD,
      Role.SUPERVISOR,
      Role.SUPERADMIN,
      undefined,
    ]) {
      removed(role);
      await expect(remove()).resolves.toEqual({ id: '7', removed: true });
      expect(leadSend.mock.calls).toEqual([
        [
          { cmd: REMOTE_ACCESS_RPC.RELEASE_OPERATOR },
          { operatorId: '7', actorId: '1', reason: 'ACCOUNT_DELETED' },
        ],
      ]);
      leadSend.mockClear();
    }

    leadSend.mockReturnValueOnce(
      throwError(() => new Error('lead yo‘q')) as never,
    );
    removed(Role.OPERATOR_LEAD);
    await expect(remove()).resolves.toEqual({ id: '7', removed: true });

    leadSend.mockClear();
    send.mockReturnValueOnce(
      throwError(() => ({ statusCode: 409, message: 'oxirgi' })) as never,
    );
    await expect(remove()).rejects.toMatchObject({ status: 409 });
    expect(leadSend).not.toHaveBeenCalled();
  });

  it('TC4: barcha endpoint faqat SUPERADMIN uchun', () => {
    const guard = new RolesGuard(new Reflector());
    for (const method of ['list', 'create', 'updateRole', 'remove'] as const) {
      const handler = AdminTeamController.prototype[method];
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([
        Role.SUPERADMIN,
      ]);
      const context = (role: Role) =>
        ({
          getHandler: () => handler,
          getClass: () => AdminTeamController,
          switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
        }) as unknown as ExecutionContext;
      expect(guard.canActivate(context(Role.SUPERADMIN))).toBe(true);
      expect(() => guard.canActivate(context(Role.ADMIN))).toThrow(
        ForbiddenException,
      );
    }
  });
});
