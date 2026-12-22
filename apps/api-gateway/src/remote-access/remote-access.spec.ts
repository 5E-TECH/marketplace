import { ExecutionContext, HttpException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import {
  CALL_RPC,
  OperatorPhoneKind,
  REMOTE_ACCESS_RPC,
  RemoteAccessErrorCode,
  Role,
} from '@app/common';
import { CurrentRoleGuard } from '../auth/current-role.guard';
import { AdminOperatorRemoteAccessController } from './admin-operator-remote-access.controller';
import { RemoteMobileGuard } from './remote-mobile.guard';

const MOBILE = { 'x-client-platform': 'mobile' };
const DESK = {
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

const context = (user: Record<string, unknown>, headers = {}) =>
  ({
    getHandler: () => function handler() {},
    getClass: () => class Controller {},
    switchToHttp: () => ({ getRequest: () => ({ user, headers }) }),
  }) as unknown as ExecutionContext;

async function errorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    const e = error as HttpException;
    return {
      status: e.getStatus(),
      errorCode: (e.getResponse() as { errorCode?: string })?.errorCode,
    };
  }
  throw new Error('xato kutilgan edi');
}

describe('BE-78 CurrentRoleGuard — masofaviy so‘rov belgisi', () => {
  const reflector = { getAllAndOverride: jest.fn(() => undefined) };

  it('telefondan so‘rovda identity ga `remote: true`, kompyuterdan — belgisiz', async () => {
    const send = jest.fn(() => of({ authorized: true }));
    const guard = new CurrentRoleGuard(reflector as never, { send } as never);
    const user = { sub: '41', role: Role.OPERATOR_LEAD, authVersion: 2 };

    await guard.canActivate(context(user, MOBILE));
    await guard.canActivate(context(user, DESK));
    expect(send).toHaveBeenNthCalledWith(
      1,
      { cmd: 'identity.user.authorize-token' },
      { userId: '41', role: Role.OPERATOR_LEAD, authVersion: 2, remote: true },
    );
    expect(send).toHaveBeenNthCalledWith(
      2,
      { cmd: 'identity.user.authorize-token' },
      { userId: '41', role: Role.OPERATOR_LEAD, authVersion: 2 },
    );
  });

  it('TC5: identity rad etsa — 403 REMOTE_ACCESS_DENIED mijozga yetadi', async () => {
    const send = jest.fn(() =>
      throwError(() => ({
        statusCode: 403,
        message: 'Telefon yoki planshetdan ishlashga ruxsat yo‘q',
        errorCode: RemoteAccessErrorCode.REMOTE_ACCESS_DENIED,
      })),
    );
    const guard = new CurrentRoleGuard(reflector as never, { send } as never);
    expect(
      await errorOf(
        guard.canActivate(
          context({ sub: '41', role: Role.OPERATOR_LEAD }, MOBILE),
        ),
      ),
    ).toEqual({
      status: 403,
      errorCode: RemoteAccessErrorCode.REMOTE_ACCESS_DENIED,
    });
  });
});

describe('BE-78 RemoteMobileGuard — masofaviy operatorga mobil raqam shart (TC4)', () => {
  const phone = (kind: OperatorPhoneKind | null) =>
    jest.fn(() =>
      of(
        kind
          ? { operatorId: '41', kind, value: '+998901234567' }
          : (null as unknown),
      ),
    );
  const operator = { sub: '41', role: Role.OPERATOR_LEAD };

  it('TC4: telefondan, mobil raqam yo‘q (yoki faqat ichki raqam) — 409 OPERATOR_MOBILE_MISSING', async () => {
    for (const kind of [null, OperatorPhoneKind.EXTENSION]) {
      const send = phone(kind);
      const guard = new RemoteMobileGuard({ send } as never);
      expect(
        await errorOf(guard.canActivate(context(operator, MOBILE))),
      ).toEqual({
        status: 409,
        errorCode: RemoteAccessErrorCode.OPERATOR_MOBILE_MISSING,
      });
      expect(send).toHaveBeenCalledWith(
        { cmd: CALL_RPC.PHONE_GET },
        { operatorId: '41' },
      );
    }
  });

  it('telefondan, MOBILE biriktirilgan — o‘tadi', async () => {
    const guard = new RemoteMobileGuard({
      send: phone(OperatorPhoneKind.MOBILE),
    } as never);
    await expect(guard.canActivate(context(operator, MOBILE))).resolves.toBe(
      true,
    );
  });

  it('kompyuterdan yoki operator bo‘lmagan rol — lead-service ga bormaydi', async () => {
    const send = jest.fn();
    const guard = new RemoteMobileGuard({ send } as never);
    await expect(guard.canActivate(context(operator, DESK))).resolves.toBe(
      true,
    );
    await expect(
      guard.canActivate(context({ sub: '5', role: Role.SUPERVISOR }, MOBILE)),
    ).resolves.toBe(true);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('BE-78 AdminOperatorRemoteAccessController', () => {
  const admin = { sub: '3', role: Role.ADMIN };
  const setup = (allowed: boolean) => {
    const identity = {
      send: jest.fn(() =>
        of({ operatorId: '41', allowed, changed: true } as unknown),
      ),
    };
    const lead = {
      send: jest.fn((pattern: { cmd: string }) =>
        of(
          (pattern.cmd === REMOTE_ACCESS_RPC.RELEASE_OPERATOR
            ? { released: 2 }
            : {
                operatorId: '41',
                kind: OperatorPhoneKind.MOBILE,
                value: '+998901234567',
              }) as unknown,
        ),
      ),
    };
    return {
      identity,
      lead,
      controller: new AdminOperatorRemoteAccessController(
        identity as never,
        lead as never,
      ),
    };
  };

  it('TC7: ruxsat berildi — 200, bronlarga tegilmaydi', async () => {
    const { controller, identity, lead } = setup(true);
    await expect(
      controller.set('41', { allowed: true }, admin, '10.0.0.5'),
    ).resolves.toEqual({
      operatorId: '41',
      allowed: true,
      mobileReady: true,
      releasedBookings: 0,
    });
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: REMOTE_ACCESS_RPC.SET },
      { actorId: '3', userId: '41', allowed: true, ip: '10.0.0.5' },
    );
    expect(lead.send).not.toHaveBeenCalledWith(
      { cmd: REMOTE_ACCESS_RPC.RELEASE_OPERATOR },
      expect.anything(),
    );
  });

  it('TC7: ruxsat olindi — bronlar navbatga (lead-service), javobda soni', async () => {
    const { controller, lead } = setup(false);
    await expect(
      controller.set('41', { allowed: false }, admin, '10.0.0.5'),
    ).resolves.toMatchObject({ allowed: false, releasedBookings: 2 });
    expect(lead.send).toHaveBeenCalledWith(
      { cmd: REMOTE_ACCESS_RPC.RELEASE_OPERATOR },
      { operatorId: '41', actorId: '3' },
    );
  });

  it('GET — holat va mobil raqam tayyorligi', async () => {
    const { controller, identity } = setup(false);
    await expect(controller.get('41')).resolves.toEqual({
      operatorId: '41',
      allowed: false,
      mobileReady: true,
      releasedBookings: 0,
    });
    expect(identity.send).toHaveBeenCalledWith(
      { cmd: REMOTE_ACCESS_RPC.GET },
      { userId: '41' },
    );
  });
});
