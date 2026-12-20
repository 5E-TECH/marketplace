import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  LoginMethod,
  LoginOutcome,
  OtpPurpose,
  PasswordDelivery,
  Role,
  totpAt,
  totpStep,
} from '@app/common';
import { AdminUserAccessService } from '../admin-user-access/admin-user-access.service';
import { AffiliateAuthService } from '../affiliate-auth/affiliate-auth.service';
import { OtpGuardService } from '../affiliate-auth/otp-guard.service';
import { AuthService } from '../auth/auth.service';
import { IDENTITY_DB } from '../database';
import { AuthSession } from '../entities/auth-session.entity';
import { User } from '../entities/user.entity';
import {
  TwoFactorChallenge,
  TwoFactorGate,
} from '../two-factor/two-factor.gate';
import { TwoFactorService } from '../two-factor/two-factor.service';
import { purgeLoginAttempts } from './login-attempts';
import { UserSecurityService } from './user-security.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** identity sxemasini DROP/CREATE qiladigan spec’lar bir qulf bilan ketma-ket (new-roles bilan bir xil). */
const IDENTITY_SCHEMA_TEST_LOCK = 2_304_003;

const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const FIREFOX_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:128.0) Gecko/20100101 Firefox/128.0';
const desk = { ip: '::ffff:203.0.113.31', userAgent: CHROME_WINDOWS };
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
 * BE-25 (FE-15 §5–§7, §9) haqiqiy PostgreSQL da: kirishlar jurnali (parol, 2FA, SMS kod), faol sessiyalar (qurilma
 * oilasi refreshda o‘zgarmaydi), bittasini tugatish (access token ham `sid` bilan 401, boshqa qurilma ishlayveradi),
 * hammasini tugatish (`authVersion`+1), admin parolni tiklashi, ruxsatlar (o‘zi 403, admin→admin 403, 404) va audit,
 * kartadagi `block` (sabab bilan) va blokda sessiyalar bekor bo‘lishi.
 */
describeWithPostgres(
  'BE-25 FE-15 xodim sessiyalari va kirishlar (PostgreSQL)',
  () => {
    let schemaLock: Client | undefined;
    let ds: DataSource;
    let auth: AuthService;
    let security: UserSecurityService;
    let access: AdminUserAccessService;
    let twoFactor: TwoFactorService;
    let affiliate: AffiliateAuthService;
    const jwt = new JwtService({ secret: 'be25-fe15-secret' });
    const env: Record<string, string> = {
      JWT_SECRET: 'be25-fe15-secret',
      JWT_REFRESH_SECRET: 'be25-fe15-refresh',
      JWT_EXPIRES_IN: '1h',
      JWT_REFRESH_EXPIRES_IN: '7d',
      TWO_FACTOR_SECRET_KEY: 'be25-fe15-totp-key-0123456789',
      ADMIN_2FA: 'off',
      LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,97,99,33,88,77,95,98',
    };
    const config = {
      get: (k: string, fallback?: unknown) => env[k] ?? fallback,
      getOrThrow: (k: string) => env[k],
    } as unknown as ConfigService;
    const sms: Array<{ phone: string; code: string }> = [];
    let phoneSeq = 1000;
    const ids: Record<string, string> = {};
    const phones: Record<string, string> = {};

    async function user(key: string, role: Role, extra: Partial<User> = {}) {
      const repo = ds.getRepository(User);
      const saved = await repo.save(
        repo.create({
          name: key,
          phone: `+99890250${String(phoneSeq++).padStart(4, '0')}`,
          passwordHash: await bcrypt.hash('Secret123', 4),
          role,
          isActive: true,
          isBlocked: false,
          isDeleted: false,
          ...extra,
        }),
      );
      ids[key] = String(saved.id);
      phones[key] = saved.phone;
      return ids[key];
    }
    const login = (key: string, client?: unknown, password = 'Secret123') =>
      auth.login({ phone: phones[key], password, client } as never) as Promise<
        Tokens & { user: unknown }
      >;
    const sidOf = (token: string) => (jwt.decode(token) as { sid: string }).sid;
    const authVersionOf = async (key: string) =>
      (await ds.getRepository(User).findOneByOrFail({ id: ids[key] }))
        .authVersion;
    const authorize = async (key: string, token: string) => {
      const claims = jwt.decode(token) as {
        sub: string;
        role: Role;
        authVersion: number;
        sid?: string;
      };
      return access.authorizeToken(
        claims.sub,
        claims.role,
        claims.authVersion,
        claims.sid,
      );
    };
    const audits = (action: string, entityId: string) =>
      ds.query(
        `SELECT actor_id::text AS "actorId", meta FROM identity.activity_log
        WHERE action = $1 AND entity_id = $2 ORDER BY id`,
        [action, entityId],
      ) as Promise<Array<{ actorId: string; meta: Record<string, unknown> }>>;
    const attempts = (key: string) =>
      ds.query(
        `SELECT outcome, method FROM identity.login_attempt WHERE user_id = $1 ORDER BY id`,
        [ids[key]],
      ) as Promise<Array<{ outcome: string; method: string }>>;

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
      const gate = new TwoFactorGate(jwt, config);
      const notifications = {
        emit: (_p: string, data: { phone: string; code: string }) => {
          sms.push(data);
          return { subscribe: () => undefined };
        },
      };
      auth = new AuthService(
        ds.getRepository(User),
        ds.getRepository(AuthSession),
        jwt,
        config,
        ds,
        notifications as never,
        undefined,
        gate,
      );
      security = new UserSecurityService(ds);
      access = new AdminUserAccessService(ds, jwt);
      twoFactor = new TwoFactorService(ds, gate, auth, config);
      affiliate = new AffiliateAuthService(
        ds.getRepository(User),
        auth,
        new OtpGuardService(config),
        jwt,
        config,
        ds,
        notifications as never,
      );

      await user('Rahbar', Role.SUPERADMIN);
      await user('Admin Nodira', Role.ADMIN);
      await user('Admin Akmal', Role.ADMIN);
      // BE-94: operator bitta qurilmada ishlaydi — ko‘p qurilmali sessiyalar nazoratchi xodimda tekshiriladi
      await user('Operator Dilnoza', Role.SUPERVISOR);
      await user('Operator Sardor', Role.OPERATOR_LEAD);
      await user('Moliya Laylo', Role.FINANCE);
      await user('Sotuvchi Bobur', Role.AFFILIATE);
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

    it('kirishlar tarixi: parol xato, kirish — natija, usul, brauzer, tizim, IP; noma’lum raqam yozilmaydi; limit va 90 kun', async () => {
      const admin = ids['Admin Nodira'];
      expect(await statusOf(login('Operator Sardor', desk, 'Notogri123'))).toBe(
        401,
      );
      await login('Operator Sardor', desk);
      expect(
        await statusOf(
          auth.login({
            phone: '+998902509999',
            password: 'x',
            client: desk,
          } as never),
        ),
      ).toBe(401);

      const history = await security.logins(admin, ids['Operator Sardor'], 5);
      expect(history).toEqual([
        {
          at: expect.any(Date),
          outcome: LoginOutcome.SUCCESS,
          method: LoginMethod.PASSWORD,
          browser: 'Chrome',
          os: 'Windows',
          ip: '203.0.113.31', // IPv4-mapped `::ffff:` olib tashlangan
        },
        expect.objectContaining({
          outcome: LoginOutcome.WRONG_PASSWORD,
          method: LoginMethod.PASSWORD,
        }),
      ]);
      expect(
        await security.logins(admin, ids['Operator Sardor'], 1),
      ).toHaveLength(1);
      const [{ total }] = (await ds.query(
        `SELECT count(*)::int AS total FROM identity.login_attempt`,
      )) as Array<{ total: number }>;
      expect(total).toBe(2); // noma’lum raqam — jurnalda yo‘q

      // 90 kundan eski — ko‘rinmaydi va tozalashda o‘chadi
      await ds.query(
        `INSERT INTO identity.login_attempt (user_id, at, outcome, method)
       VALUES ($1, now() - interval '91 days', 'SUCCESS', 'PASSWORD')`,
        [ids['Operator Sardor']],
      );
      expect(
        await security.logins(admin, ids['Operator Sardor'], 50),
      ).toHaveLength(2);
      expect(await purgeLoginAttempts(ds)).toBe(1);

      // topilmagan foydalanuvchi — 404, admin bo‘lmagan amal bajaruvchi — 403
      expect(await statusOf(security.logins(admin, '999999', 5))).toBe(404);
      expect(
        await statusOf(
          security.logins(ids['Operator Dilnoza'], ids['Operator Sardor'], 5),
        ),
      ).toBe(403);
    });

    let deskTokens: Tokens;
    let phoneTokens: Tokens;

    it('faol sessiyalar: har qurilma bitta qator; refreshda ID va kirgan payt o‘zgarmaydi, IP va faollik yangilanadi', async () => {
      const admin = ids['Admin Nodira'];
      const operator = ids['Operator Dilnoza'];
      deskTokens = await login('Operator Dilnoza', desk);
      phoneTokens = await login('Operator Dilnoza', phone);
      const deskSid = sidOf(deskTokens.accessToken);

      const before = await security.sessions({ id: admin }, operator);
      expect(before).toHaveLength(2);
      expect(before.map((s) => s.id).sort()).toEqual(
        [deskSid, sidOf(phoneTokens.accessToken)].sort(),
      );
      const deskBefore = before.find((s) => s.id === deskSid)!;
      expect(deskBefore).toMatchObject({
        browser: 'Chrome',
        os: 'Windows',
        ip: '203.0.113.31',
        current: false,
      });

      await new Promise((r) => setTimeout(r, 20));
      deskTokens = await auth.refresh(deskTokens.refreshToken, {
        ip: '203.0.113.77',
        userAgent: CHROME_WINDOWS,
      });
      expect(sidOf(deskTokens.accessToken)).toBe(deskSid);
      const after = await security.sessions({ id: admin }, operator);
      expect(after).toHaveLength(2);
      const deskAfter = after.find((s) => s.id === deskSid)!;
      expect(new Date(deskAfter.createdAt).getTime()).toBe(
        new Date(deskBefore.createdAt).getTime(),
      );
      expect(new Date(deskAfter.lastSeenAt).getTime()).toBeGreaterThan(
        new Date(deskBefore.lastSeenAt).getTime(),
      );
      expect(deskAfter.ip).toBe('203.0.113.77');
      expect(after[0].id).toBe(deskSid); // oxirgi faollik bo‘yicha yangisi tepada

      // o‘z kartasi: joriy sessiya «shu qurilma»
      const own = await login('Admin Nodira', {
        ip: '192.0.2.44',
        userAgent: FIREFOX_MAC,
      });
      const ownSessions = await security.sessions(
        { id: admin, sid: sidOf(own.accessToken) },
        admin,
      );
      expect(ownSessions).toEqual([
        expect.objectContaining({
          browser: 'Firefox',
          os: 'macOS',
          current: true,
        }),
      ]);
    });

    it('bitta sessiyani tugatish: o‘sha qurilma keyingi so‘rovda 401, boshqasi ishlayveradi; o‘zi va admin→admin 403; audit', async () => {
      const admin = ids['Admin Nodira'];
      const operator = ids['Operator Dilnoza'];
      const deskSid = sidOf(deskTokens.accessToken);
      await expect(
        authorize('Operator Dilnoza', deskTokens.accessToken),
      ).resolves.toEqual({ authorized: true });

      await expect(
        security.endSession(admin, operator, deskSid.toUpperCase(), '10.0.0.1'),
      ).resolves.toEqual({ id: deskSid, revoked: true });
      expect(
        await statusOf(authorize('Operator Dilnoza', deskTokens.accessToken)),
      ).toBe(401);
      expect(await statusOf(auth.refresh(deskTokens.refreshToken))).toBe(401);
      // telefon — ishlayveradi (authVersion o‘zgarmadi)
      await expect(
        authorize('Operator Dilnoza', phoneTokens.accessToken),
      ).resolves.toEqual({ authorized: true });
      phoneTokens = await auth.refresh(phoneTokens.refreshToken, phone);
      expect(
        (await security.sessions({ id: admin }, operator)).map((s) => s.id),
      ).toEqual([sidOf(phoneTokens.accessToken)]);

      // qayta tugatish, begona va noto‘g‘ri ID — 404
      expect(
        await statusOf(security.endSession(admin, operator, deskSid)),
      ).toBe(404);
      expect(
        await statusOf(
          security.endSession(
            admin,
            operator,
            '9b1f0c2e-6d4a-4c8e-9f3b-2a7d5e1c4b60',
          ),
        ),
      ).toBe(404);
      expect(
        await statusOf(security.endSession(admin, operator, 'not-a-uuid')),
      ).toBe(404);
      // boshqa foydalanuvchining sessiya ID si bilan — 404
      const own = await login('Admin Nodira', desk);
      expect(
        await statusOf(
          security.endSession(admin, operator, sidOf(own.accessToken)),
        ),
      ).toBe(404);

      // o‘z sessiyasi — 403; admin boshqa admin sessiyasini — 403, superadmin — mumkin
      expect(
        await statusOf(
          security.endSession(admin, admin, sidOf(own.accessToken)),
        ),
      ).toBe(403);
      const akmal = await login('Admin Akmal', desk);
      expect(
        await statusOf(
          security.endSession(
            admin,
            ids['Admin Akmal'],
            sidOf(akmal.accessToken),
          ),
        ),
      ).toBe(403);
      await expect(
        security.endSession(
          ids['Rahbar'],
          ids['Admin Akmal'],
          sidOf(akmal.accessToken),
        ),
      ).resolves.toMatchObject({ revoked: true });

      expect(await audits('user.session.revoke', operator)).toEqual([
        {
          actorId: admin,
          meta: {
            all: false,
            sessionId: deskSid,
            session: 'Chrome · Windows',
            sessionIp: '203.0.113.77',
            ip: '10.0.0.1',
          },
        },
      ]);
    });

    it('hammasini tugatish: authVersion+1, hamma token 401, sessiyalar bo‘sh; o‘zi va admin→admin 403, topilmasa 404', async () => {
      const admin = ids['Admin Nodira'];
      const operator = ids['Operator Dilnoza'];
      const version = await authVersionOf('Operator Dilnoza');
      await expect(
        security.endAllSessions(admin, operator, '10.0.0.2'),
      ).resolves.toEqual({ revoked: true });
      expect(await authVersionOf('Operator Dilnoza')).toBe(version + 1);
      expect(
        await statusOf(authorize('Operator Dilnoza', phoneTokens.accessToken)),
      ).toBe(401);
      expect(await statusOf(auth.refresh(phoneTokens.refreshToken))).toBe(401);
      expect(await security.sessions({ id: admin }, operator)).toEqual([]);
      expect((await audits('user.session.revoke', operator)).at(-1)).toEqual({
        actorId: admin,
        meta: { all: true, count: 1, ip: '10.0.0.2' },
      });

      expect(await statusOf(security.endAllSessions(admin, admin))).toBe(403);
      expect(
        await statusOf(security.endAllSessions(admin, ids['Admin Akmal'])),
      ).toBe(403);
      expect(await statusOf(security.endAllSessions(admin, '999999'))).toBe(
        404,
      );
      expect(
        await statusOf(
          security.endAllSessions(ids['Operator Sardor'], operator),
        ),
      ).toBe(403);
    });

    it('parolni tiklash: vaqtinchalik parol (SHOW va SMS — kanal yo‘q, smsSent false), eski parol va sessiyalar bekor; ruxsatlar; audit parolsiz', async () => {
      const admin = ids['Admin Nodira'];
      const operator = ids['Operator Dilnoza'];
      const old = await login('Operator Dilnoza', desk);
      const version = await authVersionOf('Operator Dilnoza');

      const shown = await security.resetPassword(
        admin,
        operator,
        PasswordDelivery.SHOW,
        '10.0.0.3',
      );
      expect(shown).toEqual({
        temporaryPassword: expect.stringMatching(/^[A-Za-z0-9_-]{16}$/),
        smsSent: false,
      });
      expect(await authVersionOf('Operator Dilnoza')).toBe(version + 1);
      expect(await statusOf(auth.refresh(old.refreshToken))).toBe(401);
      expect(
        await statusOf(authorize('Operator Dilnoza', old.accessToken)),
      ).toBe(401);
      expect(await statusOf(login('Operator Dilnoza', desk))).toBe(401);
      await expect(
        login('Operator Dilnoza', desk, shown.temporaryPassword!),
      ).resolves.toHaveProperty('accessToken');

      // SMS: parol kanali yo‘q — parol javobda, smsSent false (frontend bir marta ko‘rsatadi)
      const viaSms = await security.resetPassword(
        admin,
        operator,
        PasswordDelivery.SMS,
      );
      expect(viaSms.temporaryPassword).toEqual(expect.any(String));
      expect(viaSms.temporaryPassword).not.toBe(shown.temporaryPassword);
      expect(viaSms.smsSent).toBe(false);

      const logs = await audits('user.password.reset', operator);
      expect(logs.map((l) => l.meta)).toEqual([
        {
          delivery: 'SHOW',
          smsSent: false,
          sessionsRevoked: 1,
          ip: '10.0.0.3',
        },
        { delivery: 'SMS', smsSent: false, sessionsRevoked: 1, ip: null },
      ]);
      expect(JSON.stringify(logs)).not.toContain(shown.temporaryPassword);

      // o‘zi — 403; admin → admin — 403, superadmin — mumkin; sotuvchi (SMS bilan kiradi) — 409; topilmasa — 404
      expect(
        await statusOf(
          security.resetPassword(admin, admin, PasswordDelivery.SHOW),
        ),
      ).toBe(403);
      expect(
        await statusOf(
          security.resetPassword(
            admin,
            ids['Admin Akmal'],
            PasswordDelivery.SHOW,
          ),
        ),
      ).toBe(403);
      await expect(
        security.resetPassword(
          ids['Rahbar'],
          ids['Admin Akmal'],
          PasswordDelivery.SHOW,
        ),
      ).resolves.toHaveProperty('temporaryPassword');
      expect(
        await statusOf(
          security.resetPassword(
            admin,
            ids['Sotuvchi Bobur'],
            PasswordDelivery.SHOW,
          ),
        ),
      ).toBe(409);
      expect(
        await statusOf(
          security.resetPassword(admin, '999999', PasswordDelivery.SHOW),
        ),
      ).toBe(404);
    });

    it('blok: sessiyalar bekor (blokdan chiqqach ham eski refresh ishlamaydi), kartada sabab, kirish urinishi BLOCKED', async () => {
      const admin = ids['Admin Nodira'];
      const sardor = ids['Operator Sardor'];
      const before = await login('Operator Sardor', desk);

      await auth.setBlocked(admin, sardor, true);
      // gateway `identity.audit.log` (BE-55: sabab `meta.reason`)
      await ds.query(
        `INSERT INTO identity.activity_log (actor_id, action, entity_type, entity_id, meta)
       VALUES ($1, 'user.block', 'User', $2, $3)`,
        [admin, sardor, { reason: 'Mijozga qo‘pollik', ip: '10.0.0.4' }],
      );
      expect(await statusOf(auth.refresh(before.refreshToken))).toBe(401);
      expect(await statusOf(login('Operator Sardor', desk))).toBe(401);
      expect((await attempts('Operator Sardor')).at(-1)).toEqual({
        outcome: LoginOutcome.BLOCKED,
        method: LoginMethod.PASSWORD,
      });

      const card = await auth.adminGetUser(sardor);
      expect(card.block).toEqual({
        at: expect.any(Date),
        by: 'Admin Nodira',
        reason: 'Mijozga qo‘pollik',
      });
      const list = await auth.adminListUsers({ blocked: true });
      expect(list.items.find((u) => String(u.id) === sardor)?.block).toEqual(
        card.block,
      );
      // bloklanmagan — null
      expect(
        (await auth.adminGetUser(ids['Operator Dilnoza'])).block,
      ).toBeNull();

      await auth.setBlocked(admin, sardor, false);
      await ds.query(
        `INSERT INTO identity.activity_log (actor_id, action, entity_type, entity_id, meta)
       VALUES ($1, 'user.unblock', 'User', $2, '{}')`,
        [admin, sardor],
      );
      expect((await auth.adminGetUser(sardor)).block).toBeNull();
      expect(await statusOf(auth.refresh(before.refreshToken))).toBe(401);

      // audit yozuvi yo‘q (eski) blok — maydonlar null
      await auth.setBlocked(admin, ids['Operator Dilnoza'], true);
      expect((await auth.adminGetUser(ids['Operator Dilnoza'])).block).toEqual({
        at: null,
        by: null,
        reason: null,
      });
      await auth.setBlocked(admin, ids['Operator Dilnoza'], false);
    });

    it('2FA kirish: kod va tiklash kodi jurnalda (PASSWORD_CODE, RECOVERY_CODE), sessiyaga qurilma yoziladi', async () => {
      env.ADMIN_2FA = 'on';
      try {
        const first = (await login(
          'Moliya Laylo',
          desk,
        )) as unknown as TwoFactorChallenge;
        const { secret } = await twoFactor.setup(first.challengeToken);
        expect(
          await statusOf(
            twoFactor.enable(first.challengeToken, '000000', desk),
          ),
        ).toBe(401);
        const enabled = await twoFactor.enable(
          first.challengeToken,
          totpAt(secret, totpStep()),
          desk,
        );
        const second = (await login(
          'Moliya Laylo',
          phone,
        )) as unknown as TwoFactorChallenge;
        expect(
          await statusOf(
            twoFactor.verify(
              second.challengeToken,
              undefined,
              'NOTOGRI000',
              phone,
            ),
          ),
        ).toBe(401);
        await twoFactor.verify(
          second.challengeToken,
          undefined,
          enabled.recoveryCodes[0],
          phone,
        );

        expect(await attempts('Moliya Laylo')).toEqual([
          { outcome: 'WRONG_CODE', method: 'PASSWORD_CODE' },
          { outcome: 'SUCCESS', method: 'PASSWORD_CODE' },
          { outcome: 'WRONG_CODE', method: 'RECOVERY_CODE' },
          { outcome: 'SUCCESS', method: 'RECOVERY_CODE' },
        ]);
        const sessions = await security.sessions(
          { id: ids['Admin Nodira'] },
          ids['Moliya Laylo'],
        );
        expect(sessions.map((s) => `${s.browser} · ${s.os}`)).toEqual([
          'Safari · iPhone',
          'Chrome · Windows',
        ]);
      } finally {
        env.ADMIN_2FA = 'off';
      }
    });

    it('SMS kod bilan kirish (sotuvchi): noto‘g‘ri kod WRONG_CODE, kirish SUCCESS — usul SMS', async () => {
      const phoneNo = phones['Sotuvchi Bobur'];
      await affiliate.sendOtp({ phone: phoneNo, purpose: OtpPurpose.LOGIN });
      const code = [...sms].reverse().find((s) => s.phone === phoneNo)!.code;
      const wrong = code === '000000' ? '111111' : '000000';
      expect(
        await statusOf(
          affiliate.verifyOtp({
            phone: phoneNo,
            purpose: OtpPurpose.LOGIN,
            code: wrong,
            client: phone,
          } as never),
        ),
      ).toBe(400);
      await expect(
        affiliate.verifyOtp({
          phone: phoneNo,
          purpose: OtpPurpose.LOGIN,
          code,
          client: phone,
        } as never),
      ).resolves.toHaveProperty('accessToken');
      expect(await attempts('Sotuvchi Bobur')).toEqual([
        { outcome: 'WRONG_CODE', method: 'SMS' },
        { outcome: 'SUCCESS', method: 'SMS' },
      ]);
      const [session] = await security.sessions(
        { id: ids['Admin Nodira'] },
        ids['Sotuvchi Bobur'],
      );
      expect(session).toMatchObject({
        browser: 'Safari',
        os: 'iPhone',
        ip: '198.51.100.58',
      });
    });
  },
);
