import {
  BadRequestException,
  Logger,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  OPERATOR_TEAM_RPC,
  PLATFORM_METRICS_RPC,
  PlatformMetricsGroupBy,
  Role,
  ROLES_KEY,
  SupervisorMetricsQueryDto,
} from '@app/common';
import { SupervisorTeamController } from './supervisor-team.controller';

const TEAM = { id: '3', supervisorId: '15', supervisorName: 'Sardor Aliyev' };
const operator = (id: string, name: string) => ({
  id,
  role: Role.OPERATOR_LEAD,
  name,
  firstName: null,
  lastName: null,
  phone: '+998901112233',
  isActive: true,
  isBlocked: false,
  createdAt: '2026-10-01T08:00:00.000Z',
  lastLoginAt: null,
  block: null,
});
const metricsRow = (key: string) => ({
  key,
  clicks: null,
  leads: null,
  invalid: null,
  duplicates: null,
  validLeads: null,
  noContact: null,
  attempts: 9,
  worked: 5,
  confirmed: 2,
  delivered: 1,
  refused: 0,
  validLeadRate: null,
  approveRate: 40,
  saleRate: 100,
  lostLeadRate: null,
  firstCallMedianMinutes: 3,
  averageCheck: null,
  affiliateIncome: null,
  epc: null,
});

function setup(
  team: (data: unknown) => unknown,
  stats: (data: unknown) => unknown = () => ({
    rows: [],
    totals: metricsRow('TOTAL'),
  }),
) {
  const respond = (fn: (data: unknown) => unknown, data: unknown) => {
    try {
      return of(fn(data));
    } catch (error) {
      return throwError(() => error);
    }
  };
  const identity = {
    send: jest.fn((pattern: { cmd: string }, data: unknown) =>
      pattern.cmd === OPERATOR_TEAM_RPC.OF_SUPERVISOR
        ? respond(team, data)
        : throwError(() => ({ status: 500, message: pattern.cmd })),
    ),
  };
  const lead = {
    send: jest.fn((pattern: { cmd: string }, data: unknown) =>
      pattern.cmd === PLATFORM_METRICS_RPC.LEADS
        ? respond(stats, data)
        : throwError(() => ({ status: 500, message: pattern.cmd })),
    ),
  };
  const controller = new SupervisorTeamController(
    identity as never,
    lead as never,
  );
  return { controller, identity, lead };
}

const DAYS = { from: '2026-12-01', to: '2026-12-03' };

describe('BE-55 (AC3, TC6): nazoratchi — o‘z jamoasi va ko‘rsatkichlari', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('faqat SUPERVISOR (admin ham emas)', () => {
    expect(Reflect.getMetadata(ROLES_KEY, SupervisorTeamController)).toEqual([
      Role.SUPERVISOR,
    ]);
  });

  it('jamoa: identity OF_SUPERVISOR ga JWT sub', async () => {
    const { controller, identity } = setup(() => ({
      team: TEAM,
      operators: [],
    }));
    await expect(controller.team('15')).resolves.toEqual({
      team: TEAM,
      operators: [],
    });
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: OPERATOR_TEAM_RPC.OF_SUPERVISOR },
      { supervisorId: '15' },
    );
  });

  it('jamoa yo‘q — nol javob (har kunga nol qator), lead so‘ralmaydi', async () => {
    const { controller, lead } = setup(() => ({ team: null, operators: [] }));
    const result = await controller.metrics('15', DAYS);
    expect(lead.send).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ...DAYS,
      groupBy: 'DAY',
      finance: null,
      team: null,
      operators: [],
    });
    expect(result.leads.rows.map((r) => [r.key, r.attempts, r.name])).toEqual([
      ['2026-12-01', 0, null],
      ['2026-12-02', 0, null],
      ['2026-12-03', 0, null],
    ]);
    expect(result.leads.totals).toMatchObject({
      key: 'TOTAL',
      attempts: 0,
      worked: 0,
      confirmed: 0,
      leads: null,
      approveRate: null,
    });
  });

  it('jamoada operator yo‘q — operator kesimida bo‘sh qatorlar, lead so‘ralmaydi', async () => {
    const { controller, lead } = setup(() => ({ team: TEAM, operators: [] }));
    const result = await controller.metrics('15', {
      ...DAYS,
      groupBy: PlatformMetricsGroupBy.OPERATOR,
    });
    expect(lead.send).not.toHaveBeenCalled();
    expect(result.team).toEqual(TEAM);
    expect(result.leads.rows).toEqual([]);
  });

  it('identity xatosi — 503 (jamoasiz «hamma» ko‘rsatilmaydi), lead so‘ralmaydi', async () => {
    const { controller, lead } = setup(() => {
      throw { status: 504, message: 'vaqt tugadi' };
    });
    await expect(controller.metrics('15', DAYS)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(lead.send).not.toHaveBeenCalled();
  });

  it('operator kesimi: lead ga faqat jamoa operatorlari (`operatorIds` massiv), qatorlarga ism', async () => {
    const { controller, lead } = setup(
      () => ({
        team: TEAM,
        operators: [operator('12', 'Dilnoza'), operator('13', 'Aziz')],
      }),
      () => ({
        rows: [{ ...metricsRow('13'), extra: 'ichki' }],
        totals: metricsRow('TOTAL'),
      }),
    );
    const result = await controller.metrics('15', {
      ...DAYS,
      groupBy: PlatformMetricsGroupBy.OPERATOR,
    });
    expect(lead.send).toHaveBeenCalledWith(
      { cmd: PLATFORM_METRICS_RPC.LEADS },
      { ...DAYS, groupBy: 'OPERATOR', operatorIds: ['12', '13'] },
    );
    expect(result.leads.rows).toEqual([{ ...metricsRow('13'), name: 'Aziz' }]);
    expect(result.operators).toEqual([
      { id: '12', name: 'Dilnoza' },
      { id: '13', name: 'Aziz' },
    ]);
    expect(JSON.stringify(result)).not.toContain('+998901112233');
  });

  it('lead operatorIds ni e’tiborsiz qoldirsa (boshqa jamoa operatori) — 503', async () => {
    const { controller } = setup(
      () => ({ team: TEAM, operators: [operator('12', 'Dilnoza')] }),
      () => ({
        rows: [metricsRow('12'), metricsRow('99')],
        totals: metricsRow('TOTAL'),
      }),
    );
    await expect(
      controller.metrics('15', {
        ...DAYS,
        groupBy: PlatformMetricsGroupBy.OPERATOR,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('99'),
    );
  });

  it('kun kesimi (sukut): lead ga operatorIds bilan DAY; qator ismi null; noto‘g‘ri javob — 503', async () => {
    const ok = setup(
      () => ({ team: TEAM, operators: [operator('12', 'Dilnoza')] }),
      () => ({
        rows: [metricsRow('2026-12-01')],
        totals: metricsRow('TOTAL'),
      }),
    );
    const result = await ok.controller.metrics('15', DAYS);
    expect(ok.lead.send).toHaveBeenCalledWith(
      { cmd: PLATFORM_METRICS_RPC.LEADS },
      { ...DAYS, groupBy: 'DAY', operatorIds: ['12'] },
    );
    expect(result.leads.rows).toEqual([
      { ...metricsRow('2026-12-01'), name: null },
    ]);

    const broken = setup(
      () => ({ team: TEAM, operators: [operator('12', 'Dilnoza')] }),
      () => ({ rows: null }),
    );
    await expect(broken.controller.metrics('15', DAYS)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('davr: from > to yoki bir yildan ortiq — 400 (RPC yo‘q); groupBy faqat DAY/OPERATOR', async () => {
    const { controller, identity } = setup(() => ({
      team: null,
      operators: [],
    }));
    await expect(
      controller.metrics('15', { from: '2026-12-03', to: '2026-12-01' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.metrics('15', { from: '2025-01-01', to: '2026-01-02' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(identity.send).not.toHaveBeenCalled();

    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const check = (query: Record<string, unknown>) =>
      pipe
        .transform(query, {
          type: 'query',
          metatype: SupervisorMetricsQueryDto,
        })
        .catch((e: unknown) => e);
    expect(
      await check({ ...DAYS, groupBy: PlatformMetricsGroupBy.AFFILIATE }),
    ).toBeInstanceOf(BadRequestException);
    expect(await check({ ...DAYS, groupBy: 'OPERATOR' })).toEqual({
      ...DAYS,
      groupBy: 'OPERATOR',
    });
  });
});
