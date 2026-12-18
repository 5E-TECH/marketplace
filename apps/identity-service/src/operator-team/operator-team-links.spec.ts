import { ConflictException } from '@nestjs/common';
import { Role } from '@app/common';
import { clearTeamLinks, rowsOf } from './operator-team-links';
import { withOperatorTeams } from './operator-team-refs';
import { OperatorTeamQueryService } from './operator-team-query.service';
import { OperatorTeamService } from './operator-team.service';

// BE-55 §3.2: jamoa bog‘lanishlarini uzish va 23505 → 409 (bazasiz).
describe('operator-team yordamchilari (BE-55)', () => {
  it('rowsOf: UPDATE … RETURNING `[rows, count]` va SELECT `rows` bir xil o‘qiladi', () => {
    expect(rowsOf([[{ a: 1 }], 1])).toEqual([{ a: 1 }]);
    expect(rowsOf([[], 0])).toEqual([]);
    expect(rowsOf([{ a: 1 }])).toEqual([{ a: 1 }]);
    expect(rowsOf([])).toEqual([]);
    expect(rowsOf(undefined)).toEqual([]);
  });

  it('clearTeamLinks: faqat uzilgan bog‘lanish auditga (eski jamoa CTE dan)', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const m = {
      query: jest.fn(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        if (sql.includes('UPDATE identity.users'))
          return [[{ teamId: '3', name: 'Dilnoza' }], 1];
        if (sql.includes('UPDATE identity.operator_team')) return [[], 0];
        return [];
      }),
    };
    await clearTeamLinks(m, {
      userId: '12',
      newRole: Role.WAREHOUSE,
      deleted: false,
      actorId: '1',
      ip: '10.0.0.1',
      reason: 'role change',
    });
    expect(calls[0].params).toEqual(['12', Role.WAREHOUSE, false]);
    const inserts = calls.filter((c) => c.sql.includes('INSERT INTO'));
    expect(inserts).toHaveLength(1);
    expect(inserts[0].params.slice(0, 4)).toEqual([
      '1',
      'user.team.update',
      'User',
      '12',
    ]);
    expect(JSON.parse(inserts[0].params[4] as string)).toEqual({
      before: { teamId: '3' },
      after: { teamId: null },
      targetName: 'Dilnoza',
      reason: 'role change',
      ip: '10.0.0.1',
    });
  });

  it('clearTeamLinks: mavjud unit testlardagi kabi query [] qaytarsa — audit yo‘q', async () => {
    const m = { query: jest.fn(async () => []) };
    await clearTeamLinks(m, {
      userId: '5',
      newRole: null,
      deleted: true,
      actorId: '1',
      ip: null,
      reason: 'delete',
    });
    expect(m.query).toHaveBeenCalledTimes(2);
  });

  it('withOperatorTeams: operator bo‘lmasa bazaga murojaat yo‘q, kalit qo‘shilmaydi', async () => {
    const q = { query: jest.fn() };
    const items = [{ id: '1', role: Role.AFFILIATE }];
    expect(await withOperatorTeams(q, items)).toBe(items);
    expect(q.query).not.toHaveBeenCalled();
  });

  it('withOperatorTeams: bitta so‘rov, jamoasiz operator — team null', async () => {
    const q = {
      query: jest.fn(async () => [
        { userId: '2', id: '3', supervisorId: null, supervisorName: null },
      ]),
    };
    const out = await withOperatorTeams(q, [
      { id: '1', role: Role.OPERATOR_LEAD },
      { id: '2', role: Role.OPERATOR_LEAD },
      { id: '9', role: Role.ADMIN },
    ]);
    expect(q.query).toHaveBeenCalledTimes(1);
    expect(out).toEqual([
      { id: '1', role: Role.OPERATOR_LEAD, team: null },
      {
        id: '2',
        role: Role.OPERATOR_LEAD,
        team: { id: '3', supervisorId: null, supervisorName: null },
      },
      { id: '9', role: Role.ADMIN },
    ]);
  });

  it('UNIQUE (supervisor_id) poygasi — 409; boshqa xato o‘zgarmaydi', async () => {
    const failing = (error: unknown) =>
      new OperatorTeamService(
        { transaction: jest.fn(async () => Promise.reject(error)) } as never,
        {} as OperatorTeamQueryService,
      );
    const unique = Object.assign(new Error('duplicate key'), {
      code: '23505',
      constraint: 'uq_identity_operator_team_supervisor',
    });
    await expect(
      failing(unique).create({ actorId: '1', supervisorId: '2' }),
    ).rejects.toThrow(new ConflictException('Bu nazoratchining jamoasi bor'));
    const viaDriver = Object.assign(new Error('query failed'), {
      driverError: {
        code: '23505',
        constraint: 'uq_identity_operator_team_supervisor',
      },
    });
    await expect(
      failing(viaDriver).updateSupervisor({
        actorId: '1',
        teamId: '3',
        supervisorId: '2',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    const other = Object.assign(new Error('other unique'), {
      code: '23505',
      constraint: 'users_phone_key',
    });
    await expect(
      failing(other).create({ actorId: '1', supervisorId: '2' }),
    ).rejects.toBe(other);
  });
});
