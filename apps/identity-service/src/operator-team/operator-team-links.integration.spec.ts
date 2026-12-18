import { HttpException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import { Role } from '@app/common';
import { AdminUserAccessService } from '../admin-user-access/admin-user-access.service';
import { AuthService } from '../auth/auth.service';
import { IDENTITY_DB } from '../database';
import { AuthSession } from '../entities/auth-session.entity';
import { User } from '../entities/user.entity';
import { AdminTeamService } from '../team/admin-team.service';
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
 * BE-55 (§3.2): jamoa bog‘lanishlari mavjud oqimlarda — xodim yaratish va rol o‘zgarishida `teamId`, rol
 * o‘zgarishi va o‘chirishda bog‘lanish o‘z-o‘zidan uziladi (audit bilan), admin foydalanuvchilar ro‘yxatida `team`.
 */
describeWithPostgres(
  'BE-55 jamoa bog‘lanishlari mavjud oqimlarda (PostgreSQL)',
  () => {
    let schemaLock: Client | undefined;
    let ds: DataSource;
    let teams: OperatorTeamService;
    let query: OperatorTeamQueryService;
    let access: AdminUserAccessService;
    let adminTeam: AdminTeamService;
    let auth: AuthService;
    let phoneSeq = 2000;
    const ids: Record<string, string> = {};
    let teamA = '';
    let teamB = '';
    const jwt = new JwtService({ secret: 'be55-links' });

    const nextPhone = () => `+99890200${String(phoneSeq++).padStart(4, '0')}`;
    async function user(key: string, role: Role): Promise<string> {
      const repo = ds.getRepository(User);
      const saved = await repo.save(
        repo.create({
          name: key,
          phone: nextPhone(),
          passwordHash: 'x',
          role,
          isActive: true,
        }),
      );
      ids[key] = String(saved.id);
      return ids[key];
    }
    const teamOf = async (userId: string) =>
      (
        (await ds.query(
          `SELECT team_id::text AS "teamId", role FROM identity.users WHERE id = $1`,
          [userId],
        )) as Array<{ teamId: string | null; role: Role }>
      )[0];
    const supervisorOf = async (teamId: string) =>
      (
        (await ds.query(
          `SELECT supervisor_id::text AS id FROM identity.operator_team WHERE id = $1`,
          [teamId],
        )) as Array<{ id: string | null }>
      )[0].id;
    const audits = (action: string, entityId: string) =>
      ds.query(
        `SELECT actor_id::text AS "actorId", entity_type AS "entityType", meta
         FROM identity.activity_log WHERE action = $1 AND entity_id = $2 ORDER BY id`,
        [action, entityId],
      ) as Promise<Array<{ actorId: string; entityType: string; meta: any }>>;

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
      access = new AdminUserAccessService(ds, jwt);
      adminTeam = new AdminTeamService(ds);
      auth = new AuthService(
        ds.getRepository(User),
        ds.getRepository(AuthSession),
        jwt,
        { get: (_k: string, fallback?: unknown) => fallback } as never,
        ds,
        { emit: () => of(undefined) } as never,
      );
      await user('Rahbar', Role.SUPERADMIN);
      await user('Nazoratchi A', Role.SUPERVISOR);
      await user('Nazoratchi B', Role.SUPERVISOR);
      await user('Operator 1', Role.OPERATOR_LEAD);
      await user('Operator 2', Role.OPERATOR_LEAD);
      await user('Sotuvchi', Role.AFFILIATE);
      await user('Sotuvchi 2', Role.AFFILIATE);
      const actorId = ids['Rahbar'];
      teamA = (
        await teams.create({ actorId, supervisorId: ids['Nazoratchi A'] })
      ).id;
      teamB = (
        await teams.create({ actorId, supervisorId: ids['Nazoratchi B'] })
      ).id;
      for (const key of ['Operator 1', 'Operator 2'])
        await teams.setMember({ actorId, userId: ids[key], teamId: teamA });
    }, 120_000);

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS identity CASCADE');
        await ds.destroy();
      }
      await schemaLock?.end();
    });

    it('xodim yaratishda teamId: operator darhol jamoada, audit reason create', async () => {
      const phone = nextPhone();
      const created = await adminTeam.create(
        ids['Rahbar'],
        {
          name: 'Yangi operator',
          phone,
          role: Role.OPERATOR_LEAD,
          password: 'Secret123',
          teamId: teamB,
        },
        '10.1.1.1',
      );
      expect(await teamOf(created.id)).toEqual({
        teamId: teamB,
        role: Role.OPERATOR_LEAD,
      });
      expect(await audits('user.team.update', created.id)).toEqual([
        {
          actorId: ids['Rahbar'],
          entityType: 'User',
          meta: {
            before: { teamId: null },
            after: { teamId: teamB },
            targetName: 'Yangi operator',
            reason: 'create',
            ip: '10.1.1.1',
          },
        },
      ]);
      const plain = await adminTeam.create(ids['Rahbar'], {
        name: 'Omborchi',
        phone: nextPhone(),
        role: Role.WAREHOUSE,
        password: 'Secret123',
        teamId: null,
      });
      expect((await teamOf(plain.id)).teamId).toBeNull();
    });

    it('xodim yaratishda noto‘g‘ri teamId — 400, xodim yaratilmaydi', async () => {
      const cases: Array<[Role, string, string]> = [
        [Role.SUPERVISOR, teamA, 'Jamoaga faqat operator biriktiriladi'],
        [Role.OPERATOR_LEAD, '919191', 'Jamoa topilmadi'],
        [Role.OPERATOR_LEAD, 'abc', 'teamId musbat son bo‘lishi kerak'],
      ];
      for (const [role, teamId, message] of cases) {
        const phone = nextPhone();
        const error = await errorOf(
          adminTeam.create(ids['Rahbar'], {
            name: 'Rad etiladi',
            phone,
            role,
            password: 'Secret123',
            teamId,
          }),
        );
        expect(error.status).toBe(400);
        expect(error.body.details).toEqual([
          { field: 'teamId', error: message },
        ]);
        const [{ n }] = await ds.query(
          `SELECT count(*)::int AS n FROM identity.users WHERE phone = $1`,
          [phone],
        );
        expect(n).toBe(0);
      }
    });

    it('rol o‘zgarishida teamId: sotuvchi → operator jamoa bilan; boshqa rolga teamId — 400, rol o‘zgarmaydi', async () => {
      const seller = ids['Sotuvchi'];
      await access.updateRole(
        ids['Rahbar'],
        seller,
        { role: Role.OPERATOR_LEAD, teamId: teamA },
        '10.2.2.2',
      );
      expect(await teamOf(seller)).toEqual({
        teamId: teamA,
        role: Role.OPERATOR_LEAD,
      });
      expect((await audits('user.team.update', seller))[0].meta).toEqual({
        before: { teamId: null },
        after: { teamId: teamA },
        targetName: 'Sotuvchi',
        reason: 'role change',
        ip: '10.2.2.2',
      });
      // rol o‘sha (OPERATOR_LEAD) — teamId baribir qo‘llanadi
      await access.updateRole(ids['Rahbar'], seller, {
        role: Role.OPERATOR_LEAD,
        teamId: teamB,
      });
      expect((await teamOf(seller)).teamId).toBe(teamB);

      const other = ids['Sotuvchi 2'];
      const error = await errorOf(
        access.updateRole(ids['Rahbar'], other, {
          role: Role.ADMIN,
          teamId: teamA,
        }),
      );
      expect(error.status).toBe(400);
      expect(error.body.details).toEqual([
        { field: 'teamId', error: 'Jamoaga faqat operator biriktiriladi' },
      ]);
      expect(await teamOf(other)).toEqual({
        teamId: null,
        role: Role.AFFILIATE,
      });
      expect(await audits('user.role.update', other)).toHaveLength(0);
    });

    it('admin ro‘yxati va kartasi: operatorda team, boshqa rollarda kalit yo‘q', async () => {
      const operators = await auth.adminListUsers({
        role: Role.OPERATOR_LEAD,
        limit: 100,
      });
      const op1 = operators.items.find(
        (u) => String(u.id) === ids['Operator 1'],
      );
      expect(op1).toMatchObject({
        team: {
          id: teamA,
          supervisorId: ids['Nazoratchi A'],
          supervisorName: 'Nazoratchi A',
        },
      });
      const sellers = await auth.adminListUsers({ role: Role.AFFILIATE });
      expect(sellers.items.length).toBeGreaterThan(0);
      for (const item of sellers.items) expect(item).not.toHaveProperty('team');
      expect(await auth.adminGetUser(ids['Operator 2'])).toMatchObject({
        team: { id: teamA },
      });
      expect(await auth.adminGetUser(ids['Nazoratchi A'])).not.toHaveProperty(
        'team',
      );
    });

    it('rol o‘zgarishi bog‘lanishni uzadi: operator → omborchi, nazoratchi → operator (boshqa jamoaga)', async () => {
      const op = ids['Operator 1'];
      await access.updateRole(ids['Rahbar'], op, { role: Role.WAREHOUSE });
      expect((await teamOf(op)).teamId).toBeNull();
      expect((await audits('user.team.update', op)).at(-1)!.meta).toEqual({
        before: { teamId: teamA },
        after: { teamId: null },
        targetName: 'Operator 1',
        reason: 'role change',
        ip: null,
      });

      const sv = ids['Nazoratchi A'];
      await access.updateRole(
        ids['Rahbar'],
        sv,
        { role: Role.OPERATOR_LEAD, teamId: teamB },
        '10.3.3.3',
      );
      expect(await supervisorOf(teamA)).toBeNull();
      expect((await teamOf(sv)).teamId).toBe(teamB);
      expect(await audits('team.supervisor.update', teamA)).toEqual([
        {
          actorId: ids['Rahbar'],
          entityType: 'OperatorTeam',
          meta: {
            teamId: teamA,
            before: { supervisorId: sv },
            after: { supervisorId: null },
            reason: 'role change',
            ip: '10.3.3.3',
          },
        },
      ]);
      const list = await query.list();
      expect(list.find((t) => t.id === teamA)!.supervisor).toBeNull();
      expect(await auth.adminGetUser(ids['Operator 2'])).toMatchObject({
        team: { id: teamA, supervisorId: null, supervisorName: null },
      });
    });

    it('jamoa bo‘limi (admin-team): rol o‘zgarishi va o‘chirish bog‘lanishni uzadi, audit reason delete', async () => {
      const op = ids['Operator 2'];
      const sv = ids['Nazoratchi B'];
      await adminTeam.updateRole(ids['Rahbar'], op, { role: Role.SUPERVISOR });
      expect((await teamOf(op)).teamId).toBeNull();
      expect((await audits('user.team.update', op)).at(-1)!.meta.reason).toBe(
        'role change',
      );

      const before = (await audits('team.supervisor.update', teamB)).length;
      await adminTeam.remove(ids['Rahbar'], sv, '10.4.4.4');
      expect(await supervisorOf(teamB)).toBeNull();
      const logs = await audits('team.supervisor.update', teamB);
      expect(logs).toHaveLength(before + 1);
      expect(logs.at(-1)!.meta).toMatchObject({
        before: { supervisorId: sv },
        after: { supervisorId: null },
        reason: 'delete',
        ip: '10.4.4.4',
      });

      const member = ids['Sotuvchi']; // endi teamB dagi operator
      await adminTeam.remove(ids['Rahbar'], member);
      expect((await teamOf(member)).teamId).toBeNull();
      expect((await audits('user.team.update', member)).at(-1)!.meta).toEqual({
        before: { teamId: teamB },
        after: { teamId: null },
        targetName: 'Sotuvchi',
        reason: 'delete',
        ip: null,
      });
      // bog‘lanishi yo‘q xodimni o‘chirish — jamoa auditi yo‘q
      const plain = await user('Moliya', Role.FINANCE);
      await adminTeam.remove(ids['Rahbar'], plain);
      expect(await audits('user.team.update', plain)).toHaveLength(0);
    });
  },
);
