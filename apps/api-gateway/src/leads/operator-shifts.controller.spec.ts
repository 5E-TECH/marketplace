import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { of, throwError } from 'rxjs';
import {
  CreateOperatorShiftDto,
  OPERATOR_SHIFT_RPC,
  OPERATOR_TEAM_RPC,
  OperatorShiftQueryDto,
  Role,
  ROLES_KEY,
} from '@app/common';
import {
  OperatorShiftsController,
  SupervisorShiftsController,
} from './operator-shifts.controller';

/**
 * BE-88 (OPR-9): smena jadvali — gateway. Rollar yo‘l jadvalida (`route-roles.spec.ts`); bu yerda: operator faqat
 * o‘zi (TC3: boshqa operator — 403, lead so‘ralmaydi), nazoratchi doirasi — jamoasi (olinmasa 503), admin — hammasi,
 * CRUD auditi, CSV — audit yozilmasa fayl yo‘q.
 */
describe('BE-88 smena jadvali (gateway)', () => {
  const period = { from: '2026-12-01', to: '2026-12-31' };
  let lead: { send: jest.Mock };
  let identity: { send: jest.Mock };

  beforeEach(() => {
    lead = {
      send: jest.fn(({ cmd }: { cmd: string }) =>
        cmd === OPERATOR_SHIFT_RPC.REPORT_CSV
          ? of({ fileName: 'operator-shifts_x.csv', content: 'a;b\r\n' })
          : cmd === OPERATOR_SHIFT_RPC.CREATE
            ? of({
                id: '7',
                operatorId: '61',
                date: '2026-12-23',
                start: '09:00',
                end: '18:00',
              })
            : of({ ...period, operators: [] }),
      ),
    };
    identity = {
      send: jest.fn(({ cmd }: { cmd: string }) =>
        cmd === OPERATOR_TEAM_RPC.OF_SUPERVISOR
          ? of({ team: { id: '3' }, operators: [{ id: 61 }, { id: '62' }] })
          : of({ id: '1' }),
      ),
    };
  });

  it('rollar: jadval — SUPERVISOR, ADMIN, SUPERADMIN; o‘z hisoboti — faqat OPERATOR_LEAD', () => {
    expect(Reflect.getMetadata(ROLES_KEY, SupervisorShiftsController)).toEqual([
      Role.SUPERVISOR,
      Role.ADMIN,
      Role.SUPERADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, OperatorShiftsController)).toEqual([
      Role.OPERATOR_LEAD,
    ]);
  });

  describe('operator', () => {
    const operator = { sub: '61', role: Role.OPERATOR_LEAD } as never;

    it('TC3: boshqa operator hisoboti — 403, lead so‘ralmaydi', async () => {
      const controller = new OperatorShiftsController(lead as never);
      await expect(
        controller.report(operator, { ...period, operatorId: '62' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        controller.list(operator, { ...period, operatorId: '62' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(lead.send).not.toHaveBeenCalled();
    });

    it('o‘z hisoboti — ID tokendan, doira faqat o‘zi', async () => {
      const controller = new OperatorShiftsController(lead as never);
      await controller.report(operator, { ...period });
      await controller.report(operator, { ...period, operatorId: '61' });
      for (const call of lead.send.mock.calls)
        expect(call).toEqual([
          { cmd: OPERATOR_SHIFT_RPC.REPORT },
          { query: { ...period, operatorId: '61' }, scope: ['61'] },
        ]);
    });
  });

  describe('nazoratchi va admin', () => {
    const supervisor = { sub: '5', role: Role.SUPERVISOR } as never;
    const admin = { sub: '1', role: Role.ADMIN } as never;
    const controller = () =>
      new SupervisorShiftsController(lead as never, identity as never);

    it('nazoratchi — doira o‘z jamoasi; admin — null (hammasi)', async () => {
      await controller().report(supervisor, period);
      expect(identity.send).toHaveBeenCalledWith(
        { cmd: OPERATOR_TEAM_RPC.OF_SUPERVISOR },
        { supervisorId: '5' },
      );
      expect(lead.send).toHaveBeenLastCalledWith(
        { cmd: OPERATOR_SHIFT_RPC.REPORT },
        { query: period, scope: ['61', '62'] },
      );
      identity.send.mockClear();
      await controller().report(admin, period);
      expect(identity.send).not.toHaveBeenCalled();
      expect(lead.send).toHaveBeenLastCalledWith(
        { cmd: OPERATOR_SHIFT_RPC.REPORT },
        { query: period, scope: null },
      );
    });

    it('jamoa olinmasa — 503 (yopiq), lead so‘ralmaydi', async () => {
      identity.send.mockReturnValue(throwError(() => new Error('timeout')));
      await expect(
        controller().list(supervisor, period),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(lead.send).not.toHaveBeenCalled();
    });

    it('smena qo‘shish — kim qo‘shdi lead ga, auditga yoziladi', async () => {
      const shift = {
        operatorId: '61',
        date: '2026-12-23',
        start: '09:00',
        end: '18:00',
      };
      await controller().create(supervisor, shift, '10.0.0.1');
      expect(lead.send).toHaveBeenCalledWith(
        { cmd: OPERATOR_SHIFT_RPC.CREATE },
        { actorId: '5', shift, scope: ['61', '62'] },
      );
      expect(identity.send).toHaveBeenCalledWith(
        { cmd: 'identity.audit.log' },
        expect.objectContaining({
          actorId: '5',
          action: 'operator.shift.create',
          entityType: 'OperatorShift',
          entityId: '7',
        }),
      );
    });

    it('o‘zgartirish va o‘chirish: doira lead ga; auditda oldingi smena, javobda `before` yo‘q', async () => {
      const before = {
        operatorId: '61',
        date: '2026-12-23',
        start: '09:00',
        end: '18:00',
      };
      lead.send.mockImplementation(({ cmd }: { cmd: string }) =>
        of(
          cmd === OPERATOR_SHIFT_RPC.DELETE
            ? { id: '7', deleted: true, before }
            : {
                id: '7',
                operatorId: '61',
                date: '2026-12-23',
                start: '10:00',
                end: '18:00',
                before,
              },
        ),
      );
      const updated = await controller().update(
        supervisor,
        '7',
        { start: '10:00' },
        '10.0.0.1',
      );
      expect(updated).not.toHaveProperty('before');
      expect(lead.send).toHaveBeenCalledWith(
        { cmd: OPERATOR_SHIFT_RPC.UPDATE },
        {
          actorId: '5',
          id: '7',
          shift: { start: '10:00' },
          scope: ['61', '62'],
        },
      );
      expect(identity.send).toHaveBeenCalledWith(
        { cmd: 'identity.audit.log' },
        expect.objectContaining({
          action: 'operator.shift.update',
          meta: expect.objectContaining({
            before,
            after: { date: '2026-12-23', start: '10:00', end: '18:00' },
          }),
        }),
      );
      await expect(
        controller().remove(supervisor, '7', '10.0.0.1'),
      ).resolves.toEqual({ id: '7', deleted: true });
      expect(lead.send).toHaveBeenLastCalledWith(
        { cmd: OPERATOR_SHIFT_RPC.DELETE },
        { id: '7', scope: ['61', '62'] },
      );
      expect(identity.send).toHaveBeenLastCalledWith(
        { cmd: 'identity.audit.log' },
        expect.objectContaining({
          action: 'operator.shift.delete',
          meta: expect.objectContaining({ before }),
        }),
      );
    });

    it('CSV: API mijozidan; audit yozilmasa fayl yo‘q', async () => {
      const res = { set: jest.fn() };
      const req = (headers: Record<string, string>) => ({ headers }) as never;
      await expect(
        controller().csv(admin, period, '1.1.1.1', req({}), res as never),
      ).rejects.toBeInstanceOf(ForbiddenException);
      const file = await controller().csv(
        admin,
        period,
        '1.1.1.1',
        req({ authorization: 'Bearer x' }),
        res as never,
      );
      expect(file).toBeDefined();
      expect(res.set).toHaveBeenCalledWith(
        expect.objectContaining({
          'Content-Disposition': 'attachment; filename="operator-shifts_x.csv"',
        }),
      );
      identity.send.mockReturnValue(throwError(() => new Error('down')));
      await expect(
        controller().csv(
          admin,
          period,
          '1.1.1.1',
          req({ authorization: 'Bearer x' }),
          res as never,
        ),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  it.each([
    [{ operatorId: '61', date: '2026-12-23', start: '09:00', end: '18:00' }, 0],
    [{ operatorId: '61', date: '2026-12-23', start: '9:00', end: '18:00' }, 1],
    [{ operatorId: '0', date: '23.12.2026', start: '09:00', end: '24:00' }, 3],
  ])('smena DTO %p — xatolar %p', (body, errors) => {
    expect(
      validateSync(plainToInstance(CreateOperatorShiftDto, body)),
    ).toHaveLength(errors);
  });

  it('davr DTO: ikkala sana majburiy', () => {
    expect(
      validateSync(plainToInstance(OperatorShiftQueryDto, period)),
    ).toHaveLength(0);
    expect(
      validateSync(
        plainToInstance(OperatorShiftQueryDto, { from: '2026-12-01' }),
      ),
    ).toHaveLength(1);
  });
});
