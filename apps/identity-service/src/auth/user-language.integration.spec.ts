import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import { Role, UserLanguage } from '@app/common';
import { AdminUserAccessService } from '../admin-user-access/admin-user-access.service';
import { IDENTITY_DB } from '../database';
import { AuthSession } from '../entities/auth-session.entity';
import { User } from '../entities/user.entity';
import { AuthService } from './auth.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** identity sxemasini DROP/CREATE qiladigan spec’lar bir qulf bilan ketma-ket (new-roles bilan bir xil). */
const IDENTITY_SCHEMA_TEST_LOCK = 2_304_003;

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
  } catch (error) {
    return (error as HttpException).getStatus();
  }
  throw new Error('xato kutilgan edi');
}

/**
 * BE-90 (OPR-10) haqiqiy PostgreSQL da: profil tili (sukut uz), operator o‘zi almashtiradi (`PATCH /auth/profile`),
 * admin almashtiradi (`PATCH /admin/users/:id/language`, audit bilan), begona rol — 403; til ism RPC sida qaytadi
 * (lead-service lid kartasi shu orqali oladi).
 */
describeWithPostgres('BE-90 profil tili (PostgreSQL)', () => {
  let schemaLock: Client | undefined;
  let ds: DataSource;
  let auth: AuthService;
  let access: AdminUserAccessService;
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
        phone: `+99890190${String(phoneSeq++).padStart(4, '0')}`,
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
  const languageOf = async (key: string) =>
    (await ds.getRepository(User).findOneByOrFail({ id: ids[key] })).language;
  const audits = (entityId: string) =>
    ds.query(
      `SELECT actor_id::text AS "actorId", meta FROM identity.activity_log
        WHERE action = 'user.language.update' AND entity_id = $1 ORDER BY id`,
      [entityId],
    ) as Promise<Array<{ actorId: string; meta: Record<string, unknown> }>>;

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
    const jwt = new JwtService({ secret: 'be90-test-secret' });
    auth = new AuthService(
      ds.getRepository(User),
      ds.getRepository(AuthSession),
      jwt,
      new ConfigService({}),
      ds,
      { emit: () => of(undefined) } as never,
    );
    access = new AdminUserAccessService(ds);

    await user('Rahbar', Role.SUPERADMIN);
    await user('Admin', Role.ADMIN);
    await user('Bloklangan admin', Role.ADMIN, { isBlocked: true });
    await user('Operator Dilnoza', Role.OPERATOR_LEAD);
    await user('Operator Sardor', Role.OPERATOR_LEAD);
    await user('Nazoratchi', Role.SUPERVISOR);
    await user('Sotuvchi', Role.AFFILIATE);
  }, 120_000);

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
    if (schemaLock) {
      await schemaLock
        .query('SELECT pg_advisory_unlock($1)', [IDENTITY_SCHEMA_TEST_LOCK])
        .catch(() => undefined);
      await schemaLock.end();
    }
  });

  it('sukut — uz: yangi foydalanuvchi, GET /auth/me va ism RPC si', async () => {
    expect(await languageOf('Operator Dilnoza')).toBe(UserLanguage.UZ);
    await expect(auth.getById(ids['Operator Dilnoza'])).resolves.toMatchObject({
      language: UserLanguage.UZ,
    });
    await expect(auth.userNames([ids['Operator Dilnoza']])).resolves.toEqual([
      {
        id: ids['Operator Dilnoza'],
        name: 'Operator Dilnoza',
        role: Role.OPERATOR_LEAD,
        language: UserLanguage.UZ,
        isActive: true,
        isBlocked: false,
        isDeleted: false,
      },
    ]);
  });

  it('operator o‘zi tanlaydi (PATCH /auth/profile): ru — ism RPC sida ham ru, boshqa maydonlar o‘zgarmaydi', async () => {
    const saved = await auth.updateProfile(ids['Operator Dilnoza'], {
      language: UserLanguage.RU,
    });
    expect(saved).toMatchObject({
      language: UserLanguage.RU,
      name: 'Operator Dilnoza',
    });
    expect(saved).not.toHaveProperty('passwordHash');
    expect(await languageOf('Operator Dilnoza')).toBe(UserLanguage.RU);
    const [row] = await auth.userNames([ids['Operator Dilnoza']]);
    expect(row.language).toBe(UserLanguage.RU);
    // til berilmasa — o‘zgarmaydi
    await auth.updateProfile(ids['Operator Dilnoza'], { name: 'Dilnoza' });
    expect(await languageOf('Operator Dilnoza')).toBe(UserLanguage.RU);
  });

  it('noto‘g‘ri til — 400; bazada ham faqat uz | ru (CHECK)', async () => {
    expect(
      await statusOf(
        auth.updateProfile(ids['Operator Sardor'], {
          language: 'en' as UserLanguage,
        }),
      ),
    ).toBe(400);
    expect(
      await statusOf(
        access.updateLanguage(
          ids.Admin,
          ids['Operator Sardor'],
          'en' as UserLanguage,
        ),
      ),
    ).toBe(400);
    await expect(
      ds.query(`UPDATE identity.users SET language = 'en' WHERE id = $1`, [
        ids['Operator Sardor'],
      ]),
    ).rejects.toThrow(/chk_identity_users_language/);
    expect(await languageOf('Operator Sardor')).toBe(UserLanguage.UZ);
  });

  it('admin almashtiradi (PATCH /admin/users/:id/language): audit eski va yangi til bilan, bir xil til — yozuvsiz', async () => {
    await expect(
      access.updateLanguage(
        ids.Admin,
        ids['Operator Sardor'],
        UserLanguage.RU,
        '10.0.0.5',
      ),
    ).resolves.toMatchObject({
      id: ids['Operator Sardor'],
      role: Role.OPERATOR_LEAD,
      language: UserLanguage.RU,
    });
    expect(await languageOf('Operator Sardor')).toBe(UserLanguage.RU);
    await access.updateLanguage(
      ids.Rahbar,
      ids['Operator Sardor'],
      UserLanguage.UZ,
    );
    await access.updateLanguage(
      ids.Rahbar,
      ids['Operator Sardor'],
      UserLanguage.UZ,
    );
    expect(await audits(ids['Operator Sardor'])).toEqual([
      {
        actorId: ids.Admin,
        meta: { from: 'uz', to: 'ru', ip: '10.0.0.5' },
      },
      { actorId: ids.Rahbar, meta: { from: 'ru', to: 'uz', ip: null } },
    ]);
  });

  it('begona rol (operator, nazoratchi, sotuvchi, bloklangan admin) boshqaning tilini o‘zgartira olmaydi — 403', async () => {
    for (const actor of [
      'Operator Dilnoza',
      'Nazoratchi',
      'Sotuvchi',
      'Bloklangan admin',
    ])
      expect(
        await statusOf(
          access.updateLanguage(
            ids[actor],
            ids['Operator Sardor'],
            UserLanguage.RU,
          ),
        ),
      ).toBe(403);
    expect(await languageOf('Operator Sardor')).toBe(UserLanguage.UZ);
    expect(await audits(ids['Operator Sardor'])).toHaveLength(2);
  });

  it('topilmagan foydalanuvchi — 404', async () => {
    expect(
      await statusOf(
        access.updateLanguage(ids.Admin, '999999', UserLanguage.RU),
      ),
    ).toBe(404);
  });
});
