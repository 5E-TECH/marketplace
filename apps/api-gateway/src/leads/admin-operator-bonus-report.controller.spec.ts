import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { of, throwError } from 'rxjs';
import {
  OPERATOR_BONUS_RPC,
  OperatorBonusReportQueryDto,
  Role,
  ROLES_KEY,
} from '@app/common';
import { AdminOperatorBonusReportController } from './admin-operator-bonus-report.controller';

/**
 * BE-51: oylik operator bonuslari hisoboti — gateway. Rollar (TC6: OPERATOR → 403) — `route-roles.spec.ts` da (guard
 * zanjiri bilan); bu yerda: faqat FINANCE va SUPERADMIN belgisi, oy tekshiruvi, CSV — audit, sarlavhalar, audit
 * yozilmasa fayl yo‘q.
 */
describe('BE-51 AdminOperatorBonusReportController', () => {
  const file = {
    fileName: 'operator-bonus_2026-12.csv',
    content: '\ufeffOperator ID;Operator\r\n61;Dilnoza;15000\r\n',
  };
  let lead: { send: jest.Mock };
  let identity: { send: jest.Mock };
  let controller: AdminOperatorBonusReportController;
  const res = () => ({ set: jest.fn() });
  const req = (
    headers: Record<string, string> = { authorization: 'Bearer x' },
  ) => ({ headers }) as never;

  beforeEach(() => {
    lead = {
      send: jest.fn(({ cmd }: { cmd: string }) =>
        cmd === OPERATOR_BONUS_RPC.REPORT_CSV
          ? of(file)
          : of({ month: '2026-12', items: [] }),
      ),
    };
    identity = { send: jest.fn(() => of({ id: '1' })) };
    controller = new AdminOperatorBonusReportController(
      lead as never,
      identity as never,
    );
  });

  it('faqat FINANCE va SUPERADMIN (ADMIN, OPERATOR — yo‘q)', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminOperatorBonusReportController),
    ).toEqual([Role.FINANCE, Role.SUPERADMIN]);
  });

  it.each([
    ['2026-12', 0],
    ['2026-13', 1],
    ['2026-12-01', 1],
    [undefined, 1],
  ])('oy %p — xatolar soni %p', (month, errors) => {
    const dto = plainToInstance(OperatorBonusReportQueryDto, { month });
    expect(validateSync(dto)).toHaveLength(errors);
  });

  it('JSON — lead-service dan oy bilan', async () => {
    await expect(controller.report({ month: '2026-12' })).resolves.toEqual({
      month: '2026-12',
      items: [],
    });
    expect(lead.send).toHaveBeenCalledWith(
      { cmd: OPERATOR_BONUS_RPC.REPORT },
      { query: { month: '2026-12' } },
    );
  });

  it('CSV — audit (kim, qaysi oy), fayl nomi, keshlanmaydi', async () => {
    const r = res();
    const out = await controller.csv(
      { month: '2026-12' },
      { sub: '6', role: Role.FINANCE } as never,
      '127.0.0.1',
      req(),
      r as never,
    );
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '6',
        action: 'finance.operator-bonus.export',
        entityType: 'OperatorBonusReport',
        entityId: '2026-12',
        meta: { month: '2026-12', format: 'csv', ip: '127.0.0.1' },
      },
    );
    expect(r.set).toHaveBeenCalledWith({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition':
        'attachment; filename="operator-bonus_2026-12.csv"',
      'Cache-Control': 'private, no-store',
    });
    const chunks: Buffer[] = [];
    for await (const chunk of out.getStream()) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString('utf8')).toBe(file.content);
  });

  it('audit yozilmasa — 503, fayl berilmaydi; cookie bilan sarlavhasiz so‘rov — 403', async () => {
    identity.send.mockReturnValue(throwError(() => new Error('identity yo‘q')));
    const r = res();
    await expect(
      controller.csv(
        { month: '2026-12' },
        { sub: '6', role: Role.FINANCE } as never,
        '127.0.0.1',
        req(),
        r as never,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(r.set).not.toHaveBeenCalled();

    lead.send.mockClear();
    await expect(
      controller.csv(
        { month: '2026-12' },
        { sub: '6', role: Role.FINANCE } as never,
        '127.0.0.1',
        req({}),
        res() as never,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(lead.send).not.toHaveBeenCalled();
  });
});
