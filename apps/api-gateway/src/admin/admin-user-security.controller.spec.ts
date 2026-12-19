import { ParseUUIDPipe } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { of } from 'rxjs';
import {
  ADMIN_USER_SECURITY_RPC,
  AdminPasswordResetDto,
  AdminUserLoginsQueryDto,
  PasswordDelivery,
  Role,
  ROLES_KEY,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { AdminUserSecurityController } from './admin-user-security.controller';

const METHODS = [
  'sessions',
  'endSession',
  'endAllSessions',
  'logins',
  'resetPassword',
] as const;

const argsOf = (method: (typeof METHODS)[number]) =>
  Object.values(
    Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      AdminUserSecurityController,
      method,
    ) as Record<string, { data?: string; pipes?: unknown[] }>,
  );

const validate = <T extends object>(cls: new () => T, body: object) =>
  validateSync(plainToInstance(cls, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

/** BE-25 (FE-15 §6, §7): admin — xodim sessiyalari, kirishlar tarixi, parolni tiklash (gateway qatlami). */
describe('AdminUserSecurityController (BE-25 FE-15)', () => {
  const admin = {
    sub: '1',
    role: Role.ADMIN,
    sid: '9b1f0c2e-6d4a-4c8e-9f3b-2a7d5e1c4b60',
  } as never;

  it('hamma yo‘l faqat ADMIN va SUPERADMIN; foydalanuvchi ID — ParseLeadIdPipe, sessiya ID — UUID', () => {
    for (const method of METHODS) {
      expect([
        method,
        Reflect.getMetadata(
          ROLES_KEY,
          AdminUserSecurityController.prototype[method],
        ),
      ]).toEqual([method, [Role.ADMIN, Role.SUPERADMIN]]);
      expect([
        method,
        argsOf(method).find((arg) => arg.data === 'id')?.pipes,
      ]).toEqual([method, [ParseLeadIdPipe]]);
    }
    const sessionId = argsOf('endSession').find(
      (arg) => arg.data === 'sessionId',
    );
    expect(sessionId?.pipes?.[0]).toBeInstanceOf(ParseUUIDPipe);
  });

  it('sessiyalar: identity ga amal bajaruvchi va uning `sid` i (`current` uchun)', async () => {
    const send = jest.fn(() => of([]));
    const ctrl = new AdminUserSecurityController({ send } as never);
    await ctrl.sessions(admin, '9');
    expect(send).toHaveBeenCalledWith(
      { cmd: ADMIN_USER_SECURITY_RPC.SESSIONS_LIST },
      {
        actorId: '1',
        actorSid: '9b1f0c2e-6d4a-4c8e-9f3b-2a7d5e1c4b60',
        userId: '9',
      },
    );
    await ctrl.sessions({ sub: '1', role: Role.ADMIN } as never, '9');
    expect(send).toHaveBeenLastCalledWith(
      { cmd: ADMIN_USER_SECURITY_RPC.SESSIONS_LIST },
      { actorId: '1', actorSid: null, userId: '9' },
    );
  });

  it('tugatish, hammasi, kirishlar va parol — identity ga actorId, userId va IP (audit uchun)', async () => {
    const send = jest.fn(() => of({ revoked: true }));
    const ctrl = new AdminUserSecurityController({ send } as never);
    const sid = '2c1f0c2e-6d4a-4c8e-9f3b-2a7d5e1c4b61';

    await ctrl.endSession(admin, '9', sid, '1.2.3.4');
    expect(send).toHaveBeenLastCalledWith(
      { cmd: ADMIN_USER_SECURITY_RPC.SESSION_END },
      { actorId: '1', userId: '9', sessionId: sid, ip: '1.2.3.4' },
    );
    await ctrl.endAllSessions(admin, '9', '1.2.3.4');
    expect(send).toHaveBeenLastCalledWith(
      { cmd: ADMIN_USER_SECURITY_RPC.SESSIONS_END_ALL },
      { actorId: '1', userId: '9', ip: '1.2.3.4' },
    );
    await ctrl.logins(admin, '9', {});
    expect(send).toHaveBeenLastCalledWith(
      { cmd: ADMIN_USER_SECURITY_RPC.LOGINS },
      { actorId: '1', userId: '9', limit: 5 },
    );
    await ctrl.logins(admin, '9', { limit: 20 });
    expect(send).toHaveBeenLastCalledWith(
      { cmd: ADMIN_USER_SECURITY_RPC.LOGINS },
      { actorId: '1', userId: '9', limit: 20 },
    );
    await ctrl.resetPassword(
      admin,
      '9',
      { delivery: PasswordDelivery.SMS },
      '1.2.3.4',
    );
    expect(send).toHaveBeenLastCalledWith(
      { cmd: ADMIN_USER_SECURITY_RPC.PASSWORD_RESET },
      { actorId: '1', userId: '9', delivery: 'SMS', ip: '1.2.3.4' },
    );
  });

  it('DTO: delivery faqat SMS | SHOW (majburiy); limit 1..50 butun son', () => {
    expect(validate(AdminPasswordResetDto, { delivery: 'SHOW' })).toHaveLength(
      0,
    );
    expect(validate(AdminPasswordResetDto, {})).toHaveLength(1);
    expect(validate(AdminPasswordResetDto, { delivery: 'EMAIL' })).toHaveLength(
      1,
    );
    expect(
      validate(AdminPasswordResetDto, { delivery: 'SHOW', password: 'x' }),
    ).toHaveLength(1);

    expect(validate(AdminUserLoginsQueryDto, {})).toHaveLength(0);
    expect(validate(AdminUserLoginsQueryDto, { limit: '50' })).toHaveLength(0);
    for (const limit of ['0', '51', '2.5', 'abc'])
      expect([
        limit,
        validate(AdminUserLoginsQueryDto, { limit }).length,
      ]).toEqual([limit, 1]);
  });
});
