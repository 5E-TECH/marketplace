import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { Role } from '@app/common';
import { IDENTITY_DB } from '../database';
import { User } from '../entities/user.entity';
import { OperatorTeamController } from './operator-team.controller';
import { OperatorTeamQueryService } from './operator-team-query.service';
import { OperatorTeamService } from './operator-team.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** identity sxemasini DROP/CREATE qiladigan spec’lar bir qulf bilan ketma-ket (new-roles bilan bir xil). */
const IDENTITY_SCHEMA_TEST_LOCK = 2_304_003;

async function errorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    const e = error as HttpException;
    return {
      status: e.getStatus(),
      body: e.getResponse() as Record<string, any>,
    };
  }
  throw new Error('xato kutilgan edi');
}

/**
 * BE-55 (§3.2–3.3) haqiqiy PostgreSQL da: jamoa yaratish, nazoratchini almashtirish, a’zolik, ro‘yxat, GET va
 * nazoratchi jamoasi; 400/403/404/409, audit yozuvlari va no-op.
 */
describeWithPostgres('BE-55 operatorlar jamoasi (PostgreSQL)', () => {
  let schemaLock: Client | undefined;
  let ds: DataSource;
  let teams: OperatorTeamService;
  let query: OperatorTeamQueryService;
  let rpc: OperatorTeamController;
  let phoneSeq = 1000;
  const ids: Record<string, string> = {};

  async function user(
    key: string,
    role: Role,
    extra: Partial<User> = {},
  ): Promise<string> {
    const repo = ds.getRepository(User);
    const saved = await repo.save(
      repo.create({
        name: key,
        phone: `+99890100${String(phoneSeq++).padStart(4, '0')}`,
        passwordHash: 'x',
        role,
        isActive: true,
        isBlocked: false,
        isDeleted: false,
        ...extra,
      }),
    );
    ids[key] = String(saved.id);
    return ids[key];
  }

  const counts = async () => {
    const [row] = await ds.query(
      `SELECT (SELECT count(*) FROM identity.operator_team)::int AS teams,
              (SELECT count(*) FROM identity.activity_log)::int AS logs,
              (SELECT count(*) FROM identity.users WHERE team_id IS NOT NULL)::int AS members`,
    );
    return row as { teams: number; logs: number; members: number };
  };
  const audits = (action: string, entityId: string) =>
    ds.query(
      `SELECT actor_id::text AS "actorId", entity_type AS "entityType", entity_id AS "entityId", meta
         FROM identity.activity_log WHERE action = $1 AND entity_id = $2 ORDER BY id`,
      [action, entityId],
    ) as Promise<
      Array<{
        actorId: string;
        entityType: string;
        entityId: string;
        meta: any;
      }>
    >;

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    schemaLock = new Client({ connectionString: url });
    await schemaLock.connect();
    await schemaLock.query('SELECT pg_advisory_lock($1)', [
      IDENTITY_SCHEMA_TEST_LOCK,
    ]);
    await schemaLock.query('DROP SCHEMA IF EXISTS identity CASCADE');
    await schemaLock.query('CREATE SCHEMA identity');
    ds = await new DataSource({
      type: 'postgres',
      url,
      schema: 'identity',
      entities: IDENTITY_DB.entities as never,
      migrations: IDENTITY_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    query = new OperatorTeamQueryService(ds);
    teams = new OperatorTeamService(ds, query);
    rpc = new OperatorTeamController(teams, query);

    await user('Rahbar', Role.SUPERADMIN);
    await user('Admin', Role.ADMIN);
    await user('Bloklangan rahbar', Role.SUPERADMIN, { isBlocked: true });
    await user('Nazoratchi A', Role.SUPERVISOR);
    await user('Nazoratchi B', Role.SUPERVISOR);
    await user('Nazoratchi C', Role.SUPERVISOR);
    await user('Bloklangan nazoratchi', Role.SUPERVISOR, { isBlocked: true });
    await user('O‘chirilgan nazoratchi', Role.SUPERVISOR, { isDeleted: true });
    await user('Operator Bobur', Role.OPERATOR_LEAD, {
      firstName: 'Bobur',
      lastName: 'Aliyev',
    });
    await user('Operator Anvar', Role.OPERATOR_LEAD, { isBlocked: true });
    await user('Operator Zafar', Role.OPERATOR_LEAD);
    await user('Sotuvchi', Role.AFFILIATE);
  }, 120_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS identity CASCADE');
      await ds.destroy();
    }
    await schemaLock?.end();
  });

  it('assertSuperadmin: ADMIN va bloklangan SUPERADMIN — 403, hech narsa yozilmaydi', async () => {
    const before = await counts();
    for (const actorId of [ids['Admin'], ids['Bloklangan rahbar'], '999999']) {
      const attempts = [
        () => teams.create({ actorId, supervisorId: ids['Nazoratchi A'] }),
        () =>
          teams.setMember({
            actorId,
            userId: ids['Operator Bobur'],
            teamId: null,
          }),
        () =>
          teams.updateSupervisor({
            actorId,
            teamId: '1',
            supervisorId: ids['Nazoratchi A'],
          }),
      ];
      for (const attempt of attempts) {
        const error = await errorOf(attempt());
        expect(error.status).toBe(403);
        expect(error.body.message).toBe('Faqat SUPERADMIN uchun');
      }
    }
    expect(await counts()).toEqual(before);
  });

  let teamA = '';
  let teamB = '';

  it('CREATE: nazoratchi bilan jamoa, audit team.create; ikkinchisi — 409', async () => {
    const team = await rpc.create({
      actorId: ids['Rahbar'],
      supervisorId: ids['Nazoratchi A'],
      reason: '  Yangi smena  ',
      ip: '10.0.0.1',
    });
    teamA = team.id;
    expect(team).toMatchObject({
      supervisor: { id: ids['Nazoratchi A'], name: 'Nazoratchi A' },
      operatorCount: 0,
      operators: [],
    });
    expect(team.createdAt).toBeInstanceOf(Date);
    expect(await audits('team.create', teamA)).toEqual([
      {
        actorId: ids['Rahbar'],
        entityType: 'OperatorTeam',
        entityId: teamA,
        meta: {
          supervisorId: ids['Nazoratchi A'],
          targetName: 'Nazoratchi A',
          reason: 'Yangi smena',
          ip: '10.0.0.1',
        },
      },
    ]);
    const again = await errorOf(
      teams.create({
        actorId: ids['Rahbar'],
        supervisorId: ids['Nazoratchi A'],
      }),
    );
    expect(again.status).toBe(409);
    expect(again.body.message).toBe('Bu nazoratchining jamoasi bor');
    teamB = (
      await teams.create({
        actorId: ids['Rahbar'],
        supervisorId: ids['Nazoratchi B'],
      })
    ).id;
    expect(await audits('team.create', teamB)).toHaveLength(1);
  });

  it('CREATE poygada: bir nazoratchiga parallel ikki so‘rov — bittasi 409', async () => {
    const results = await Promise.allSettled([
      teams.create({
        actorId: ids['Rahbar'],
        supervisorId: ids['Nazoratchi C'],
      }),
      teams.create({
        actorId: ids['Rahbar'],
        supervisorId: ids['Nazoratchi C'],
      }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as
      PromiseRejectedResult | undefined;
    expect((rejected?.reason as HttpException).getStatus()).toBe(409);
  });

  it('CREATE / UPDATE_SUPERVISOR: nazoratchi emas, bloklangan, o‘chirilgan yoki yo‘q — 400 supervisorId', async () => {
    const before = await counts();
    for (const key of [
      'Bloklangan nazoratchi',
      'O‘chirilgan nazoratchi',
      'Operator Zafar',
      'Admin',
    ]) {
      for (const attempt of [
        () => teams.create({ actorId: ids['Rahbar'], supervisorId: ids[key] }),
        () =>
          teams.updateSupervisor({
            actorId: ids['Rahbar'],
            teamId: teamA,
            supervisorId: ids[key],
          }),
      ]) {
        const error = await errorOf(attempt());
        expect(error.status).toBe(400);
        expect(error.body.details).toEqual([
          {
            field: 'supervisorId',
            error: 'Nazoratchi roli bor faol xodimni tanlang',
          },
        ]);
      }
    }
    const missing = await errorOf(
      teams.create({ actorId: ids['Rahbar'], supervisorId: '987654' }),
    );
    expect(missing.status).toBe(400);
    expect(await counts()).toEqual(before);
  });

  it('SET_MEMBER: operator jamoaga, audit; o‘sha jamoa — no-op; null — chiqarish', async () => {
    const op = ids['Operator Bobur'];
    const res = await rpc.setMember({
      actorId: ids['Rahbar'],
      userId: op,
      teamId: teamA,
      ip: '10.0.0.2',
    });
    expect(res).toEqual({
      userId: op,
      teamId: teamA,
      team: {
        id: teamA,
        supervisorId: ids['Nazoratchi A'],
        supervisorName: 'Nazoratchi A',
      },
    });
    const noop = await teams.setMember({
      actorId: ids['Rahbar'],
      userId: op,
      teamId: teamA,
    });
    expect(noop.teamId).toBe(teamA);
    const logs = await audits('user.team.update', op);
    expect(logs).toEqual([
      {
        actorId: ids['Rahbar'],
        entityType: 'User',
        entityId: op,
        meta: {
          before: { teamId: null },
          after: { teamId: teamA },
          targetName: 'Operator Bobur',
          reason: null,
          ip: '10.0.0.2',
        },
      },
    ]);
    await teams.setMember({
      actorId: ids['Rahbar'],
      userId: ids['Operator Anvar'],
      teamId: teamA,
    });
    await teams.setMember({
      actorId: ids['Rahbar'],
      userId: ids['Operator Zafar'],
      teamId: teamB,
    });
    const out = await teams.setMember({
      actorId: ids['Rahbar'],
      userId: ids['Operator Zafar'],
      teamId: null,
      reason: 'boshqa smena',
    });
    expect(out).toEqual({
      userId: ids['Operator Zafar'],
      teamId: null,
      team: null,
    });
    const zafar = await audits('user.team.update', ids['Operator Zafar']);
    expect(
      zafar.map((l) => [l.meta.before.teamId, l.meta.after.teamId]),
    ).toEqual([
      [null, teamB],
      [teamB, null],
    ]);
    expect(zafar[1].meta.reason).toBe('boshqa smena');
  });

  it('SET_MEMBER: operator emas — 400 teamId; noma’lum jamoa — 400 «Jamoa topilmadi»', async () => {
    const before = await counts();
    for (const key of ['Nazoratchi B', 'Sotuvchi', 'Admin']) {
      const error = await errorOf(
        teams.setMember({
          actorId: ids['Rahbar'],
          userId: ids[key],
          teamId: teamA,
        }),
      );
      expect(error.status).toBe(400);
      expect(error.body.details).toEqual([
        { field: 'teamId', error: 'Jamoaga faqat operator biriktiriladi' },
      ]);
    }
    const unknown = await errorOf(
      teams.setMember({
        actorId: ids['Rahbar'],
        userId: ids['Operator Zafar'],
        teamId: '424242',
      }),
    );
    expect(unknown.status).toBe(400);
    expect(unknown.body.details).toEqual([
      { field: 'teamId', error: 'Jamoa topilmadi' },
    ]);
    expect(await counts()).toEqual(before);
  });

  it('UPDATE_SUPERVISOR: almashtiradi va audit; o‘sha — no-op; band nazoratchi 409; jamoa yo‘q 404', async () => {
    const busy = await errorOf(
      teams.updateSupervisor({
        actorId: ids['Rahbar'],
        teamId: teamA,
        supervisorId: ids['Nazoratchi B'],
      }),
    );
    expect(busy.status).toBe(409);
    expect(busy.body.message).toBe('Bu nazoratchining jamoasi bor');
    const missing = await errorOf(
      teams.updateSupervisor({
        actorId: ids['Rahbar'],
        teamId: '777777',
        supervisorId: ids['Nazoratchi B'],
      }),
    );
    expect(missing.status).toBe(404);
    expect(missing.body.message).toBe('Jamoa topilmadi');

    const fresh = await user('Nazoratchi D', Role.SUPERVISOR);
    const same = await teams.updateSupervisor({
      actorId: ids['Rahbar'],
      teamId: teamB,
      supervisorId: ids['Nazoratchi B'],
    });
    expect(same.supervisor?.id).toBe(ids['Nazoratchi B']);
    expect(await audits('team.supervisor.update', teamB)).toHaveLength(0);
    const moved = await rpc.updateSupervisor({
      actorId: ids['Rahbar'],
      teamId: teamB,
      supervisorId: fresh,
      reason: 'almashtirish',
    });
    expect(moved.supervisor).toEqual({ id: fresh, name: 'Nazoratchi D' });
    expect((await audits('team.supervisor.update', teamB))[0]).toMatchObject({
      entityType: 'OperatorTeam',
      meta: {
        teamId: teamB,
        before: { supervisorId: ids['Nazoratchi B'] },
        after: { supervisorId: fresh },
        reason: 'almashtirish',
        ip: null,
      },
    });
  });

  it('LIST: id bo‘yicha o‘sish, operatorlar soni va ismlari', async () => {
    const list = await rpc.list();
    expect(list.map((t) => t.id)).toEqual(
      [...list.map((t) => t.id)].sort((a, b) => Number(a) - Number(b)),
    );
    const a = list.find((t) => t.id === teamA)!;
    expect(a.operatorCount).toBe(2);
    expect(a.operators).toEqual([
      { id: ids['Operator Anvar'], name: 'Operator Anvar' },
      { id: ids['Operator Bobur'], name: 'Operator Bobur' },
    ]);
    expect(list.find((t) => t.id === teamB)!.operatorCount).toBe(0);
  });

  it('OF_SUPERVISOR / GET: operator maydonlari, oxirgi kirish va blok (kim, sabab)', async () => {
    const bobur = ids['Operator Bobur'];
    const anvar = ids['Operator Anvar'];
    await ds.query(
      `INSERT INTO identity.auth_session (id, user_id, token_hash, expires_at, created_at)
       VALUES (gen_random_uuid(), $1, 'h1', now() + interval '1 day', '2026-12-01T08:00:00Z'),
              (gen_random_uuid(), $1, 'h2', now() + interval '1 day', '2026-12-05T09:30:00Z')`,
      [bobur],
    );
    await ds.query(
      `INSERT INTO identity.activity_log (actor_id, action, entity_type, entity_id, meta, created_at)
       VALUES ($1, 'user.block', 'User', $2, '{"reason":"eski"}', '2026-11-01T00:00:00Z'),
              ($1, 'user.unblock', 'User', $2, '{}', '2026-11-02T00:00:00Z'),
              ($1, 'user.block', 'User', $2, '{"reason":"Qo‘pol muomala","ip":"1.1.1.1"}', '2026-12-10T10:00:00Z')`,
      [ids['Admin'], anvar],
    );
    const mine = await rpc.ofSupervisor({ supervisorId: ids['Nazoratchi A'] });
    expect(mine.team).toEqual({
      id: teamA,
      supervisorId: ids['Nazoratchi A'],
      supervisorName: 'Nazoratchi A',
    });
    expect(mine.operators.map((o) => o.name)).toEqual([
      'Operator Anvar',
      'Operator Bobur',
    ]);
    const [a, b] = mine.operators;
    expect(b).toMatchObject({
      id: bobur,
      role: Role.OPERATOR_LEAD,
      firstName: 'Bobur',
      lastName: 'Aliyev',
      isActive: true,
      isBlocked: false,
      block: null,
    });
    expect(b.phone).toMatch(/^\+99890100\d{4}$/);
    expect(new Date(b.lastLoginAt!).toISOString()).toBe(
      '2026-12-05T09:30:00.000Z',
    );
    expect(b.createdAt).toBeInstanceOf(Date);
    expect(a.lastLoginAt).toBeNull();
    expect(a.isBlocked).toBe(true);
    expect(a.block).toEqual({
      at: new Date('2026-12-10T10:00:00Z'),
      by: 'Admin',
      reason: 'Qo‘pol muomala',
    });

    expect(await rpc.get({ teamId: teamA })).toEqual(mine);
    expect(
      await rpc.ofSupervisor({ supervisorId: ids['Nazoratchi B'] }),
    ).toEqual({
      team: null,
      operators: [],
    });
    const notFound = await errorOf(rpc.get({ teamId: '888888' }));
    expect(notFound.status).toBe(404);
    expect(notFound.body.message).toBe('Jamoa topilmadi');
  });

  it('yuklama tekshiruvi SQL dan oldin: noto‘g‘ri ID — 400', async () => {
    const before = await counts();
    expect((await errorOf(rpc.get({ teamId: 'abc' }))).status).toBe(400);
    expect((await errorOf(rpc.ofSupervisor({}))).status).toBe(400);
    const bad = await errorOf(
      rpc.setMember({ actorId: ids['Rahbar'], userId: ids['Operator Bobur'] }),
    );
    expect(bad.body.details).toEqual([
      { field: 'teamId', error: 'teamId majburiy (null — jamoadan chiqarish)' },
    ]);
    expect(await counts()).toEqual(before);
  });

  it('OF_SUPERVISOR: bog‘lanish faol nazoratchiniki bo‘lmasa — jamoa ko‘rsatilmaydi (yopiq)', async () => {
    const [{ id }] = await ds.query(
      `INSERT INTO identity.operator_team (supervisor_id) VALUES ($1) RETURNING id::text AS id`,
      [ids['Admin']],
    );
    await ds.query(`UPDATE identity.users SET team_id = $1 WHERE id = $2`, [
      id,
      ids['Operator Zafar'],
    ]);
    expect(await rpc.ofSupervisor({ supervisorId: ids['Admin'] })).toEqual({
      team: null,
      operators: [],
    });
  });
});
