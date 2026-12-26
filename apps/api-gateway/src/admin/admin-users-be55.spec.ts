import { ValidationPipe } from '@nestjs/common';
import { of } from 'rxjs';
import {
  AdminUserBlockDto,
  CreateAdminTeamMemberDto,
  Role,
  UpdateUserRoleDto,
} from '@app/common';
import { AdminTeamController } from './admin-team.controller';
import { AdminUsersController } from './admin-users.controller';

const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});
const check = (metatype: unknown, value: unknown) =>
  pipe
    .transform(value, { type: 'body', metatype: metatype as never })
    .catch((e: unknown) => e);

describe('BE-55: bloklash sababi va jamoa (mavjud xodim yo‘llari)', () => {
  it('bloklash sababi audit `meta.reason` ga (IP bilan); sababsiz — avvalgidek faqat IP', async () => {
    const send = jest.fn((_pattern: { cmd: string }, _data: unknown) =>
      of({ id: '9', role: Role.OPERATOR_LEAD }),
    );
    const controller = new AdminUsersController(
      { send } as never,
      { send: jest.fn(() => of({})) } as never,
    );
    const admin = { sub: '1', role: Role.ADMIN } as never;
    await controller.block(admin, '9', '1.2.3.4', {
      reason: 'Aldovli reklama',
    });
    await controller.block(admin, '9', '1.2.3.4', {});
    await controller.unblock(admin, '9', '1.2.3.4');
    const audits = send.mock.calls
      .filter(([pattern]) => pattern.cmd === 'identity.audit.log')
      .map(([, data]) => data);
    expect(audits).toEqual([
      {
        actorId: '1',
        action: 'user.block',
        entityType: 'User',
        entityId: '9',
        meta: { reason: 'Aldovli reklama', ip: '1.2.3.4' },
      },
      {
        actorId: '1',
        action: 'user.block',
        entityType: 'User',
        entityId: '9',
        meta: { ip: '1.2.3.4' },
      },
      {
        actorId: '1',
        action: 'user.unblock',
        entityType: 'User',
        entityId: '9',
        meta: { ip: '1.2.3.4' },
      },
    ]);
    // identity ga sabab yuborilmaydi — faqat auditda
    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.user.set-blocked' },
      { actorId: '1', userId: '9', blocked: true },
    );
  });

  it('AdminUserBlockDto: tana yo‘q yoki bo‘sh — o‘tadi; sabab qirqiladi; 500 dan uzun — 400', async () => {
    expect(await check(AdminUserBlockDto, undefined)).toEqual({});
    expect(await check(AdminUserBlockDto, {})).toEqual({});
    expect(await check(AdminUserBlockDto, { reason: '  Aldov  ' })).toEqual({
      reason: 'Aldov',
    });
    const error = (await check(AdminUserBlockDto, {
      reason: 'x'.repeat(501),
    })) as { getResponse: () => { message: string[] } };
    expect(error.getResponse().message).toEqual([
      'reason 500 belgidan oshmasin',
    ]);
  });

  it('xodim yaratish va rol o‘zgarishi — `teamId` identity ga o‘zgarishsiz yetadi (DTO da ruxsat etilgan)', async () => {
    const send = jest.fn(() => of({}));
    const actor = { sub: '1', role: Role.SUPERADMIN } as never;

    const createDto = (await check(CreateAdminTeamMemberDto, {
      phone: '+998901112233',
      name: 'Dilnoza',
      role: Role.OPERATOR_LEAD,
      teamId: '3',
    })) as CreateAdminTeamMemberDto;
    expect(createDto.teamId).toBe('3');
    await new AdminTeamController({ send } as never, { send } as never).create(
      actor,
      createDto,
      '1.2.3.4',
    );
    expect(send).toHaveBeenLastCalledWith(
      { cmd: 'identity.admin-team.create' },
      expect.objectContaining({
        dto: expect.objectContaining({ teamId: '3' }),
      }),
    );

    const roleDto = (await check(UpdateUserRoleDto, {
      role: Role.OPERATOR_LEAD,
      teamId: null,
    })) as UpdateUserRoleDto;
    await new AdminUsersController(
      { send } as never,
      { send } as never,
    ).updateRole(actor, '12', roleDto, '1.2.3.4');
    expect(send).toHaveBeenLastCalledWith(
      { cmd: 'identity.user.role.update' },
      {
        actorId: '1',
        userId: '12',
        dto: { role: Role.OPERATOR_LEAD, teamId: null },
        ip: '1.2.3.4',
      },
    );
  });
});
