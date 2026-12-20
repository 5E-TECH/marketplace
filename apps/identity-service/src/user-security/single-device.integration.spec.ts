import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { Role } from '@app/common';
import { AdminUserAccessService } from '../admin-user-access/admin-user-access.service';
import { AuthService } from '../auth/auth.service';
import { IDENTITY_DB } from '../database';
import { AuthSession } from '../entities/auth-session.entity';
import { User } from '../entities/user.entity';
import { TwoFactorGate } from '../two-factor/two-factor.gate';
import { UserSecurityService } from './user-security.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** identity sxemasini DROP/CREATE qiladigan spec’lar bir qulf bilan ketma-ket (user-security bilan bir xil). */
const IDENTITY_SCHEMA_TEST_LOCK = 2_304_003;

const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const desk = { ip: '203.0.113.31', userAgent: CHROME_WINDOWS };
const phone = { ip: '198.51.100.58', userAgent: SAFARI_IPHONE };

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
  } catch (error) {
    return (error as HttpException).getStatus();
  }
  throw new Error('xato kutilgan edi');
}

interface Tokens {
  accessToken: string;
  refreshToken: string;
}

/**
 * BE-94 (TEL-10) haqiqiy PostgreSQL da: operator hisobi bir vaqtda bitta qurilmada. Yangi qurilmada kirish oldingi
 * qurilmani tugatadi (access token `sid` bilan 401, refresh ishlamaydi), audit `user.session.replaced`; refresh (o‘sha
 * qurilma) hech narsani tugatmaydi; boshqa rollar ko‘p qurilmada ishlayveradi; admin qurilmani uzishi — avvalgidek.
 */
describeWithPostgres('BE-94: operator — bitta qurilma (PostgreSQL)', () => {
  let schemaLock: Client | undefined;
  let ds: DataSource;
  let auth: AuthService;
  let security: UserSecurityService;
  let access: AdminUserAccessService;
  const jwt = new JwtService({ secret: 'be94-secret' });
  const env: Record<string, string> = {
    JWT_SECRET: 'be94-secret',
    JWT_REFRESH_SECRET: 'be94-refresh',
    JWT_EXPIRES_IN: '1h',
    JWT_REFRESH_EXPIRES_IN: '7d',
    TWO_FACTOR_SECRET_KEY: 'be94-totp-key-0123456789abcdef',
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
        phone: `+99890940${String(phoneSeq++).padStart(4, '0')}`,
        passwordHash: await bcrypt.hash('Secret123', 4),
        role,
        isActive: true,
        isBlocked: false,
        isDeleted: false,
      }),
    );
    ids[key] = String(saved.id);
    phones[key] = saved.phone;
  }
  const login = (key: string, client?: unknown) =>
    auth.login({
      phone: phones[key],
      password: 'Secret123',
      client,
    } as never) as Promise<Tokens>;
  const sidOf = (token: string) => (jwt.decode(token) as { sid: string }).sid;
  const authorize = (token: string) => {
    const c = jwt.decode(token) as {
      sub: string;
      role: Role;
      authVersion: number;
      sid?: string;
    };
    return access.authorizeToken(c.sub, c.role, c.authVersion, c.sid);
  };
  const active = (key: string) =>
    security.sessions({ id: ids.admin }, ids[key]);
  const audits = (userId: string) =>
    ds.query(
      `SELECT actor_id::text AS "actorId", meta FROM identity.activity_log
        WHERE action = 'user.session.replaced' AND entity_id = $1 ORDER BY id`,
      [userId],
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
    security = new UserSecurityService(ds);
    access = new AdminUserAccessService(ds, jwt);
    await user('admin', Role.ADMIN);
    await user('operator', Role.OPERATOR_LEAD);
    await user('other', Role.OPERATOR_LEAD);
    await user('supervisor', Role.SUPERVISOR);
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

  it('yangi qurilmada kirish oldingi qurilmani tugatadi: access 401, refresh 401; audit', async () => {
    const first = await login('operator', desk);
    await expect(authorize(first.accessToken)).resolves.toEqual({
      authorized: true,
    });
    const second = await login('operator', phone);

    expect(await statusOf(authorize(first.accessToken))).toBe(401);
    expect(await statusOf(auth.refresh(first.refreshToken, desk))).toBe(401);
    await expect(authorize(second.accessToken)).resolves.toEqual({
      authorized: true,
    });
    expect((await active('operator')).map((s) => s.id)).toEqual([
      sidOf(second.accessToken),
    ]);
    expect(await audits(ids.operator)).toEqual([
      {
        actorId: ids.operator,
        meta: {
          reason: 'single-device',
          sessionId: sidOf(second.accessToken),
          ended: [
            {
              sessionId: sidOf(first.accessToken),
              session: 'Chrome · Windows',
              sessionIp: '203.0.113.31',
            },
          ],
          ip: '198.51.100.58',
        },
      },
    ]);
  });

  it('refresh (o‘sha qurilma) hech narsani tugatmaydi; boshqa operator ta’sirlanmaydi', async () => {
    const mine = await login('operator', desk);
    const others = await login('other', desk);
    const before = (await audits(ids.operator)).length;
    const refreshed = await auth.refresh(mine.refreshToken, desk);
    expect(sidOf(refreshed.accessToken)).toBe(sidOf(mine.accessToken));
    await expect(authorize(refreshed.accessToken)).resolves.toEqual({
      authorized: true,
    });
    await expect(authorize(others.accessToken)).resolves.toEqual({
      authorized: true,
    });
    expect(await audits(ids.operator)).toHaveLength(before);
    expect(await active('operator')).toHaveLength(1);
  });

  it('boshqa rollar (nazoratchi) ko‘p qurilmada ishlayveradi', async () => {
    const a = await login('supervisor', desk);
    const b = await login('supervisor', phone);
    await expect(authorize(a.accessToken)).resolves.toEqual({
      authorized: true,
    });
    await expect(authorize(b.accessToken)).resolves.toEqual({
      authorized: true,
    });
    expect(await active('supervisor')).toHaveLength(2);
    expect(await audits(ids.supervisor)).toEqual([]);
  });

  it('admin qurilmani uzadi (BE-25 FE-15 §7, audit `user.session.revoke`) — operator qayta kira oladi', async () => {
    const tokens = await login('operator', phone);
    const sid = sidOf(tokens.accessToken);
    await security.endSession(ids.admin, ids.operator, sid);
    expect(await statusOf(authorize(tokens.accessToken))).toBe(401);
    expect(await active('operator')).toEqual([]);
    const again = await login('operator', desk);
    await expect(authorize(again.accessToken)).resolves.toEqual({
      authorized: true,
    });
  });
});
