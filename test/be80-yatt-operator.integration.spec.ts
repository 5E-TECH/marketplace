import {
  Global,
  INestApplication,
  Module,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import { Readable } from 'stream';
import { Client } from 'pg';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  ActivityLog,
  ActivityLogService,
  AllExceptionsFilter,
  CatalogOfferSnapshot,
  CheckoutDeliveryDestination,
  JwtAuthGuard,
  LeadSource,
  LeadStatus,
  OperatorEmployment,
  OperatorWorkState,
  PHONE_CHANGE_MESSAGES,
  RmqClient,
  Role,
  RolesGuard,
  TransformInterceptor,
  UserNamesClient,
} from '@app/common';
import { AdminTeamController as GatewayTeamController } from '../apps/api-gateway/src/admin/admin-team.controller';
import { AdminUserSecurityController } from '../apps/api-gateway/src/admin/admin-user-security.controller';
import { AdminUsersController } from '../apps/api-gateway/src/admin/admin-users.controller';
import { LegalDocumentsController } from '../apps/api-gateway/src/affiliate-account/legal-documents.controller';
import { AuthController as GatewayAuthController } from '../apps/api-gateway/src/auth/auth.controller';
import { CurrentRoleGuard } from '../apps/api-gateway/src/auth/current-role.guard';
import { OperatorCallsController } from '../apps/api-gateway/src/leads/operator-calls.controller';
import { OperatorLeadsController } from '../apps/api-gateway/src/leads/operator-leads.controller';
import { SupervisorLeadsController } from '../apps/api-gateway/src/leads/supervisor-leads.controller';
import { AdminOperatorApplicationsController } from '../apps/api-gateway/src/operator-application/admin-operator-applications.controller';
import { OperatorApplicationController as GatewayApplicationController } from '../apps/api-gateway/src/operator-application/operator-application.controller';
import { AdminOperatorRemoteAccessController } from '../apps/api-gateway/src/remote-access/admin-operator-remote-access.controller';
import { SignedFilesController } from '../apps/api-gateway/src/wholesaler-cabinet/signed-files.controller';
import { SignedLinkService } from '../apps/api-gateway/src/wholesaler-cabinet/signed-link';
import { FileServiceController } from '../apps/file-service/src/file-service.controller';
import { PrivateFileService } from '../apps/file-service/src/private-file.service';
import { AdminUserAccessController } from '../apps/identity-service/src/admin-user-access/admin-user-access.controller';
import { AdminUserAccessService } from '../apps/identity-service/src/admin-user-access/admin-user-access.service';
import { AffiliateAuthController } from '../apps/identity-service/src/affiliate-auth/affiliate-auth.controller';
import { AffiliateAuthService } from '../apps/identity-service/src/affiliate-auth/affiliate-auth.service';
import { OtpGuardService } from '../apps/identity-service/src/affiliate-auth/otp-guard.service';
import { AuditController } from '../apps/identity-service/src/audit/audit.controller';
import { AuthController } from '../apps/identity-service/src/auth/auth.controller';
import { AuthService } from '../apps/identity-service/src/auth/auth.service';
import { IDENTITY_DB } from '../apps/identity-service/src/database';
import { AuthSession } from '../apps/identity-service/src/entities/auth-session.entity';
import { User } from '../apps/identity-service/src/entities/user.entity';
import { YattOperator1800000140080 } from '../apps/identity-service/src/migrations/1800000140080-be80-yatt-operator';
import { OperatorApplicationController } from '../apps/identity-service/src/operator-application/operator-application.controller';
import { OperatorApplicationService } from '../apps/identity-service/src/operator-application/operator-application.service';
import { OperatorReviewService } from '../apps/identity-service/src/operator-application/operator-review.service';
import { AccountController } from '../apps/identity-service/src/password-login/account.controller';
import { AccountService } from '../apps/identity-service/src/password-login/account.service';
import { RemoteAccessController } from '../apps/identity-service/src/remote-access/remote-access.controller';
import { RemoteAccessService } from '../apps/identity-service/src/remote-access/remote-access.service';
import { AdminTeamController } from '../apps/identity-service/src/team/admin-team.controller';
import { AdminTeamService } from '../apps/identity-service/src/team/admin-team.service';
import { UserSecurityController } from '../apps/identity-service/src/user-security/user-security.controller';
import { UserSecurityService } from '../apps/identity-service/src/user-security/user-security.service';
import { LEAD_DB } from '../apps/lead-service/src/database';
import { DistributionIdentityClient } from '../apps/lead-service/src/distribution-identity.client';
import {
  Lead,
  LeadAttempt,
  LeadHistory,
  OfferContent,
  OperatorState,
  Stream,
} from '../apps/lead-service/src/entities';
import { LeadCardService } from '../apps/lead-service/src/lead-card.service';
import { LeadQueueController } from '../apps/lead-service/src/lead-queue.controller';
import { LeadQueueService } from '../apps/lead-service/src/lead-queue.service';
import { LeadSupervisorController } from '../apps/lead-service/src/lead-supervisor.controller';
import { LeadSupervisorService } from '../apps/lead-service/src/lead-supervisor.service';
import { OperatorReleaseController } from '../apps/lead-service/src/operator-release.controller';
import { OperatorReleaseService } from '../apps/lead-service/src/operator-release.service';
import { PhoneRevealService } from '../apps/lead-service/src/telephony/phone-reveal.service';
import { TelephonyProvider } from '../apps/lead-service/src/telephony/telephony.provider';
import { RpcRouter } from './rpc-router';

/** Xotiradagi MinIO: kalit → tarkib va tur. */
const mockStored = new Map<string, { body: Buffer; type: string }>();
jest.mock('minio', () => ({
  CopyConditions: class {},
  Client: class {
    putObject = async (
      _bucket: string,
      key: string,
      body: Buffer,
      _size: number,
      meta: Record<string, string>,
    ) => void mockStored.set(key, { body, type: meta['Content-Type'] });
    statObject = async (_bucket: string, key: string) => {
      const file = mockStored.get(key);
      if (!file) throw Object.assign(new Error('yo‘q'), { code: 'NotFound' });
      return {
        size: file.body.length,
        etag: '1',
        metaData: { 'content-type': file.type },
      };
    };
    getObject = async (_bucket: string, key: string) =>
      Readable.from([mockStored.get(key)!.body]);
    removeObject = async (_bucket: string, key: string) =>
      void mockStored.delete(key);
  },
}));

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** Sxema qulflari — har servis integratsion testlari bilan bir xil; o‘sish tartibida olinadi. */
const SCHEMAS = [
  ['lead', 2_304_002],
  ['identity', 2_304_003],
] as const;

jest.setTimeout(30_000);

const STAFF_PASSWORD = 'Xodim-Parol-2026';
const PHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148';
const pdf = (text: string) => Buffer.from(`%PDF-1.4 ${text}`);

interface Answer {
  status: number;
  body: any;
  headers: Headers;
  raw: string;
}

/**
 * BE-80: gateway HTTP (JwtAuthGuard → CurrentRoleGuard → RolesGuard, validatsiya, xato filtri) → identity va lead haqiqiy
 * PostgreSQL da, file-service — xotiradagi MinIO bilan. Telefoniya ulanmagan, `OPERATOR_PHONE_REVEAL=on` (BE-139).
 */
describeWithPostgres('BE-80 YaTT operator (PostgreSQL)', () => {
  let lock: Client | undefined;
  let app: INestApplication;
  let base: string;
  let identityDb: DataSource;
  let leadDb: DataSource;
  let stream: Stream;
  let superadmin: string;
  let admin: string;
  let admin2: string;
  let next = 0;
  let leadDown = false;
  const jwt = new JwtService({ secret: 'be80-test-secret-000' });
  const settings: Record<string, string> = {
    JWT_SECRET: 'be80-test-secret-000',
    JWT_REFRESH_SECRET: 'be80-test-refresh-00',
    LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,97,99,33,88,77,95,98',
    OPERATOR_PHONE_REVEAL: 'on',
    MINIO_ENDPOINT: 'localhost',
    MINIO_PORT: '9000',
    MINIO_ACCESS_KEY: 'test',
    MINIO_SECRET_KEY: 'test-secret',
    MINIO_BUCKET: 'media',
    MINIO_PUBLIC_URL: 'http://localhost:9000',
  };
  const config = new ConfigService(settings);
  const links = new SignedLinkService(config);
  const sms: Array<{ phone: string; code: string }> = [];

  const freshPhone = () => `+99890180${String(++next).padStart(4, '0')}`;
  const freshTin = () => String(305_800_000 + ++next);
  const lastCode = (phone: string) =>
    [...sms].reverse().find((row) => row.phone === phone)!.code;

  const call = async (
    method: string,
    path: string,
    options: {
      token?: string;
      body?: unknown;
      form?: FormData;
      agent?: string;
    } = {},
  ): Promise<Answer> => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(options.form ? {} : { 'content-type': 'application/json' }),
        ...(options.agent ? { 'user-agent': options.agent } : {}),
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      },
      ...(options.form
        ? { body: options.form }
        : options.body !== undefined
          ? { body: JSON.stringify(options.body) }
          : {}),
    });
    const raw = Buffer.from(await response.arrayBuffer()).toString('utf8');
    let body: unknown = null;
    try {
      body = JSON.parse(raw);
    } catch {
      /* fayl javobi */
    }
    return { status: response.status, body, headers: response.headers, raw };
  };
  const code = (answer: Answer) => [answer.status, answer.body?.errorCode];

  const register = async (phone = freshPhone(), agent?: string) => {
    await call('POST', '/auth/otp/send', {
      body: { phone, purpose: 'REGISTER' },
    });
    const verified = await call('POST', '/auth/otp/verify', {
      body: { phone, purpose: 'REGISTER', code: lastCode(phone) },
    });
    const answer = await call('POST', '/auth/register/operator', {
      agent,
      body: {
        registrationToken: verified.body.data.registrationToken,
        offerVersion: '0.9',
        consentVersion: '0.9',
      },
    });
    return { answer, phone, token: answer.body?.accessToken as string };
  };
  const submit = (
    token: string,
    fields: Record<string, string> = {},
    file: Buffer | null = pdf('guvohnoma'),
    agent?: string,
  ) => {
    const form = new FormData();
    for (const [key, value] of Object.entries({
      firstName: 'Jasur',
      lastName: 'Tursunov',
      tin: freshTin(),
      ...fields,
    }))
      form.append(key, value);
    if (file)
      form.append('file', new Blob([new Uint8Array(file)]), 'guvohnoma.pdf');
    return call('POST', '/operator/application', { token, form, agent });
  };
  /** Ro‘yxatdan o‘tib ariza yuborgan operator. */
  const applicant = async (tin = freshTin()) => {
    const { token, phone } = await register();
    const sent = await submit(token, { tin });
    expect(sent.status).toBe(201);
    const me = await call('GET', '/auth/me', { token });
    return {
      token,
      phone,
      tin,
      id: String(me.body.data.id),
      applicationId: sent.body.data.id as string,
    };
  };
  const decide = (
    id: string,
    action: 'approve' | 'reject' | 'revoke',
    body: unknown = {},
    token = admin,
  ) =>
    call('POST', `/admin/operator-applications/${id}/${action}`, {
      token,
      body,
    });
  const approved = async (tin?: string) => {
    const operator = await applicant(tin);
    expect((await decide(operator.applicationId, 'approve')).status).toBe(200);
    return operator;
  };
  const mine = (token: string) =>
    call('GET', '/operator/application', { token });
  const online = (token: string) =>
    call('PUT', '/operator/state', { token, body: { state: 'ONLINE' } });
  const takeNext = (token: string, agent?: string) =>
    call('POST', '/operator/leads/next', { token, agent });
  const addLead = (over: Partial<Lead> = {}) =>
    leadDb.getRepository(Lead).save(
      leadDb.getRepository(Lead).create({
        source: LeadSource.LANDING,
        streamId: stream.id,
        affiliateId: '77',
        productId: '501',
        name: 'Aziza',
        phoneE164: `+99890123${String(++next).padStart(4, '0')}`,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.CENTER,
        salePrice: '189000',
        status: LeadStatus.NEW,
        ...over,
      }),
    );
  const addStaff = async (role: Role) => {
    const repo = identityDb.getRepository(User);
    const user = await repo.save(
      repo.create({
        name: role,
        phone: freshPhone(),
        passwordHash: await bcrypt.hash(STAFF_PASSWORD, 4),
        role,
        isActive: true,
      }),
    );
    const login = await call('POST', '/auth/login', {
      body: { phone: user.phone, password: STAFF_PASSWORD },
    });
    return {
      id: String(user.id),
      phone: user.phone,
      token: login.body.accessToken as string,
    };
  };
  /** Hisobni yopish: `POST` — blok, `DELETE` — jamoadan o‘chirish. */
  const close = (id: string, method: string) =>
    method === 'DELETE'
      ? call('DELETE', `/admin/team/${id}`, { token: superadmin })
      : call('POST', `/admin/users/${id}/block`, { token: admin });
  const workState = async (operatorId: string) =>
    (
      await leadDb
        .getRepository(OperatorState)
        .findOneByOrFail({ operatorId: String(operatorId) })
    ).state;
  const audits = (action: string, userId: string) =>
    identityDb.query(
      `SELECT actor_id::text AS "actorId", meta FROM identity.activity_log
        WHERE action = $1 AND entity_type = 'User' AND entity_id = $2 ORDER BY id`,
      [action, userId],
    ) as Promise<Array<{ actorId: string; meta: Record<string, unknown> }>>;
  const row = async (sql: string, params: unknown[] = []) =>
    (await identityDb.query(sql, params))[0];
  const publish = (type: string, version: string) =>
    call('PUT', `/admin/legal/documents/${type}`, {
      token: superadmin,
      body: {
        version,
        summary: [],
        sections: [{ id: 's1', title: 'Sinov', body: 'Sinov matni' }],
      },
    });

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    lock = new Client({ connectionString: url });
    await lock.connect();
    for (const [schema, key] of SCHEMAS) {
      await lock.query('SELECT pg_advisory_lock($1)', [key]);
      await lock.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await lock.query(`CREATE SCHEMA ${schema}`);
    }
    [leadDb, identityDb] = await Promise.all(
      [LEAD_DB, IDENTITY_DB].map((definition) =>
        new DataSource({
          type: 'postgres',
          url,
          schema: definition.schema,
          entities: definition.entities as never,
          migrations: definition.migrations as never,
          migrationsRun: true,
          synchronize: false,
          logging: false,
        }).initialize(),
      ),
    );

    const users = identityDb.getRepository(User);
    const notifications = {
      emit: (_: string, data: { phone: string; code: string }) => {
        if (data.code) sms.push(data);
        return { subscribe: () => undefined };
      },
    } as never;
    const otp = new OtpGuardService(config);
    const auth = new AuthService(
      users,
      identityDb.getRepository(AuthSession),
      jwt,
      config,
      identityDb,
      notifications,
      otp,
    );
    const affiliate = new AffiliateAuthService(
      users,
      auth,
      otp,
      jwt,
      config,
      identityDb,
      notifications,
    );
    const identity = new RpcRouter().add(
      new AuthController(auth),
      new AffiliateAuthController(affiliate),
      new AccountController(
        new AccountService(identityDb, config, auth, affiliate),
      ),
      new UserSecurityController(new UserSecurityService(identityDb, config)),
      new AdminUserAccessController(
        new AdminUserAccessService(identityDb, config),
      ),
      new AdminTeamController(new AdminTeamService(identityDb)),
      new RemoteAccessController(new RemoteAccessService(identityDb)),
      new OperatorApplicationController(
        affiliate,
        new OperatorApplicationService(identityDb, affiliate),
        new OperatorReviewService(identityDb),
      ),
      new AuditController(
        new ActivityLogService(identityDb.getRepository(ActivityLog)),
        users,
      ),
    );

    const offer = {
      productId: '501',
      name: 'Simsiz quloqchin',
      weightGrams: 300,
      cpaAvailable: true,
      withdrawn: false,
      approvedPrice: 85_000,
      centerDeliveryFee: 30_000,
      addressDeliveryFee: 50_000,
      stock: 45,
    } as CatalogOfferSnapshot;
    const catalog = {
      get: async (id: string) => ({ ...offer, productId: String(id) }),
      list: async () => [],
      orderSnapshotMany: async () => null,
    } as never;
    const cards = new LeadCardService(
      leadDb.getRepository(Lead),
      leadDb.getRepository(LeadAttempt),
      leadDb.getRepository(LeadHistory),
      leadDb.getRepository(OfferContent),
      catalog,
      {
        send: () => of({ deliveryFee: 30_000, deliveryMode: 'PARTIAL' }),
      } as never,
      { send: () => of([]) } as never,
    );
    const phones = new PhoneRevealService(
      leadDb.getRepository(Lead),
      config,
      new TelephonyProvider(config),
      identity as never,
    );
    const queue = new LeadQueueController(
      new LeadQueueService(
        leadDb,
        {} as never,
        undefined,
        undefined,
        new UserNamesClient(identity as never),
        undefined,
        undefined,
        undefined,
        phones,
      ),
      cards,
      {} as never,
      {} as never,
      phones,
    );
    const leadRouter = new RpcRouter()
      .add(
        queue,
        new LeadSupervisorController(
          new LeadSupervisorService(
            leadDb,
            catalog,
            undefined,
            new DistributionIdentityClient(identity as never),
          ),
          {} as never,
          {} as never,
        ),
        new OperatorReleaseController(new OperatorReleaseService(leadDb)),
      )
      .on('lead.operator.phone.get', () => ({ kind: 'MOBILE' }));
    const lead = {
      send: (pattern: { cmd: string }, data: unknown) => {
        if (leadDown && pattern.cmd === 'lead.queue.release-operator')
          return throwError(() => new Error('lead-service javob bermadi'));
        return leadRouter.send(pattern, data);
      },
    };

    const files = new RpcRouter().add(
      new FileServiceController(
        {} as never,
        {} as never,
        new PrivateFileService(config),
      ),
    );
    const none = new RpcRouter();

    @Global()
    @Module({
      providers: [
        { provide: ConfigService, useValue: config },
        { provide: JwtService, useValue: jwt },
      ],
      exports: [ConfigService, JwtService],
    })
    class TestConfigModule {}
    const module = await Test.createTestingModule({
      imports: [TestConfigModule],
      controllers: [
        GatewayAuthController,
        GatewayTeamController,
        AdminUsersController,
        AdminUserSecurityController,
        LegalDocumentsController,
        OperatorLeadsController,
        OperatorCallsController,
        SupervisorLeadsController,
        GatewayApplicationController,
        AdminOperatorApplicationsController,
        AdminOperatorRemoteAccessController,
        SignedFilesController,
      ],
      providers: [
        { provide: SignedLinkService, useValue: links },
        { provide: RmqClient.IDENTITY, useValue: identity },
        { provide: RmqClient.LEAD, useValue: lead },
        { provide: RmqClient.FILE, useValue: files },
        { provide: RmqClient.CATALOG, useValue: none },
        { provide: RmqClient.CHECKOUT, useValue: none },
        { provide: RmqClient.INVENTORY, useValue: none },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    const reflector = new Reflector();
    app.useGlobalGuards(
      new JwtAuthGuard(jwt, reflector),
      new CurrentRoleGuard(reflector, identity as never),
      new RolesGuard(reflector),
    );
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/api/v1`;

    superadmin = (await addStaff(Role.SUPERADMIN)).token;
    admin = (await addStaff(Role.ADMIN)).token;
    admin2 = (await addStaff(Role.ADMIN)).token;
    stream = await leadDb.getRepository(Stream).save({
      code: 'be80',
      affiliateId: '77',
      productId: '501',
      salePrice: '189000',
    });
  }, 300_000);

  afterAll(async () => {
    await app?.close();
    for (const ds of [leadDb, identityDb])
      if (ds?.isInitialized) {
        await ds.query(
          `DROP SCHEMA IF EXISTS ${(ds.options as { schema: string }).schema} CASCADE`,
        );
        await ds.destroy();
      }
    await lock?.end();
  });

  beforeEach(async () => {
    delete settings.SMS_LOGIN;
    leadDown = false;
    await leadDb.query('TRUNCATE lead.lead CASCADE');
  });

  it('operator ofertasi e’lon qilinmaguncha ro‘yxat yopiq — 409, foydalanuvchi yaratilmaydi; superadmin e’lon qiladi', async () => {
    expect((await publish('personal-data-consent', '0.9')).status).toBe(200);
    const first = await register();
    expect(code(first.answer)).toEqual([409, 'OFFER_NOT_ACCEPTED']);
    expect(
      await row('SELECT 1 FROM identity.users WHERE phone = $1', [first.phone]),
    ).toBeUndefined();
    expect((await publish('operator-offer', '0.9')).status).toBe(200);
    expect(
      (await call('GET', '/legal/documents/operator-offer')).body.data,
    ).toMatchObject({ type: 'operator-offer', version: '0.9' });
    expect(
      (await call('GET', '/legal/documents/operator-offer/pdf')).raw,
    ).toMatch(/^%PDF-/);
  });

  describe('ro‘yxat va ariza', () => {
    it('TC1: ro‘yxat SMS kod bilan → YaTT ma’lumoti → holat PENDING («Tekshiruvda»)', async () => {
      const { answer, token, phone } = await register();
      expect(answer).toMatchObject({
        status: 201,
        body: { accessToken: expect.any(String) },
      });
      const me = await call('GET', '/auth/me', { token });
      expect(me.body.data).toMatchObject({
        phone,
        role: 'OPERATOR_LEAD',
        employment: 'FREELANCE',
        isActive: false,
      });
      expect((await mine(token)).body.data).toEqual({
        status: 'NOT_SUBMITTED',
        id: null,
        firstName: null,
        lastName: null,
        tin: null,
        documentName: null,
        offerVersion: null,
        submittedAt: null,
        decidedAt: null,
        reason: null,
        pendingAgreements: [],
      });

      const tin = freshTin();
      const sent = await submit(token, {
        firstName: ' Jasur ',
        lastName: 'Tursunov',
        tin,
      });
      expect(sent.status).toBe(201);
      expect(sent.body.data).toEqual({
        status: 'PENDING',
        id: expect.any(String),
        firstName: 'Jasur',
        lastName: 'Tursunov',
        tin,
        documentName: 'guvohnoma.pdf',
        offerVersion: '0.9',
        submittedAt: expect.any(String),
        decidedAt: null,
        reason: null,
        pendingAgreements: [],
      });
      expect((await mine(token)).body.data.status).toBe('PENDING');
      const id = me.body.data.id;
      expect(
        await row(
          `SELECT u.name, u.is_active AS active, a.document_key AS key FROM identity.users u
             JOIN identity.operator_application a ON a.user_id = u.id WHERE u.id = $1`,
          [id],
        ),
      ).toEqual({
        name: 'Jasur Tursunov',
        active: false,
        key: expect.stringMatching(
          new RegExp(
            `^private/operator-applications/${id}/[0-9a-f-]{36}\\.pdf$`,
          ),
        ),
      });
      // auditda STIR va fayl kaliti yo‘q
      const [log] = await audits('operator.application.submit', String(id));
      expect(log.actorId).toBe(String(id));
      expect(JSON.stringify(log)).not.toMatch(new RegExp(`${tin}|private/`));
    });

    it('TC4: 3 xato kod → 15 daqiqa blok — to‘g‘ri kod ham, yangi kod so‘rash ham 423', async () => {
      const phone = freshPhone();
      await call('POST', '/auth/otp/send', {
        body: { phone, purpose: 'REGISTER' },
      });
      const right = lastCode(phone);
      const wrong = right === '111111' ? '222222' : '111111';
      const verify = (value: string) =>
        call('POST', '/auth/otp/verify', {
          body: { phone, purpose: 'REGISTER', code: value },
        });
      expect(code(await verify(wrong))).toEqual([400, 'OTP_INVALID']);
      expect(code(await verify(wrong))).toEqual([400, 'OTP_INVALID']);
      const third = await verify(wrong);
      expect(code(third)).toEqual([423, 'OTP_BLOCKED']);
      expect(third.body.retryAfterSeconds).toBe(900);
      expect(code(await verify(right))).toEqual([423, 'OTP_BLOCKED']);
      expect(
        code(
          await call('POST', '/auth/otp/send', {
            body: { phone, purpose: 'REGISTER' },
          }),
        ),
      ).toEqual([423, 'OTP_BLOCKED']);
    });

    it('oferta versiyasi joriy emas — 400; token bir martalik; raqam band — 409', async () => {
      const phone = freshPhone();
      await call('POST', '/auth/otp/send', {
        body: { phone, purpose: 'REGISTER' },
      });
      const { registrationToken } = (
        await call('POST', '/auth/otp/verify', {
          body: { phone, purpose: 'REGISTER', code: lastCode(phone) },
        })
      ).body.data;
      const send = (offerVersion: string) =>
        call('POST', '/auth/register/operator', {
          body: { registrationToken, offerVersion, consentVersion: '0.9' },
        });
      expect(code(await send('1.0'))).toEqual([400, 'OFFER_NOT_ACCEPTED']);
      const both = await Promise.all([send('0.9'), send('0.9')]);
      expect(both.map((a) => a.status).sort()).toEqual([201, 409]);
      expect(code(await send('0.9'))).toEqual([
        409,
        'PHONE_ALREADY_REGISTERED',
      ]);
    });

    it('ariza maydonlari: guvohnomasiz, noto‘g‘ri STIR, boshqa tur yoki katta fayl — 400, ariza ochilmaydi va fayl qolmaydi', async () => {
      const { token } = await register();
      const before = mockStored.size;
      expect(code(await submit(token, {}, null))).toEqual([
        400,
        'FILE_REQUIRED',
      ]);
      for (const tin of ['12345678', '30512345a', ''])
        expect((await submit(token, { tin })).status).toBe(400);
      expect((await submit(token, { firstName: ' ' })).status).toBe(400);
      expect((await submit(token, { status: 'APPROVED' })).status).toBe(400);
      expect(
        code(await submit(token, {}, Buffer.from('<html>guvohnoma</html>'))),
      ).toEqual([400, 'FILE_TYPE_INVALID']);
      expect(
        code(
          await submit(
            token,
            {},
            Buffer.concat([pdf(''), Buffer.alloc(10 * 1024 * 1024)]),
          ),
        ),
      ).toEqual([400, 'FILE_TOO_LARGE']);
      expect((await mine(token)).body.data.status).toBe('NOT_SUBMITTED');
      expect(mockStored.size).toBe(before);
    });

    it('bir kunda 10 tadan ko‘p ariza — 429, ortiqcha fayl saqlanmaydi', async () => {
      const operator = await applicant();
      await identityDb.query(
        `INSERT INTO identity.operator_application
           (user_id, status, first_name, last_name, tin, document_key, document_name, document_type, document_size,
            offer_version, closed_at)
         SELECT user_id, 'SUPERSEDED', first_name, last_name, tin, document_key, document_name, document_type,
                document_size, offer_version, now()
           FROM identity.operator_application, generate_series(1, 9) WHERE id = $1`,
        [operator.applicationId],
      );
      const before = mockStored.size;
      expect(code(await submit(operator.token))).toEqual([429, 'RATE_LIMITED']);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(mockStored.size).toBe(before);
    });
  });

  describe('tasdiqlanmagan operatorga hamma yo‘l yopiq', () => {
    /** Operator ish joyi va umumiy yo‘llar (to‘liq ro‘yxat — route-roles.spec.ts). */
    const closedRoutes = (
      leadId: string,
    ): Array<[string, string, unknown?]> => [
      ['POST', '/operator/leads/next'],
      ['GET', '/operator/leads'],
      ['GET', `/operator/leads/${leadId}`],
      ['GET', `/operator/leads/${leadId}/product`],
      ['PATCH', `/operator/leads/${leadId}/address`, {}],
      ['POST', `/operator/leads/${leadId}/result`, { outcome: 'CONFIRMED' }],
      ['POST', `/operator/leads/${leadId}/call`],
      ['GET', '/operator/calls'],
      ['PUT', '/operator/state', { state: 'ONLINE' }],
      ['GET', '/operator/state'],
      ['GET', '/operator/stats'],
      ['GET', '/operator/attempts'],
      ['GET', '/operator/queue-summary'],
      ['PATCH', '/auth/profile', { name: 'X' }],
      ['GET', '/auth/sessions'],
    ];

    it('qabul mezoni: «Keyingi lid», ro‘yxat, karta (to‘liq raqam), statistika, qo‘ng‘iroq — 403 OPERATOR_NOT_APPROVED', async () => {
      const operator = await applicant();
      // lid bazada unga bron bo‘lib qolgan taqdirda ham kartasi va raqami berilmaydi
      const lead = await addLead({
        status: LeadStatus.BOOKED,
        operatorId: operator.id,
        bookedUntil: new Date(Date.now() + 600_000),
      });
      for (const [method, path, body] of closedRoutes(lead.id)) {
        const answer = await call(method, path, {
          token: operator.token,
          body,
        });
        expect([path, ...code(answer)]).toEqual([
          path,
          403,
          'OPERATOR_NOT_APPROVED',
        ]);
        expect(answer.raw).not.toContain(lead.phoneE164);
      }
      expect(await leadDb.getRepository(OperatorState).count()).toBe(0);
    });

    it('nazoratchi unga lid o‘tkaza olmaydi; faol operatorlar va jamoa ro‘yxatida yo‘q', async () => {
      const operator = await applicant();
      const supervisor = await addStaff(Role.SUPERVISOR);
      const lead = await addLead();
      expect(
        code(
          await call('POST', `/supervisor/leads/${lead.id}/transfer`, {
            token: supervisor.token,
            body: { operatorId: operator.id },
          }),
        ),
      ).toEqual([409, 'OPERATOR_OFFLINE']);
      const team = async () =>
        (
          (await call('GET', '/admin/team', { token: superadmin })).body
            .data as Array<{ id: string; employment: string | null }>
        ).find((member) => member.id === operator.id);
      // sotuvchi tanlaydigan operatorlar ham shu ro‘yxatdan (BE-82)
      const active = async () =>
        (
          await new AuthService(
            identityDb.getRepository(User),
            {} as never,
            jwt,
            config,
            identityDb,
            {} as never,
          ).activeByRole(Role.OPERATOR_LEAD)
        ).some((user) => user.id === operator.id);
      expect([await team(), await active()]).toEqual([undefined, false]);
      await decide(operator.applicationId, 'approve');
      expect([await team(), await active()]).toEqual([
        expect.objectContaining({ employment: 'FREELANCE', isActive: true }),
        true,
      ]);
    });

    it('TC2: admin tasdiqladi → o‘sha sessiya bilan «Keyingi lid» ishladi, audit bor', async () => {
      const operator = await applicant();
      const lead = await addLead();
      expect(code(await takeNext(operator.token))).toEqual([
        403,
        'OPERATOR_NOT_APPROVED',
      ]);
      const answer = await decide(operator.applicationId, 'approve');
      expect(answer).toMatchObject({
        status: 200,
        body: {
          data: {
            id: operator.applicationId,
            operatorId: operator.id,
            phone: operator.phone,
            status: 'APPROVED',
            decidedBy: { name: 'ADMIN' },
            approvedAt: expect.any(String),
            closedAt: null,
            offerVersion: '0.9',
          },
        },
      });
      expect((await mine(operator.token)).body.data.status).toBe('APPROVED');
      // BE-139 (FE-106): rejim belgisi HTTP javobida — holatni o‘zgartirishda ham, o‘qishda ham
      const mode = {
        status: 200,
        body: { data: { callEnabled: false, phoneReveal: true } },
      };
      expect(await online(operator.token)).toMatchObject(mode);
      expect(
        await call('GET', '/operator/state', { token: operator.token }),
      ).toMatchObject(mode);
      const taken = await takeNext(operator.token);
      expect(taken).toMatchObject({
        status: 200,
        body: {
          data: { id: lead.id, status: 'BOOKED', phone: lead.phoneE164 },
        },
      });
      expect(
        await audits('operator.application.approve', operator.id),
      ).toHaveLength(1);
      // tasdiqlangan ariza qayta yuborilmaydi
      expect(code(await submit(operator.token))).toEqual([
        409,
        'ALREADY_VERIFIED',
      ]);
    });

    it('arizani faqat ADMIN va SUPERADMIN ko‘radi va hal qiladi; operator o‘zini tasdiqlay olmaydi', async () => {
      const operator = await applicant();
      const supervisor = await addStaff(Role.SUPERVISOR);
      for (const token of [operator.token, supervisor.token]) {
        expect(
          (await decide(operator.applicationId, 'approve', {}, token)).status,
        ).toBe(403);
        expect(
          (await call('GET', '/admin/operator-applications', { token })).status,
        ).toBe(403);
      }
      expect((await mine(operator.token)).body.data.status).toBe('PENDING');
      const page = await call(
        'GET',
        `/admin/operator-applications?status=PENDING&search=${operator.tin}`,
        { token: admin },
      );
      expect(page.body.data).toMatchObject({
        total: 1,
        items: [{ id: operator.applicationId, tin: operator.tin }],
        counts: { PENDING: expect.any(Number), REVOKED: expect.any(Number) },
      });
      expect(page.raw).not.toContain('private/');
    });
  });

  describe('rad, qayta yuborish va parallel qarorlar', () => {
    it('TC3: rad sababsiz → 400; sabab bilan — operator ko‘radi, ish joyi yopiq qoladi, tuzatib qayta yuboradi', async () => {
      const operator = await applicant();
      for (const body of [{}, { reason: '' }, { reason: '  ' }, { reason: 5 }])
        expect(
          (await decide(operator.applicationId, 'reject', body)).status,
        ).toBe(400);
      expect((await mine(operator.token)).body.data.status).toBe('PENDING');

      const reason = 'STIR guvohnomadagidan farq qiladi';
      expect(
        (await decide(operator.applicationId, 'reject', { reason })).body.data,
      ).toMatchObject({ status: 'REJECTED', reason });
      expect((await mine(operator.token)).body.data).toMatchObject({
        status: 'REJECTED',
        reason,
        decidedAt: expect.any(String),
      });
      expect(code(await takeNext(operator.token))).toEqual([
        403,
        'OPERATOR_NOT_APPROVED',
      ]);
      expect(
        (await audits('operator.application.reject', operator.id))[0].meta,
      ).toMatchObject({ applicationId: operator.applicationId, reason });

      // faqat STIR ni tuzatadi — guvohnoma oldingisi qoladi
      const tin = freshTin();
      const again = await submit(operator.token, { tin }, null);
      expect(again.body.data).toMatchObject({
        status: 'PENDING',
        tin,
        reason: null,
        documentName: 'guvohnoma.pdf',
      });
      expect(again.body.data.id).not.toBe(operator.applicationId);
      const detail = await call(
        'GET',
        `/admin/operator-applications/${again.body.data.id}`,
        { token: admin },
      );
      expect(detail.body.data.history).toEqual([
        expect.objectContaining({
          id: operator.applicationId,
          status: 'REJECTED',
          reason,
        }),
      ]);
      expect((await decide(again.body.data.id, 'approve')).status).toBe(200);
    });

    it('ikki admin bir vaqtda tasdiqlasa — bittasi 200, ikkinchisi 409 APPLICATION_CLOSED, audit bitta', async () => {
      const operator = await applicant();
      const answers = await Promise.all(
        [admin, admin2, admin, admin2].map((token) =>
          decide(operator.applicationId, 'approve', {}, token),
        ),
      );
      expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409, 409]);
      expect(answers.find((a) => a.status === 409)!.body.errorCode).toBe(
        'APPLICATION_CLOSED',
      );
      expect(
        await audits('operator.application.approve', operator.id),
      ).toHaveLength(1);
    });

    it('tasdiq va rad bir vaqtda — faqat bittasi o‘tadi, faollik natijaga mos', async () => {
      for (let i = 0; i < 4; i++) {
        const operator = await applicant();
        const answers = await Promise.all([
          decide(operator.applicationId, 'approve'),
          decide(
            operator.applicationId,
            'reject',
            { reason: 'Hujjat o‘qilmaydi' },
            admin2,
          ),
        ]);
        expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
        const { status } = (await mine(operator.token)).body.data;
        expect(status).toBe(
          answers[0].status === 200 ? 'APPROVED' : 'REJECTED',
        );
        expect(
          await row(
            'SELECT is_active AS active FROM identity.users WHERE id = $1',
            [operator.id],
          ),
        ).toEqual({ active: status === 'APPROVED' });
      }
    });

    it('hujjat almashtirildi: admin ochib turgan eski ariza tasdiqlanmaydi (409), havolasi eski faylda qoladi', async () => {
      const operator = await applicant();
      const link = async (id: string) =>
        (
          await call(
            'POST',
            `/admin/operator-applications/${id}/document/link`,
            {
              token: admin,
            },
          )
        ).body.data.url.replace('/api/v1', '') as string;
      const oldLink = await link(operator.applicationId);
      const replaced = await submit(
        operator.token,
        { tin: operator.tin },
        pdf('boshqa hujjat'),
      );
      const fresh = replaced.body.data.id as string;
      expect(fresh).not.toBe(operator.applicationId);
      for (const action of ['approve', 'reject'] as const)
        expect(
          code(
            await decide(operator.applicationId, action, {
              reason: 'Eskirgan',
            }),
          ),
        ).toEqual([409, 'APPLICATION_CLOSED']);
      expect((await call('GET', oldLink)).raw).toBe('%PDF-1.4 guvohnoma');
      expect((await call('GET', await link(fresh))).raw).toBe(
        '%PDF-1.4 boshqa hujjat',
      );
      expect((await decide(fresh, 'approve')).status).toBe(200);
      const [{ open }] = await identityDb.query(
        `SELECT count(*)::int AS open FROM identity.operator_application
          WHERE user_id = $1 AND status IN ('PENDING', 'APPROVED')`,
        [operator.id],
      );
      expect(open).toBe(1);
    });

    it('qayta yuborish va tasdiq bir vaqtda — ochiq ariza bitta; tasdiq faqat admin ko‘rgan arizaga', async () => {
      for (let i = 0; i < 4; i++) {
        const operator = await applicant();
        const [again, decision] = await Promise.all([
          submit(operator.token, {}, pdf(`almashtirildi ${i}`)),
          decide(operator.applicationId, 'approve'),
        ]);
        const last = (await mine(operator.token)).body.data;
        if (decision.status === 200) {
          expect(code(again)).toEqual([409, 'ALREADY_VERIFIED']);
          expect(last).toMatchObject({
            id: operator.applicationId,
            status: 'APPROVED',
          });
        } else {
          expect([again.status, ...code(decision)]).toEqual([
            201,
            409,
            'APPLICATION_CLOSED',
          ]);
          expect(last.status).toBe('PENDING');
        }
      }
    });

    it('ikki marta yuborish bir vaqtda — ikkalasi qabul qilinadi, tekshiruvda faqat bittasi', async () => {
      const { token } = await register();
      const both = await Promise.all([submit(token), submit(token)]);
      expect(both.map((a) => a.status)).toEqual([201, 201]);
      const me = (await call('GET', '/auth/me', { token })).body.data.id;
      expect(
        await identityDb.query(
          `SELECT status, count(*)::int AS n FROM identity.operator_application
            WHERE user_id = $1 GROUP BY status ORDER BY status`,
          [me],
        ),
      ).toEqual([
        { status: 'PENDING', n: 1 },
        { status: 'SUPERSEDED', n: 1 },
      ]);
    });

    it('bir STIR bilan ikki operator: admin ogohlantiriladi, ikkinchisi tasdiqlanmaydi (409 TIN_TAKEN) — parallel ham', async () => {
      const tin = freshTin();
      const [a, b] = [await applicant(tin), await applicant(tin)];
      const detail = await call(
        'GET',
        `/admin/operator-applications/${b.applicationId}`,
        { token: admin },
      );
      expect(detail.body.data.sameTin).toEqual([
        {
          applicationId: a.applicationId,
          operatorId: a.id,
          name: 'Jasur Tursunov',
          status: 'PENDING',
        },
      ]);
      const answers = await Promise.all([
        decide(a.applicationId, 'approve'),
        decide(b.applicationId, 'approve', {}, admin2),
      ]);
      expect(answers.map((x) => x.status).sort()).toEqual([200, 409]);
      expect(answers.find((x) => x.status === 409)!.body.errorCode).toBe(
        'TIN_TAKEN',
      );
    });
  });

  describe('guvohnoma — yopiq', () => {
    it('qabul mezoni: imzosiz, buzilgan yoki muddati o‘tgan havola → 403; imzolangani kirishsiz ochiladi', async () => {
      const operator = await applicant();
      const answer = await call(
        'POST',
        `/admin/operator-applications/${operator.applicationId}/document/link`,
        { token: admin },
      );
      expect(answer.status).toBe(200);
      const path = answer.body.data.url.replace('/api/v1', '') as string;
      const opened = await call('GET', path);
      expect([opened.status, opened.raw]).toEqual([200, '%PDF-1.4 guvohnoma']);
      expect(opened.headers.get('content-type')).toBe('application/pdf');
      expect(opened.headers.get('cache-control')).toBe('private, no-store');

      const token = path.split('/').pop()!;
      const [payload, mac] = token.split('.');
      const other = Buffer.from(
        JSON.stringify({
          ...JSON.parse(Buffer.from(payload, 'base64url').toString()),
          id: '1',
        }),
      ).toString('base64url');
      const expired = links
        .sign(
          { t: 'operator-doc', id: operator.applicationId },
          Date.now() - 11 * 60_000,
        )
        .url.replace('/api/v1', '');
      for (const bad of [
        `/signed-files/${payload}`,
        `/signed-files/${payload}.${'A'.repeat(mac.length)}`,
        `/signed-files/${other}.${mac}`,
        `/signed-files/${operator.applicationId}`,
        expired,
      ])
        expect([bad, (await call('GET', bad)).status]).toEqual([bad, 403]);
      // har ochish auditda (kim ochgani), saqlash kaliti hech qayerda yo‘q
      const logs = await audits('operator.application.document', operator.id);
      expect(logs).toHaveLength(1);
      expect(answer.raw + JSON.stringify(logs)).not.toContain('private/');
    });

    it('operator faqat o‘z hujjatini ochadi; hujjatsiz — 404; shtatdagi operatorga ariza yo‘li yopiq', async () => {
      const operator = await applicant();
      const link = (token: string) =>
        call('POST', '/operator/application/document/link', { token });
      const own = await link(operator.token);
      expect(
        (await call('GET', own.body.data.url.replace('/api/v1', ''))).raw,
      ).toBe('%PDF-1.4 guvohnoma');
      expect((await link((await register()).token)).status).toBe(404);
      const staff = await addStaff(Role.OPERATOR_LEAD);
      expect((await link(staff.token)).status).toBe(403);
      expect((await submit(staff.token)).status).toBe(403);
      expect((await mine(staff.token)).status).toBe(403);
    });
  });

  describe('tasdiqni qaytarib olish', () => {
    const revoke = (id: string, token = admin) =>
      decide(id, 'revoke', { reason: 'YaTT faoliyati to‘xtatilgan' }, token);

    it('ish joyi darhol yopiladi, bronlar navbatga qaytadi, sessiya ochiq qoladi va sabab ko‘rinadi', async () => {
      const operator = await approved();
      await online(operator.token);
      const fresh = await addLead();
      expect((await takeNext(operator.token)).body.data.id).toBe(fresh.id);
      const answer = await revoke(operator.applicationId);
      expect(answer.body.data).toMatchObject({
        status: 'REVOKED',
        releasedBookings: 1,
        approvedAt: expect.any(String),
        closedAt: expect.any(String),
      });

      // o‘sha access token bilan — darhol
      for (const path of [
        '/operator/leads',
        `/operator/leads/${fresh.id}`,
        '/operator/stats',
      ])
        expect(
          code(await call('GET', path, { token: operator.token })),
        ).toEqual([403, 'OPERATOR_NOT_APPROVED']);
      expect((await mine(operator.token)).body.data).toMatchObject({
        status: 'REVOKED',
        reason: 'YaTT faoliyati to‘xtatilgan',
      });
      expect(
        await leadDb.getRepository(Lead).findOneByOrFail({ id: fresh.id }),
      ).toMatchObject({
        status: LeadStatus.NEW,
        operatorId: null,
        bookedUntil: null,
      });
      expect(
        await leadDb
          .getRepository(LeadHistory)
          .findOneByOrFail({ leadId: fresh.id, field: 'release' }),
      ).toMatchObject({
        newValue: { operatorId: null, reason: 'APPROVAL_REVOKED' },
        note: expect.stringContaining('tasdig‘i qaytarib olindi'),
      });
      expect(
        await leadDb
          .getRepository(OperatorState)
          .findOneByOrFail({ operatorId: operator.id }),
      ).toMatchObject({ state: OperatorWorkState.OFFLINE });

      // qayta ariza va tasdiq — yana ishlaydi
      const again = await submit(operator.token, { tin: operator.tin });
      expect(again.status).toBe(201);
      expect((await decide(again.body.data.id, 'approve')).status).toBe(200);
      await online(operator.token);
      expect((await takeNext(operator.token)).body.data.id).toBe(fresh.id);

      // eski sahifadan takror: yangi tasdiq va bron o‘z joyida
      expect(code(await revoke(operator.applicationId))).toEqual([
        409,
        'APPLICATION_CLOSED',
      ]);
      expect(
        await leadDb.getRepository(Lead).findOneByOrFail({ id: fresh.id }),
      ).toMatchObject({
        status: LeadStatus.BOOKED,
        operatorId: operator.id,
      });
      expect((await online(operator.token)).status).toBe(200);
    });

    it('sababsiz — 400; tekshiruvdagi yoki rad etilgan ariza — 409; takror — xavfsiz, audit bitta', async () => {
      const waiting = await applicant();
      expect((await decide(waiting.applicationId, 'revoke')).status).toBe(400);
      expect(code(await revoke(waiting.applicationId))).toEqual([
        409,
        'APPLICATION_CLOSED',
      ]);
      const operator = await approved();
      const answers = await Promise.all([
        revoke(operator.applicationId),
        revoke(operator.applicationId, admin2),
      ]);
      expect(answers.map((a) => a.status)).toEqual([200, 200]);
      expect(
        await audits('operator.application.revoke', operator.id),
      ).toHaveLength(1);
    });

    it('lead-service javob bermasa — tasdiq baribir qaytariladi (releasedBookings null), takror so‘rov bronni qaytaradi', async () => {
      const operator = await approved();
      await online(operator.token);
      const lead = await addLead();
      await takeNext(operator.token);
      leadDown = true;
      const answer = await revoke(operator.applicationId);
      expect([answer.status, answer.body.data.releasedBookings]).toEqual([
        200,
        null,
      ]);
      expect(
        code(
          await call('GET', `/operator/leads/${lead.id}`, {
            token: operator.token,
          }),
        ),
      ).toEqual([403, 'OPERATOR_NOT_APPROVED']);
      leadDown = false;
      // holati «Ishda» bo‘lib qolgan bo‘lsa ham nazoratchi unga lid o‘tkaza olmaydi
      const supervisor = await addStaff(Role.SUPERVISOR);
      const transferred = await addLead();
      expect(
        await leadDb
          .getRepository(OperatorState)
          .findOneByOrFail({ operatorId: operator.id }),
      ).toMatchObject({ state: OperatorWorkState.ONLINE });
      expect(
        code(
          await call('POST', `/supervisor/leads/${transferred.id}/transfer`, {
            token: supervisor.token,
            body: { operatorId: operator.id },
          }),
        ),
      ).toEqual([409, 'OPERATOR_OFFLINE']);
      expect(
        (await revoke(operator.applicationId)).body.data.releasedBookings,
      ).toBe(1);
    });
  });

  describe('kirish va rejimlar', () => {
    const smsLogin = async (phone: string) => {
      const sent = await call('POST', '/auth/otp/send', {
        body: { phone, purpose: 'LOGIN' },
      });
      if (sent.status !== 200) return sent;
      return call('POST', '/auth/otp/verify', {
        body: { phone, purpose: 'LOGIN', code: lastCode(phone) },
      });
    };

    it('YaTT operator SMS kod bilan qayta kiradi (tasdiqlanmagan ham); shtatdagi operator — yo‘q, u parol bilan', async () => {
      const operator = await applicant();
      const again = await smsLogin(operator.phone);
      expect(again.status).toBe(200);
      expect((await mine(again.body.accessToken)).body.data.status).toBe(
        'PENDING',
      );
      expect(code(await takeNext(again.body.accessToken))).toEqual([
        403,
        'OPERATOR_NOT_APPROVED',
      ]);
      const staff = await addStaff(Role.OPERATOR_LEAD);
      expect(code(await smsLogin(staff.phone))).toEqual([
        404,
        'ACCOUNT_NOT_FOUND',
      ]);
      await call('POST', `/admin/users/${operator.id}/block`, {
        token: admin,
        body: { reason: 'Sinov' },
      });
      expect(code(await smsLogin(operator.phone))).toEqual([
        404,
        'ACCOUNT_NOT_FOUND',
      ]);
    });

    it('kirish raqami: YaTT operator PATCH /auth/profile bilan almashtira olmaydi (403, SMS o‘chiq — 409); o‘sha raqam — mumkin; shtatdagi operator — hozirgi parol bilan', async () => {
      const { token, phone } = await approved();
      const patch = (bearer: string, body: object) =>
        call('PATCH', '/auth/profile', { token: bearer, body });
      const foreign = freshPhone();
      expect(await patch(token, { phone: foreign })).toMatchObject({
        status: 403,
        body: { message: PHONE_CHANGE_MESSAGES.CLOSED },
      });
      settings.SMS_LOGIN = 'off';
      expect(code(await patch(token, { phone: foreign }))).toEqual([
        409,
        'SMS_LOGIN_DISABLED',
      ]);
      delete settings.SMS_LOGIN;
      expect(await patch(token, { phone, name: 'Jasur T.' })).toMatchObject({
        status: 200,
        body: { data: { phone, name: 'Jasur T.' } },
      });
      const staff = await addStaff(Role.OPERATOR_LEAD);
      expect(await patch(staff.token, { phone: foreign })).toMatchObject({
        status: 400,
        body: { details: [{ field: 'currentPassword' }] },
      });
      expect(
        await patch(staff.token, {
          phone: foreign,
          currentPassword: STAFF_PASSWORD,
        }),
      ).toMatchObject({ status: 200, body: { data: { phone: foreign } } });
    });

    it('parol: YaTT operator sessiyasining o‘zi bilan qo‘yib bo‘lmaydi — PATCH /auth/profile 400, POST /auth/password/change 409 (SMS yoqiq) yoki 400 (SMS o‘chiq)', async () => {
      const { token, phone } = await approved();
      const password = 'Begona-Parol-2026';
      for (const mode of ['on', 'off']) {
        settings.SMS_LOGIN = mode;
        expect(
          await call('PATCH', '/auth/profile', { token, body: { password } }),
        ).toMatchObject({
          status: 400,
          body: { details: [{ field: 'password' }] },
        });
        const answer = await call('POST', '/auth/password/change', {
          token,
          body: { currentPassword: 'Taxmin-Parol-1', newPassword: password },
        });
        if (mode === 'on')
          expect(code(answer)).toEqual([409, 'SMS_LOGIN_ENABLED']);
        else
          expect(answer).toMatchObject({
            status: 400,
            body: { details: [{ field: 'currentPassword' }] },
          });
        expect(
          (await call('POST', '/auth/login', { body: { phone, password } }))
            .status,
        ).toBe(401);
      }
      delete settings.SMS_LOGIN;
    });

    it('SMS_LOGIN=off: ro‘yxat yopiq (409), superadmin qo‘shgan shtatdagi operator parol bilan kirib lid oladi', async () => {
      const phone = freshPhone();
      settings.SMS_LOGIN = 'off';
      for (const [path, body] of [
        ['/auth/otp/send', { phone, purpose: 'REGISTER' }],
        ['/auth/otp/verify', { phone, purpose: 'REGISTER', code: '123456' }],
        [
          '/auth/register/operator',
          {
            registrationToken: jwt.sign({ sub: phone }),
            offerVersion: '0.9',
            consentVersion: '0.9',
          },
        ],
      ] as const)
        expect(code(await call('POST', path, { body }))).toEqual([
          409,
          'SMS_LOGIN_DISABLED',
        ]);

      const created = await call('POST', '/admin/team', {
        token: superadmin,
        body: { name: 'Operator', phone, role: 'OPERATOR_LEAD' },
      });
      expect(created.body.data).toMatchObject({
        isActive: true,
        employment: 'STAFF',
      });
      const login = await call('POST', '/auth/login', {
        body: { phone, password: created.body.data.temporaryPassword },
      });
      expect(login.body).toEqual({ accessToken: expect.any(String) });
      const token = login.body.accessToken;
      await online(token);
      const lead = await addLead();
      expect((await takeNext(token)).body.data.id).toBe(lead.id);
      // shtatdagi xodim parolini hozirgi parol bilan almashtiradi
      const change = (currentPassword: string) =>
        call('POST', '/auth/password/change', {
          token,
          body: { currentPassword, newPassword: 'Yangi-Parol-2026' },
        });
      expect((await change('x')).status).toBe(400);
      expect((await change(created.body.data.temporaryPassword)).status).toBe(
        200,
      );
    });

    it('SMS_LOGIN=off: ilgari ro‘yxatdan o‘tgan YaTT operator sessiyasi va tasdiq ishlaydi; admin bergan parol bilan kirsa — almashtiradi, darvoza qoladi', async () => {
      const operator = await applicant();
      settings.SMS_LOGIN = 'off';
      expect((await mine(operator.token)).body.data.status).toBe('PENDING');
      const reset = await call(
        'POST',
        `/admin/users/${operator.id}/password/reset`,
        { token: admin, body: { delivery: 'SHOW' } },
      );
      const password = reset.body.data.temporaryPassword;
      const login = await call('POST', '/auth/login', {
        body: { phone: operator.phone, password },
      });
      expect(login.body).toMatchObject({ mustChangePassword: true });
      expect(code(await mine(login.body.accessToken))).toEqual([
        403,
        'PASSWORD_CHANGE_REQUIRED',
      ]);
      const changed = await call('POST', '/auth/password/change', {
        token: login.body.accessToken,
        body: { currentPassword: password, newPassword: 'Yangi-Parol-2026' },
      });
      expect(changed.status).toBe(200);
      const token = changed.body.accessToken;
      expect(code(await takeNext(token))).toEqual([
        403,
        'OPERATOR_NOT_APPROVED',
      ]);
      expect((await decide(operator.applicationId, 'approve')).status).toBe(
        200,
      );
      await online(token);
      await addLead();
      expect((await takeNext(token)).status).toBe(200);
      // SMS qayta yoqildi: o‘chiq paytdagi parol ishlamaydi, admin parol bera olmaydi
      delete settings.SMS_LOGIN;
      expect(
        (
          await call('POST', '/auth/login', {
            body: { phone: operator.phone, password: 'Yangi-Parol-2026' },
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await call('POST', `/admin/users/${operator.id}/password/reset`, {
            token: admin,
            body: { delivery: 'SHOW' },
          })
        ).status,
      ).toBe(409);
    });

    it('telefondan: ro‘yxat va ariza ochiq, tasdiqdan keyin — masofaviy ruxsat qoidasi (BE-78)', async () => {
      const { token } = await register(freshPhone(), PHONE_UA);
      const sent = await submit(token, {}, undefined, PHONE_UA);
      expect(sent.status).toBe(201);
      const phoneMine = () =>
        call('GET', '/operator/application', { token, agent: PHONE_UA });
      expect((await phoneMine()).body.data.status).toBe('PENDING');
      expect(code(await takeNext(token, PHONE_UA))).toEqual([
        403,
        'OPERATOR_NOT_APPROVED',
      ]);
      await decide(sent.body.data.id, 'approve');
      expect(code(await phoneMine())).toEqual([403, 'REMOTE_ACCESS_DENIED']);
      expect((await mine(token)).body.data.status).toBe('APPROVED'); // kompyuterdan
      const { id } = (await call('GET', '/auth/me', { token })).body.data;
      await call('PUT', `/admin/operators/${id}/remote-access`, {
        token: admin,
        body: { allowed: true },
      });
      expect((await phoneMine()).status).toBe(200);
    });

    it('refresh: tasdiqlanmagan operator sessiyasi yangilanadi, darvoza qoladi', async () => {
      const phone = freshPhone();
      await call('POST', '/auth/otp/send', {
        body: { phone, purpose: 'REGISTER' },
      });
      const verified = await call('POST', '/auth/otp/verify', {
        body: { phone, purpose: 'REGISTER', code: lastCode(phone) },
      });
      const answer = await call('POST', '/auth/register/operator', {
        body: {
          registrationToken: verified.body.data.registrationToken,
          offerVersion: '0.9',
          consentVersion: '0.9',
        },
      });
      const refreshToken = /refreshToken=([^;]+)/.exec(
        answer.headers.get('set-cookie')!,
      )![1];
      const refreshed = await call('POST', '/auth/refresh', {
        body: { refreshToken },
      });
      expect(refreshed.status).toBe(200);
      expect(code(await takeNext(refreshed.body.accessToken))).toEqual([
        403,
        'OPERATOR_NOT_APPROVED',
      ]);
    });
  });

  describe('oferta yangilandi, rol almashdi', () => {
    it('superadmin rolni almashtirsa — ariza yopiladi, STAFF bo‘ladi, yangi rol bilan ishlaydi', async () => {
      const operator = await applicant();
      const changed = await call('PATCH', `/admin/users/${operator.id}/role`, {
        token: superadmin,
        body: { role: 'SUPERVISOR' },
      });
      expect(changed.status).toBe(200);
      expect(
        await row(
          `SELECT u.employment, u.is_active AS active, a.status, a.reason, a.closed_at IS NOT NULL AS closed
             FROM identity.users u JOIN identity.operator_application a ON a.user_id = u.id WHERE u.id = $1`,
          [operator.id],
        ),
      ).toEqual({
        employment: OperatorEmployment.STAFF,
        active: true,
        status: 'CLOSED',
        reason: 'Rol almashtirildi',
        closed: true,
      });
      expect(code(await decide(operator.applicationId, 'approve'))).toEqual([
        409,
        'APPLICATION_CLOSED',
      ]);
    });

    it.each([
      ['YaTT', '/admin/users', 'WAREHOUSE'],
      ['shtatdagi', '/admin/team', 'FINANCE'],
    ])(
      '%s operator rolini %s orqali %s ga almashtirsa — bronlari navbatga, holati «chiqdi»; nazoratchi unga lid o‘tkaza olmaydi',
      async (kind, path, role) => {
        const operator =
          kind === 'YaTT'
            ? await approved()
            : await addStaff(Role.OPERATOR_LEAD);
        const supervisor = await addStaff(Role.SUPERVISOR);
        const setRole = (to: string) =>
          call('PATCH', `${path}/${operator.id}/role`, {
            token: superadmin,
            body: { role: to },
          });
        const stateOf = async () =>
          (
            await leadDb
              .getRepository(OperatorState)
              .findOneByOrFail({ operatorId: operator.id })
          ).state;
        await online(operator.token);
        const lead = await addLead();
        expect((await takeNext(operator.token)).body.data.id).toBe(lead.id);

        // lead-service javob bermadi: rol baribir almashadi, holat «Ishda» bo‘lib qoladi
        leadDown = true;
        const changed = await setRole(role);
        leadDown = false;
        expect([changed.status, changed.body.data.role]).toEqual([200, role]);
        expect(await stateOf()).toBe(OperatorWorkState.ONLINE);
        const waiting = await addLead();
        const refused = await call(
          'POST',
          `/supervisor/leads/${waiting.id}/transfer`,
          { token: supervisor.token, body: { operatorId: operator.id } },
        );
        expect(code(refused)).toEqual([409, 'OPERATOR_OFFLINE']);
        expect(refused.raw).toContain('lid bilan ishlamaydi');
        expect(
          await leadDb.getRepository(Lead).findOneByOrFail({ id: waiting.id }),
        ).toMatchObject({ status: LeadStatus.NEW, operatorId: null });

        // takror so‘rov bronni qaytaradi va holatni yopadi
        expect((await setRole(role)).status).toBe(200);
        expect(
          await leadDb.getRepository(Lead).findOneByOrFail({ id: lead.id }),
        ).toMatchObject({
          status: LeadStatus.NEW,
          operatorId: null,
          bookedUntil: null,
        });
        expect(
          await leadDb
            .getRepository(LeadHistory)
            .findOneByOrFail({ leadId: lead.id, field: 'release' }),
        ).toMatchObject({
          newValue: { operatorId: null, reason: 'ROLE_CHANGED' },
          note: expect.stringContaining('roli almashdi'),
        });
        expect(await stateOf()).toBe(OperatorWorkState.OFFLINE);
      },
    );

    it('operator nazoratchi bo‘lsa — lid bilan ishlay oladi: bron va holat o‘z joyida', async () => {
      const operator = await approved();
      await online(operator.token);
      const lead = await addLead();
      await takeNext(operator.token);
      expect(
        (
          await call('PATCH', `/admin/users/${operator.id}/role`, {
            token: superadmin,
            body: { role: 'SUPERVISOR' },
          })
        ).status,
      ).toBe(200);
      expect(
        await leadDb.getRepository(Lead).findOneByOrFail({ id: lead.id }),
      ).toMatchObject({ status: LeadStatus.BOOKED, operatorId: operator.id });
      expect(
        await leadDb
          .getRepository(OperatorState)
          .findOneByOrFail({ operatorId: operator.id }),
      ).toMatchObject({ state: OperatorWorkState.ONLINE });
    });

    it.each([
      ['YaTT', 'POST', 'blok', 'ACCOUNT_BLOCKED', 'bloklandi'],
      ['shtatdagi', 'POST', 'blok', 'ACCOUNT_BLOCKED', 'bloklandi'],
      ['shtatdagi', 'DELETE', 'o‘chirish', 'ACCOUNT_DELETED', 'o‘chirildi'],
    ])(
      '%s operator hisobi yopilsa (%s: %s) — bronlari darhol navbatga, holati «chiqdi», lid tarixida sababi',
      async (kind, method, _action, reason, note) => {
        const operator =
          kind === 'YaTT'
            ? await approved()
            : await addStaff(Role.OPERATOR_LEAD);
        await online(operator.token);
        const lead = await addLead();
        expect((await takeNext(operator.token)).body.data.id).toBe(lead.id);

        const closed = await close(operator.id, method);
        if (method === 'DELETE') {
          expect(closed.status).toBe(200);
          expect(closed.body.data).toEqual({ id: operator.id, removed: true });
        } else {
          expect(closed.status).toBe(201);
          expect(closed.body.data).toMatchObject({ isBlocked: true });
        }
        expect(
          await leadDb.getRepository(Lead).findOneByOrFail({ id: lead.id }),
        ).toMatchObject({
          status: LeadStatus.NEW,
          operatorId: null,
          bookedUntil: null,
        });
        expect(
          await leadDb
            .getRepository(LeadHistory)
            .findOneByOrFail({ leadId: lead.id, field: 'release' }),
        ).toMatchObject({
          oldValue: { operatorId: operator.id },
          newValue: { operatorId: null, reason },
          note: expect.stringContaining(note),
        });
        expect(await workState(operator.id)).toBe(OperatorWorkState.OFFLINE);
      },
    );

    it('lead-service javob bermasa ham hisob yopiladi; blokni takrorlash bronni qaytaradi', async () => {
      const blocked = await approved();
      const removed = await addStaff(Role.OPERATOR_LEAD);
      const leads: string[] = [];
      for (const operator of [blocked, removed]) {
        await online(operator.token);
        leads.push((await addLead()).id);
        await takeNext(operator.token);
      }
      leadDown = true;
      expect((await close(blocked.id, 'POST')).status).toBe(201);
      expect((await close(removed.id, 'DELETE')).status).toBe(200);
      leadDown = false;
      for (const operator of [blocked, removed]) {
        expect(await workState(operator.id)).toBe(OperatorWorkState.ONLINE);
        expect((await call('GET', '/auth/me', operator)).status).toBe(401);
      }
      expect((await close(blocked.id, 'POST')).status).toBe(201);
      expect(await workState(blocked.id)).toBe(OperatorWorkState.OFFLINE);
      const [first, second] = await Promise.all(
        leads.map((id) =>
          leadDb.getRepository(Lead).findOneByOrFail({ id: String(id) }),
        ),
      );
      expect(first).toMatchObject({ status: LeadStatus.NEW, operatorId: null });
      // o‘chirilgani — bron muddati (10 daqiqa) bilan
      expect(second).toMatchObject({
        status: LeadStatus.BOOKED,
        operatorId: removed.id,
      });
    });

    it('navbat xulosasi: operatorlar ro‘yxatida faqat lid o‘tkazsa bo‘ladiganlar — o‘tkazish qoidasi bilan bir xil; sonlar o‘zgarmaydi', async () => {
      await leadDb.query('TRUNCATE lead.operator_state');
      const supervisor = await addStaff(Role.SUPERVISOR);
      const staff = async (role = Role.OPERATOR_LEAD) => {
        const operator = await addStaff(role);
        expect((await online(operator.token)).status).toBe(200);
        return operator.id;
      };
      const ishda = await staff();
      const nazoratchi = await staff(Role.SUPERVISOR);
      const tasdiqlangan = await approved();
      await online(tasdiqlangan.token);
      const tanaffus = await addStaff(Role.OPERATOR_LEAD);
      const oflayn = await addStaff(Role.OPERATOR_LEAD);
      for (const [operator, state] of [
        [tanaffus, 'BREAK'],
        [oflayn, 'OFFLINE'],
      ] as const)
        await call('PUT', '/operator/state', {
          token: operator.token,
          body: { state },
        });

      // hisob yopilganda lead-service javob bermagan: holatlari «Ishda» bo‘lib qolgan
      const [almashgan, bloklangan, ochirilgan] = [
        await staff(),
        await staff(),
        await staff(),
      ];
      const qaytarilgan = await approved();
      await online(qaytarilgan.token);
      await addLead();
      await takeNext(qaytarilgan.token);
      leadDown = true;
      await call('PATCH', `/admin/team/${almashgan}/role`, {
        token: superadmin,
        body: { role: 'WAREHOUSE' },
      });
      await close(bloklangan, 'POST');
      await close(ochirilgan, 'DELETE');
      await decide(qaytarilgan.applicationId, 'revoke', {
        reason: 'Hujjat eskirgan',
      });
      leadDown = false;
      const former = [almashgan, bloklangan, ochirilgan, qaytarilgan.id];
      for (const id of former)
        expect(await workState(id)).toBe(OperatorWorkState.ONLINE);

      const summary = await call('GET', '/operator/queue-summary', {
        token: supervisor.token,
      });
      expect(summary.status).toBe(200);
      const { operators, ...counts } = summary.body.data as {
        operators: Array<{ operatorId: string; name: string; state: string }>;
      };
      // sobiq operatorning yopilmagan broni jami sonda qoladi
      expect(counts).toEqual({ newLeads: 0, dueCallbacks: 0, booked: 1 });
      const byId = (a: string, b: string) => Number(a) - Number(b);
      expect(operators.map((o) => o.operatorId)).toEqual(
        [ishda, nazoratchi, tasdiqlangan.id, tanaffus.id, oflayn.id].sort(byId),
      );
      expect(
        operators
          .filter((o) => [tanaffus.id, oflayn.id].includes(o.operatorId))
          .map((o) => [o.operatorId, o.state, o.name]),
      ).toEqual([
        [tanaffus.id, 'BREAK', Role.OPERATOR_LEAD],
        [oflayn.id, 'OFFLINE', Role.OPERATOR_LEAD],
      ]);

      // ro‘yxat va o‘tkazish bir qoidadan: «Ishda» gilardan ro‘yxatdagisiga — 201, qolganiga — 409
      const listed = new Set(operators.map((o) => o.operatorId));
      for (const id of [ishda, nazoratchi, tasdiqlangan.id, ...former]) {
        const lead = await addLead();
        const answer = await call(
          'POST',
          `/supervisor/leads/${lead.id}/transfer`,
          { token: supervisor.token, body: { operatorId: id } },
        );
        expect([id, answer.status]).toEqual([id, listed.has(id) ? 201 : 409]);
      }
    });

    it('jamoadan o‘chirilsa tasdiq davri tugaydi, STIR bo‘shaydi', async () => {
      const operator = await approved();
      expect(
        (
          await call('DELETE', `/admin/team/${operator.id}`, {
            token: superadmin,
          })
        ).status,
      ).toBe(200);
      expect((await mine(operator.token)).status).toBe(401);
      const again = await applicant(operator.tin);
      expect((await decide(again.applicationId, 'approve')).status).toBe(200);
    });

    it('BE-81 qoidasi (hujjatdagi so‘rov): tasdiq paytida FREELANCE — qaytarib olish va o‘chirishdan keyin ham; rol almashgach STAFF', async () => {
      const freelanceAt = async (userId: string, at: Date) =>
        (
          await row(
            `SELECT employment = 'FREELANCE' OR COALESCE(freelance_ended_at > $2, false) AS freelance
             FROM identity.users WHERE id = $1`,
            [userId, at],
          )
        ).freelance;
      const revoked = await approved();
      const staff = await addStaff(Role.OPERATOR_LEAD);
      const before = new Date();
      await decide(revoked.applicationId, 'revoke', { reason: 'Sinov uchun' });
      // qaror paytida yo‘lda bo‘lgan tasdiq ham YaTT niki
      expect(await freelanceAt(revoked.id, before)).toBe(true);
      expect(await freelanceAt(revoked.id, new Date())).toBe(true);
      expect(await freelanceAt(staff.id, before)).toBe(false);

      // tasdig‘i qaytarilgan operator rol orqali shtatga o‘tdi
      for (const role of ['SUPERVISOR', 'OPERATOR_LEAD'])
        expect(
          (
            await call('PATCH', `/admin/users/${revoked.id}/role`, {
              token: superadmin,
              body: { role },
            })
          ).status,
        ).toBe(200);
      expect(await freelanceAt(revoked.id, before)).toBe(true);
      expect(await freelanceAt(revoked.id, new Date())).toBe(false);

      const deleted = await approved();
      await call('DELETE', `/admin/team/${deleted.id}`, { token: superadmin });
      expect(await freelanceAt(deleted.id, new Date())).toBe(true);
    });

    it('ofertaning yangi versiyasi: ariza yuborishdan oldin qabul qilinadi; tasdiqlangan operatorni to‘xtatmaydi', async () => {
      const working = await approved();
      const { token } = await register();
      expect((await publish('operator-offer', '1.1')).status).toBe(200);
      expect((await mine(token)).body.data.pendingAgreements).toEqual([
        { type: 'operator-offer', version: '1.1' },
      ]);
      expect(code(await submit(token))).toEqual([409, 'OFFER_NOT_ACCEPTED']);
      const accept = (type: string, version: string, by = token) =>
        call('POST', '/operator/application/agreements', {
          token: by,
          body: { type, version },
        });
      expect(code(await accept('operator-offer', '0.9'))).toEqual([
        400,
        'OFFER_NOT_ACCEPTED',
      ]);
      expect((await accept('affiliate-offer', '1.0')).status).toBe(400);
      expect(
        (await accept('operator-offer', '1.1')).body.data.pendingAgreements,
      ).toEqual([]);
      expect((await submit(token)).body.data).toMatchObject({
        status: 'PENDING',
        offerVersion: '1.1',
      });
      expect((await online(working.token)).status).toBe(200);
      expect(
        (await mine(working.token)).body.data.pendingAgreements,
      ).toHaveLength(1);
      expect(
        (await accept('operator-offer', '1.1', working.token)).status,
      ).toBe(200);
    });
  });

  it('migratsiya: YaTT operator bor bazada `down` to‘xtaydi — tasdiqlanmagan operator oddiy operatorga aylanib qolmasin', async () => {
    const runner = identityDb.createQueryRunner();
    try {
      await runner.startTransaction();
      await expect(
        new YattOperator1800000140080().down(runner),
      ).rejects.toThrow('YaTT operator bor');
      // YaTT operatorlar qolmasa — orqaga va yana oldinga; mavjud operatorlar STAFF
      await runner.query('DELETE FROM identity.operator_application');
      await runner.query(
        `UPDATE identity.users SET employment = 'STAFF' WHERE employment = 'FREELANCE' AND NOT is_deleted`,
      ); // o‘chirilgan hisoblar to‘smaydi
      await new YattOperator1800000140080().down(runner);
      await new YattOperator1800000140080().up(runner);
      expect(
        await runner.query(
          `SELECT DISTINCT employment FROM identity.users WHERE role = 'OPERATOR_LEAD'`,
        ),
      ).toEqual([{ employment: 'STAFF' }]);
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });
});
