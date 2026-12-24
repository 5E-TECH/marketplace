import { ExecutionContext, HttpException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { AccountGate, Role } from '@app/common';
import { ALLOW_ACCOUNT_GATE_KEY, CurrentRoleGuard } from './current-role.guard';

describe('CurrentRoleGuard (C6.5)', () => {
  const context = (user: Record<string, unknown>) =>
    ({
      getHandler: () => function handler() {},
      getClass: () => class Controller {},
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    }) as unknown as ExecutionContext;

  it('role-protected route uchun joriy rol va authVersionni tekshiradi', async () => {
    const reflector = {
      getAllAndOverride: jest.fn((key: string) =>
        key === 'roles' ? [Role.AFFILIATE] : undefined,
      ),
    };
    const send = jest.fn(() => of({ authorized: true }));
    const guard = new CurrentRoleGuard(reflector as never, { send } as never);

    await expect(
      guard.canActivate(
        context({ sub: '42', role: Role.AFFILIATE, authVersion: 3 }),
      ),
    ).resolves.toBe(true);
    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.user.authorize-token' },
      { userId: '42', role: Role.AFFILIATE, authVersion: 3 },
    );
  });

  it('identity eski tokenni rad etsa 401 qaytaradi', async () => {
    const reflector = {
      getAllAndOverride: jest.fn((key: string) =>
        key === 'roles' ? [Role.AFFILIATE] : undefined,
      ),
    };
    const send = jest.fn(() =>
      throwError(() => ({ status: 401, message: 'Token bekor qilingan' })),
    );
    const guard = new CurrentRoleGuard(reflector as never, { send } as never);

    await expect(
      guard.canActivate(
        context({ sub: '42', role: Role.AFFILIATE, authVersion: 2 }),
      ),
    ).rejects.toBeInstanceOf(HttpException);
  });

  it('@Public route uchun identity servisiga bormaydi (token ixtiyoriy)', async () => {
    const reflector = {
      getAllAndOverride: jest.fn((key: string) =>
        key === 'isPublic' ? true : undefined,
      ),
    };
    const send = jest.fn();
    const guard = new CurrentRoleGuard(reflector as never, { send } as never);

    await expect(
      guard.canActivate(context({ sub: '42', role: Role.AFFILIATE })),
    ).resolves.toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it('BE-05: @Roles siz yopiq route (profil, bildirishnomalar) ham tekshiriladi — bloklangan token 401', async () => {
    const reflector = { getAllAndOverride: jest.fn(() => undefined) };
    const send = jest.fn(() =>
      throwError(() => ({ status: 401, message: 'Token bekor qilingan' })),
    );
    const guard = new CurrentRoleGuard(reflector as never, { send } as never);

    await expect(
      guard.canActivate(
        context({ sub: '42', role: Role.AFFILIATE, authVersion: 1 }),
      ),
    ).rejects.toBeInstanceOf(HttpException);
    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.user.authorize-token' },
      { userId: '42', role: Role.AFFILIATE, authVersion: 1 },
    );
  });
  it('BE-140: identity `gate` qaytarsa — belgisiz yo‘l 403 (kod bilan), shu qadam belgisi bor yo‘l ochiq', async () => {
    const send = jest.fn(() =>
      of({ authorized: true, gate: AccountGate.OFFER_NOT_ACCEPTED }),
    );
    const activate = (allowed?: AccountGate[]) =>
      new CurrentRoleGuard(
        {
          getAllAndOverride: (key: string) =>
            key === ALLOW_ACCOUNT_GATE_KEY ? allowed : undefined,
        } as never,
        { send } as never,
      ).canActivate(
        context({ sub: '42', role: Role.AFFILIATE, authVersion: 1 }),
      );

    await expect(activate([AccountGate.OFFER_NOT_ACCEPTED])).resolves.toBe(
      true,
    );
    for (const allowed of [undefined, [AccountGate.PASSWORD_CHANGE_REQUIRED]])
      await expect(activate(allowed)).rejects.toMatchObject({
        status: 403,
        errorCode: 'OFFER_NOT_ACCEPTED',
      });
  });

  it('BE-25 (FE-15 §7): tokendagi sessiya ID si (`sid`) identity ga uzatiladi — tugatilgan qurilma 401', async () => {
    const reflector = { getAllAndOverride: jest.fn(() => undefined) };
    const send = jest.fn(() => of({ authorized: true }));
    const guard = new CurrentRoleGuard(reflector as never, { send } as never);
    const sid = '9b1f0c2e-6d4a-4c8e-9f3b-2a7d5e1c4b60';

    await guard.canActivate(
      context({ sub: '42', role: Role.ADMIN, authVersion: 2, sid }),
    );
    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.user.authorize-token' },
      { userId: '42', role: Role.ADMIN, authVersion: 2, sid },
    );
  });
});
