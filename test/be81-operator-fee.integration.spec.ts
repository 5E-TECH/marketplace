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
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  ActivityLog,
  ActivityLogService,
  AllExceptionsFilter,
  JwtAuthGuard,
  LeadOrderStatus,
  OPERATOR_FEE_RPC,
  OperatorEmployment,
  OutboxEvent,
  RmqClient,
  Role,
  RolesGuard,
  TransformInterceptor,
} from '@app/common';
import { CurrentRoleGuard } from '../apps/api-gateway/src/auth/current-role.guard';
import { AdminOperatorApplicationsController } from '../apps/api-gateway/src/operator-application/admin-operator-applications.controller';
import { SignedLinkService } from '../apps/api-gateway/src/wholesaler-cabinet/signed-link';
import { AdminFinanceSettingsController } from '../apps/api-gateway/src/withdrawals/admin-finance-settings.controller';
import { AdminWithdrawalsController } from '../apps/api-gateway/src/withdrawals/admin-withdrawals.controller';
import { OperatorFinanceController } from '../apps/api-gateway/src/withdrawals/operator-finance.controller';
import { FINANCE_DB } from '../apps/finance-service/src/database';
import { FinanceSettingsController } from '../apps/finance-service/src/ledger/finance-settings.controller';
import { FinanceSettingsService } from '../apps/finance-service/src/ledger/finance-settings.service';
import { LedgerController } from '../apps/finance-service/src/ledger/ledger.controller';
import { LedgerService } from '../apps/finance-service/src/ledger/ledger.service';
import { OperatorAccountController } from '../apps/finance-service/src/ledger/operator-account.controller';
import { OperatorAccountService } from '../apps/finance-service/src/ledger/operator-account.service';
import { OperatorFeeService } from '../apps/finance-service/src/ledger/operator-fee.service';
import { orderEvent } from '../apps/finance-service/src/ledger/order-events.samples';
import { WithdrawalController } from '../apps/finance-service/src/ledger/withdrawal.controller';
import { WithdrawalReceiptService } from '../apps/finance-service/src/ledger/withdrawal-receipt.service';
import { WithdrawalService } from '../apps/finance-service/src/ledger/withdrawal.service';
import { AdminUserAccessController } from '../apps/identity-service/src/admin-user-access/admin-user-access.controller';
import { AdminUserAccessService } from '../apps/identity-service/src/admin-user-access/admin-user-access.service';
import { AuditController } from '../apps/identity-service/src/audit/audit.controller';
import { IDENTITY_DB } from '../apps/identity-service/src/database';
import { User } from '../apps/identity-service/src/entities/user.entity';
import { OperatorApplicationController } from '../apps/identity-service/src/operator-application/operator-application.controller';
import { OperatorPayeeController } from '../apps/identity-service/src/operator-application/operator-payee.controller';
import { OperatorPayeeService } from '../apps/identity-service/src/operator-application/operator-payee.service';
import { OperatorReviewService } from '../apps/identity-service/src/operator-application/operator-review.service';
import { RpcRouter } from './rpc-router';

const url = process.env.TEST_DATABASE_URL;
const financeUrl = process.env.FINANCE_TEST_DATABASE_URL;
const describeWithPostgres = url && financeUrl ? describe : describe.skip;

jest.setTimeout(30_000);

/**
 * BE-81: gateway HTTP (JwtAuthGuard → CurrentRoleGuard → RolesGuard) → identity va finance haqiqiy PostgreSQL da: YaTT
 * operator haqini ko‘radi va yechadi, moliya tasdiqlaydi; tasdiqsiz va shtatdagi operatorga yopiq.
 */
describeWithPostgres('BE-81 YaTT operator haqi: gateway zanjiri', () => {
  const locks: Client[] = [];
  let app: INestApplication;
  let base: string;
  let identityDb: DataSource;
  let financeDb: DataSource;
  let identity: RpcRouter;
  let ledger: LedgerController;
  let superadmin: string;
  let finance: Person;
  let finance2: Person;
  let next = 0;
  const jwt = new JwtService({ secret: 'be81-test-secret-000' });
  const config = new ConfigService({ JWT_SECRET: 'be81-test-secret-000' });

  interface Person {
    id: string;
    token: string;
  }
  interface Answer {
    status: number;
    body: any;
    raw: Buffer;
  }

  const call = async (
    method: string,
    path: string,
    token: string,
    body?: unknown,
  ): Promise<Answer> => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const raw = Buffer.from(await response.arrayBuffer());
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      /* PDF */
    }
    return { status: response.status, body: parsed, raw };
  };
  const code = (a: Answer) => [a.status, a.body?.errorCode];

  const person = async (
    role: Role,
    over: Partial<User> = {},
  ): Promise<Person> => {
    const repo = identityDb.getRepository(User);
    const user = await repo.save(
      repo.create({
        name: role,
        phone: `+99890181${String(++next).padStart(4, '0')}`,
        passwordHash: 'x',
        role,
        isActive: true,
        ...over,
      }),
    );
    const id = String(user.id);
    return {
      id,
      token: jwt.sign({ sub: id, role, authVersion: user.authVersion ?? 1 }),
    };
  };
  /** YaTT operator; `approve` — admin tasdig‘i haqiqiy xizmat orqali. */
  const freelancer = async (approve = true) => {
    const operator = await person(Role.OPERATOR_LEAD, {
      employment: OperatorEmployment.FREELANCE,
      isActive: false,
    });
    const tin = String(306_000_000 + ++next);
    const [application] = await identityDb.query(
      `INSERT INTO identity.operator_application
         (user_id, status, first_name, last_name, tin, document_key, document_name, document_type, document_size, offer_version)
       VALUES ($1, 'PENDING', 'Jasur', 'Tursunov', $2, 'k', 'g.pdf', 'application/pdf', 10, '1.0') RETURNING id::text`,
      [operator.id, tin],
    );
    if (approve) {
      const answer = await call(
        'POST',
        `/admin/operator-applications/${application.id}/approve`,
        superadmin,
      );
      expect(answer.status).toBe(200);
    }
    return { ...operator, tin, applicationId: application.id as string };
  };
  /** Operator tasdiqlagan `n` ta buyurtma yetkazildi va Elchi pulini o‘tkazdi. */
  const earn = async (operatorId: string, n: number) => {
    const at = new Date().toISOString();
    for (let i = 0; i < n; i++) {
      const orderId = String(7_000 + ++next);
      await ledger.orderStatusChanged(
        orderEvent({
          eventId: `d-${orderId}`,
          orderId,
          orderNumber: `L-${orderId}`,
          affiliateId: '42',
          wholesalerId: '7',
          status: LeadOrderStatus.DELIVERED,
          confirmedBy: operatorId,
          confirmedAt: at,
          occurredAt: at,
        }),
      );
      await new LedgerService(financeDb).onRemittance({
        schemaVersion: 2,
        eventId: `rem-${orderId}`,
        orderId,
        shipmentId: null,
        elchiStatus: 'paid',
        collectedFromCustomer: 291_000,
        elchiFee: 40_000,
        marketPaidAmount: 251_000,
        occurredAt: at,
      });
    }
  };
  const audits = (action: string) =>
    identityDb.query(
      `SELECT actor_id::text AS "actorId", entity_id AS "entityId", meta FROM identity.activity_log
        WHERE action = $1 ORDER BY id`,
      [action],
    ) as Promise<
      Array<{
        actorId: string;
        entityId: string;
        meta: Record<string, unknown>;
      }>
    >;
  const open = async (definition: typeof IDENTITY_DB, target: string) => {
    const lock = new Client({ connectionString: target });
    locks.push(lock);
    await lock.connect();
    // har servis integratsion testlari bilan bir xil sxema qulflari
    await lock.query('SELECT pg_advisory_lock($1)', [
      definition.schema === 'finance' ? 2_304_001 : 2_304_003,
    ]);
    await lock.query(`DROP SCHEMA IF EXISTS ${definition.schema} CASCADE`);
    await lock.query(`CREATE SCHEMA ${definition.schema}`);
    return new DataSource({
      type: 'postgres',
      url: target,
      schema: definition.schema,
      entities: definition.entities as never,
      migrations: definition.migrations as never,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
  };

  beforeAll(async () => {
    for (const target of [url!, financeUrl!])
      if (!new URL(target).pathname.toLowerCase().includes('test'))
        throw new Error('Test bazasi nomida "test" bo‘lishi kerak');
    financeDb = await open(FINANCE_DB, financeUrl!);
    identityDb = await open(IDENTITY_DB, url!);

    identity = new RpcRouter().add(
      new AdminUserAccessController(
        new AdminUserAccessService(identityDb, config),
      ),
      new OperatorApplicationController(
        {} as never,
        {} as never,
        new OperatorReviewService(identityDb),
      ),
      new OperatorPayeeController(new OperatorPayeeService(identityDb)),
      new AuditController(
        new ActivityLogService(identityDb.getRepository(ActivityLog)),
        identityDb.getRepository(User),
      ),
    );
    const ledgerService = new LedgerService(financeDb);
    const withdrawals = new WithdrawalService(financeDb, ledgerService);
    ledger = new LedgerController(
      ledgerService,
      {} as never,
      {} as never,
      {} as never,
      new OperatorFeeService(financeDb, ledgerService, identity as never),
    );
    const financeRouter = new RpcRouter().add(
      new WithdrawalController(withdrawals, {} as never),
      new OperatorAccountController(
        new OperatorAccountService(
          financeDb,
          withdrawals,
          new WithdrawalReceiptService(financeDb),
        ),
      ),
      new FinanceSettingsController(
        new FinanceSettingsService(financeDb, {
          send: () => of({ callCenterFee: 12_000 }),
        } as never),
      ),
    );
    const lead = new RpcRouter().on('lead.queue.release-operator', () => ({
      released: 0,
    }));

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
        OperatorFinanceController,
        AdminWithdrawalsController,
        AdminFinanceSettingsController,
        AdminOperatorApplicationsController,
      ],
      providers: [
        SignedLinkService,
        { provide: RmqClient.IDENTITY, useValue: identity },
        { provide: RmqClient.FINANCE, useValue: financeRouter },
        { provide: RmqClient.LEAD, useValue: lead },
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

    superadmin = (await person(Role.SUPERADMIN)).token;
    finance = await person(Role.FINANCE);
    finance2 = await person(Role.FINANCE);
  }, 300_000);

  afterAll(async () => {
    await app?.close();
    for (const ds of [identityDb, financeDb])
      if (ds?.isInitialized) await ds.destroy();
    for (const lock of locks) await lock.end();
  });

  it('haq summasini faqat superadmin kiritadi (auditda); narxdagi qatordan katta — 400', async () => {
    const put = (token: string, value: number) =>
      call('PUT', '/admin/finance/settings/operator_order_fee', token, {
        value,
        comment: 'Ega qarori: 5 000',
      });
    expect((await put(finance.token, 5_000)).status).toBe(403);
    expect((await put(superadmin, 12_001)).status).toBe(400);
    expect((await put(superadmin, 5_000)).body.data).toMatchObject({
      before: null,
      after: 5_000,
    });
    expect((await audits('finance.setting.update'))[0]).toMatchObject({
      entityId: 'operator_order_fee',
    });
  });

  it('YaTT operator: haq hisobda → so‘rov → moliya tasdiqlaydi va to‘laydi → kvitansiya; summalar kabinetda', async () => {
    const operator = await freelancer();
    await earn(operator.id, 12);
    expect(
      (await call('GET', '/operator/balance', operator.token)).body.data,
    ).toMatchObject({
      hold: 0,
      available: 60_000,
      withdrawable: 60_000,
      minAmount: 50_000,
      taxPercent: 1,
      orderFee: 5_000,
      blockReason: null,
    });
    const created = await call(
      'POST',
      '/operator/withdrawals',
      operator.token,
      {
        amount: 60_000,
      },
    );
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      ownerType: 'OPERATOR',
      affiliateId: operator.id,
      payeeName: 'Jasur Tursunov',
      payeeTin: operator.tin,
      netAmount: 59_400,
    });
    expect(
      code(
        await call('POST', '/operator/withdrawals', operator.token, {
          amount: 50_000,
        }),
      ),
    ).toEqual([400, 'WITHDRAWAL_DAILY_LIMIT']);
    const { id } = created.body.data;
    const list = await call(
      'GET',
      '/admin/finance/withdrawals?ownerType=OPERATOR&status=REQUESTED',
      finance.token,
    );
    expect(list.body.data.items.map((i: { id: string }) => i.id)).toEqual([id]);
    // sotuvchi maqomi (o‘zini o‘zi band qilganlik) so‘ralmaydi
    const approved = await call(
      'POST',
      `/admin/finance/withdrawals/${id}/approve`,
      finance.token,
    );
    expect(approved.body.data).toMatchObject({ status: 'APPROVED' });
    await call('POST', `/admin/finance/withdrawals/${id}/paid`, finance.token);
    expect(
      (await call('GET', '/operator/withdrawals', operator.token)).body.data,
    ).toMatchObject({ total: 1, items: [{ id, status: 'PAID' }] });
    const receipt = await call(
      'GET',
      `/operator/withdrawals/${id}/receipt`,
      operator.token,
    );
    expect(receipt.raw.subarray(0, 5).toString()).toBe('%PDF-');
    const movements = await call(
      'GET',
      '/operator/balance/movements?state=PAID',
      operator.token,
    );
    expect(movements.body.data.items).toMatchObject([
      { kind: 'WITHDRAWAL', amount: -60_000, withdrawalId: id },
    ]);
    expect((await audits('withdrawal.approve'))[0].meta).toMatchObject({
      ownerType: 'OPERATOR',
      affiliateId: operator.id,
    });
    // boshqa operator begona so‘rov kvitansiyasini ololmaydi
    const other = await freelancer();
    expect(
      (await call('GET', `/operator/withdrawals/${id}/receipt`, other.token))
        .status,
    ).toBe(404);
  });

  it('TC4 va BE-80: shtatdagi, tasdiqlanmagan operator va boshqa rollarga yopiq', async () => {
    const staff = await person(Role.OPERATOR_LEAD);
    const waiting = await freelancer(false);
    const seller = await person(Role.AFFILIATE);
    await earn(staff.id, 1);
    expect(
      await financeDb.query(
        `SELECT 1 FROM finance.account WHERE type = 'OPERATOR' AND owner_id = $1`,
        [staff.id],
      ),
    ).toEqual([]);
    for (const [method, path, body] of [
      ['GET', '/operator/balance', undefined],
      ['GET', '/operator/balance/movements', undefined],
      ['GET', '/operator/withdrawals', undefined],
      ['POST', '/operator/withdrawals', { amount: 50_000 }],
      ['GET', '/operator/withdrawals/1/receipt', undefined],
    ] as const) {
      expect(code(await call(method, path, staff.token, body))).toEqual([
        403,
        'FORBIDDEN',
      ]);
      expect(code(await call(method, path, waiting.token, body))).toEqual([
        403,
        'OPERATOR_NOT_APPROVED',
      ]);
      expect((await call(method, path, seller.token, body)).status).toBe(403);
    }
  });

  it('[taklif] tasdig‘i qaytarilgan operator: yo‘llar yopiq, yo‘ldagi buyurtma haqi yoziladi, qoldiqni moliya ochadi, boshqa xodim tasdiqlaydi', async () => {
    const operator = await freelancer();
    await earn(operator.id, 2);
    const onBehalf = (token: string, id = operator.id) =>
      call('POST', `/admin/finance/operators/${id}/withdrawals`, token, {
        amount: 15_000,
        comment: 'Tasdig‘i qaytarildi, qoldiq',
      });
    expect(code(await onBehalf(finance.token))).toEqual([409, 'INVALID_STATE']);
    const revoked = await call(
      'POST',
      `/admin/operator-applications/${operator.applicationId}/revoke`,
      superadmin,
      { reason: 'YaTT faoliyati to‘xtagan' },
    );
    expect(revoked.status).toBe(200);
    // qaror paytida yo‘lda bo‘lgan buyurtma ham YaTT niki
    await earn(operator.id, 1);
    expect(
      code(await call('GET', '/operator/balance', operator.token)),
    ).toEqual([403, 'OPERATOR_NOT_APPROVED']);
    expect((await onBehalf((await person(Role.ADMIN)).token)).status).toBe(403);
    const created = await onBehalf(finance.token);
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      amount: 15_000,
      requestedBy: finance.id,
      payeeTin: operator.tin,
    });
    const { id } = created.body.data;
    expect((await audits('withdrawal.create-for-operator'))[0]).toMatchObject({
      actorId: finance.id,
      entityId: id,
      meta: { operatorId: operator.id, amount: 15_000 },
    });
    const approve = (token: string) =>
      call('POST', `/admin/finance/withdrawals/${id}/approve`, token);
    expect((await approve(finance.token)).status).toBe(409);
    expect((await approve(finance2.token)).status).toBe(200);
    expect((await onBehalf(finance.token, '999999')).status).toBe(404);
  });

  it('so‘rov yuborgandan keyin tasdig‘i qaytarildi → tasdiq 409; bloklansa ham; roli moliyaga o‘tgan egasi o‘zi tasdiqlay olmaydi', async () => {
    const operator = await freelancer();
    await earn(operator.id, 11);
    const { id } = (
      await call('POST', '/operator/withdrawals', operator.token, {
        amount: 50_000,
      })
    ).body.data;
    const approve = (token: string) =>
      call('POST', `/admin/finance/withdrawals/${id}/approve`, token);
    const setUser = (columns: string) =>
      identityDb.query(`UPDATE identity.users SET ${columns} WHERE id = $1`, [
        operator.id,
      ]);
    await setUser('is_blocked = true');
    expect(code(await approve(finance.token))).toEqual([409, 'INVALID_STATE']);
    await setUser(
      `is_blocked = false, employment = 'STAFF', freelance_ended_at = now(), role = 'FINANCE'`,
    );
    expect((await approve(finance.token)).status).toBe(409);
    const own = jwt.sign({
      sub: operator.id,
      role: Role.FINANCE,
      authVersion: 1,
    });
    expect((await approve(own)).status).toBe(409);
    await setUser(
      `employment = 'FREELANCE', freelance_ended_at = NULL, role = 'OPERATOR_LEAD'`,
    );
    expect((await approve(finance.token)).status).toBe(200);
  });

  it('identity: ish turi tasdiq paytidagi — rol almashgandan keyin ham eski buyurtma YaTT niki; bloklangan va o‘chirilgan ham', async () => {
    const operator = await freelancer();
    const before = new Date(Date.now() - 1_000).toISOString();
    const ask = (items: Array<{ operatorId: string; at: string }>) =>
      new Promise((resolve, reject) =>
        identity
          .send({ cmd: OPERATOR_FEE_RPC.EMPLOYMENT_AT }, { items })
          .subscribe({ next: resolve, error: reject }),
      ) as Promise<Array<{ employment: string | null }>>;
    const employment = async (id: string, at: string) =>
      (await ask([{ operatorId: id, at }]))[0].employment;
    const later = () => new Date(Date.now() + 1_000).toISOString();
    expect(await employment(operator.id, before)).toBe('FREELANCE');
    await identityDb.query(
      `UPDATE identity.users SET is_blocked = true, is_deleted = true WHERE id = $1`,
      [operator.id],
    );
    expect(await employment(operator.id, later())).toBe('FREELANCE');
    await identityDb.query(
      `UPDATE identity.users SET employment = 'STAFF', freelance_ended_at = now() WHERE id = $1`,
      [operator.id],
    );
    const staff = await person(Role.OPERATOR_LEAD);
    expect(
      (
        await ask([
          { operatorId: operator.id, at: before },
          { operatorId: operator.id, at: later() },
          { operatorId: staff.id, at: before },
          { operatorId: '999999', at: before },
        ])
      ).map((a) => a.employment),
    ).toEqual(['FREELANCE', 'STAFF', 'STAFF', null]);
    await expect(ask([{ operatorId: 'x', at: before }])).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(
      ask(Array(201).fill({ operatorId: staff.id, at: before })),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('to‘lov ma’lumoti — oxirgi TASDIQLANGAN arizadan (keyin yuborilgani emas)', async () => {
    const operator = await freelancer();
    await call(
      'POST',
      `/admin/operator-applications/${operator.applicationId}/revoke`,
      superadmin,
      { reason: 'Qayta tekshiruv' },
    );
    await identityDb.query(
      `INSERT INTO identity.operator_application
         (user_id, status, first_name, last_name, tin, document_key, document_name, document_type, document_size, offer_version)
       VALUES ($1, 'PENDING', 'Boshqa', 'Odam', '399999999', 'k', 'g.pdf', 'application/pdf', 10, '1.0')`,
      [operator.id],
    );
    expect(
      await new OperatorPayeeService(identityDb).payee(operator.id),
    ).toEqual({
      operatorId: operator.id,
      active: false,
      fullName: 'Jasur Tursunov',
      tin: operator.tin,
    });
  });

  it('hodisa outboxi: pul o‘tkazilgani operator turi bilan', async () => {
    const events = await financeDb.getRepository(OutboxEvent).find();
    expect(
      events
        .filter((e) => e.eventType === 'finance.withdrawal.paid')
        .map((e) => e.payload),
    ).toEqual([expect.objectContaining({ ownerType: 'OPERATOR' })]);
  });
});
