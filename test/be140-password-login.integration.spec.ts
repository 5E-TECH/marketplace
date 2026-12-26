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
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  ActivityLog,
  ActivityLogService,
  AllExceptionsFilter,
  WholesalerDocumentKind,
  JwtAuthGuard,
  LEAD_CATALOG_RPC,
  RmqClient,
  Role,
  RolesGuard,
  STAFF_ROLES,
  TransformInterceptor,
} from '@app/common';
import { AdminUserAccountsController } from '../apps/api-gateway/src/admin/admin-user-accounts.controller';
import { AdminUserSecurityController } from '../apps/api-gateway/src/admin/admin-user-security.controller';
import { AdminUsersController } from '../apps/api-gateway/src/admin/admin-users.controller';
import { AffiliateProfileController } from '../apps/api-gateway/src/affiliate-account/affiliate-profile.controller';
import { AuthController as GatewayAuthController } from '../apps/api-gateway/src/auth/auth.controller';
import { CurrentRoleGuard } from '../apps/api-gateway/src/auth/current-role.guard';
import { AffiliateStreamsController } from '../apps/api-gateway/src/leads/affiliate-streams.controller';
import { AdminWholesalerCabinetController } from '../apps/api-gateway/src/wholesaler-cabinet/admin-wholesaler-cabinet.controller';
import { SignedLinkService } from '../apps/api-gateway/src/wholesaler-cabinet/signed-link';
import { WholesalerCabinetController } from '../apps/api-gateway/src/wholesaler-cabinet/wholesaler-cabinet.controller';
import { WholesalerProfileChangesController } from '../apps/api-gateway/src/wholesaler-cabinet/wholesaler-profile-changes.controller';
import { CATALOG_DB } from '../apps/catalog-service/src/database';
import { Product } from '../apps/catalog-service/src/entities/product.entity';
import { Shop } from '../apps/catalog-service/src/entities/shop.entity';
import { WholesalerCabinetController as CatalogCabinetController } from '../apps/catalog-service/src/wholesaler-cabinet/wholesaler-cabinet.controller';
import { WholesalerCabinetService } from '../apps/catalog-service/src/wholesaler-cabinet/wholesaler-cabinet.service';
import { WholesalerChangeRequestController } from '../apps/catalog-service/src/wholesaler-cabinet/wholesaler-change-request.controller';
import { WholesalerChangeRequestService } from '../apps/catalog-service/src/wholesaler-cabinet/wholesaler-change-request.service';
import { WholesalerController } from '../apps/catalog-service/src/wholesaler.controller';
import { WholesalerService } from '../apps/catalog-service/src/wholesaler.service';
import { AccountChangeController } from '../apps/identity-service/src/account-change/account-change.controller';
import { AccountChangeService } from '../apps/identity-service/src/account-change/account-change.service';
import { AdminUserAccessController } from '../apps/identity-service/src/admin-user-access/admin-user-access.controller';
import { AdminUserAccessService } from '../apps/identity-service/src/admin-user-access/admin-user-access.service';
import { AffiliateAuthController } from '../apps/identity-service/src/affiliate-auth/affiliate-auth.controller';
import { AffiliateAuthService } from '../apps/identity-service/src/affiliate-auth/affiliate-auth.service';
import { OtpGuardService } from '../apps/identity-service/src/affiliate-auth/otp-guard.service';
import { AuditController } from '../apps/identity-service/src/audit/audit.controller';
import { AuthController } from '../apps/identity-service/src/auth/auth.controller';
import { AuthService } from '../apps/identity-service/src/auth/auth.service';
import { CustomerAuthService } from '../apps/identity-service/src/customer-auth/customer-auth.service';
import { IDENTITY_DB } from '../apps/identity-service/src/database';
import { AuthSession } from '../apps/identity-service/src/entities/auth-session.entity';
import { User } from '../apps/identity-service/src/entities/user.entity';
import { AccountController } from '../apps/identity-service/src/password-login/account.controller';
import { AccountService } from '../apps/identity-service/src/password-login/account.service';
import { UserSecurityController } from '../apps/identity-service/src/user-security/user-security.controller';
import { UserSecurityService } from '../apps/identity-service/src/user-security/user-security.service';
import { CatalogOfferClient } from '../apps/lead-service/src/catalog-offer.client';
import { LEAD_DB } from '../apps/lead-service/src/database';
import { Click, Lead, Stream } from '../apps/lead-service/src/entities';
import { LeadOfferController } from '../apps/lead-service/src/lead-offer.controller';
import { StreamService } from '../apps/lead-service/src/stream.service';
import { RpcRouter } from './rpc-router';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** Sxema qulflari — har servis integratsion testlari bilan bir xil; o‘sish tartibida olinadi. */
const SCHEMAS = [
  ['lead', 2_304_002],
  ['identity', 2_304_003],
  ['catalog', 2_304_004],
] as const;

// har kirish va parol — bcrypt (~60 ms); yuklama ostida ko‘p urinishli testlar 5 soniyaga sig‘maydi
jest.setTimeout(30_000);

const STAFF_PASSWORD = 'Xodim-Parol-2026';
const NEW_PASSWORD = 'Sotuvchi-Yangi-2026';
const WRONG = { status: 401, message: 'Telefon yoki parol xato' };

interface Answer {
  status: number;
  body: any;
  headers: Headers;
}

/**
 * BE-140: gateway HTTP (JwtAuthGuard → CurrentRoleGuard → RolesGuard, validatsiya, xato filtri) → identity, catalog va
 * lead haqiqiy PostgreSQL da. Offer, moliya, ombor va fayl — namuna. `SMS_LOGIN` test ichida almashtiriladi.
 */
describeWithPostgres('BE-140 parol bilan kirish (PostgreSQL)', () => {
  let lock: Client | undefined;
  let app: INestApplication;
  let base: string;
  const sources: Record<string, DataSource> = {};
  const jwt = new JwtService({ secret: 'be140-test-secret-16' });
  const settings: Record<string, string> = {
    JWT_SECRET: 'be140-test-secret-16',
    JWT_REFRESH_SECRET: 'be140-test-refresh-16',
    LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,97,99,33,88,77,95,98',
  };
  const config = new ConfigService(settings);
  const sms: Array<{ phone: string; code: string }> = [];
  const written: string[] = [];
  /** Testda berilgan hamma vaqtinchalik parol — jurnal va bazada ochiq ko‘rinmasin. */
  const issued: string[] = [];
  let customer: CustomerAuthService;
  let cabinet: WholesalerCabinetService;
  let profiles: AffiliateAuthService;
  let superadmin: string;
  let admin: string;
  let next = 0;

  const smsLogin = (value: 'on' | 'off' | undefined) => {
    if (value === undefined) delete settings.SMS_LOGIN;
    else settings.SMS_LOGIN = value;
  };
  const freshPhone = () => `+99890140${String(++next).padStart(4, '0')}`;
  const lastCode = (phone: string) =>
    [...sms].reverse().find((row) => row.phone === phone)!.code;

  const call = async (
    method: string,
    path: string,
    options: { token?: string; body?: unknown } = {},
  ): Promise<Answer> => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      },
      ...(options.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {}),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text ? JSON.parse(text) : null,
      headers: response.headers,
    };
  };
  const login = (phone: string, password: string) =>
    call('POST', '/auth/login', { body: { phone, password } });
  const tokenOf = async (phone: string, password: string): Promise<string> => {
    const answer = await login(phone, password);
    expect(answer).toMatchObject({ status: 201 });
    return answer.body.accessToken;
  };
  const open = async (body: Record<string, unknown>, token = superadmin) => {
    const answer = await call('POST', '/admin/users', { token, body });
    if (answer.body?.data?.temporaryPassword)
      issued.push(answer.body.data.temporaryPassword);
    return answer;
  };
  const reset = async (userId: string, token = admin) => {
    const answer = await call('POST', `/admin/users/${userId}/password/reset`, {
      token,
      body: { delivery: 'SHOW' },
    });
    if (answer.body?.data?.temporaryPassword)
      issued.push(answer.body.data.temporaryPassword);
    return answer;
  };
  const change = (
    token: string,
    currentPassword: string,
    newPassword: string,
  ) =>
    call('POST', '/auth/password/change', {
      token,
      body: { currentPassword, newPassword },
    });
  const acceptOffer = async (token: string) => {
    for (const type of ['affiliate-offer', 'personal-data-consent'])
      expect(
        await call('POST', '/affiliate/agreements', {
          token,
          body: { type, version: '0.9' },
        }),
      ).toMatchObject({ status: 201 });
  };
  const addStaff = async (role: Role, extra: Partial<User> = {}) => {
    const repo = sources.identity.getRepository(User);
    const user = await repo.save(
      repo.create({
        name: role,
        phone: freshPhone(),
        passwordHash: await bcrypt.hash(STAFF_PASSWORD, 4),
        role,
        isActive: true,
        ...extra,
      }),
    );
    return { id: String(user.id), phone: user.phone };
  };
  const addWholesaler = async (name: string): Promise<string> => {
    const n = String(++next).padStart(3, '0');
    const shop = await new WholesalerService(
      sources.catalog.getRepository(Shop),
    ).create({
      name,
      legalType: 'LEGAL_ENTITY',
      tin: `305140${n}`,
      bankName: 'Kapitalbank',
      bankAccount: `20208000900140000${n}`,
      bankMfo: '01158',
      contractNumber: `K-140/${n}`,
      contractDate: '2026-12-01',
    } as never);
    return String(shop.id);
  };
  const row = async (sql: string, params: unknown[] = []) =>
    (await sources.identity.query(sql, params))[0];
  const audits = (action: string, entityId: string) =>
    sources.identity.query(
      `SELECT actor_id::text AS "actorId", meta FROM identity.activity_log
        WHERE action = $1 AND entity_id = $2 ORDER BY id`,
      [action, entityId],
    ) as Promise<Array<{ actorId: string; meta: Record<string, unknown> }>>;
  const code = (answer: Answer) => [answer.status, answer.body.errorCode];

  /** SMS yoqiq: BE-06 yo‘li bilan o‘zi ro‘yxatdan o‘tgan sotuvchi. */
  const registerBySms = async (phone: string): Promise<string> => {
    await call('POST', '/auth/otp/send', {
      body: { phone, purpose: 'REGISTER' },
    });
    const verified = await call('POST', '/auth/otp/verify', {
      body: { phone, purpose: 'REGISTER', code: lastCode(phone) },
    });
    const answer = await call('POST', '/auth/register/affiliate', {
      body: {
        registrationToken: verified.body.data.registrationToken,
        offerVersion: '0.9',
        consentVersion: '0.9',
      },
    });
    expect(answer.status).toBe(201);
    return answer.body.accessToken;
  };
  const loginBySms = async (phone: string): Promise<Answer> => {
    await call('POST', '/auth/otp/send', { body: { phone, purpose: 'LOGIN' } });
    return call('POST', '/auth/otp/verify', {
      body: { phone, purpose: 'LOGIN', code: lastCode(phone) },
    });
  };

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
    await Promise.all(
      [LEAD_DB, IDENTITY_DB, CATALOG_DB].map(async (definition) => {
        sources[definition.schema] = await new DataSource({
          type: 'postgres',
          url,
          schema: definition.schema,
          entities: definition.entities as never,
          migrations: definition.migrations as never,
          migrationsRun: true,
          synchronize: false,
          logging: false,
        }).initialize();
      }),
    );

    const ds = sources.identity;
    const users = ds.getRepository(User);
    const notifications = {
      emit: (_: string, data: { phone: string; code: string }) => {
        if (data.code) sms.push(data);
        return { subscribe: () => undefined };
      },
    } as never;
    const otp = new OtpGuardService(config);
    const auth = new AuthService(
      users,
      ds.getRepository(AuthSession),
      jwt,
      config,
      ds,
      notifications,
      otp,
    );
    const affiliate = new AffiliateAuthService(
      users,
      auth,
      otp,
      jwt,
      config,
      ds,
      notifications,
    );
    profiles = affiliate;
    customer = new CustomerAuthService(otp, jwt, config, ds, notifications);
    const identity = new RpcRouter().add(
      new AuthController(auth),
      new AffiliateAuthController(affiliate),
      new AccountController(new AccountService(ds, config, auth, affiliate)),
      new UserSecurityController(new UserSecurityService(ds, config)),
      new AdminUserAccessController(new AdminUserAccessService(ds, config)),
      new AccountChangeController(
        new AccountChangeService(ds, otp, config, notifications),
      ),
      new AuditController(
        new ActivityLogService(ds.getRepository(ActivityLog)),
        users,
      ),
    );

    const shops = sources.catalog.getRepository(Shop);
    cabinet = new WholesalerCabinetService(
      shops,
      sources.catalog.getRepository(Product),
      sources.catalog,
      {} as never,
      {} as never,
    );
    const catalog = new RpcRouter().add(
      new WholesalerController(new WholesalerService(shops)),
      new CatalogCabinetController(cabinet),
      new WholesalerChangeRequestController(
        new WholesalerChangeRequestService(
          sources.catalog,
          new WholesalerService(shops),
          notifications,
        ),
      ),
    );
    const offer = new RpcRouter().on(
      LEAD_CATALOG_RPC.OFFER_GET,
      ({ productId }: { productId: string }) => ({
        productId,
        name: 'Simsiz quloqchin',
        images: [],
        cpaAvailable: true,
        withdrawn: false,
        approvedPrice: 250_000,
        maxSalePrice: null,
        affiliateFee: 65_000,
        stock: 40,
        creatives: [{ id: '1', type: 'VIDEO', url: 'https://cdn.uz/v.mp4' }],
      }),
    );
    const lead = new RpcRouter().add(
      new LeadOfferController(
        {} as never,
        new StreamService(
          sources.lead.getRepository(Stream),
          sources.lead.getRepository(Click),
          sources.lead.getRepository(Lead),
          new CatalogOfferClient(offer as never),
          config,
        ),
        {} as never,
        {} as never,
        {} as never,
      ),
    );
    const finance = new RpcRouter();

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
        AdminUsersController,
        AdminUserAccountsController,
        AdminUserSecurityController,
        AffiliateProfileController,
        AffiliateStreamsController,
        AdminWholesalerCabinetController,
        WholesalerCabinetController,
        WholesalerProfileChangesController,
      ],
      providers: [
        SignedLinkService,
        { provide: RmqClient.IDENTITY, useValue: identity },
        { provide: RmqClient.CATALOG, useValue: catalog },
        { provide: RmqClient.LEAD, useValue: lead },
        { provide: RmqClient.FINANCE, useValue: finance },
        { provide: RmqClient.INVENTORY, useValue: finance },
        { provide: RmqClient.FILE, useValue: finance },
      ],
    }).compile();
    app = module.createNestApplication({ logger: ['error', 'warn', 'log'] });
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

    for (const stream of [process.stdout, process.stderr])
      jest.spyOn(stream, 'write').mockImplementation(((chunk: unknown) => {
        written.push(String(chunk));
        return true;
      }) as never);

    smsLogin('off');
    superadmin = await tokenOf(
      (await addStaff(Role.SUPERADMIN)).phone,
      STAFF_PASSWORD,
    );
    admin = await tokenOf((await addStaff(Role.ADMIN)).phone, STAFF_PASSWORD);
  }, 300_000);

  afterAll(async () => {
    jest.restoreAllMocks();
    await app?.close();
    for (const ds of Object.values(sources))
      if (ds.isInitialized) {
        await ds.query(
          `DROP SCHEMA IF EXISTS ${(ds.options as { schema: string }).schema} CASCADE`,
        );
        await ds.destroy();
      }
    await lock?.end();
  });

  beforeEach(() => smsLogin('off'));

  it('oferta e’lon qilinmaguncha sotuvchi hisobi ochilmaydi — 409 OFFER_NOT_ACCEPTED, foydalanuvchi yaratilmaydi', async () => {
    const phone = freshPhone();
    expect(
      code(await open({ role: 'AFFILIATE', phone, name: 'Sotuvchi' })),
    ).toEqual([409, 'OFFER_NOT_ACCEPTED']);
    expect(
      await row('SELECT 1 FROM identity.users WHERE phone = $1', [phone]),
    ).toBeUndefined();
    // ofertaning «0.9 — sinov» versiyasi
    const section = JSON.stringify([
      { id: 's1', title: 'Sinov', body: 'Sinov matni' },
    ]);
    for (const type of ['affiliate-offer', 'personal-data-consent'])
      await sources.identity.query(
        `INSERT INTO identity.legal_document (type, version, sections) VALUES ($1, '0.9', $2::jsonb)`,
        [type, section],
      );
  });

  describe('SMS o‘chiq', () => {
    it('TC1: superadmin sotuvchi hisobini ochadi → parol bilan kiradi, parolni almashtiradi, ofertani tasdiqlaydi, sahifa yaratadi', async () => {
      const phone = freshPhone();
      const opened = await open({ role: 'AFFILIATE', phone, name: ' Jasur ' });
      expect(opened.status).toBe(201);
      expect(opened.headers.get('cache-control')).toBe('no-store');
      expect(opened.body.data).toEqual({
        id: expect.any(String),
        role: 'AFFILIATE',
        name: 'Jasur',
        phone,
        createdAt: expect.any(String),
        temporaryPassword: expect.stringMatching(/^[A-Za-z0-9_-]{16}$/),
        mustChangePassword: true,
        wholesaler: null,
      });
      const { id, temporaryPassword } = opened.body.data;

      // kirish: sessiya bor, lekin faqat parolni almashtirish ochiq
      const first = await login(phone, temporaryPassword);
      expect(first).toMatchObject({
        status: 201,
        body: { accessToken: expect.any(String), mustChangePassword: true },
      });
      const temporary = first.body.accessToken;
      expect(
        (await call('GET', '/auth/me', { token: temporary })).body.data,
      ).toMatchObject({ id, role: 'AFFILIATE', mustChangePassword: true });
      for (const [method, path] of [
        ['GET', '/affiliate/profile'],
        ['POST', '/affiliate/agreements'],
        ['POST', '/affiliate/streams'],
        ['PATCH', '/auth/profile'],
        ['GET', '/auth/sessions'],
      ])
        expect([
          path,
          ...code(
            await call(method, path, {
              token: temporary,
              body: method === 'GET' ? undefined : {},
            }),
          ),
        ]).toEqual([path, 403, 'PASSWORD_CHANGE_REQUIRED']);

      // parol almashdi: eski token 401, yangi token shu javobda
      const changed = await change(temporary, temporaryPassword, NEW_PASSWORD);
      expect(changed).toMatchObject({
        status: 200,
        body: { accessToken: expect.any(String) },
      });
      expect((await call('GET', '/auth/me', { token: temporary })).status).toBe(
        401,
      );
      expect((await login(phone, temporaryPassword)).status).toBe(401);
      const token = changed.body.accessToken;
      expect((await login(phone, NEW_PASSWORD)).body).toEqual({
        accessToken: expect.any(String),
      });

      // oferta tasdiqlanmaguncha — faqat profil va tasdiq
      const createStream = () =>
        call('POST', '/affiliate/streams', {
          token,
          body: { productId: '501' },
        });
      expect(code(await createStream())).toEqual([403, 'OFFER_NOT_ACCEPTED']);
      expect(
        code(
          await call('PATCH', '/affiliate/profile', {
            token,
            body: { firstName: 'Jasur', lastName: 'T' },
          }),
        ),
      ).toEqual([403, 'OFFER_NOT_ACCEPTED']);
      const profile = await call('GET', '/affiliate/profile', { token });
      expect(profile.body.data.pendingAgreements).toEqual([
        { type: 'affiliate-offer', version: '0.9' },
        { type: 'personal-data-consent', version: '0.9' },
      ]);
      // yarim tasdiq yetmaydi
      await call('POST', '/affiliate/agreements', {
        token,
        body: { type: 'affiliate-offer', version: '0.9' },
      });
      expect(code(await createStream())).toEqual([403, 'OFFER_NOT_ACCEPTED']);
      await acceptOffer(token);

      const stream = await createStream();
      expect(stream).toMatchObject({
        status: 201,
        body: { data: { productId: '501', code: expect.any(String) } },
      });
      expect(
        await sources.lead.query(
          'SELECT affiliate_id::text AS id FROM lead.stream WHERE code = $1',
          [stream.body.data.code],
        ),
      ).toEqual([{ id }]);
    });

    it('TC2: optovik hisobi katalogdagi optovikka bog‘lanadi → parol bilan kabinetiga kiradi', async () => {
      const wholesalerId = await addWholesaler('Gadget Savdo MChJ');
      const phone = freshPhone();
      const opened = await open({
        role: 'WHOLESALER',
        phone,
        name: 'Akmal Karimov',
        wholesalerId,
      });
      expect(opened).toMatchObject({
        status: 201,
        body: {
          data: {
            role: 'WHOLESALER',
            phone,
            temporaryPassword: expect.any(String),
            wholesaler: {
              id: wholesalerId,
              name: 'Gadget Savdo MChJ',
              status: 'ACTIVE',
            },
          },
        },
      });
      const { id, temporaryPassword } = opened.body.data;
      const temporary = await tokenOf(phone, temporaryPassword);
      expect(
        code(await call('GET', '/wholesaler/profile', { token: temporary })),
      ).toEqual([403, 'PASSWORD_CHANGE_REQUIRED']);
      const token = (await change(temporary, temporaryPassword, NEW_PASSWORD))
        .body.accessToken;
      // optovikda oferta darvozasi yo‘q — shartnoma kabinetda (BE-30)
      const profile = await call('GET', '/wholesaler/profile', { token });
      expect(profile).toMatchObject({
        status: 200,
        body: { data: { id: wholesalerId, ownerUserId: id } },
      });
      expect(profile.body.data.cabinet).toMatchObject({
        phone,
        invitedAt: expect.any(String),
      });
      // boshqa rol yo‘llari yopiq
      expect((await call('GET', '/affiliate/profile', { token })).status).toBe(
        403,
      );
    });

    it('TC3: SMS kirish, SMS ro‘yxat va SMS bilan tiklash yopiq — hamma raqamga bir xil 409, SMS ketmaydi', async () => {
      const known = freshPhone();
      await open({ role: 'AFFILIATE', phone: known, name: 'S' });
      const before = sms.length;
      expect((await call('GET', '/auth/login-methods')).body.data).toEqual({
        smsLogin: false,
      });
      const registrationToken = jwt.sign(
        { sub: known, purpose: 'affiliate-registration' },
        { secret: `${settings.JWT_SECRET}:affiliate-registration` },
      );
      for (const phone of [known, '+998901409999'])
        for (const [path, body] of [
          ['/auth/otp/send', { phone, purpose: 'LOGIN' }],
          ['/auth/otp/send', { phone, purpose: 'REGISTER' }],
          ['/auth/otp/verify', { phone, purpose: 'LOGIN', code: '123456' }],
          ['/auth/otp/verify', { phone, purpose: 'REGISTER', code: '123456' }],
          [
            '/auth/register/affiliate',
            { registrationToken, offerVersion: '0.9', consentVersion: '0.9' },
          ],
          ['/auth/forgot-password', { phone }],
          [
            '/auth/reset-password',
            { phone, code: '123456', newPassword: NEW_PASSWORD },
          ],
        ] as Array<[string, object]>) {
          const answer = await call('POST', path, { body });
          expect([path, ...code(answer)]).toEqual([
            path,
            409,
            'SMS_LOGIN_DISABLED',
          ]);
          expect(answer.body.message).toMatch(/SMS kod vaqtincha o‘chiq/);
        }
      expect(
        code(
          await call('POST', '/auth/register/wholesaler', {
            body: {
              registrationToken,
              contractVersion: '0.9',
              consentVersion: '0.9',
              name: 'X MChJ',
              legalType: 'LEGAL_ENTITY',
              tin: '305140999',
              bankName: 'Kapitalbank',
              bankAccount: '20208000900140000999',
              bankMfo: '01158',
            },
          }),
        ),
      ).toEqual([409, 'SMS_LOGIN_DISABLED']);
      expect(sms).toHaveLength(before);

      // mijoz kirishi (BE-107) — alohida yo‘l, o‘zgarmaydi
      const buyer = freshPhone();
      await customer.sendOtp({ phone: buyer });
      await expect(
        customer.verifyOtp({ phone: buyer, code: lastCode(buyer) }),
      ).resolves.toMatchObject({ accessToken: expect.any(String) });
    });

    it('TC5: parol tiklandi → eski sessiyalar yopiladi, vaqtinchalik parol bilan kirish va yana almashtirish; audit', async () => {
      const phone = freshPhone();
      const { id, temporaryPassword } = (
        await open({ role: 'AFFILIATE', phone, name: 'S' })
      ).body.data;
      const token = (
        await change(
          await tokenOf(phone, temporaryPassword),
          temporaryPassword,
          NEW_PASSWORD,
        )
      ).body.accessToken;
      await acceptOffer(token);
      expect((await call('GET', '/affiliate/streams', { token })).status).toBe(
        200,
      );

      const answer = await reset(id);
      expect(answer).toMatchObject({
        status: 200,
        body: {
          data: { temporaryPassword: expect.any(String), smsSent: false },
        },
      });
      expect((await call('GET', '/auth/me', { token })).status).toBe(401);
      expect(
        await row(
          'SELECT count(*)::int AS open FROM identity.auth_session WHERE user_id = $1 AND revoked_at IS NULL',
          [id],
        ),
      ).toEqual({ open: 0 });
      expect((await login(phone, NEW_PASSWORD)).status).toBe(401);
      const again = await login(phone, answer.body.data.temporaryPassword);
      expect(again.body.mustChangePassword).toBe(true);
      // oferta bir marta tasdiqlangan — parol almashgach darhol ishlaydi
      const renewed = await change(
        again.body.accessToken,
        answer.body.data.temporaryPassword,
        `${NEW_PASSWORD}!`,
      );
      expect(
        (
          await call('GET', '/affiliate/streams', {
            token: renewed.body.accessToken,
          })
        ).status,
      ).toBe(200);

      const superId = (jwt.decode(superadmin) as { sub: string }).sub;
      const adminId = (jwt.decode(admin) as { sub: string }).sub;
      expect(await audits('user.account.open', id)).toEqual([
        {
          actorId: superId,
          meta: {
            role: 'AFFILIATE',
            phoneLast4: phone.slice(-4),
            ip: expect.any(String),
          },
        },
      ]);
      expect(await audits('user.password.reset', id)).toEqual([
        {
          actorId: adminId,
          meta: {
            delivery: 'SHOW',
            smsSent: false,
            sessionsRevoked: 1,
            ip: expect.any(String),
          },
        },
      ]);
      expect(await audits('user.password.change', id)).toMatchObject([
        { actorId: id, meta: { temporary: true } },
        { actorId: id, meta: { temporary: true } },
      ]);
    });

    it('band raqam, noto‘g‘ri maydonlar va ruxsatsiz rollar', async () => {
      const taken = await addStaff(Role.OPERATOR_LEAD);
      const wholesalerId = await addWholesaler('Band raqam MChJ');
      for (const body of [
        { role: 'AFFILIATE', phone: taken.phone, name: 'S' },
        { role: 'WHOLESALER', phone: taken.phone, name: 'S', wholesalerId },
      ])
        expect(code(await open(body))).toEqual([
          409,
          'PHONE_ALREADY_REGISTERED',
        ]);
      const phone = freshPhone();
      for (const body of [
        { role: 'ADMIN', phone, name: 'S' },
        { role: 'WHOLESALER', phone, name: 'S' }, // optoviksiz
        { role: 'AFFILIATE', phone, name: 'S', wholesalerId },
        { role: 'AFFILIATE', phone: '901234567', name: 'S' },
        { role: 'AFFILIATE', phone: '+998201234567', name: 'S' }, // operator kodi
        { role: 'AFFILIATE', phone, name: '  ' },
        { role: 'AFFILIATE', phone, name: 'S', password: 'o‘zim-tanladim' },
      ])
        expect([body, (await open(body)).status]).toEqual([body, 400]);
      expect(
        (
          await open({
            role: 'WHOLESALER',
            phone,
            name: 'S',
            wholesalerId: '999999',
          })
        ).status,
      ).toBe(404);

      for (const role of Object.values(Role).filter(
        (r) => r !== Role.SUPERADMIN,
      )) {
        const staff = await addStaff(role);
        const { auth_version: version } = await row(
          'SELECT auth_version FROM identity.users WHERE id = $1',
          [staff.id],
        );
        const token = jwt.sign({ sub: staff.id, role, authVersion: version });
        expect([
          role,
          (await open({ role: 'AFFILIATE', phone, name: 'S' }, token)).status,
        ]).toEqual([role, 403]);
      }
      expect((await call('POST', '/admin/users', { body: {} })).status).toBe(
        401,
      );
      expect(
        await row('SELECT 1 FROM identity.users WHERE phone = $1', [phone]),
      ).toBeUndefined();
    });

    it('bitta raqam yoki bitta optovik — parallel so‘rovlardan faqat bittasi parol oladi; ikkinchi hisob ochilmaydi', async () => {
      const phone = freshPhone();
      const sellers = await Promise.all(
        [1, 2, 3].map(() => open({ role: 'AFFILIATE', phone, name: 'S' })),
      );
      expect(sellers.map((a) => a.status).sort()).toEqual([201, 409, 409]);
      expect(
        await row(
          'SELECT count(*)::int AS n FROM identity.users WHERE phone = $1',
          [phone],
        ),
      ).toEqual({ n: 1 });

      // bitta optovikka turli raqamlar
      const wholesalerId = await addWholesaler('Poyga MChJ');
      const phones = [freshPhone(), freshPhone()];
      const owners = await Promise.all(
        phones.map((p) =>
          open({ role: 'WHOLESALER', phone: p, name: 'O', wholesalerId }),
        ),
      );
      expect(owners.map((a) => a.status).sort()).toEqual([201, 409]);
      const winner = owners.find((a) => a.status === 201)!.body.data;
      expect(
        await sources.catalog.query(
          'SELECT owner_user_id::text AS id FROM catalog.shop WHERE id = $1',
          [wholesalerId],
        ),
      ).toEqual([{ id: winner.id }]);
      // yutqazgan raqamda parolli hisob yo‘q (erta rad etilsa — qatorning o‘zi ham yo‘q): kira olmaydi, boshqa optovikka
      // shu raqam bilan qayta ochiladi
      const loser = phones.find((p) => p !== winner.phone)!;
      expect(
        await row(
          `SELECT count(*)::int AS n FROM identity.users
            WHERE phone = $1 AND (account_opened_at IS NOT NULL OR sms_off_password_at IS NOT NULL)`,
          [loser],
        ),
      ).toEqual({ n: 0 });
      expect(
        (
          await open({
            role: 'WHOLESALER',
            phone: loser,
            name: 'O',
            wholesalerId: await addWholesaler('Ikkinchi MChJ'),
          })
        ).status,
      ).toBe(201);

      // bitta optovik va bitta raqam (ikki marta bosildi)
      const twice = await addWholesaler('Ikki bosish MChJ');
      const body = {
        role: 'WHOLESALER',
        phone: freshPhone(),
        name: 'O',
        wholesalerId: twice,
      };
      const double = await Promise.all([open(body), open(body)]);
      expect(double.map((a) => a.status).sort()).toEqual([201, 409]);
      const password = double.find((a) => a.status === 201)!.body.data
        .temporaryPassword;
      expect((await login(body.phone, password)).status).toBe(201);

      // ketma-ket takror: parol qaytmaydi; boshqa optovikka shu hisob — 409, egasi bor optovikka yangi raqam — 409
      for (const repeat of [
        body,
        { ...body, wholesalerId: await addWholesaler('Uchinchi MChJ') },
        { ...body, phone: freshPhone() },
      ]) {
        const answer = await open(repeat);
        expect(answer.status).toBe(409);
        expect(JSON.stringify(answer.body)).not.toContain('temporaryPassword');
        if (repeat.phone !== body.phone)
          expect(
            await row('SELECT 1 FROM identity.users WHERE phone = $1', [
              repeat.phone,
            ]),
          ).toBeUndefined();
      }
    });

    it('bog‘langan, lekin hali ochilmagan optovik (`/owner` yoki chala qolgan so‘rov): birinchi parolni faqat superadmin beradi', async () => {
      const link = async (phone: string) => {
        const wholesalerId = await addWholesaler(`Chala ${next} MChJ`);
        const answer = await call(
          'POST',
          `/admin/wholesalers/${wholesalerId}/owner`,
          { token: admin, body: { phone, name: 'Optovik' } },
        );
        expect(answer.status).toBe(200);
        return { wholesalerId, id: answer.body.data.ownerUserId as string };
      };
      const phone = freshPhone();
      const { wholesalerId, id } = await link(phone);
      // ADMIN bog‘lash va parolni tiklash orqali hisob ocha olmaydi
      expect((await reset(id)).status).toBe(403);
      expect(
        (await call('GET', `/admin/users/${id}`, { token: admin })).status,
      ).toBe(200);
      // superadmin o‘sha raqam bilan so‘rovni davom ettiradi; boshqa raqam — 409
      const body = { role: 'WHOLESALER', name: 'Optovik', wholesalerId };
      expect((await open({ ...body, phone: freshPhone() })).status).toBe(409);
      const opened = await open({ ...body, phone });
      expect(opened).toMatchObject({ status: 201, body: { data: { id } } });
      expect(await audits('user.account.open', id)).toHaveLength(1);
      expect((await open({ ...body, phone })).status).toBe(409);
      // ochilgach ADMIN ham tiklaydi
      expect((await reset(id)).status).toBe(200);

      // superadmin tiklash bilan ham ochadi — keyin ADMIN tiklay oladi
      const second = await link(freshPhone());
      expect((await reset(second.id, superadmin)).status).toBe(200);
      expect(await audits('user.password.reset', second.id)).toMatchObject([
        { meta: { opened: true } },
      ]);
      expect((await reset(second.id)).status).toBe(200);
    });

    it('bloklangan hisob: to‘g‘ri parol bilan ham kirmaydi, ochiq token 401; faol bo‘lmagani ham', async () => {
      const phone = freshPhone();
      const { id, temporaryPassword } = (
        await open({ role: 'AFFILIATE', phone, name: 'S' })
      ).body.data;
      const token = await tokenOf(phone, temporaryPassword);
      expect(
        (
          await call('POST', `/admin/users/${id}/block`, {
            token: admin,
            body: {},
          })
        ).status,
      ).toBe(201);
      expect((await call('GET', '/auth/me', { token })).status).toBe(401);
      expect(await login(phone, temporaryPassword)).toMatchObject({
        status: 401,
        body: { message: 'Hisobingiz bloklangan' },
      });
      // blokdagi raqamga yangi hisob ochilmaydi; parolni tiklash blokni ochmaydi
      expect((await open({ role: 'AFFILIATE', phone, name: 'S' })).status).toBe(
        409,
      );
      const renewed = (await reset(id)).body.data.temporaryPassword;
      expect((await login(phone, renewed)).status).toBe(401);
      await call('POST', `/admin/users/${id}/unblock`, {
        token: admin,
        body: {},
      });
      expect((await login(phone, renewed)).status).toBe(201);
      await sources.identity.query(
        'UPDATE identity.users SET is_active = false WHERE id = $1',
        [id],
      );
      expect((await login(phone, renewed)).status).toBe(401);
    });

    it('noto‘g‘ri parol: 10 xatodan keyin 429 — bor va yo‘q raqamga bir xil; admin tiklasa blok ochiladi; xodim blokda ham kiradi', async () => {
      const seller = freshPhone();
      const { id, temporaryPassword } = (
        await open({ role: 'AFFILIATE', phone: seller, name: 'S' })
      ).body.data;
      const staff = await addStaff(Role.WAREHOUSE);
      const answers: Record<string, unknown[]> = {};
      for (const phone of [seller, '+998901408888', staff.phone]) {
        // parallel urinishlar ham chegaradan oshmaydi
        const tries = await Promise.all(
          Array.from({ length: 12 }, () => login(phone, 'Notogri-parol')),
        );
        expect(tries.filter((a) => a.status === 401)).toHaveLength(10);
        const blocked = await login(phone, 'Notogri-parol');
        expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(800);
        answers[phone] = [
          tries.find((a) => a.status === 401)!.body,
          { ...blocked.body, retryAfterSeconds: 0 },
        ];
      }
      const [first, ...rest] = Object.values(answers);
      expect(first).toEqual([
        expect.objectContaining({
          statusCode: 401,
          message: WRONG.message,
        }),
        expect.objectContaining({ statusCode: 429, errorCode: 'RATE_LIMITED' }),
      ]);
      for (const other of rest) expect(other).toEqual(first);

      // sotuvchi blokda to‘g‘ri parol bilan ham kutadi, xodimni begona odam qulflab qo‘ya olmaydi
      expect((await login(seller, temporaryPassword)).status).toBe(429);
      expect((await login(staff.phone, STAFF_PASSWORD)).status).toBe(201);
      const renewed = (await reset(id)).body.data.temporaryPassword;
      expect((await login(seller, renewed)).status).toBe(201);
    });

    it('parol tiklash paytida parallel profil saqlash eski parolni va eski sessiyani qaytarib qo‘ymaydi', async () => {
      const phone = freshPhone();
      const { id, temporaryPassword } = (
        await open({ role: 'AFFILIATE', phone, name: 'S' })
      ).body.data;
      let password: string = temporaryPassword;
      let token = (
        await change(
          await tokenOf(phone, password),
          password,
          (password = NEW_PASSWORD),
        )
      ).body.accessToken;
      await acceptOffer(token);
      for (let round = 0; round < 8; round++) {
        let running = true;
        const old = token;
        const writers = [0, 1, 2, 3].map(async (n) => {
          for (let i = 0; running; i++)
            await (n % 2
              ? call('PATCH', '/auth/profile', {
                  token: old,
                  body: { name: `Ism ${i}` },
                })
              : profiles.updateProfile(id, {
                  firstName: `Ism ${n}${i}`,
                  lastName: 'T',
                }));
        });
        const fresh = (await reset(id)).body.data.temporaryPassword;
        await new Promise((resolve) => setTimeout(resolve, 30));
        running = false;
        await Promise.all(writers);
        expect((await call('GET', '/auth/me', { token: old })).status).toBe(
          401,
        );
        expect((await login(phone, password)).status).toBe(401);
        password = `${NEW_PASSWORD}-${round}`;
        token = (await change(await tokenOf(phone, fresh), fresh, password))
          .body.accessToken;
      }
    });

    it('parolni almashtirish: hozirgi parol noto‘g‘ri, qisqa yoki bir xil — 400; poygada bittasi o‘tadi; PATCH /auth/profile bilan — 400', async () => {
      const phone = freshPhone();
      const { id, temporaryPassword } = (
        await open({ role: 'AFFILIATE', phone, name: 'S' })
      ).body.data;
      const token = await tokenOf(phone, temporaryPassword);
      for (const [current, next_, field] of [
        ['Notogri-parol', NEW_PASSWORD, 'currentPassword'],
        [temporaryPassword, temporaryPassword, 'newPassword'],
        [temporaryPassword, 'ш'.repeat(40), 'newPassword'], // 80 bayt
      ]) {
        const answer = await change(token, current, next_);
        expect(answer).toMatchObject({
          status: 400,
          body: { details: [{ field }] },
        });
      }
      expect((await change(token, temporaryPassword, 'qisqa')).status).toBe(
        400,
      );
      const race = await Promise.all([
        change(token, temporaryPassword, `${NEW_PASSWORD}-1`),
        change(token, temporaryPassword, `${NEW_PASSWORD}-2`),
      ]);
      const won = race.filter((a) => a.status === 200);
      expect(won).toHaveLength(1);
      const fresh = won[0].body.accessToken;
      await acceptOffer(fresh);
      expect(
        await call('PATCH', '/auth/profile', {
          token: fresh,
          body: { password: '1234' },
        }),
      ).toMatchObject({
        status: 400,
        body: { details: [{ field: 'password' }] },
      });
      // parolsiz maydonlar avvalgidek
      expect(
        (
          await call('PATCH', '/auth/profile', {
            token: fresh,
            body: { name: 'Yangi ism' },
          })
        ).status,
      ).toBe(200);
      expect(id).toBeTruthy();
    });

    it('optovik: SMS kod kerak bo‘lgan bank hisobi va raqam almashtirish — 409 va kimga murojaat; so‘rov osilib qolmaydi', async () => {
      const wholesalerId = await addWholesaler('Rekvizit MChJ');
      const phone = freshPhone();
      const { id, temporaryPassword } = (
        await open({ role: 'WHOLESALER', phone, name: 'O', wholesalerId })
      ).body.data;
      const token = (
        await change(
          await tokenOf(phone, temporaryPassword),
          temporaryPassword,
          NEW_PASSWORD,
        )
      ).body.accessToken;
      const before = sms.length;
      const document = await cabinet.addDocument({
        ownerUserId: id,
        kind: WholesalerDocumentKind.KYC,
        objectKey: `private/wholesaler/${wholesalerId}/bank.pdf`,
        fileName: 'bank.pdf',
        contentType: 'application/pdf',
        size: 1000,
      });
      for (const [path, body] of [
        ['phone-change', { phone: freshPhone() }],
        [
          'bank-change',
          {
            bankName: 'Ipotekabank',
            bankMfo: '00873',
            bankAccount: '20208000405128739001',
            documentId: document.id,
          },
        ],
      ] as Array<[string, object]>) {
        const answer = await call('POST', `/wholesaler/profile/${path}`, {
          token,
          body,
        });
        expect([path, ...code(answer)]).toEqual([
          path,
          409,
          'SMS_LOGIN_DISABLED',
        ]);
        expect(answer.body.message).toMatch(/administrator/);
      }
      expect(sms).toHaveLength(before);
      expect(
        await row(
          'SELECT count(*)::int AS n FROM identity.phone_change_request',
        ),
      ).toEqual({ n: 0 });
      // kod kutayotgan bank so‘rovi bekor — keyingi so‘rovni to‘smaydi
      expect(
        await sources.catalog.query(
          'SELECT status FROM catalog.wholesaler_change_request WHERE shop_id = $1',
          [wholesalerId],
        ),
      ).toEqual([{ status: 'CANCELLED' }]);
    });
  });

  describe('rejim almashishi', () => {
    it('ilgari SMS bilan ochilgan sotuvchi: parolsiz kira olmaydi; admin tiklagach kiradi, oferta qayta so‘ralmaydi', async () => {
      smsLogin('on');
      const phone = freshPhone();
      const old = await registerBySms(phone);
      const { id } = (await call('GET', '/auth/me', { token: old })).body.data;
      smsLogin('off');
      // SMS bilan ochilgan sessiya ishlayveradi
      expect(
        (await call('GET', '/affiliate/streams', { token: old })).status,
      ).toBe(200);
      expect((await login(phone, NEW_PASSWORD)).status).toBe(401);
      const password = (await reset(id)).body.data.temporaryPassword;
      expect((await call('GET', '/auth/me', { token: old })).status).toBe(401);
      const token = (
        await change(await tokenOf(phone, password), password, NEW_PASSWORD)
      ).body.accessToken;
      expect((await call('GET', '/affiliate/streams', { token })).status).toBe(
        200,
      );
    });

    it('vaqtinchalik parol bilan ochilgan sessiya SMS yoqilgach to‘liq sessiyaga aylanmaydi (raqami tasdiqlangan sotuvchi)', async () => {
      smsLogin('on');
      const phone = freshPhone();
      const { id } = (
        await call('GET', '/auth/me', { token: await registerBySms(phone) })
      ).body.data;
      smsLogin('off');
      const password = (await reset(id)).body.data.temporaryPassword;
      const entered = await login(phone, password);
      const stolen = entered.body.accessToken;
      const refreshToken = decodeURIComponent(
        /refreshToken=([^;]+)/.exec(
          entered.headers.getSetCookie().join('\n'),
        )![1],
      );

      smsLogin('on');
      const mine = () => call('GET', '/auth/me', { token: stolen });
      expect((await mine()).status).toBe(401);
      expect(
        (
          await call('PATCH', '/auth/profile', {
            token: stolen,
            body: { password: 'Begona-parol-1' },
          })
        ).status,
      ).toBe(401);
      const own = (await loginBySms(phone)).body.accessToken;
      expect(
        (await call('GET', '/affiliate/streams', { token: own })).status,
      ).toBe(200);
      // egasi SMS bilan kirdi — begona sessiya va vaqtinchalik parol o‘ldi, rejim yana almashsa ham
      for (const mode of ['on', 'off'] as const) {
        smsLogin(mode);
        expect((await mine()).status).toBe(401);
        expect(
          (await call('POST', '/auth/refresh', { body: { refreshToken } }))
            .status,
        ).toBe(401);
        expect((await login(phone, password)).status).toBe(401);
        expect(
          (await call('GET', '/affiliate/streams', { token: own })).status,
        ).toBe(200);
      }
    });

    it('ofertasiz eski sotuvchi (rol almashtirilgan) SMS o‘chiq rejimda ofertani tasdiqlaydi, SMS yoqiq rejimda — avvalgidek', async () => {
      const user = await addStaff(Role.AFFILIATE);
      const token = jwt.sign({
        sub: user.id,
        role: Role.AFFILIATE,
        authVersion: 1,
      });
      expect(code(await call('GET', '/affiliate/streams', { token }))).toEqual([
        403,
        'OFFER_NOT_ACCEPTED',
      ]);
      smsLogin('on');
      expect((await call('GET', '/affiliate/streams', { token })).status).toBe(
        200,
      );
    });

    it('SMS qayta yoqildi: SMS o‘chiq paytda berilgan parol ishlamaydi; birinchi SMS kirishda parol yo‘qoladi, oferta baribir shart', async () => {
      const seller = freshPhone();
      const { id, temporaryPassword } = (
        await open({ role: 'AFFILIATE', phone: seller, name: 'S' })
      ).body.data;
      const changedPhone = freshPhone();
      const other = (
        await open({ role: 'AFFILIATE', phone: changedPhone, name: 'S' })
      ).body.data;
      await change(
        await tokenOf(changedPhone, other.temporaryPassword),
        other.temporaryPassword,
        NEW_PASSWORD,
      );

      smsLogin('on');
      for (const [phone, password] of [
        [seller, temporaryPassword],
        [changedPhone, NEW_PASSWORD],
      ])
        expect(await login(phone, password)).toMatchObject({
          status: 401,
          body: { message: WRONG.message },
        });
      const entered = await loginBySms(seller);
      expect(entered.status).toBe(200);
      const token = entered.body.accessToken;
      // SMS bilan kirganda parol so‘ralmaydi, lekin oferta hali tasdiqlanmagan
      expect(
        (await call('GET', '/auth/me', { token })).body.data.mustChangePassword,
      ).toBe(false);
      expect(code(await call('GET', '/affiliate/streams', { token }))).toEqual([
        403,
        'OFFER_NOT_ACCEPTED',
      ]);
      await acceptOffer(token);
      expect((await call('GET', '/affiliate/streams', { token })).status).toBe(
        200,
      );

      smsLogin('off');
      expect((await login(seller, temporaryPassword)).status).toBe(401);
      expect(
        await row(
          'SELECT must_change_password AS must, sms_off_password_at AS at FROM identity.users WHERE id = $1',
          [id],
        ),
      ).toEqual({ must: false, at: null });
    });
  });

  describe('TC4: SMS yoqiq — avvalgi tartib', () => {
    it.each([undefined, 'on' as const])(
      'SMS_LOGIN=%s: sotuvchi parol bilan kira olmaydi, tiklash 409, hisob ochish 409; SMS ro‘yxat va kirish ishlaydi',
      async (value) => {
        smsLogin(value);
        expect((await call('GET', '/auth/login-methods')).body.data).toEqual({
          smsLogin: true,
        });
        const phone = freshPhone();
        const token = await registerBySms(phone);
        const me = (await call('GET', '/auth/me', { token })).body.data;
        expect(me).toMatchObject({ phone, mustChangePassword: false });
        expect(
          (await call('GET', '/affiliate/streams', { token })).status,
        ).toBe(200);
        // ichki belgilar javobga chiqmaydi
        expect(me).not.toHaveProperty('accountOpenedAt');
        expect(me).not.toHaveProperty('smsOffPasswordAt');
        expect(await login(phone, NEW_PASSWORD)).toMatchObject({
          status: 401,
          body: { message: WRONG.message },
        });
        expect(await reset(me.id)).toMatchObject({
          status: 409,
          body: {
            errorCode: 'CONFLICT',
            message:
              'Sotuvchi va optovik SMS kod bilan kiradi — parol tiklanmaydi',
          },
        });
        expect((await loginBySms(phone)).status).toBe(200);
        expect(code(await change(token, 'x', NEW_PASSWORD))).toEqual([
          409,
          'SMS_LOGIN_ENABLED',
        ]);
        const wholesalerId = await addWholesaler(`SMS yoqiq ${next} MChJ`);
        const opened = freshPhone();
        for (const body of [
          { role: 'AFFILIATE', phone: opened, name: 'S' },
          { role: 'WHOLESALER', phone: opened, name: 'S', wholesalerId },
        ])
          expect(code(await open(body))).toEqual([409, 'SMS_LOGIN_ENABLED']);
        expect(
          await row('SELECT 1 FROM identity.users WHERE phone = $1', [opened]),
        ).toBeUndefined();
        // BE-30: optovikka kabinet egasi — avvalgidek, SMS kod bilan kiradi
        expect(
          (
            await call('POST', `/admin/wholesalers/${wholesalerId}/owner`, {
              token: admin,
              body: { phone: opened, name: 'Optovik' },
            })
          ).status,
        ).toBe(200);
        const owner = await loginBySms(opened);
        expect(
          (
            await call('GET', '/wholesaler/profile', {
              token: owner.body.accessToken,
            })
          ).body.data,
        ).toMatchObject({ id: wholesalerId });
        // parol urinishlari hisoblanmaydi (blok faqat SMS o‘chiq rejimda)
        for (let i = 0; i < 11; i++)
          expect((await login(phone, 'Notogri')).status).toBe(401);
      },
    );
  });

  describe('sotuvchi kirish raqami — PATCH /auth/profile', () => {
    const patch = (token: string, body: object) =>
      call('PATCH', '/auth/profile', { token, body });

    it('SMS yoqiq: o‘g‘irlangan sessiya raqamni o‘ziniki bilan almashtirib hisobni egallay olmaydi — 403, egasi SMS bilan kiraveradi', async () => {
      smsLogin('on');
      const phone = freshPhone();
      const stolen = await registerBySms(phone);
      const thief = freshPhone();
      const answer = await patch(stolen, { phone: thief, name: 'Begona' });
      expect(answer.status).toBe(403);
      expect(answer.body.message).toMatch(/administrator/);
      // hech narsa saqlanmagan: begona raqamga SMS kod bilan kirib bo‘lmaydi, egasi kiradi
      expect(
        (await call('GET', '/auth/me', { token: stolen })).body.data,
      ).toMatchObject({ phone, name: expect.not.stringContaining('Begona') });
      const sent = sms.length;
      expect(
        code(
          await call('POST', '/auth/otp/send', {
            body: { phone: thief, purpose: 'LOGIN' },
          }),
        ),
      ).toEqual([404, 'ACCOUNT_NOT_FOUND']);
      expect(sms).toHaveLength(sent);
      expect((await loginBySms(phone)).status).toBe(200);
    });

    it('SMS o‘chiq: 409 SMS_LOGIN_DISABLED (optovik raqami kabi), egasi eski raqam va parol bilan kiraveradi', async () => {
      const phone = freshPhone();
      const { temporaryPassword } = (
        await open({ role: 'AFFILIATE', phone, name: 'S' })
      ).body.data;
      const token = (
        await change(
          await tokenOf(phone, temporaryPassword),
          temporaryPassword,
          NEW_PASSWORD,
        )
      ).body.accessToken;
      await acceptOffer(token);
      const answer = await patch(token, { phone: freshPhone() });
      expect(code(answer)).toEqual([409, 'SMS_LOGIN_DISABLED']);
      expect(answer.body.message).toMatch(/administrator/);
      expect((await login(phone, NEW_PASSWORD)).status).toBe(201);
    });

    it.each(['on', 'off'] as const)(
      'SMS_LOGIN=%s: o‘sha raqam bilan ism, avatar va til — saqlanadi',
      async (mode) => {
        smsLogin('on');
        const phone = freshPhone();
        const token = await registerBySms(phone);
        smsLogin(mode);
        const same = {
          phone,
          name: 'Yangi ism',
          avatarUrl: 'https://cdn.example.com/a.jpg',
          language: 'ru',
        };
        expect(await patch(token, same)).toMatchObject({
          status: 200,
          body: { data: same },
        });
      },
    );
  });

  describe('parol faqat hozirgi parol bilan almashadi: PATCH /auth/profile yopiq, POST /auth/password/change — hamma rolga', () => {
    const FOREIGN = 'Begona-Parol-2026';
    const STAFF = STAFF_ROLES;
    const refreshOf = (answer: Answer) =>
      decodeURIComponent(
        /refreshToken=([^;]+)/.exec(
          answer.headers.getSetCookie().join('\n'),
        )![1],
      );
    const refresh = (refreshToken: string) =>
      call('POST', '/auth/refresh', { body: { refreshToken } });
    /** O‘g‘irlangan sessiya parol qo‘ymoqchi: 400 `details[password]`, so‘rovdagi boshqa maydon ham saqlanmaydi. */
    const expectClosed = async (token: string) => {
      const before = (await call('GET', '/auth/me', { token })).body.data;
      const answer = await call('PATCH', '/auth/profile', {
        token,
        body: { password: FOREIGN, name: 'Begona' },
      });
      expect(answer).toMatchObject({
        status: 400,
        body: { errorCode: 'VALIDATION_ERROR' },
      });
      expect(answer.body.details).toEqual([
        { field: 'password', error: answer.body.message },
      ]);
      expect(answer.body.message).toMatch(/POST \/auth\/password\/change/);
      expect((await call('GET', '/auth/me', { token })).body.data).toEqual(
        before,
      );
    };

    afterEach(() => delete settings.ADMIN_2FA);

    it.each((['on', 'off'] as const).flatMap((m) => STAFF.map((r) => [m, r])))(
      'SMS_LOGIN=%s, %s: o‘g‘irlangan sessiya parol qo‘ya olmaydi — egasining paroli va sessiyasi joyida',
      async (mode, role) => {
        smsLogin(mode as 'on' | 'off');
        const staff = await addStaff(role as Role);
        const own = await login(staff.phone, STAFF_PASSWORD);
        await expectClosed(await tokenOf(staff.phone, STAFF_PASSWORD));
        expect((await login(staff.phone, FOREIGN)).status).toBe(401);
        expect((await login(staff.phone, STAFF_PASSWORD)).status).toBe(201);
        expect((await refresh(refreshOf(own))).status).toBe(200);
      },
    );

    it('SMS yoqiq, sotuvchi: o‘g‘irlangan sessiya parol qo‘ya olmaydi — egasi SMS bilan qayta kirgach ham begona parol yo‘q', async () => {
      smsLogin('on');
      const phone = freshPhone();
      await expectClosed(await registerBySms(phone));
      expect((await loginBySms(phone)).status).toBe(200);
      for (const mode of ['on', 'off'] as const) {
        smsLogin(mode);
        expect((await login(phone, FOREIGN)).status).toBe(401);
      }
    });

    it('SMS yoqiq, optovik: o‘g‘irlangan sessiya parol qo‘ya olmaydi', async () => {
      smsLogin('on');
      const phone = freshPhone();
      await call(
        'POST',
        `/admin/wholesalers/${await addWholesaler(`Parol ${next} MChJ`)}/owner`,
        { token: admin, body: { phone, name: 'Optovik' } },
      );
      await expectClosed((await loginBySms(phone)).body.accessToken);
      expect((await loginBySms(phone)).status).toBe(200);
      expect((await login(phone, FOREIGN)).status).toBe(401);
    });

    it('SMS o‘chiq, paroli yo‘q (SMS bilan ro‘yxatdan o‘tgan) sotuvchi: sessiyaning o‘zi bilan parol qo‘yib bo‘lmaydi — ikkala yo‘l 400', async () => {
      smsLogin('on');
      const phone = freshPhone();
      const token = await registerBySms(phone);
      smsLogin('off');
      await expectClosed(token);
      for (const guess of [FOREIGN, ' '])
        expect(await change(token, guess, NEW_PASSWORD)).toMatchObject({
          status: 400,
          body: { details: [{ field: 'currentPassword' }] },
        });
      expect((await login(phone, NEW_PASSWORD)).status).toBe(401);
    });

    it('bo‘sh `password` (forma maydoni to‘ldirilmagan) — avvalgidek e’tiborsiz, qolgan maydonlar saqlanadi', async () => {
      const staff = await addStaff(Role.FINANCE);
      expect(
        await call('PATCH', '/auth/profile', {
          token: await tokenOf(staff.phone, STAFF_PASSWORD),
          body: { password: '', name: 'Yangi ism' },
        }),
      ).toMatchObject({ status: 200, body: { data: { name: 'Yangi ism' } } });
      expect((await login(staff.phone, STAFF_PASSWORD)).status).toBe(201);
    });

    it.each((['on', 'off'] as const).flatMap((m) => STAFF.map((r) => [m, r])))(
      'SMS_LOGIN=%s, %s: hozirgi parol bilan almashtiradi — boshqa qurilmalar chiqadi, bu qurilma ishlayveradi, auditda bor',
      async (mode, role) => {
        smsLogin(mode as 'on' | 'off');
        const staff = await addStaff(role as Role);
        const other = await login(staff.phone, STAFF_PASSWORD);
        const token = await tokenOf(staff.phone, STAFF_PASSWORD);
        const changed = await change(token, STAFF_PASSWORD, NEW_PASSWORD);
        expect(changed).toMatchObject({
          status: 200,
          body: { accessToken: expect.any(String) },
        });
        for (const dead of [token, other.body.accessToken])
          expect((await call('GET', '/auth/me', { token: dead })).status).toBe(
            401,
          );
        expect((await refresh(refreshOf(other))).status).toBe(401);
        expect(
          (
            await call('GET', '/auth/me', {
              token: changed.body.accessToken,
            })
          ).body.data,
        ).toMatchObject({ id: staff.id, mustChangePassword: false });
        expect((await refresh(refreshOf(changed))).status).toBe(200);
        expect((await login(staff.phone, STAFF_PASSWORD)).status).toBe(401);
        expect((await login(staff.phone, NEW_PASSWORD)).body).toEqual({
          accessToken: expect.any(String),
        });
        expect(await audits('user.password.change', staff.id)).toEqual([
          {
            actorId: staff.id,
            meta: expect.objectContaining({
              temporary: false,
              sessionsRevoked: 2,
            }),
          },
        ]);
        // rol keyin o‘zgarsa ham «SMS o‘chiq paytda berilgan parol» emas — avvalgi profil yo‘lidagi kabi
        expect(
          await row(
            'SELECT must_change_password AS must, sms_off_password_at AS at FROM identity.users WHERE id = $1',
            [staff.id],
          ),
        ).toEqual({ must: false, at: null });
      },
    );

    it.each(['on', 'off'] as const)(
      'SMS_LOGIN=%s: xodim hozirgi parolni noto‘g‘ri yozsa — 400, 10 xatodan keyin 429 (to‘g‘risiga ham); parol va kirish joyida',
      async (mode) => {
        smsLogin(mode);
        const staff = await addStaff(Role.ADMIN);
        const token = await tokenOf(staff.phone, STAFF_PASSWORD);
        for (const [current, wanted, field] of [
          [STAFF_PASSWORD, STAFF_PASSWORD, 'newPassword'],
          ...Array.from({ length: 10 }, (_, i) => [
            `Taxmin-${i}`,
            FOREIGN,
            'currentPassword',
          ]),
        ])
          expect(await change(token, current, wanted)).toMatchObject({
            status: 400,
            body: { details: [{ field }] },
          });
        const blocked = await change(token, STAFF_PASSWORD, FOREIGN);
        expect(code(blocked)).toEqual([429, 'RATE_LIMITED']);
        expect(blocked.body.retryAfterSeconds).toBeGreaterThan(800);
        expect((await login(staff.phone, FOREIGN)).status).toBe(401);
        expect((await login(staff.phone, STAFF_PASSWORD)).status).toBe(201);
      },
    );

    it('poyga: parol almashishi bilan admin tiklashi ustma-ust tushsa, almashtirgan qurilma tiklashdan omon qolmaydi', async () => {
      const staff = await addStaff(Role.WAREHOUSE);
      const token = await tokenOf(staff.phone, STAFF_PASSWORD);
      const ds = sources.identity;
      const transaction = ds.transaction.bind(ds) as (
        run: unknown,
      ) => Promise<unknown>;
      // admin tiklashi — aynan yangi parol yozilgach, yangi sessiya ochilishidan oldin
      const spy = jest.spyOn(ds, 'transaction').mockImplementationOnce((async (
        run: unknown,
      ) => {
        const result = await transaction(run);
        expect((await reset(staff.id)).status).toBe(200);
        return result;
      }) as never);
      const changed = await change(token, STAFF_PASSWORD, NEW_PASSWORD);
      spy.mockRestore();
      expect(
        (await call('GET', '/auth/me', { token: changed.body.accessToken }))
          .status,
      ).toBe(401);
      expect((await refresh(refreshOf(changed))).status).toBe(401);
    });

    it('2FA yoqiq: 2FA bilan ochilgan sessiya parol almashgach ham 2FA li qoladi; 2FA siz sessiya parol almashtirib uzaytirilmaydi — 401', async () => {
      const sessionOf = async (mfa: boolean) => {
        const staff = await addStaff(Role.ADMIN);
        return {
          ...staff,
          token: jwt.sign({
            sub: staff.id,
            role: Role.ADMIN,
            authVersion: 1,
            ...(mfa ? { mfa } : {}),
          }),
        };
      };
      settings.ADMIN_2FA = 'on';
      const passed = await sessionOf(true);
      const changed = await change(passed.token, STAFF_PASSWORD, NEW_PASSWORD);
      expect(changed.status).toBe(200);
      expect((await refresh(refreshOf(changed))).status).toBe(200);
      // yangi parol 2FA ni chetlab o‘tmaydi: kirishda sessiya emas, 2FA bosqichi
      expect((await login(passed.phone, NEW_PASSWORD)).body).toMatchObject({
        challengeToken: expect.any(String),
      });

      // bayroqdan oldin ochilgan sessiya: refresh kabi 401, parol joyida
      const old = await sessionOf(false);
      const refused = await change(old.token, STAFF_PASSWORD, NEW_PASSWORD);
      expect(refused).toMatchObject({
        status: 401,
        body: { message: '2FA kerak — qayta kiring' },
      });
      expect(refused.headers.getSetCookie()).toEqual([]);
      delete settings.ADMIN_2FA;
      expect((await login(old.phone, STAFF_PASSWORD)).status).toBe(201);
    });
  });

  describe('xodim kirish raqami — PATCH /auth/profile: faqat hozirgi parol bilan', () => {
    const FOREIGN = 'Begona-Parol-2026';
    const patch = (token: string, body: object) =>
      call('PATCH', '/auth/profile', { token, body });
    const profile = async (id: string) =>
      row('SELECT name, phone FROM identity.users WHERE id = $1', [id]);
    const needsPassword = {
      status: 400,
      body: {
        errorCode: 'VALIDATION_ERROR',
        details: [{ field: 'currentPassword' }],
      },
    };

    afterEach(() => delete settings.ADMIN_2FA);

    it.each(
      (['on', 'off'] as const).flatMap((m) =>
        STAFF_ROLES.map((r) => [m, r] as const),
      ),
    )(
      'SMS_LOGIN=%s, %s: o‘g‘irlangan sessiya raqamni o‘ziniki qilib, forgot-password bilan hisobni egallay olmaydi',
      async (mode, role) => {
        smsLogin(mode);
        const staff = await addStaff(role);
        const stolen = await tokenOf(staff.phone, STAFF_PASSWORD);
        const thief = freshPhone();
        const patched = await patch(stolen, { phone: thief, name: 'Begona' });
        await call('POST', '/auth/forgot-password', { body: { phone: thief } });
        const sent = sms.find((m) => m.phone === thief);
        if (sent)
          await call('POST', '/auth/reset-password', {
            body: { phone: thief, code: sent.code, newPassword: FOREIGN },
          });
        expect({
          patched: patched.status,
          codeToThief: !!sent,
          thiefLogin: (await login(thief, FOREIGN)).status,
          ownerLogin: (await login(staff.phone, STAFF_PASSWORD)).status,
          saved: await profile(staff.id),
        }).toEqual({
          patched: 400,
          codeToThief: false,
          thiefLogin: 401,
          ownerLogin: 201,
          saved: { name: role, phone: staff.phone },
        });
        expect(patched).toMatchObject(needsPassword);
      },
    );

    it.each(['on', 'off'] as const)(
      'SMS_LOGIN=%s: hozirgi parol bilan almashadi — yangi raqam va o‘sha parol bilan kiradi, sessiyalar ochiq qoladi, auditda raqamning oxiri',
      async (mode) => {
        smsLogin(mode);
        const staff = await addStaff(Role.FINANCE);
        const other = await tokenOf(staff.phone, STAFF_PASSWORD);
        const token = await tokenOf(staff.phone, STAFF_PASSWORD);
        const phone = freshPhone();
        const answer = await patch(token, {
          phone,
          name: 'Yangi ism',
          currentPassword: STAFF_PASSWORD,
        });
        expect(answer).toMatchObject({
          status: 200,
          body: { data: { id: staff.id, phone, name: 'Yangi ism' } },
        });
        expect(JSON.stringify(answer.body)).not.toMatch(
          /currentPassword|passwordHash/,
        );
        expect((await login(phone, STAFF_PASSWORD)).status).toBe(201);
        expect((await login(staff.phone, STAFF_PASSWORD)).status).toBe(401);
        for (const open of [token, other])
          expect((await call('GET', '/auth/me', { token: open })).status).toBe(
            200,
          );
        expect(await audits('user.phone.change', staff.id)).toEqual([
          {
            actorId: staff.id,
            meta: {
              phoneLast4: phone.slice(-4),
              previousPhoneLast4: staff.phone.slice(-4),
              ip: expect.any(String),
            },
          },
        ]);
      },
    );

    it('butun forma hozirgi raqam bilan yuborilsa — parolsiz 200; `currentPassword` bo‘sh yoki ortiqcha bo‘lsa ham (tekshirilmaydi)', async () => {
      const staff = await addStaff(Role.WAREHOUSE);
      const token = await tokenOf(staff.phone, STAFF_PASSWORD);
      for (const [i, extra] of [
        {},
        { currentPassword: '' },
        { currentPassword: null },
        { currentPassword: 'Notogri-parol' },
      ].entries())
        expect(
          await patch(token, {
            phone: staff.phone,
            name: `Ism ${i}`,
            language: 'ru',
            ...extra,
          }),
        ).toMatchObject({
          status: 200,
          body: { data: { phone: staff.phone, name: `Ism ${i}` } },
        });
      expect(await audits('user.phone.change', staff.id)).toEqual([]);
      expect(
        await row('SELECT 1 FROM identity.otp_state WHERE phone = $1', [
          staff.id,
        ]),
      ).toBeUndefined();
    });

    it.each(['on', 'off'] as const)(
      'SMS_LOGIN=%s: noto‘g‘ri parol — 400, hech narsa saqlanmaydi; urinishlar parol almashtirish bilan umumiy: jami 10 xato → 429, admin tiklasa ochiladi',
      async (mode) => {
        smsLogin(mode);
        const staff = await addStaff(Role.OPERATOR_LEAD);
        const token = await tokenOf(staff.phone, STAFF_PASSWORD);
        const phone = freshPhone();
        const move = (currentPassword?: string) =>
          patch(token, { phone, name: 'Begona', currentPassword });
        // parolsiz so‘rov — taxmin emas, sanalmaydi
        for (let i = 0; i < 3; i++)
          expect(await move()).toMatchObject(needsPassword);
        for (let i = 0; i < 5; i++) {
          expect(await move(`Taxmin-${i}`)).toMatchObject(needsPassword);
          expect(
            await change(token, `Taxmin-${i}`, NEW_PASSWORD),
          ).toMatchObject(needsPassword);
        }
        for (const answer of [
          await move(STAFF_PASSWORD),
          await change(token, STAFF_PASSWORD, NEW_PASSWORD),
        ]) {
          expect(code(answer)).toEqual([429, 'RATE_LIMITED']);
          expect(answer.body.retryAfterSeconds).toBeGreaterThan(800);
        }
        expect(await profile(staff.id)).toEqual({
          name: Role.OPERATOR_LEAD,
          phone: staff.phone,
        });
        // blokda ham raqamsiz profil saqlanadi
        expect((await patch(token, { name: 'Egasi' })).status).toBe(200);
        const renewed = (await reset(staff.id)).body.data.temporaryPassword;
        expect(
          await patch(await tokenOf(staff.phone, renewed), {
            phone,
            currentPassword: renewed,
          }),
        ).toMatchObject({ status: 200, body: { data: { phone } } });
      },
    );

    it('band raqam: parolsiz — 400 (raqam ro‘yxatdaligi bilinmaydi), parol bilan — 409; hech narsa saqlanmaydi', async () => {
      const taken = (await addStaff(Role.ADMIN)).phone;
      const staff = await addStaff(Role.WAREHOUSE);
      const token = await tokenOf(staff.phone, STAFF_PASSWORD);
      const body = { phone: taken, name: 'Begona' };
      expect(await patch(token, body)).toMatchObject(needsPassword);
      expect(
        code(await patch(token, { ...body, currentPassword: STAFF_PASSWORD })),
      ).toEqual([409, 'CONFLICT']);
      expect(await profile(staff.id)).toEqual({
        name: Role.WAREHOUSE,
        phone: staff.phone,
      });
      expect(await audits('user.phone.change', staff.id)).toEqual([]);
    });

    /** `between` — parol tekshirilgach, foydalanuvchi qatori qulflanishidan oldin. */
    const patchWith = async (
      between: () => Promise<unknown>,
      token: string,
      body: object,
    ) => {
      const ds = sources.identity;
      const transaction = ds.transaction.bind(ds) as (
        run: unknown,
      ) => Promise<unknown>;
      const spy = jest.spyOn(ds, 'transaction').mockImplementationOnce((async (
        run: unknown,
      ) => {
        await between();
        return transaction(run);
      }) as never);
      const answer = await patch(token, body);
      spy.mockRestore();
      return answer;
    };

    it.each([
      ['admin parolni tikladi', (id: string) => reset(id)],
      [
        'rol almashdi',
        (id: string) =>
          call('PATCH', `/admin/users/${id}/role`, {
            token: superadmin,
            body: { role: 'AFFILIATE' },
          }),
      ],
    ] as const)(
      'poyga: shu orada %s — 409, raqam almashmaydi',
      async (_, between) => {
        const staff = await addStaff(Role.WAREHOUSE);
        const token = await tokenOf(staff.phone, STAFF_PASSWORD);
        expect(
          code(
            await patchWith(
              async () =>
                expect((await between(staff.id)).status).toBeLessThan(300),
              token,
              { phone: freshPhone(), currentPassword: STAFF_PASSWORD },
            ),
          ),
        ).toEqual([409, 'CONFLICT']);
        expect((await profile(staff.id)).phone).toBe(staff.phone);
      },
    );

    it('poyga: raqam shu orada almashgan bo‘lsa, eski raqamli forma uni parolsiz qaytarib qo‘ymaydi — 409', async () => {
      const staff = await addStaff(Role.WAREHOUSE);
      const token = await tokenOf(staff.phone, STAFF_PASSWORD);
      const phone = freshPhone();
      expect(
        code(
          await patchWith(
            async () =>
              expect(
                (await patch(token, { phone, currentPassword: STAFF_PASSWORD }))
                  .status,
              ).toBe(200),
            token,
            { phone: staff.phone, name: 'Eski forma' },
          ),
        ),
      ).toEqual([409, 'CONFLICT']);
      expect(await profile(staff.id)).toEqual({ name: Role.WAREHOUSE, phone });
    });

    it('2FA yoqiq: 2FA siz ochilgan sessiya raqamni parol bilan ham almashtira olmaydi — 401; 2FA dan o‘tgani almashtiradi', async () => {
      settings.ADMIN_2FA = 'on';
      const staff = await addStaff(Role.SUPERADMIN);
      const sessionOf = (extra: object) =>
        jwt.sign({
          sub: staff.id,
          role: Role.SUPERADMIN,
          authVersion: 1,
          ...extra,
        });
      const body = { phone: freshPhone(), currentPassword: STAFF_PASSWORD };
      expect(await patch(sessionOf({}), body)).toMatchObject({
        status: 401,
        body: { message: '2FA kerak — qayta kiring' },
      });
      expect((await profile(staff.id)).phone).toBe(staff.phone);
      expect(
        (await patch(sessionOf({}), { phone: staff.phone, name: 'Ism' }))
          .status,
      ).toBe(200);
      expect(await patch(sessionOf({ mfa: true }), body)).toMatchObject({
        status: 200,
        body: { data: { phone: body.phone } },
      });
    });
  });

  it('parol hech qayerda ochiq yozilmagan (vaqtinchalik, yangi va `currentPassword`): jurnal, audit, outbox, foydalanuvchi qatori', async () => {
    expect(issued.length).toBeGreaterThan(10);
    const stored = JSON.stringify(
      await Promise.all(
        [
          'users',
          'activity_log',
          'outbox_event',
          'login_attempt',
          'otp_state',
        ].map((table) =>
          sources.identity.query(
            `SELECT t::text AS r FROM identity.${table} t`,
          ),
        ),
      ),
    );
    const logs = written.join('');
    for (const secret of [...issued, NEW_PASSWORD, STAFF_PASSWORD, 'Taxmin-']) {
      expect(stored).not.toContain(secret);
      expect(logs).not.toContain(secret);
    }
  });
});
