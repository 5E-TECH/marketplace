import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { of } from 'rxjs';
import {
  AllExceptionsFilter,
  CreateOperatorTeamDto,
  OPERATOR_TEAM_RPC,
  Role,
  ROLES_KEY,
  SetUserTeamDto,
} from '@app/common';
import { AdminOperatorTeamsController } from './admin-operator-teams.controller';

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
      getRequest: () => ({ method: 'PATCH', url: '/admin/users/12/team' }),
    }),
  } as never);
  const body = json.mock.calls[0][0] as {
    statusCode: number;
    details?: Array<{ field: string }>;
  };
  return [body.statusCode, [...new Set(body.details?.map((d) => d.field))]];
};

function setup(reply: unknown = {}) {
  const identity = { send: jest.fn(() => of(reply)) };
  return {
    controller: new AdminOperatorTeamsController(identity as never),
    identity,
  };
}

describe('BE-55: operatorlar jamoasi (admin)', () => {
  it('TC4: ko‘rish ADMIN va SUPERADMIN; o‘zgartirish faqat SUPERADMIN; nazoratchiga yopiq', () => {
    const roles = (method: keyof AdminOperatorTeamsController) =>
      Reflect.getMetadata(
        ROLES_KEY,
        AdminOperatorTeamsController.prototype[method],
      ) as Role[];
    expect(roles('list')).toEqual([Role.ADMIN, Role.SUPERADMIN]);
    for (const method of ['create', 'updateSupervisor', 'setTeam'] as const)
      expect(roles(method)).toEqual([Role.SUPERADMIN]);
    for (const method of [
      'list',
      'create',
      'updateSupervisor',
      'setTeam',
    ] as const)
      expect(roles(method)).not.toContain(Role.SUPERVISOR);
  });

  it('ro‘yxat — `{items}`', async () => {
    const team = { id: '3', supervisor: null, operatorCount: 0, operators: [] };
    const { controller, identity } = setup([team]);
    await expect(controller.list()).resolves.toEqual({ items: [team] });
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: OPERATOR_TEAM_RPC.LIST },
      {},
    );
  });

  it('yaratish, nazoratchini almashtirish, a’zo: actorId = JWT sub, sabab va IP identity ga', async () => {
    const { controller, identity } = setup();
    await controller.create(
      '1',
      { supervisorId: '15', reason: 'Yangi smena' },
      '1.2.3.4',
    );
    await controller.updateSupervisor('1', '3', { supervisorId: '16' }, '');
    await controller.setTeam('1', '12', { teamId: '3' }, '1.2.3.4');
    await controller.setTeam(
      '1',
      '12',
      { teamId: null, reason: 'Ketdi' },
      '1.2.3.4',
    );
    expect(identity.send.mock.calls).toEqual([
      [
        { cmd: OPERATOR_TEAM_RPC.CREATE },
        {
          actorId: '1',
          supervisorId: '15',
          reason: 'Yangi smena',
          ip: '1.2.3.4',
        },
      ],
      [
        { cmd: OPERATOR_TEAM_RPC.UPDATE_SUPERVISOR },
        {
          actorId: '1',
          teamId: '3',
          supervisorId: '16',
          reason: undefined,
          ip: null,
        },
      ],
      [
        { cmd: OPERATOR_TEAM_RPC.SET_MEMBER },
        {
          actorId: '1',
          userId: '12',
          teamId: '3',
          reason: undefined,
          ip: '1.2.3.4',
        },
      ],
      [
        { cmd: OPERATOR_TEAM_RPC.SET_MEMBER },
        {
          actorId: '1',
          userId: '12',
          teamId: null,
          reason: 'Ketdi',
          ip: '1.2.3.4',
        },
      ],
    ]);
  });

  it('teamId kaliti yo‘q — 400 (jim «jamoadan chiqarish» emas), identity so‘ralmaydi', async () => {
    const { controller, identity } = setup();
    expect(() =>
      controller.setTeam('1', '12', {} as SetUserTeamDto, ''),
    ).toThrow(BadRequestException);
    expect(identity.send).not.toHaveBeenCalled();
  });

  it('SetUserTeamDto (global ValidationPipe): {} — 400 teamId; {teamId:null} — o‘tadi; noto‘g‘ri ID — 400; sabab qirqiladi', async () => {
    expect(fields(await check(SetUserTeamDto, {}))).toEqual([400, ['teamId']]);
    expect(fields(await check(SetUserTeamDto, { teamId: 'abc' }))).toEqual([
      400,
      ['teamId'],
    ]);
    expect(fields(await check(SetUserTeamDto, { teamId: 3 }))).toEqual([
      400,
      ['teamId'],
    ]);
    expect(await check(SetUserTeamDto, { teamId: null })).toEqual({
      teamId: null,
    });
    expect(
      await check(SetUserTeamDto, { teamId: '3', reason: '  Smena  ' }),
    ).toEqual({ teamId: '3', reason: 'Smena' });
    expect(
      fields(
        await check(SetUserTeamDto, { teamId: '3', reason: 'x'.repeat(501) }),
      ),
    ).toEqual([400, ['reason']]);
    expect(
      fields(await check(SetUserTeamDto, { teamId: '3', extra: true })),
    ).toEqual([400, ['extra']]);
  });

  it('CreateOperatorTeamDto: supervisorId — musbat son, aks holda 400', async () => {
    expect(fields(await check(CreateOperatorTeamDto, {}))).toEqual([
      400,
      ['supervisorId'],
    ]);
    expect(
      fields(await check(CreateOperatorTeamDto, { supervisorId: 'U-15' })),
    ).toEqual([400, ['supervisorId']]);
    expect(await check(CreateOperatorTeamDto, { supervisorId: '15' })).toEqual({
      supervisorId: '15',
    });
  });
});
