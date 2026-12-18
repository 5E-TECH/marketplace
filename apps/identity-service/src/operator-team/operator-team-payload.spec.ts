import { BadRequestException } from '@nestjs/common';
import {
  parseTeamCreate,
  parseTeamGet,
  parseTeamOfSupervisor,
  parseTeamSetMember,
  parseTeamUpdateSupervisor,
  teamReasonOf,
} from './operator-team-payload';

/** Xatoning `details` i (maydon va matn). */
function detailsOf(run: () => unknown) {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).getResponse() as {
      details: Array<{ field: string; error: string }>;
    };
  }
  throw new Error('400 kutilgan edi');
}

// BE-55 §6.4: microservice da ValidationPipe yo‘q — jamoa RPC yuklamasi SQL dan oldin tekshiriladi.
describe('operator-team RPC yuklamasi (BE-55)', () => {
  it('CREATE: actorId va supervisorId musbat bigint, reason trim; ip ixtiyoriy', () => {
    expect(
      parseTeamCreate({
        actorId: '1',
        supervisorId: '15',
        reason: '  sabab ',
        ip: '10.0.0.1',
      }),
    ).toEqual({
      actorId: '1',
      supervisorId: '15',
      reason: 'sabab',
      ip: '10.0.0.1',
    });
    expect(parseTeamCreate({ actorId: '1', supervisorId: '2' })).toEqual({
      actorId: '1',
      supervisorId: '2',
      reason: undefined,
      ip: null,
    });
    for (const bad of [
      undefined,
      null,
      5,
      '0',
      '-1',
      'abc',
      '1.5',
      '99999999999999999999',
    ])
      expect(
        detailsOf(() => parseTeamCreate({ actorId: '1', supervisorId: bad }))
          .details,
      ).toEqual([
        {
          field: 'supervisorId',
          error: 'supervisorId musbat son bo‘lishi kerak',
        },
      ]);
    expect(
      detailsOf(() => parseTeamCreate({ supervisorId: '2' })).details[0].field,
    ).toBe('actorId');
    expect(detailsOf(() => parseTeamCreate(null)).details[0].field).toBe(
      'actorId',
    );
  });

  it('reason: ixtiyoriy, matn, trim qilingach ≤500; bo‘sh — yo‘q', () => {
    expect(teamReasonOf(undefined)).toBeUndefined();
    expect(teamReasonOf(null)).toBeUndefined();
    expect(teamReasonOf('   ')).toBeUndefined();
    expect(teamReasonOf(` ${'a'.repeat(500)} `)).toHaveLength(500);
    expect(detailsOf(() => teamReasonOf('a'.repeat(501))).details).toEqual([
      { field: 'reason', error: 'reason 500 belgidan oshmasin' },
    ]);
    expect(detailsOf(() => teamReasonOf(42)).details[0].field).toBe('reason');
    expect(detailsOf(() => teamReasonOf('a\u0000b')).details).toEqual([
      { field: 'reason', error: 'reason da NUL belgisi bo‘lmasin' },
    ]);
  });

  it('UPDATE_SUPERVISOR: teamId ham tekshiriladi', () => {
    expect(
      parseTeamUpdateSupervisor({
        actorId: '1',
        teamId: '3',
        supervisorId: '4',
      }),
    ).toMatchObject({ actorId: '1', teamId: '3', supervisorId: '4' });
    expect(
      detailsOf(() =>
        parseTeamUpdateSupervisor({
          actorId: '1',
          teamId: 'x',
          supervisorId: '4',
        }),
      ).details[0].field,
    ).toBe('teamId');
  });

  it('SET_MEMBER: teamId kaliti majburiy, null — chiqarish', () => {
    expect(
      parseTeamSetMember({ actorId: '1', userId: '7', teamId: null }),
    ).toMatchObject({ userId: '7', teamId: null });
    expect(
      parseTeamSetMember({ actorId: '1', userId: '7', teamId: '3' }).teamId,
    ).toBe('3');
    expect(
      detailsOf(() => parseTeamSetMember({ actorId: '1', userId: '7' }))
        .details,
    ).toEqual([
      { field: 'teamId', error: 'teamId majburiy (null — jamoadan chiqarish)' },
    ]);
    expect(
      detailsOf(() =>
        parseTeamSetMember({ actorId: '1', userId: '7', teamId: 3 }),
      ).details[0].field,
    ).toBe('teamId');
    expect(
      detailsOf(() =>
        parseTeamSetMember({ actorId: '1', userId: 'a', teamId: null }),
      ).details[0].field,
    ).toBe('userId');
  });

  it('GET / OF_SUPERVISOR: ID tekshiriladi', () => {
    expect(parseTeamGet({ teamId: '9' })).toEqual({ teamId: '9' });
    expect(parseTeamOfSupervisor({ supervisorId: '8' })).toEqual({
      supervisorId: '8',
    });
    expect(detailsOf(() => parseTeamGet({})).details[0].field).toBe('teamId');
    expect(
      detailsOf(() => parseTeamOfSupervisor({ supervisorId: '' })).details[0]
        .field,
    ).toBe('supervisorId');
  });
});
