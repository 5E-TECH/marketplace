import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { RemoteAccessErrorCode, Role, UpdateUserRoleDto } from '@app/common';
import { AdminUserAccessService } from '../admin-user-access/admin-user-access.service';
import { AuthService } from '../auth/auth.service';
import { IDENTITY_DB } from '../database';
import { AuthSession } from '../entities/auth-session.entity';
import { User } from '../entities/user.entity';
import { TwoFactorGate } from '../two-factor/two-factor.gate';
import { RemoteAccessService } from './remote-access.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** identity sxemasini DROP/CREATE qiladigan spec’lar bir qulf bilan ketma-ket (new-roles, user-security bilan bir xil). */
const IDENTITY_SCHEMA_TEST_LOCK = 2_304_003;

const ANDROID_APP = 'ElchiOperator/1.0 (Android 14; SM-A546E)';
const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const phone = { ip: '198.51.100.7', userAgent: ANDROID_APP, remote: true };
const desk = { ip: '203.0.113.9', userAgent: CHROME_WINDOWS, remote: false };

async function errorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    const e = error as HttpException;
    const body = e.getResponse() as { errorCode?: string };
    return { status: e.getStatus(), errorCode: body?.errorCode };
  }
  throw new Error('xato kutilgan edi');
}

interface Tokens {
  accessToken: string;
  refreshToken: string;
}

/**
 * BE-78 (DZ-11) haqiqiy PostgreSQL da: `remote_allowed` sukutda o‘chiq; ruxsatsiz operator telefondan kira olmaydi va
 * telefon so‘rovi 403; admin ruxsat beradi (auditda); ruxsat olinsa ochiq telefon sessiyasi tugaydi (401) va refresh
 * ishlamaydi; ruxsat faqat operatorga, faqat admin yoki superadmin beradi; rol almashsa ruxsat tushadi.
 */
describeWithPostgres('BE-78 masofadan ishlash ruxsati (PostgreSQL)', () => {
  let schemaLock: Client | undefined;
  let ds: DataSource;
  let auth: AuthService;
  let access: AdminUserAccessService;
  let remote: RemoteAccessService;
  const jwt = new JwtService({ secret: 'be78-secret' });
  const env: Record<string, string> = {
    JWT_SECRET: 'be78-secret',
    JWT_REFRESH_SECRET: 'be78-refresh',
    JWT_EXPIRES_IN: '1h',
    JWT_REFRESH_EXPIRES_IN: '7d',
    TWO_FACTOR_SECRET_KEY: 'be78-totp-key-0123456789abcdef',
    ADMIN_2FA: 'off',
  };
  const config = {
    get: (k: string, fallback?: unknown) => env[k] ?? fallback,
    getOrThrow: (k: string) => env[k],
  } as unknown as ConfigService;
  let phoneSeq = 1000;
  const ids: Record<string, string> = {};
  const phones: Record<string, string> = {};

  async function user(key: string, role: Role) {
    const repo = ds.getRepository(User);
    const saved = await repo.save(
      repo.create({
        name: key,
        phone: `+99890780${String(phoneSeq++).padStart(4, '0')}`,
        passwordHash: await bcrypt.hash('Secret123', 4),
        role,
        isActive: true,
        isBlocked: false,
        isDeleted: false,
      }),
    );
    ids[key] = String(saved.id);
    phones[key] = saved.phone;
    return ids[key];
  }
  const login = (key: string, client: unknown) =>
    auth.login({
      phone: phones[key],
      password: 'Secret123',
      client,
    } as never) as Promise<Tokens>;
  const authorize = (token: string, isRemote: boolean) => {
    const c = jwt.decode(token) as {
      sub: string;
      role: Role;
      authVersion: number;
      sid?: string;
    };
    return access.authorizeToken(c.sub, c.role, c.authVersion, c.sid, isRemote);
  };
  const audits = (entityId: string) =>
    ds.query(
      `SELECT actor_id::text AS "actorId", meta FROM identity.activity_log
        WHERE action = 'user.remote-access.update' AND entity_id = $1 ORDER BY id`,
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
    auth = new AuthService(
      ds.getRepository(User),
      ds.getRepository(AuthSession),
      jwt,
      config,
      ds,
      { emit: () => ({ subscribe: () => undefined }) } as never,
      undefined,
      new TwoFactorGate(jwt, config),
    );
    access = new AdminUserAccessService(ds, jwt);
    remote = new RemoteAccessService(ds);

    await user('Rahbar', Role.SUPERADMIN);
    await user('Admin Nodira', Role.ADMIN);
    await user('Nazoratchi Aziz', Role.SUPERVISOR);
    await user('Operator Dilnoza', Role.OPERATOR_LEAD);
    await user('Operator Sardor', Role.OPERATOR_LEAD);
    await user('Moliya Laylo', Role.FINANCE);
  }, 120_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS identity CASCADE');
      await ds.destroy();
    }
    if (schemaLock) {
      await schemaLock
        .query('SELECT pg_advisory_unlock($1)', [IDENTITY_SCHEMA_TEST_LOCK])
        .catch(() => undefined);
      await schemaLock.end();
    }
  });

  it('qabul 4 / TC1: yangi operator — ruxsat o‘chiq; migratsiya ustuni NOT NULL DEFAULT false', async () => {
    expect(await remote.get(ids['Operator Dilnoza'])).toEqual({
      operatorId: ids['Operator Dilnoza'],
      allowed: false,
    });
    const [column] = (await ds.query(
      `SELECT is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'identity' AND table_name = 'users' AND column_name = 'remote_allowed'`,
    )) as Array<{ is_nullable: string; column_default: string }>;
    expect(column).toEqual({ is_nullable: 'NO', column_default: 'false' });
  });

  it('TC1 / TC5 / qabul 1: ruxsatsiz operator telefondan kira olmaydi (403), kompyuterdan — kiradi', async () => {
    expect(await errorOf(login('Operator Dilnoza', phone))).toEqual({
      status: 403,
      errorCode: RemoteAccessErrorCode.REMOTE_ACCESS_DENIED,
    });
    const sessions = await ds
      .getRepository(AuthSession)
      .countBy({ userId: ids['Operator Dilnoza'] });
    expect(sessions).toBe(0); // sessiya ochilmadi

    const tokens = await login('Operator Dilnoza', desk);
    await expect(authorize(tokens.accessToken, false)).resolves.toEqual({
      authorized: true,
    });
    // kompyuterda olingan token bilan telefondan so‘rov — ham 403 (ish joyi ochilmaydi)
    expect(await errorOf(authorize(tokens.accessToken, true))).toEqual({
      status: 403,
      errorCode: RemoteAccessErrorCode.REMOTE_ACCESS_DENIED,
    });
    // refresh telefondan — yangi sessiya berilmaydi
    expect(
      await errorOf(auth.refresh(tokens.refreshToken, phone as never)),
    ).toMatchObject({ status: 403 });
  });

  it('boshqa rollar telefondan cheklanmaydi (nazoratchi, moliya, admin)', async () => {
    for (const key of ['Nazoratchi Aziz', 'Moliya Laylo', 'Admin Nodira']) {
      const tokens = await login(key, phone);
      await expect(authorize(tokens.accessToken, true)).resolves.toEqual({
        authorized: true,
      });
    }
  });

  it('TC2 / TC8 / qabul 3: admin ruxsat berdi — telefondan ochildi, auditda; takror — yozuvsiz', async () => {
    const operator = ids['Operator Sardor'];
    const admin = ids['Admin Nodira'];
    expect(await remote.set(admin, operator, true, '10.0.0.5')).toEqual({
      operatorId: operator,
      allowed: true,
      changed: true,
    });
    expect(await remote.set(admin, operator, true)).toMatchObject({
      changed: false,
    });
    expect(await audits(operator)).toEqual([
      {
        actorId: admin,
        meta: { from: false, to: true, sessionsEnded: false, ip: '10.0.0.5' },
      },
    ]);
    const tokens = await login('Operator Sardor', phone);
    await expect(authorize(tokens.accessToken, true)).resolves.toEqual({
      authorized: true,
    });
  });

  it('TC3 / TC6 / qabul 2: ruxsat olindi — ochiq telefon sessiyasi tugadi: keyingi so‘rov 401, refresh 401; auditda', async () => {
    const operator = ids['Operator Sardor'];
    const tokens = await login('Operator Sardor', phone);
    const deskTokens = await login('Operator Sardor', desk);
    const before = (
      await ds.getRepository(User).findOneByOrFail({ id: operator })
    ).authVersion;

    await remote.set(ids['Rahbar'], operator, false, '10.0.0.6');

    expect(await errorOf(authorize(tokens.accessToken, true))).toMatchObject({
      status: 401,
    });
    expect(
      await errorOf(authorize(deskTokens.accessToken, false)),
    ).toMatchObject({ status: 401 }); // kompyuterdagi sessiya ham tugaydi — qayta kiradi [taklif]
    expect(
      await errorOf(auth.refresh(tokens.refreshToken, phone as never)),
    ).toMatchObject({ status: 401 });
    const saved = await ds.getRepository(User).findOneByOrFail({
      id: operator,
    });
    expect(saved).toMatchObject({
      remoteAllowed: false,
      authVersion: before + 1,
    });
    const open = (await ds.query(
      `SELECT count(*)::int AS n FROM identity.auth_session WHERE user_id = $1 AND revoked_at IS NULL`,
      [operator],
    )) as Array<{ n: number }>;
    expect(open[0].n).toBe(0);
    expect((await audits(operator)).at(-1)).toEqual({
      actorId: ids['Rahbar'],
      meta: { from: true, to: false, sessionsEnded: true, ip: '10.0.0.6' },
    });

    // qayta kirish: telefondan — 403, kompyuterdan — ishlaydi
    expect(await errorOf(login('Operator Sardor', phone))).toMatchObject({
      status: 403,
    });
    await expect(login('Operator Sardor', desk)).resolves.toHaveProperty(
      'accessToken',
    );
  });

  it('ruxsatlar: faqat faol admin/superadmin beradi, faqat operatorga; boolean bo‘lmagan qiymat — 400; yo‘q foydalanuvchi — 404', async () => {
    const operator = ids['Operator Dilnoza'];
    expect(
      await errorOf(remote.set(ids['Nazoratchi Aziz'], operator, true)),
    ).toMatchObject({ status: 403 });
    expect(
      await errorOf(remote.set(ids['Operator Sardor'], operator, true)),
    ).toMatchObject({ status: 403 });
    expect(
      await errorOf(
        remote.set(ids['Admin Nodira'], ids['Nazoratchi Aziz'], true),
      ),
    ).toMatchObject({ status: 400 });
    expect(
      await errorOf(remote.set(ids['Admin Nodira'], operator, 'true')),
    ).toMatchObject({ status: 400 });
    expect(
      await errorOf(remote.set(ids['Admin Nodira'], '999999', true)),
    ).toMatchObject({ status: 404 });
    expect(await errorOf(remote.get(ids['Moliya Laylo']))).toMatchObject({
      status: 400,
    });
    expect(await audits(operator)).toEqual([]);
  });

  it('rol almashsa ruxsat tushadi [taklif]: operator → nazoratchi → operator — yana o‘chiq', async () => {
    const operator = ids['Operator Dilnoza'];
    await remote.set(ids['Admin Nodira'], operator, true);
    await access.updateRole(ids['Rahbar'], operator, {
      role: Role.SUPERVISOR,
    } as UpdateUserRoleDto);
    await access.updateRole(ids['Rahbar'], operator, {
      role: Role.OPERATOR_LEAD,
    } as UpdateUserRoleDto);
    expect(await remote.get(operator)).toMatchObject({ allowed: false });
  });
});
