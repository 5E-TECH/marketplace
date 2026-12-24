import { HttpException, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Client } from 'pg';
import { DataSource, Repository } from 'typeorm';
import { of } from 'rxjs';
import { ActivityLog, Role } from '@app/common';
import { AdminUserAccessService } from '../admin-user-access/admin-user-access.service';
import { AuthService } from '../auth/auth.service';
import { IDENTITY_DB } from '../database';
import { AuthSession } from '../entities/auth-session.entity';
import { User } from '../entities/user.entity';
import { AdminTeamService } from './admin-team.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** identity sxemasini DROP/CREATE qiladigan spec’lar bir qulf bilan ketma-ket (new-roles bilan bir xil). */
const IDENTITY_SCHEMA_TEST_LOCK = 2_304_003;

/**
 * Oxirgi superadmin (ega qarori 2026-12-24): rol almashtirish (ikki yo‘l), blok, jamoadan o‘chirish va nofaol qilish
 * qanday ustma-ust tushmasin, kamida bitta kira oladigan superadmin qoladi (docs/C6.1-ADMIN-TEAM.md).
 */
describeWithPostgres('Oxirgi superadmin himoyasi (PostgreSQL)', () => {
  let schemaLock: Client | undefined;
  let ds: DataSource;
  let users: Repository<User>;
  let auth: AuthService;
  let team: AdminTeamService;
  let access: AdminUserAccessService;
  let phone = 0;

  type Act = (actorId: string, targetId: string) => Promise<unknown>;
  /** Superadmin sonini kamaytira oladigan hamma yo‘l. */
  const PATHS: Record<string, Act> = {
    'jamoada tushirish': (a, t) => team.updateRole(a, t, { role: Role.ADMIN }),
    'foydalanuvchida tushirish': (a, t) =>
      access.updateRole(a, t, { role: Role.AFFILIATE }),
    blok: (a, t) => auth.setBlocked(a, t, true),
    'o‘chirish': (a, t) => team.remove(a, t),
    'nofaol qilish': (_a, t) => auth.setActive(t, false),
  };
  const names = Object.keys(PATHS);
  const pairs = names.flatMap((a, i) => names.slice(i).map((b) => [a, b]));

  const addUser = async (over: Partial<User> = {}) => {
    const user = await users.save(
      users.create({
        name: 'Superadmin',
        phone: `+99890${String(5_000_000 + ++phone)}`,
        passwordHash: 'x',
        role: Role.SUPERADMIN,
        isActive: true,
        ...over,
      }),
    );
    const sessions = ds.getRepository(AuthSession);
    await sessions.save(
      sessions.create({
        id: `00000000-0000-4000-8000-${String(phone).padStart(12, '0')}`,
        userId: String(user.id),
        tokenHash: 'h',
        expiresAt: new Date(Date.now() + 3_600_000),
      }),
    );
    return String(user.id);
  };
  const canSignIn = async () =>
    (
      await users.findBy({
        role: Role.SUPERADMIN,
        isActive: true,
        isBlocked: false,
        isDeleted: false,
      })
    ).map((u) => String(u.id));
  const openSessions = (userId: string) =>
    ds.query<Array<{ id: string }>>(
      `SELECT id FROM identity.auth_session WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId],
    );
  const audits = (entityId: string) =>
    ds.getRepository(ActivityLog).countBy({ entityId });

  /** Amallar bir vaqtda; natija — har birining HTTP holati (200 — bajarildi, 500 — kutilmagan xato, masalan deadlock). */
  const race = async (...acts: Array<Promise<unknown>>) =>
    (await Promise.allSettled(acts)).map((r) => {
      if (r.status === 'fulfilled') return 200;
      return r.reason instanceof HttpException ? r.reason.getStatus() : 500;
    });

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
    // Yozuv bilan COMMIT orasi 60 ms: parallel amal doim shu oraliqqa tushadi, natija tasodifga bog‘liq emas
    await ds.query(`
      CREATE FUNCTION identity.test_slow() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN PERFORM pg_sleep(0.06); RETURN NULL; END $$`);
    await ds.query(`
      CREATE TRIGGER test_slow AFTER UPDATE ON identity.users
        FOR EACH ROW WHEN (OLD.role = 'SUPERADMIN') EXECUTE FUNCTION identity.test_slow()`);
    users = ds.getRepository(User);
    auth = new AuthService(
      users,
      ds.getRepository(AuthSession),
      new JwtService({ secret: 'last-superadmin' }),
      { get: (_key: string, fallback?: unknown) => fallback } as never,
      ds,
      { emit: () => of(undefined) } as never,
    );
    team = new AdminTeamService(ds);
    access = new AdminUserAccessService(ds);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  }, 120_000);

  beforeEach(async () => {
    await ds.query(`DELETE FROM identity.auth_session`);
    await ds.query(`DELETE FROM identity.users`);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS identity CASCADE');
      await ds.destroy();
    }
    await schemaLock?.end(); // sessiya yopilsa qulf bo‘shaydi
  });

  it.each(pairs)(
    'ikki superadmin bir-birini bir vaqtda: %s + %s — bittasi qoladi',
    async (first, second) => {
      for (const [one, two] of [
        [first, second],
        [second, first],
      ]) {
        const [a, b] = [await addUser(), await addUser()];
        const statuses = await race(PATHS[one](a, b), PATHS[two](b, a));
        const left = await canSignIn();
        expect(left).toHaveLength(1);
        expect(statuses.filter((s) => s === 200)).toHaveLength(1);
        // yutqazgan — 409, yutgan amal undan oldin tugagan bo‘lsa 403 (chaqiruvchi endi superadmin emas)
        expect([403, 409]).toContain(statuses.find((s) => s !== 200));

        // rad etilgan amal iz qoldirmaydi: sessiya ochiq, authVersion o‘sha, audit yo‘q
        const [survivor] = left;
        const { authVersion } = await users.findOneByOrFail({ id: survivor });
        expect(authVersion).toBe(1);
        expect(await openSessions(survivor)).toHaveLength(1);
        expect(await audits(survivor)).toBe(0);
        await users.update({ id: survivor }, { role: Role.ADMIN });
      }
    },
  );

  it('ikki superadmin bir vaqtda o‘z rolini tushiradi yoki o‘zini o‘chiradi (turli yo‘l) — bittasi qoladi', async () => {
    for (const [one, two] of [
      ['jamoada tushirish', 'foydalanuvchida tushirish'],
      ['foydalanuvchida tushirish', 'o‘chirish'],
    ]) {
      const [a, b] = [await addUser(), await addUser()];
      const statuses = await race(PATHS[one](a, a), PATHS[two](b, b));
      expect(statuses.sort()).toEqual([200, 409]);
      const left = await canSignIn();
      expect(left).toHaveLength(1);
      await users.update({ id: left[0] }, { role: Role.ADMIN });
    }
  });

  it('ikki superadmin uchinchisini bir vaqtda ikki yo‘ldan chiqaradi: qulflar tartibi bir xil — deadlock yo‘q', async () => {
    for (const one of names)
      for (const two of names) {
        const [a, b, target] = [
          await addUser(),
          await addUser(),
          await addUser(),
        ];
        // qulf band: birinchi amal nishon qatorini olib qulfni kutadi, ikkinchisi — qatorni (yoki teskari tartibda)
        await schemaLock!.query('BEGIN');
        await schemaLock!.query(
          `SELECT pg_advisory_xact_lock(hashtext('identity-last-superadmin'))`,
        );
        const first = PATHS[one](a, target);
        first.catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 40));
        const second = PATHS[two](b, target);
        second.catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 40));
        await schemaLock!.query('COMMIT');
        const statuses = await race(first, second);
        expect({ one, two, first: statuses[0] }).toEqual({
          one,
          two,
          first: 200,
        });
        expect(statuses[1]).not.toBe(500);
        expect((await canSignIn()).sort()).toEqual([a, b].sort());
        await users.update({ role: Role.SUPERADMIN }, { role: Role.ADMIN });
      }
  }, 60_000);

  it('halqa: har superadmin keyingisini bir vaqtda turli yo‘ldan chiqaradi — deadlock yo‘q', async () => {
    const ids: string[] = [];
    for (const _ of names) ids.push(await addUser());
    const statuses = await race(
      ...names.map((name, i) => PATHS[name](ids[i], ids[(i + 1) % ids.length])),
    );
    expect(statuses).not.toContain(500);
    expect((await canSignIn()).length).toBeGreaterThanOrEqual(1);
  });

  it('[taklif] uchinchi superadmin bor: ikkisi bir-birini bir vaqtda chiqarsa ham faqat bittasi o‘tadi, ikkinchisi 403', async () => {
    for (const [one, two] of [
      ['blok', 'blok'],
      ['blok', 'jamoada tushirish'],
      ['foydalanuvchida tushirish', 'o‘chirish'],
    ]) {
      const [a, b, c] = [await addUser(), await addUser(), await addUser()];
      const statuses = await race(PATHS[one](a, b), PATHS[two](b, a));
      expect(statuses.sort()).toEqual([200, 403]);
      const left = await canSignIn();
      expect(left).toHaveLength(2);
      expect(left).toContain(c);
      await users.update({ role: Role.SUPERADMIN }, { role: Role.ADMIN });
    }
  });

  it.each([
    ['yolg‘iz', null],
    ['ikkinchisi bloklangan', { isBlocked: true }],
    ['ikkinchisi nofaol', { isActive: false }],
    [
      'ikkinchisi o‘chirilgan',
      { isActive: false, isBlocked: true, isDeleted: true },
    ],
  ])(
    'kira oladigan yagona superadmin (%s) — har yo‘lda 409, hech narsa o‘zgarmaydi',
    async (_state, other) => {
      const only = await addUser();
      if (other) await addUser(other);
      const before = await users.findOneByOrFail({ id: only });
      for (const name of names)
        await expect(PATHS[name](only, only)).rejects.toMatchObject({
          status: 409,
        });
      expect(await users.findOneByOrFail({ id: only })).toEqual(before);
      expect(await openSessions(only)).toHaveLength(1);
      expect(await audits(only)).toBe(0);
    },
  );

  it('kira olmaydigan superadminni yagona faol superadmin tushiradi va o‘chiradi', async () => {
    const only = await addUser();
    for (const name of names.filter((n) => n !== 'nofaol qilish')) {
      const blocked = await addUser({ isBlocked: true });
      await PATHS[name](only, blocked);
    }
    expect(await canSignIn()).toEqual([only]);
  });

  it('ikkinchisi qolsa har yo‘l ishlaydi: superadmin chiqadi, sessiyasi yopiladi; blokdan chiqarish ham', async () => {
    const actor = await addUser();
    for (const name of names) {
      const target = await addUser();
      await PATHS[name](actor, target);
      expect(await canSignIn()).toEqual([actor]);
      if (name !== 'nofaol qilish')
        expect(await openSessions(target)).toHaveLength(0);
      if (name !== 'blok') continue;
      await auth.setBlocked(actor, target, false);
      expect(await canSignIn()).toHaveLength(2);
      await users.update({ id: target }, { role: Role.ADMIN });
    }
  });

  it('oddiy foydalanuvchi va admin bloki superadmin qulfini kutmaydi; superadminniki — kutadi', async () => {
    const actor = await addUser();
    const [seller, admin, target] = [
      await addUser({ role: Role.AFFILIATE }),
      await addUser({ role: Role.ADMIN }),
      await addUser(),
    ];
    await schemaLock!.query('BEGIN');
    await schemaLock!.query(
      `SELECT pg_advisory_xact_lock(hashtext('identity-last-superadmin'))`,
    );
    let done = false;
    const blocking = auth
      .setBlocked(actor, target, true)
      .finally(() => (done = true));
    try {
      await auth.setBlocked(actor, seller, true);
      await auth.setBlocked(actor, admin, true);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(done).toBe(false);
    } finally {
      await schemaLock!.query('COMMIT');
    }
    await expect(blocking).resolves.toMatchObject({ isBlocked: true });
  });
});
