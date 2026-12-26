import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Client } from 'pg';
import { NEVER, Observable, of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  ActivityLog,
  OtpPurpose,
  OutboxEvent,
  OutboxService,
} from '@app/common';
import { AffiliateAuthService } from './affiliate-auth/affiliate-auth.service';
import { OtpGuardService } from './affiliate-auth/otp-guard.service';
import { AuthService } from './auth/auth.service';
import { IDENTITY_DB } from './database';
import { AuthSession } from './entities/auth-session.entity';
import { User } from './entities/user.entity';
import { IdentityOutboxRelayService } from './identity-outbox-relay.service';
import { VERIFICATION_CODE_EVENT } from './verification-code-outbox';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
/** identity sxemasini DROP/CREATE qiladigan spec’lar bilan bir qulf (ketma-ket). */
const IDENTITY_SCHEMA_TEST_LOCK = 2_304_003;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

interface SentCode {
  eventId: string;
  phone: string;
  code: string;
  purpose: string;
}

/** BE-68 TC5: SMS kod hodisasi outbox orqali — darhol yuboriladi, navbat ishlamasa relay qayta yuboradi. */
describeWithPostgres('BE-68 SMS kod outbox orqali (PostgreSQL)', () => {
  let ds: DataSource;
  let schemaLock: Client | undefined;
  let svc: AffiliateAuthService;
  let otp: OtpGuardService;
  let outbox: OutboxService;
  /** RabbitMQ holati: ishlaydi, uzilgan (xato) yoki osilgan (javob yo‘q). */
  let broker: 'up' | 'down' | 'hang' = 'up';
  const sent: SentCode[] = [];
  const notifications = {
    emit: jest.fn((pattern: string, data: SentCode): Observable<unknown> => {
      if (broker === 'down') return throwError(() => new Error('RMQ uzilgan'));
      if (broker === 'hang') return NEVER;
      expect(pattern).toBe(VERIFICATION_CODE_EVENT);
      sent.push(data);
      return of(undefined);
    }),
  };
  const config = new ConfigService({
    JWT_SECRET: 'be68-test-secret',
    JWT_REFRESH_SECRET: 'be68-test-refresh',
    LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,97,99,33,88,77,95,98',
  });
  const rows = async (phone: string) =>
    (await ds.query(
      `SELECT id::text AS id, payload, status FROM identity.outbox_event
        WHERE event_type = $1 AND payload->>'phone' = $2 ORDER BY id`,
      [VERIFICATION_CODE_EVENT, phone],
    )) as Array<{
      id: string;
      payload: Record<string, unknown>;
      status: string;
    }>;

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
      entities: [User, AuthSession, ActivityLog, OutboxEvent],
      migrations: IDENTITY_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    const jwt = new JwtService({ secret: 'be68-test-secret' });
    otp = new OtpGuardService(config);
    const auth = new AuthService(
      ds.getRepository(User),
      ds.getRepository(AuthSession),
      jwt,
      config,
      ds,
      notifications as never,
    );
    svc = new AffiliateAuthService(
      ds.getRepository(User),
      auth,
      otp,
      jwt,
      config,
      ds,
      notifications as never,
    );
    outbox = new OutboxService(ds.getRepository(OutboxEvent));
  }, 120_000);

  beforeEach(() => {
    broker = 'up';
    sent.length = 0;
    notifications.emit.mockClear();
  });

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

  it('TC5: kod outbox orqali 5 s ichida SMS adapteriga ketadi; outboxda kod ochiq emas', async () => {
    const phone = '+998901110001';
    const started = Date.now();
    await svc.sendOtp({ phone, purpose: OtpPurpose.REGISTER });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(sent).toEqual([
      {
        eventId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        phone,
        code: expect.stringMatching(/^\d{6}$/),
        purpose: OtpPurpose.REGISTER,
        expiresAt: expect.any(String),
      },
    ]);
    const [row] = await rows(phone);
    expect(row.status).toBe('PROCESSED');
    expect(row.payload).toEqual({
      eventId: sent[0].eventId,
      phone,
      purpose: OtpPurpose.REGISTER,
      codeCipher: expect.any(String),
      expiresAt: expect.any(String),
    });
    expect(JSON.stringify(row.payload)).not.toContain(sent[0].code);
    // darhol yuborilgani relay tomonidan qayta yuborilmaydi
    await new IdentityOutboxRelayService(
      outbox,
      notifications as never,
      otp,
    ).relayPending();
    expect(sent).toHaveLength(1);
    // yuborilgan kod — haqiqiy kod
    await expect(
      svc.verifyOtp({
        phone,
        purpose: OtpPurpose.REGISTER,
        code: sent[0].code,
      }),
    ).resolves.toHaveProperty('registrationToken');
  });

  it('RabbitMQ uzilgan — so‘rov xatosiz qaytadi, hodisa PENDING; broker qaytgach relay o‘sha kodni yuboradi', async () => {
    const phone = '+998901110002';
    broker = 'down';
    await expect(
      svc.sendOtp({ phone, purpose: OtpPurpose.REGISTER }),
    ).resolves.toMatchObject({ delivery: 'SENT' });
    expect(sent).toEqual([]);
    expect((await rows(phone)).map((r) => r.status)).toEqual(['PENDING']);

    broker = 'up';
    await new IdentityOutboxRelayService(
      outbox,
      notifications as never,
      otp,
    ).relayPending();
    const [row] = await rows(phone);
    expect(row.status).toBe('PROCESSED');
    expect(sent).toEqual([
      expect.objectContaining({ eventId: row.payload.eventId, phone }),
    ]);
    await expect(
      svc.verifyOtp({
        phone,
        purpose: OtpPurpose.REGISTER,
        code: sent[0].code,
      }),
    ).resolves.toHaveProperty('registrationToken');
  });

  it('RabbitMQ javob bermaydi — so‘rov 5 s dan keyin qaytadi (osilmaydi), hodisa PENDING', async () => {
    const phone = '+998901110003';
    broker = 'hang';
    const started = Date.now();
    await svc.sendOtp({ phone, purpose: OtpPurpose.REGISTER });
    expect(Date.now() - started).toBeLessThan(7_000);
    expect((await rows(phone)).map((r) => r.status)).toEqual(['PENDING']);
  }, 15_000);

  it('muddati o‘tgan kod relayda yuborilmaydi — FAILED (eskirgan SMS chalkashtirmaydi)', async () => {
    const phone = '+998901110004';
    broker = 'down';
    await svc.sendOtp({ phone, purpose: OtpPurpose.REGISTER });
    await ds.query(
      `UPDATE identity.outbox_event
          SET payload = jsonb_set(payload, '{expiresAt}', '"2020-01-01T00:00:00.000Z"')
        WHERE payload->>'phone' = $1`,
      [phone],
    );
    broker = 'up';
    await new IdentityOutboxRelayService(
      outbox,
      notifications as never,
      otp,
    ).relayPending();
    expect(sent.filter((s) => s.phone === phone)).toEqual([]);
    expect((await rows(phone)).map((r) => r.status)).toEqual(['FAILED']);
  });
});
