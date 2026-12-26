import { HttpException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource, QueryFailedError } from 'typeorm';
import {
  ACCOUNT_OTP_PURPOSE,
  bankChangeOtpPurpose,
  ActivityLog,
  BANK_CHANGE_AFTER_PHONE_COOLDOWN_HOURS,
  OtpPurpose,
  PHONE_CHANGE_HOURLY_CAP,
  PHONE_CHANGE_MESSAGES,
  Role,
  WHOLESALER_CHANGE_MESSAGES,
} from '@app/common';
import { AuthSession } from '../entities/auth-session.entity';
import { User } from '../entities/user.entity';
import { AuthService } from '../auth/auth.service';
import { IDENTITY_DB } from '../database';
import { AffiliateAuthService } from '../affiliate-auth/affiliate-auth.service';
import { OtpGuardService } from '../affiliate-auth/otp-guard.service';
import {
  ACCOUNT_OTP_PURPOSE_MESSAGE,
  ACCOUNT_OTP_WHOLESALER_ONLY_MESSAGE,
  AccountChangeService,
  PHONE_CHANGE_WHOLESALER_ONLY_MESSAGE,
} from './account-change.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** affiliate-auth.integration.spec.ts dagi bilan bir xil: identity sxemasini DROP/CREATE qiladigan spec’lar ketma-ket. */
const IDENTITY_SCHEMA_TEST_LOCK = 2_304_003;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/** Xato javobi: status, errorCode, xabar, qo‘shimcha maydonlar va maydon xatolari. */
async function errorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    const body = error.getResponse() as Record<string, any>;
    return {
      status: error.getStatus(),
      message: typeof body === 'string' ? body : body.message,
      errorCode: body.errorCode,
      extra: body.extra,
      details: body.details,
    };
  }
  throw new Error('xato kutilgan edi');
}

/** SQL xatosi kodi (CHECK — 23514, UNIQUE — 23505). */
async function sqlErrorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return ((error as QueryFailedError).driverError as { code?: string })?.code;
  }
  throw new Error('SQL xatosi kutilgan edi');
}

/**
 * BE-25 13-tur (FE-23 §10): optovik kirish raqamini almashtirish — haqiqiy PostgreSQL (`phone_change_request`, OTP
 * jadvallari, sessiyalar). Kod yangi raqamga, foydalanuvchiga bog‘langan (`PC:<userId>`). Bank hisobi kodi
 * (`BANK_CHANGE`) — kirish raqamiga, raqam almashtirilgandan keyin 72 soat berilmaydi.
 */
describeWithPostgres(
  'BE-25 13-tur: kirish raqamini almashtirish (PostgreSQL)',
  () => {
    let ds: DataSource;
    let schemaLock: Client | undefined;
    let svc: AccountChangeService;
    let auth: AuthService;
    let affiliate: AffiliateAuthService;
    const events: Array<{ pattern: string; data: any }> = [];
    const config = new ConfigService({
      JWT_SECRET: 'be25-r13-test-secret',
      JWT_REFRESH_SECRET: 'be25-r13-test-refresh',
      LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,97,99,33,88,77,95,98',
    });
    let seq = 0;
    /** Har test o‘z raqamlari bilan (bitta sxema). */
    const nextPhone = () => `+99893${String(1_000_000 + ++seq).slice(-7)}`;

    const codes = (phone: string) =>
      events.filter(
        (e) =>
          e.pattern === 'auth.verification-code.requested' &&
          e.data.phone === phone,
      );
    const lastCode = (phone: string): string => codes(phone).at(-1)!.data.code;
    const wrongCode = (code: string) =>
      String(((Number(code) - 100_000 + 1) % 900_000) + 100_000);

    const createUser = async (
      role: Role = Role.WHOLESALER,
      extra: { blocked?: boolean; active?: boolean; deleted?: boolean } = {},
    ) => {
      const phone = nextPhone();
      const [row] = (await ds.query(
        `INSERT INTO identity.users (role, name, phone, password_hash, is_active, is_blocked, is_deleted)
       VALUES ($1, 'Optovik', $2, 'x', $3, $4, $5) RETURNING id::text AS id`,
        [
          role,
          phone,
          extra.active ?? true,
          extra.blocked ?? false,
          extra.deleted ?? false,
        ],
      )) as Array<{ id: string }>;
      return { id: row.id, phone };
    };
    const userRow = async (id: string) =>
      (
        (await ds.query(
          `SELECT phone, auth_version AS "authVersion", phone_verified_at AS "verifiedAt"
           FROM identity.users WHERE id = $1`,
          [id],
        )) as Array<{
          phone: string;
          authVersion: number;
          verifiedAt: Date | null;
        }>
      )[0];
    const requestRows = async (userId: string) =>
      (await ds.query(
        `SELECT id::text AS id, new_phone AS "newPhone", old_phone AS "oldPhone", status,
              confirmed_at AS "confirmedAt", cancelled_at AS "cancelledAt", expires_at AS "expiresAt"
         FROM identity.phone_change_request WHERE user_id = $1 ORDER BY id`,
        [userId],
      )) as Array<{
        id: string;
        newPhone: string;
        oldPhone: string | null;
        status: string;
        confirmedAt: Date | null;
        cancelledAt: Date | null;
        expiresAt: Date;
      }>;
    const failedCount = async (phone: string, purpose: string) =>
      (
        (await ds.query(
          `SELECT failed_count AS n FROM identity.otp_state WHERE phone = $1 AND purpose = $2`,
          [phone, purpose],
        )) as Array<{ n: number }>
      )[0]?.n ?? 0;

    beforeAll(async () => {
      if (!new URL(testDatabaseUrl!).pathname.toLowerCase().includes('test'))
        throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
      schemaLock = new Client({ connectionString: testDatabaseUrl });
      await schemaLock.connect();
      await schemaLock.query('SELECT pg_advisory_lock($1)', [
        IDENTITY_SCHEMA_TEST_LOCK,
      ]);
      const admin = new Client({ connectionString: testDatabaseUrl });
      await admin.connect();
      await admin.query('DROP SCHEMA IF EXISTS identity CASCADE');
      await admin.query('CREATE SCHEMA identity');
      await admin.end();
      ds = await new DataSource({
        type: 'postgres',
        url: testDatabaseUrl,
        schema: 'identity',
        entities: [User, AuthSession, ActivityLog],
        migrations: IDENTITY_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
      const jwt = new JwtService({ secret: 'be25-r13-test-secret' });
      const notifications = {
        emit: (pattern: string, data: unknown) => {
          events.push({ pattern, data });
          return of(undefined);
        },
      };
      const otp = new OtpGuardService(config);
      auth = new AuthService(
        ds.getRepository(User),
        ds.getRepository(AuthSession),
        jwt,
        config,
        ds,
        notifications as never,
        otp,
      );
      affiliate = new AffiliateAuthService(
        ds.getRepository(User),
        auth,
        otp,
        jwt,
        config,
        ds,
        notifications as never,
      );
      svc = new AccountChangeService(ds, otp, config, notifications as never);
    }, 120_000);

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS identity CASCADE');
        await ds.destroy();
      }
      if (schemaLock) {
        await schemaLock.query('SELECT pg_advisory_unlock($1)', [
          IDENTITY_SCHEMA_TEST_LOCK,
        ]);
        await schemaLock.end();
      }
    });

    it('migratsiya: CHECK lar NULL ga chidamli, foydalanuvchida bitta kutayotgan so‘rov', async () => {
      const user = await createUser();
      const insert = (columns: string, values: string) =>
        ds.query(
          `INSERT INTO identity.phone_change_request (user_id, expires_at, ${columns})
         VALUES ($1, now() + interval '5 minutes', ${values})`,
          [user.id],
        );
      // tasdiqlangan — eski raqam va vaqt majburiy; eski raqam yangisiga teng bo‘lmaydi
      await expect(
        sqlErrorOf(
          insert(
            'new_phone, status, confirmed_at',
            `'+998931112233', 'CONFIRMED', now()`,
          ),
        ),
      ).resolves.toBe('23514');
      await expect(
        sqlErrorOf(
          insert(
            'new_phone, status, old_phone',
            `'+998931112233', 'CONFIRMED', '+998931112200'`,
          ),
        ),
      ).resolves.toBe('23514');
      await expect(
        sqlErrorOf(
          insert(
            'new_phone, status, old_phone, confirmed_at',
            `'+998931112233', 'CONFIRMED', '+998931112233', now()`,
          ),
        ),
      ).resolves.toBe('23514');
      // kutayotgan so‘rovda tasdiq vaqti bo‘lmaydi; bekor qilinganda vaqt majburiy
      await expect(
        sqlErrorOf(
          insert(
            'new_phone, status, confirmed_at',
            `'+998931112233', 'AWAITING_CODE', now()`,
          ),
        ),
      ).resolves.toBe('23514');
      await expect(
        sqlErrorOf(insert('new_phone, status', `'+998931112233', 'CANCELLED'`)),
      ).resolves.toBe('23514');
      // noma’lum holat va noto‘g‘ri raqam
      await expect(
        sqlErrorOf(insert('new_phone, status', `'+998931112233', 'PENDING'`)),
      ).resolves.toBe('23514');
      await expect(
        sqlErrorOf(
          insert('new_phone, status', `'998931112233', 'AWAITING_CODE'`),
        ),
      ).resolves.toBe('23514');
      await insert('new_phone, status', `'+998931112233', 'AWAITING_CODE'`);
      await expect(
        sqlErrorOf(
          insert('new_phone, status', `'+998931112244', 'AWAITING_CODE'`),
        ),
      ).resolves.toBe('23505');
      await ds.query(
        `DELETE FROM identity.phone_change_request WHERE user_id = $1`,
        [user.id],
      );
    });

    it('so‘rov: kod YANGI raqamga (maqsad PHONE_CHANGE), bazada foydalanuvchiga bog‘langan; muddat kod bilan bir xil', async () => {
      const user = await createUser();
      const target = nextPhone();
      const before = Date.now();
      const challenge = await svc.requestPhoneChange({
        userId: user.id,
        phone: target,
      });
      expect(Object.keys(challenge).sort()).toEqual([
        'expiresAt',
        'requestId',
        'sentTo',
      ]);
      expect(challenge.sentTo).toBe(target);
      expect(challenge.requestId).toMatch(/^[1-9]\d*$/);
      const ttl = Date.parse(challenge.expiresAt) - before;
      expect(ttl).toBeGreaterThan(290_000);
      expect(ttl).toBeLessThanOrEqual(305_000);
      // SMS — faqat yangi raqamga, eski raqamga kod yo‘q
      expect(codes(target).map((e) => e.data.purpose)).toEqual([
        'PHONE_CHANGE',
      ]);
      expect(lastCode(target)).toMatch(/^\d{6}$/);
      expect(codes(user.phone)).toEqual([]);
      const [stored] = (await ds.query(
        `SELECT purpose, expires_at AS "expiresAt", code_hash AS "codeHash"
         FROM identity.verification_code WHERE phone = $1`,
        [target],
      )) as Array<{ purpose: string; expiresAt: Date; codeHash: string }>;
      expect(stored.purpose).toBe(`PC:${user.id}`);
      expect(stored.codeHash).not.toBe(lastCode(target));
      const [row] = await requestRows(user.id);
      expect(row).toMatchObject({
        id: challenge.requestId,
        newPhone: target,
        oldPhone: null,
        status: 'AWAITING_CODE',
      });
      // so‘rov muddati — kodnikiga aynan teng (frontend teskari sanog‘i shundan)
      expect(new Date(row.expiresAt).getTime()).toBe(
        new Date(stored.expiresAt).getTime(),
      );
      expect(challenge.expiresAt).toBe(
        new Date(stored.expiresAt).toISOString(),
      );
      // kirish raqami so‘rov bilan o‘zgarmaydi
      expect((await userRow(user.id)).phone).toBe(user.phone);
    });

    it('so‘rov: format, operator, hozirgi raqam — 400 details[phone]; boshqa hisobniki (o‘chirilgani ham) — 409; qator yozilmaydi', async () => {
      const user = await createUser();
      const other = await createUser(Role.AFFILIATE);
      const deleted = await createUser(Role.WHOLESALER, { deleted: true });
      for (const phone of [
        '+99893123',
        '998931234567',
        '',
        '+998 93 123 45 67',
      ])
        await expect(
          errorOf(svc.requestPhoneChange({ userId: user.id, phone })),
        ).resolves.toMatchObject({
          status: 400,
          message: PHONE_CHANGE_MESSAGES.FORMAT,
          details: [{ field: 'phone', error: PHONE_CHANGE_MESSAGES.FORMAT }],
        });
      await expect(
        errorOf(
          svc.requestPhoneChange({ userId: user.id, phone: '+998111234567' }),
        ),
      ).resolves.toMatchObject({
        status: 400,
        errorCode: 'PHONE_OPERATOR_INVALID',
        details: [{ field: 'phone' }],
      });
      await expect(
        errorOf(svc.requestPhoneChange({ userId: user.id, phone: user.phone })),
      ).resolves.toMatchObject({
        status: 400,
        message: PHONE_CHANGE_MESSAGES.SAME,
        details: [{ field: 'phone', error: PHONE_CHANGE_MESSAGES.SAME }],
      });
      for (const taken of [other.phone, deleted.phone])
        await expect(
          errorOf(svc.requestPhoneChange({ userId: user.id, phone: taken })),
        ).resolves.toMatchObject({
          status: 409,
          errorCode: 'PHONE_ALREADY_REGISTERED',
          message: PHONE_CHANGE_MESSAGES.TAKEN,
        });
      expect(await requestRows(user.id)).toEqual([]);
      expect(codes(other.phone)).toEqual([]);
    });

    it('so‘rov: optovik bo‘lmagan, bloklangan, faol emas yoki noto‘g‘ri foydalanuvchi — 403, kod yuborilmaydi', async () => {
      const target = nextPhone();
      const affiliateUser = await createUser(Role.AFFILIATE);
      await expect(
        errorOf(
          svc.requestPhoneChange({ userId: affiliateUser.id, phone: target }),
        ),
      ).resolves.toMatchObject({
        status: 403,
        message: PHONE_CHANGE_WHOLESALER_ONLY_MESSAGE,
      });
      for (const extra of [{ blocked: true }, { active: false }]) {
        const user = await createUser(Role.WHOLESALER, extra);
        await expect(
          errorOf(svc.requestPhoneChange({ userId: user.id, phone: target })),
        ).resolves.toMatchObject({ status: 403, message: 'Hisob faol emas' });
      }
      for (const userId of ['abc', '0', '9999999999999999999', '424242'])
        await expect(
          errorOf(svc.requestPhoneChange({ userId, phone: target })),
        ).resolves.toMatchObject({ status: 403 });
      expect(codes(target)).toEqual([]);
    });

    it('qayta so‘rov: eski so‘rov bekor (`CANCELLED`) va uning kodi ishlamaydi — boshqa raqamga so‘ralgan bo‘lsa ham', async () => {
      const user = await createUser();
      const first = nextPhone();
      const second = nextPhone();
      const a = await svc.requestPhoneChange({ userId: user.id, phone: first });
      const firstCode = lastCode(first);
      const b = await svc.requestPhoneChange({
        userId: user.id,
        phone: second,
      });
      const rows = await requestRows(user.id);
      expect(rows.map((r) => [r.id, r.status])).toEqual([
        [a.requestId, 'CANCELLED'],
        [b.requestId, 'AWAITING_CODE'],
      ]);
      expect(rows[0].cancelledAt).not.toBeNull();
      // eski so‘rov — 410; uning kodi ham bekor (bazada ishlatilgan deb belgilangan)
      await expect(
        errorOf(
          svc.confirmPhoneChange({
            userId: user.id,
            requestId: a.requestId,
            code: firstCode,
          }),
        ),
      ).resolves.toMatchObject({ status: 410, errorCode: 'OTP_EXPIRED' });
      const [revoked] = (await ds.query(
        `SELECT count(*)::int AS n FROM identity.verification_code
        WHERE phone = $1 AND purpose = $2 AND used_at IS NULL`,
        [first, `PC:${user.id}`],
      )) as Array<{ n: number }>;
      expect(revoked.n).toBe(0);
      // shu raqamga qayta so‘ralsa — oldingi kod bekor, yangisi ishlaydi
      const c = await svc.requestPhoneChange({
        userId: user.id,
        phone: second,
      });
      const stale = codes(second).at(-2)!.data.code;
      const fresh = lastCode(second);
      if (stale !== fresh)
        await expect(
          errorOf(
            svc.confirmPhoneChange({
              userId: user.id,
              requestId: c.requestId,
              code: stale,
            }),
          ),
        ).resolves.toMatchObject({ status: 400, errorCode: 'OTP_INVALID' });
      await expect(
        svc.confirmPhoneChange({
          userId: user.id,
          requestId: c.requestId,
          code: fresh,
        }),
      ).resolves.toEqual({ phone: second, previousPhone: user.phone });
    });

    it('bir vaqtda ikki so‘rov (bir foydalanuvchi) — ikkalasi ham 201, oxirida bitta kutayotgan so‘rov', async () => {
      const user = await createUser();
      const results = await Promise.all([
        svc.requestPhoneChange({ userId: user.id, phone: nextPhone() }),
        svc.requestPhoneChange({ userId: user.id, phone: nextPhone() }),
      ]);
      expect(results).toHaveLength(2);
      const rows = await requestRows(user.id);
      expect(rows.map((r) => r.status).sort()).toEqual([
        'AWAITING_CODE',
        'CANCELLED',
      ]);
    });

    it(`soatlik chegara: ${PHONE_CHANGE_HOURLY_CAP} tadan keyin — 429 RATE_LIMITED (har qanday holatdagi so‘rov sanaladi)`, async () => {
      const user = await createUser();
      for (let i = 0; i < PHONE_CHANGE_HOURLY_CAP; i += 1)
        await svc.requestPhoneChange({ userId: user.id, phone: nextPhone() });
      const target = nextPhone();
      await expect(
        errorOf(svc.requestPhoneChange({ userId: user.id, phone: target })),
      ).resolves.toMatchObject({ status: 429, errorCode: 'RATE_LIMITED' });
      expect(codes(target)).toEqual([]);
      // bir soatdan eski so‘rovlar sanalmaydi
      await ds.query(
        `UPDATE identity.phone_change_request SET created_at = now() - interval '61 minutes' WHERE user_id = $1`,
        [user.id],
      );
      await expect(
        svc.requestPhoneChange({ userId: user.id, phone: target }),
      ).resolves.toMatchObject({ sentTo: target });
    });

    it('noto‘g‘ri kod — 400 attemptsLeft (hisob saqlanadi), 3-xato — 423; blokda yangi so‘rov ham 423 va hech narsa yozilmaydi', async () => {
      const user = await createUser();
      const target = nextPhone();
      const { requestId } = await svc.requestPhoneChange({
        userId: user.id,
        phone: target,
      });
      const bad = wrongCode(lastCode(target));
      const purpose = `PC:${user.id}`;
      await expect(
        errorOf(
          svc.confirmPhoneChange({ userId: user.id, requestId, code: bad }),
        ),
      ).resolves.toMatchObject({
        status: 400,
        errorCode: 'OTP_INVALID',
        extra: { attemptsLeft: 2 },
      });
      expect(await failedCount(target, purpose)).toBe(1);
      await expect(
        errorOf(
          svc.confirmPhoneChange({ userId: user.id, requestId, code: bad }),
        ),
      ).resolves.toMatchObject({ status: 400, extra: { attemptsLeft: 1 } });
      await expect(
        errorOf(
          svc.confirmPhoneChange({ userId: user.id, requestId, code: bad }),
        ),
      ).resolves.toMatchObject({ status: 423, errorCode: 'OTP_BLOCKED' });
      // blokda to‘g‘ri kod ham, yangi so‘rov ham — 423; so‘rov qatori qo‘shilmaydi
      await expect(
        errorOf(
          svc.confirmPhoneChange({
            userId: user.id,
            requestId,
            code: lastCode(target),
          }),
        ),
      ).resolves.toMatchObject({ status: 423 });
      const sentBefore = codes(target).length;
      await expect(
        errorOf(svc.requestPhoneChange({ userId: user.id, phone: target })),
      ).resolves.toMatchObject({ status: 423, errorCode: 'OTP_BLOCKED' });
      expect(codes(target)).toHaveLength(sentBefore);
      expect((await requestRows(user.id)).map((r) => r.status)).toEqual([
        'AWAITING_CODE',
      ]);
      // blok shu raqam va shu foydalanuvchiga: boshqa raqamga so‘rash mumkin
      await expect(
        svc.requestPhoneChange({ userId: user.id, phone: nextPhone() }),
      ).resolves.toMatchObject({ requestId: expect.any(String) });
      expect((await userRow(user.id)).phone).toBe(user.phone);
    });

    it('muddati o‘tgan — 410 (so‘rov ham, faqat kod ham); boshqaning, noma’lum va noto‘g‘ri ID — 404 (500 emas)', async () => {
      const user = await createUser();
      const stranger = await createUser();
      const target = nextPhone();
      const { requestId } = await svc.requestPhoneChange({
        userId: user.id,
        phone: target,
      });
      const code = lastCode(target);
      for (const id of [
        '9999999999999999999',
        'abc',
        '0',
        '-1',
        ' 1',
        '999999999',
      ])
        await expect(
          errorOf(
            svc.confirmPhoneChange({ userId: user.id, requestId: id, code }),
          ),
        ).resolves.toMatchObject({ status: 404, message: 'So‘rov topilmadi' });
      // boshqa foydalanuvchining so‘rovi — borligi oshkor qilinmaydi
      await expect(
        errorOf(
          svc.confirmPhoneChange({ userId: stranger.id, requestId, code }),
        ),
      ).resolves.toMatchObject({ status: 404 });
      // faqat kod muddati o‘tgan
      await ds.query(
        `UPDATE identity.verification_code SET expires_at = now() - interval '1 second' WHERE phone = $1`,
        [target],
      );
      await expect(
        errorOf(svc.confirmPhoneChange({ userId: user.id, requestId, code })),
      ).resolves.toMatchObject({ status: 410, errorCode: 'OTP_EXPIRED' });
      // so‘rov muddati o‘tgan
      await ds.query(
        `UPDATE identity.phone_change_request SET expires_at = now() - interval '1 second' WHERE id = $1`,
        [requestId],
      );
      await expect(
        errorOf(svc.confirmPhoneChange({ userId: user.id, requestId, code })),
      ).resolves.toMatchObject({ status: 410, errorCode: 'OTP_EXPIRED' });
      expect((await userRow(user.id)).phone).toBe(user.phone);
    });

    it('tasdiq: raqam almashadi, auth_version +1, hamma sessiyalar yopiladi, hodisa (eski raqam, yangisining oxiri); takror — 409', async () => {
      const user = await createUser();
      const target = nextPhone();
      const entity = await ds
        .getRepository(User)
        .findOneByOrFail({ id: user.id });
      const first = await auth.buildAuthResult(entity);
      await auth.buildAuthResult(entity);
      const before = await userRow(user.id);
      const { requestId } = await svc.requestPhoneChange({
        userId: user.id,
        phone: target,
      });
      const code = lastCode(target);
      events.length = 0;
      await expect(
        svc.confirmPhoneChange({ userId: user.id, requestId, code }),
      ).resolves.toEqual({ phone: target, previousPhone: user.phone });
      const after = await userRow(user.id);
      expect(after.phone).toBe(target);
      expect(after.authVersion).toBe(before.authVersion + 1);
      expect(after.verifiedAt).not.toBeNull();
      const [sessions] = (await ds.query(
        `SELECT count(*)::int AS total, count(revoked_at)::int AS revoked
         FROM identity.auth_session WHERE user_id = $1`,
        [user.id],
      )) as Array<{ total: number; revoked: number }>;
      expect(sessions).toEqual({ total: 2, revoked: 2 });
      // eski refresh token bilan yangilab bo‘lmaydi
      await expect(auth.refresh(first.refreshToken)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      const [row] = await requestRows(user.id);
      expect(row).toMatchObject({
        status: 'CONFIRMED',
        oldPhone: user.phone,
        newPhone: target,
      });
      expect(row.confirmedAt).not.toBeNull();
      const changed = events.filter(
        (e) => e.pattern === 'identity.phone.changed',
      );
      expect(changed).toHaveLength(1);
      expect(changed[0].data).toEqual({
        // BE-68: outbox orqali, eventId bilan
        eventId: `phone-change:${requestId}`,
        requestId,
        userId: user.id,
        oldPhone: user.phone,
        newPhoneTail: target.slice(-2),
        changedAt: new Date(row.confirmedAt!).toISOString(),
      });
      // yangi raqam to‘liq hodisaga yozilmaydi
      expect(JSON.stringify(changed[0].data)).not.toContain(target);
      // takror (ichki chaqiruv; gatewayda token o‘lgan — 401)
      await expect(
        errorOf(svc.confirmPhoneChange({ userId: user.id, requestId, code })),
      ).resolves.toMatchObject({
        status: 409,
        errorCode: 'CHANGE_REQUEST_CLOSED',
        message: PHONE_CHANGE_MESSAGES.CONFIRMED,
      });
      // eski raqam bilan SMS kirish yo‘q, yangisi bilan — bor
      await expect(
        errorOf(
          affiliate.sendOtp({ phone: user.phone, purpose: OtpPurpose.LOGIN }),
        ),
      ).resolves.toMatchObject({ status: 404, errorCode: 'ACCOUNT_NOT_FOUND' });
      await affiliate.sendOtp({ phone: target, purpose: OtpPurpose.LOGIN });
      const login = await affiliate.verifyOtp({
        phone: target,
        purpose: OtpPurpose.LOGIN,
        code: lastCode(target),
      });
      expect((login as { user: { id: string } }).user.id).toBe(user.id);
    });

    it('raqam so‘rov va tasdiq orasida band bo‘ldi — 409, kod ishlatilmaydi va xato hisobi o‘zgarmaydi', async () => {
      const user = await createUser();
      const target = nextPhone();
      const { requestId } = await svc.requestPhoneChange({
        userId: user.id,
        phone: target,
      });
      const code = lastCode(target);
      const [squatter] = (await ds.query(
        `INSERT INTO identity.users (role, name, phone, password_hash, is_active)
       VALUES ('AFFILIATE', 'Boshqa', $1, 'x', TRUE) RETURNING id::text AS id`,
        [target],
      )) as Array<{ id: string }>;
      await expect(
        errorOf(svc.confirmPhoneChange({ userId: user.id, requestId, code })),
      ).resolves.toMatchObject({
        status: 409,
        errorCode: 'PHONE_ALREADY_REGISTERED',
      });
      const [unused] = (await ds.query(
        `SELECT count(*)::int AS n FROM identity.verification_code
        WHERE phone = $1 AND purpose = $2 AND used_at IS NULL`,
        [target, `PC:${user.id}`],
      )) as Array<{ n: number }>;
      expect(unused.n).toBe(1);
      expect(await failedCount(target, `PC:${user.id}`)).toBe(0);
      expect((await userRow(user.id)).phone).toBe(user.phone);
      // raqam bo‘shasa — o‘sha kod bilan tasdiqlanadi
      await ds.query(`UPDATE identity.users SET phone = $2 WHERE id = $1`, [
        squatter.id,
        nextPhone(),
      ]);
      await expect(
        svc.confirmPhoneChange({ userId: user.id, requestId, code }),
      ).resolves.toEqual({ phone: target, previousPhone: user.phone });
    });

    it('ikki foydalanuvchi bir xil yangi raqamni so‘raydi: kodlar, xato hisobi va blok alohida; biri olgach ikkinchisi — 409', async () => {
      const a = await createUser();
      const b = await createUser();
      const target = nextPhone();
      const reqA = await svc.requestPhoneChange({
        userId: a.id,
        phone: target,
      });
      const codeA = lastCode(target);
      const reqB = await svc.requestPhoneChange({
        userId: b.id,
        phone: target,
      });
      const codeB = lastCode(target);
      // B ning so‘rovi A ning kodini bekor qilmadi
      const unused = (await ds.query(
        `SELECT purpose FROM identity.verification_code WHERE phone = $1 AND used_at IS NULL ORDER BY purpose`,
        [target],
      )) as Array<{ purpose: string }>;
      expect(unused.map((r) => r.purpose).sort()).toEqual(
        [`PC:${a.id}`, `PC:${b.id}`].sort(),
      );
      // A ning kodi B ning so‘roviga o‘tmaydi; B ning 3 xatosi faqat B ni bloklaydi
      const bad = codeA !== codeB ? codeA : wrongCode(codeB);
      await expect(
        errorOf(
          svc.confirmPhoneChange({
            userId: b.id,
            requestId: reqB.requestId,
            code: bad,
          }),
        ),
      ).resolves.toMatchObject({ status: 400, extra: { attemptsLeft: 2 } });
      for (let i = 0; i < 2; i += 1)
        await errorOf(
          svc.confirmPhoneChange({
            userId: b.id,
            requestId: reqB.requestId,
            code: wrongCode(codeB),
          }),
        );
      await expect(
        errorOf(
          svc.confirmPhoneChange({
            userId: b.id,
            requestId: reqB.requestId,
            code: codeB,
          }),
        ),
      ).resolves.toMatchObject({ status: 423 });
      expect(await failedCount(target, `PC:${a.id}`)).toBe(0);
      await expect(
        svc.confirmPhoneChange({
          userId: a.id,
          requestId: reqA.requestId,
          code: codeA,
        }),
      ).resolves.toEqual({ phone: target, previousPhone: a.phone });
      // raqam endi A niki: B qayta so‘rasa — 409
      await expect(
        errorOf(svc.requestPhoneChange({ userId: b.id, phone: target })),
      ).resolves.toMatchObject({
        status: 409,
        errorCode: 'PHONE_ALREADY_REGISTERED',
      });
    });

    it('poyga: ikki foydalanuvchi bir raqamni bir vaqtda tasdiqlaydi — bittasi 200, ikkinchisi 409 (500 emas)', async () => {
      const a = await createUser();
      const b = await createUser();
      const target = nextPhone();
      const reqA = await svc.requestPhoneChange({
        userId: a.id,
        phone: target,
      });
      const codeA = lastCode(target);
      const reqB = await svc.requestPhoneChange({
        userId: b.id,
        phone: target,
      });
      const codeB = lastCode(target);
      const results = await Promise.allSettled([
        svc.confirmPhoneChange({
          userId: a.id,
          requestId: reqA.requestId,
          code: codeA,
        }),
        svc.confirmPhoneChange({
          userId: b.id,
          requestId: reqB.requestId,
          code: codeB,
        }),
      ]);
      const ok = results.filter((r) => r.status === 'fulfilled');
      const failed = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      expect(ok).toHaveLength(1);
      expect(failed).toHaveLength(1);
      expect((failed[0].reason as HttpException).getStatus()).toBe(409);
      const owners = (await ds.query(
        `SELECT id::text AS id FROM identity.users WHERE phone = $1`,
        [target],
      )) as Array<{ id: string }>;
      expect(owners).toHaveLength(1);
    });

    it('PATCH /auth/profile (identity): optovik raqamni o‘zgartira olmaydi — 403; ism va bir xil raqam — mumkin; sotuvchi ham — 403', async () => {
      const user = await createUser();
      const target = nextPhone();
      await expect(
        errorOf(auth.updateProfile(user.id, { phone: target })),
      ).resolves.toMatchObject({
        status: 403,
        message: PHONE_CHANGE_MESSAGES.VIA_PROFILE,
      });
      expect((await userRow(user.id)).phone).toBe(user.phone);
      await expect(
        auth.updateProfile(user.id, { phone: user.phone, name: 'Yangi ism' }),
      ).resolves.toMatchObject({ phone: user.phone, name: 'Yangi ism' });
      const seller = await createUser(Role.AFFILIATE);
      await expect(
        errorOf(auth.updateProfile(seller.id, { phone: target })),
      ).resolves.toMatchObject({
        status: 403,
        message: PHONE_CHANGE_MESSAGES.CLOSED,
      });
      expect((await userRow(seller.id)).phone).toBe(seller.phone);
    });

    // ---------------------------------------------------------------- bank hisobi kodi (BANK_CHANGE)

    const BANK = ACCOUNT_OTP_PURPOSE.BANK_CHANGE;
    const bankCodes = (phone: string) =>
      codes(phone).filter((e) => e.data.purpose === BANK);
    const unusedBankCodes = async (phone: string) =>
      (
        (await ds.query(
          `SELECT count(*)::int AS n FROM identity.verification_code
            WHERE phone = $1 AND purpose LIKE 'BC:%' AND used_at IS NULL`,
          [phone],
        )) as Array<{ n: number }>
      )[0].n;

    it('bank kodi: kirish raqamiga (maqsad BANK_CHANGE), sentTo — o‘z raqami to‘liq, muddat bazadagi kod bilan bir xil', async () => {
      const user = await createUser();
      events.length = 0;
      const before = Date.now();
      const result = await svc.issueAccountOtp({
        userId: user.id,
        purpose: BANK,
      });
      expect(Object.keys(result).sort()).toEqual(['expiresAt', 'sentTo']);
      expect(result.sentTo).toBe(user.phone);
      const ttl = Date.parse(result.expiresAt) - before;
      expect(ttl).toBeGreaterThan(290_000);
      expect(ttl).toBeLessThanOrEqual(305_000);
      // SMS hodisasi — faqat kirish raqamiga, matn uchun BANK_CHANGE
      expect(
        events.map((e) => [e.pattern, e.data.phone, e.data.purpose]),
      ).toEqual([['auth.verification-code.requested', user.phone, BANK]]);
      expect(lastCode(user.phone)).toMatch(/^\d{6}$/);
      const [stored] = (await ds.query(
        `SELECT purpose, expires_at AS "expiresAt", code_hash AS "codeHash"
           FROM identity.verification_code WHERE phone = $1`,
        [user.phone],
      )) as Array<{ purpose: string; expiresAt: Date; codeHash: string }>;
      // bazada foydalanuvchiga bog‘langan maqsad
      expect(stored.purpose).toBe(bankChangeOtpPurpose(user.id));
      expect(stored.codeHash).not.toBe(lastCode(user.phone));
      expect(result.expiresAt).toBe(new Date(stored.expiresAt).toISOString());
      // qayta so‘rov — eski kod bekor, ishlatilmagan bitta
      await svc.issueAccountOtp({ userId: user.id, purpose: BANK });
      expect(await unusedBankCodes(user.phone)).toBe(1);
      expect(bankCodes(user.phone)).toHaveLength(2);
    });

    it('bank kodi: faqat BANK_CHANGE (LOGIN, PHONE_CHANGE, PC:<id>, yo‘q — 400); optovik bo‘lmagan, bloklangan, faol emas, o‘chirilgan — 403; kod yozilmaydi', async () => {
      const user = await createUser();
      events.length = 0;
      for (const purpose of [
        'LOGIN',
        'REGISTER',
        'PHONE_CHANGE',
        `PC:${user.id}`,
        'bank_change',
        undefined,
      ]) {
        await expect(
          errorOf(svc.issueAccountOtp({ userId: user.id, purpose } as never)),
        ).resolves.toMatchObject({
          status: 400,
          message: ACCOUNT_OTP_PURPOSE_MESSAGE,
          details: [{ field: 'purpose', error: ACCOUNT_OTP_PURPOSE_MESSAGE }],
        });
        await expect(
          errorOf(
            svc.verifyAccountOtp({
              userId: user.id,
              purpose,
              code: '123456',
            } as never),
          ),
        ).resolves.toMatchObject({ status: 400 });
      }
      const seller = await createUser(Role.AFFILIATE);
      await expect(
        errorOf(svc.issueAccountOtp({ userId: seller.id, purpose: BANK })),
      ).resolves.toMatchObject({
        status: 403,
        message: ACCOUNT_OTP_WHOLESALER_ONLY_MESSAGE,
      });
      for (const extra of [
        { blocked: true },
        { active: false },
        { deleted: true },
      ]) {
        const other = await createUser(Role.WHOLESALER, extra);
        await expect(
          errorOf(svc.issueAccountOtp({ userId: other.id, purpose: BANK })),
        ).resolves.toMatchObject({ status: 403, message: 'Hisob faol emas' });
        await expect(
          errorOf(
            svc.verifyAccountOtp({
              userId: other.id,
              purpose: BANK,
              code: '123456',
            }),
          ),
        ).resolves.toMatchObject({ status: 403 });
      }
      for (const userId of ['', 'abc', '9999999999999999999', undefined])
        await expect(
          errorOf(svc.issueAccountOtp({ userId, purpose: BANK } as never)),
        ).resolves.toMatchObject({ status: 403 });
      expect(events).toEqual([]);
      const [{ n }] = (await ds.query(
        `SELECT count(*)::int AS n FROM identity.verification_code WHERE phone = $1`,
        [user.phone],
      )) as Array<{ n: number }>;
      expect(n).toBe(0);
      // bu tekshiruvlarda xato hisobi yo‘q
      expect(await failedCount(user.phone, bankChangeOtpPurpose(user.id))).toBe(
        0,
      );
    });

    it('bank kodi tekshiruvi: to‘g‘ri — ok, takror — 410; noto‘g‘ri — 400 attemptsLeft 2, 1; 3-xato — 423; blokda yangi kod — 423, yozilmaydi', async () => {
      const user = await createUser();
      await svc.issueAccountOtp({ userId: user.id, purpose: BANK });
      const code = lastCode(user.phone);
      await expect(
        svc.verifyAccountOtp({ userId: user.id, purpose: BANK, code }),
      ).resolves.toEqual({ ok: true });
      await expect(
        errorOf(svc.verifyAccountOtp({ userId: user.id, purpose: BANK, code })),
      ).resolves.toMatchObject({ status: 410, errorCode: 'OTP_EXPIRED' });

      await svc.issueAccountOtp({ userId: user.id, purpose: BANK });
      const fresh = lastCode(user.phone);
      const wrong = wrongCode(fresh);
      for (const attemptsLeft of [2, 1])
        await expect(
          errorOf(
            svc.verifyAccountOtp({
              userId: user.id,
              purpose: BANK,
              code: wrong,
            }),
          ),
        ).resolves.toMatchObject({
          status: 400,
          errorCode: 'OTP_INVALID',
          extra: { attemptsLeft },
        });
      expect(await failedCount(user.phone, bankChangeOtpPurpose(user.id))).toBe(
        2,
      );
      await expect(
        errorOf(
          svc.verifyAccountOtp({ userId: user.id, purpose: BANK, code: wrong }),
        ),
      ).resolves.toMatchObject({ status: 423, errorCode: 'OTP_BLOCKED' });
      // blokda to‘g‘ri kod ham, yangi kod ham — 423
      await expect(
        errorOf(
          svc.verifyAccountOtp({ userId: user.id, purpose: BANK, code: fresh }),
        ),
      ).resolves.toMatchObject({ status: 423 });
      const sent = bankCodes(user.phone).length;
      await expect(
        errorOf(svc.issueAccountOtp({ userId: user.id, purpose: BANK })),
      ).resolves.toMatchObject({
        status: 423,
        errorCode: 'OTP_BLOCKED',
        extra: { retryAfterSeconds: expect.any(Number) },
      });
      expect(bankCodes(user.phone)).toHaveLength(sent);
      expect(await unusedBankCodes(user.phone)).toBe(0);
      // bank kodi bloki SMS kirishni bloklamaydi (holat raqam va maqsad bo‘yicha)
      await affiliate.sendOtp({ phone: user.phone, purpose: OtpPurpose.LOGIN });
      await expect(
        affiliate.verifyOtp({
          phone: user.phone,
          purpose: OtpPurpose.LOGIN,
          code: lastCode(user.phone),
        }),
      ).resolves.toMatchObject({ user: { id: user.id } });
    });

    it('bank kodi va kirish kodi aralashmaydi: LOGIN kodi bank tekshiruvidan o‘tmaydi, bank kodi bilan kirib bo‘lmaydi', async () => {
      const user = await createUser();
      await svc.issueAccountOtp({ userId: user.id, purpose: BANK });
      const bankCode = lastCode(user.phone);
      await affiliate.sendOtp({ phone: user.phone, purpose: OtpPurpose.LOGIN });
      const loginCode = lastCode(user.phone);
      // tasodifan bir xil bo‘lsa test ma’nosiz — juda kam ehtimol
      if (loginCode === bankCode) return;
      await expect(
        errorOf(
          svc.verifyAccountOtp({
            userId: user.id,
            purpose: BANK,
            code: loginCode,
          }),
        ),
      ).resolves.toMatchObject({ status: 400, errorCode: 'OTP_INVALID' });
      await expect(
        errorOf(
          affiliate.verifyOtp({
            phone: user.phone,
            purpose: OtpPurpose.LOGIN,
            code: bankCode,
          }),
        ),
      ).resolves.toMatchObject({ status: 400 });
      // ikkala kod o‘z joyida ishlaydi
      await expect(
        svc.verifyAccountOtp({
          userId: user.id,
          purpose: BANK,
          code: bankCode,
        }),
      ).resolves.toEqual({ ok: true });
      await expect(
        affiliate.verifyOtp({
          phone: user.phone,
          purpose: OtpPurpose.LOGIN,
          code: loginCode,
        }),
      ).resolves.toMatchObject({ user: { id: user.id } });
    });

    it(`[taklif] kirish raqami ${BANK_CHANGE_AFTER_PHONE_COOLDOWN_HOURS} soat ichida almashtirilgan — bank kodi berilmaydi (409 RECENT_PHONE_CHANGE); muddat o‘tgach — beriladi`, async () => {
      const user = await createUser();
      // bank kodi eski raqamga ketgan, keyin raqam almashdi — eski kod endi o‘tmaydi: 72 soat tekshiruvi kod
      // tekshiruvidan oldin (kod sarflanmaydi), tasdiqda eski raqamdagi kod bekor qilingan
      await svc.issueAccountOtp({ userId: user.id, purpose: BANK });
      const oldBankCode = lastCode(user.phone);
      const target = nextPhone();
      const { requestId } = await svc.requestPhoneChange({
        userId: user.id,
        phone: target,
      });
      await svc.confirmPhoneChange({
        userId: user.id,
        requestId,
        code: lastCode(target),
      });
      await expect(
        errorOf(
          svc.verifyAccountOtp({
            userId: user.id,
            purpose: BANK,
            code: oldBankCode,
          }),
        ),
      ).resolves.toMatchObject({
        status: 409,
        errorCode: 'RECENT_PHONE_CHANGE',
      });
      expect(await unusedBankCodes(user.phone)).toBe(0);
      const sent = events.length;
      await expect(
        errorOf(svc.issueAccountOtp({ userId: user.id, purpose: BANK })),
      ).resolves.toMatchObject({
        status: 409,
        errorCode: 'RECENT_PHONE_CHANGE',
        message: WHOLESALER_CHANGE_MESSAGES.RECENT_PHONE_CHANGE,
      });
      expect(events).toHaveLength(sent);
      expect(await unusedBankCodes(target)).toBe(0);
      // 71 soat oldin — hali ham 409
      await ds.query(
        `UPDATE identity.phone_change_request SET confirmed_at = now() - interval '71 hours' WHERE id = $1`,
        [requestId],
      );
      await expect(
        errorOf(svc.issueAccountOtp({ userId: user.id, purpose: BANK })),
      ).resolves.toMatchObject({ status: 409 });
      // bekor qilingan yoki kutayotgan so‘rov cheklamaydi; 73 soat oldin tasdiqlangan — kod yangi raqamga
      await svc.requestPhoneChange({ userId: user.id, phone: nextPhone() });
      await ds.query(
        `UPDATE identity.phone_change_request SET confirmed_at = now() - interval '73 hours' WHERE id = $1`,
        [requestId],
      );
      await expect(
        svc.issueAccountOtp({ userId: user.id, purpose: BANK }),
      ).resolves.toMatchObject({ sentTo: target });
      expect(bankCodes(target)).toHaveLength(1);
      // kod berilgandan keyin 72 soat ichida tasdiqlangan almashtirish — tekshiruv ham 409, kod sarflanmaydi
      const fresh = lastCode(target);
      await ds.query(
        `UPDATE identity.phone_change_request SET confirmed_at = now() - interval '1 hour' WHERE id = $1`,
        [requestId],
      );
      await expect(
        errorOf(
          svc.verifyAccountOtp({ userId: user.id, purpose: BANK, code: fresh }),
        ),
      ).resolves.toMatchObject({
        status: 409,
        errorCode: 'RECENT_PHONE_CHANGE',
      });
      expect(await failedCount(target, bankChangeOtpPurpose(user.id))).toBe(0);
      await ds.query(
        `UPDATE identity.phone_change_request SET confirmed_at = now() - interval '73 hours' WHERE id = $1`,
        [requestId],
      );
      await expect(
        svc.verifyAccountOtp({
          userId: user.id,
          purpose: BANK,
          code: fresh,
        }),
      ).resolves.toEqual({ ok: true });
    });

    it('bank kodi foydalanuvchiga bog‘langan: raqam boshqa hisobga o‘tsa, oldingi egasining kodi yangi egasining so‘rovini tasdiqlamaydi', async () => {
      const owner = await createUser();
      const victim = await createUser();
      const shared = owner.phone;
      // oldingi egasi o‘z raqamiga bank kodi oldi, keyin raqamini almashtirdi — raqam bo‘shadi
      await svc.issueAccountOtp({ userId: owner.id, purpose: BANK });
      const foreignCode = lastCode(shared);
      const away = nextPhone();
      const moved = await svc.requestPhoneChange({
        userId: owner.id,
        phone: away,
      });
      await svc.confirmPhoneChange({
        userId: owner.id,
        requestId: moved.requestId,
        code: lastCode(away),
      });
      // ikkinchi hisob shu raqamni oldi; 72 soat o‘tgan deb olamiz — faqat kod bog‘lanishi tekshiriladi
      const taken = await svc.requestPhoneChange({
        userId: victim.id,
        phone: shared,
      });
      await svc.confirmPhoneChange({
        userId: victim.id,
        requestId: taken.requestId,
        code: lastCode(shared),
      });
      await ds.query(
        `UPDATE identity.phone_change_request SET confirmed_at = now() - interval '73 hours' WHERE user_id = $1`,
        [victim.id],
      );
      await expect(
        errorOf(
          svc.verifyAccountOtp({
            userId: victim.id,
            purpose: BANK,
            code: foreignCode,
          }),
        ),
      ).resolves.toMatchObject({ status: 410, errorCode: 'OTP_EXPIRED' });
      // o‘z kodi esa o‘tadi
      await svc.issueAccountOtp({ userId: victim.id, purpose: BANK });
      await expect(
        svc.verifyAccountOtp({
          userId: victim.id,
          purpose: BANK,
          code: lastCode(shared),
        }),
      ).resolves.toEqual({ ok: true });
    });
  },
);
