import { BadRequestException } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { Observable, of, throwError } from 'rxjs';
import {
  AdminTwoFactorResetDto,
  OperatorReleaseReason,
  REMOTE_ACCESS_RPC,
  Role,
  ROLES_KEY,
  UpdateProfileDto,
  UpdateUserLanguageDto,
  UserLanguage,
} from '@app/common';
import { ParseLeadIdPipe } from '../leads/lead-id.pipe';
import { AdminUsersController } from './admin-users.controller';

function makeController(send: jest.Mock, leadSend = jest.fn(() => of({}))) {
  return new AdminUsersController(
    { send } as never,
    { send: leadSend } as never,
  );
}

describe('AdminUsersController (C1.29)', () => {
  it('TC5: barcha admin route faqat ADMIN/SUPERADMIN (@Roles)', () => {
    for (const m of [
      'list',
      'get',
      'block',
      'unblock',
      'updateLanguage', // BE-90
    ] as const) {
      expect(
        Reflect.getMetadata(ROLES_KEY, AdminUsersController.prototype[m]),
      ).toEqual([Role.ADMIN, Role.SUPERADMIN]);
    }
  });

  it('BE-05: har `admin/users/:id` yo‘lida ID — ParseLeadIdPipe (raqam bo‘lmagan ID 400, 500 emas)', () => {
    for (const method of [
      'get',
      'updateRole',
      'block',
      'unblock',
      'resetTwoFactor',
      'updateLanguage',
    ] as const) {
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        AdminUsersController,
        method,
      ) as Record<string, { data?: string; pipes?: unknown[] }>;
      expect([
        method,
        Object.values(args).find((arg) => arg.data === 'id')?.pipes,
      ]).toEqual([method, [ParseLeadIdPipe]]);
    }
    for (const bad of ['None', 'abc', '0', '-1', '1.5', '99999999999999999999'])
      expect(() => new ParseLeadIdPipe().transform(bad)).toThrow(
        BadRequestException,
      );
    expect(new ParseLeadIdPipe().transform('42')).toBe('42');
  });

  it('C6.5: rol o‘zgartirish faqat SUPERADMIN uchun', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, AdminUsersController.prototype.updateRole),
    ).toEqual([Role.SUPERADMIN]);
  });

  it('C6.5: role update identity servisiga uzatiladi', async () => {
    const send = jest.fn(() => of({ id: '9' }));
    const ctrl = makeController(send);
    const actor = { sub: '1', role: Role.SUPERADMIN } as never;

    await ctrl.updateRole(actor, '9', { role: Role.OPERATOR_LEAD }, '1.2.3.4');

    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.user.role.update' },
      {
        actorId: '1',
        userId: '9',
        dto: { role: Role.OPERATOR_LEAD },
        ip: '1.2.3.4',
      },
    );
  });

  it('rol almashdi: yangi rol lid bilan ishlamasa bronlar navbatga (lead xatosi so‘rovni yiqitmaydi); identity rad etsa — tegilmaydi', async () => {
    const release = {
      operatorId: '9',
      actorId: '1',
      reason: OperatorReleaseReason.ROLE_CHANGED,
    };
    const leadSend = jest.fn((): Observable<unknown> => of({ released: 2 }));
    const actor = { sub: '1', role: Role.SUPERADMIN } as never;
    const setRole = (role: Role, send = jest.fn(() => of({ id: '9' }))) =>
      makeController(send, leadSend as never).updateRole(
        actor,
        '9',
        { role },
        '',
      );

    await setRole(Role.SUPERVISOR);
    expect(leadSend).not.toHaveBeenCalled();
    await setRole(Role.WAREHOUSE);
    expect(leadSend.mock.calls).toEqual([
      [{ cmd: REMOTE_ACCESS_RPC.RELEASE_OPERATOR }, release],
    ]);

    leadSend.mockReturnValue(throwError(() => new Error('lead yo‘q')));
    await expect(setRole(Role.FINANCE)).resolves.toEqual({ id: '9' });

    leadSend.mockClear();
    await expect(
      setRole(
        Role.WAREHOUSE,
        jest.fn(() => throwError(() => ({ statusCode: 409, message: 'x' }))),
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(leadSend).not.toHaveBeenCalled();
  });

  it('BE-90 (OPR-10): profil tilini admin almashtiradi — identity ga actorId, userId, til va IP', async () => {
    const send = jest.fn(() => of({ id: '9', language: 'ru' }));
    const ctrl = makeController(send);
    await expect(
      ctrl.updateLanguage(
        { sub: '1' } as never,
        '9',
        { language: UserLanguage.RU },
        '10.0.0.5',
      ),
    ).resolves.toEqual({ id: '9', language: 'ru' });
    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.user.language.update' },
      { actorId: '1', userId: '9', language: 'ru', ip: '10.0.0.5' },
    );
  });

  it('BE-90: til faqat uz | ru — admin va o‘z profil DTO lari (boshqa qiymat 400)', () => {
    const errors = (cls: new () => object, body: object) =>
      validateSync(plainToInstance(cls, body)).map((e) => e.property);
    expect(errors(UpdateUserLanguageDto, { language: 'ru' })).toEqual([]);
    expect(errors(UpdateUserLanguageDto, { language: 'en' })).toEqual([
      'language',
    ]);
    expect(errors(UpdateUserLanguageDto, {})).toEqual(['language']);
    expect(errors(UpdateProfileDto, { language: 'uz' })).toEqual([]);
    expect(errors(UpdateProfileDto, {})).toEqual([]);
    expect(errors(UpdateProfileDto, { language: 'RU' })).toEqual(['language']);
  });

  it('TC1: list -> identity.user.admin-list ga query uzatiladi', async () => {
    const send = jest.fn(() => of({ items: [], total: 0 }));
    const ctrl = makeController(send);
    await ctrl.list({ role: Role.OPERATOR_LEAD, page: 1, limit: 20 } as never);
    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.user.admin-list' },
      { query: { role: Role.OPERATOR_LEAD, page: 1, limit: 20 } },
    );
  });

  it('get -> identity.user.admin-get ga userId', async () => {
    const send = jest.fn(() => of({ id: '9' }));
    const ctrl = makeController(send);
    await ctrl.get('9');
    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.user.admin-get' },
      { userId: '9' },
    );
  });

  it('block -> set-blocked{actorId=joriy admin, blocked:true}', async () => {
    const send = jest.fn(() => of({}));
    const ctrl = makeController(send);
    await ctrl.block({ sub: '1', role: Role.ADMIN } as never, '9', '');
    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.user.set-blocked' },
      { actorId: '1', userId: '9', blocked: true },
    );
  });

  it('unblock -> set-blocked{blocked:false}', async () => {
    const send = jest.fn(() => of({}));
    const ctrl = makeController(send);
    await ctrl.unblock({ sub: '1', role: Role.ADMIN } as never, '9', '');
    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.user.set-blocked' },
      { actorId: '1', userId: '9', blocked: false },
    );
  });

  it('C1.31: block -> audit.log ham yuboriladi (actor=admin, ip, resource)', async () => {
    const send = jest.fn(() => of({}));
    const ctrl = makeController(send);
    await ctrl.block({ sub: '1', role: Role.ADMIN } as never, '9', '1.2.3.4');
    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '1',
        action: 'user.block',
        entityType: 'User',
        entityId: '9',
        meta: { ip: '1.2.3.4' },
      },
    );
  });

  it('BE-27 (BE-11 TC11): sotuvchi bloklansa sahifalari STOPPED, blokdan chiqsa ACTIVE; lid bilan ishlamaydigan boshqa rolda lead ga murojaat yo‘q', async () => {
    const leadSend = jest.fn(() => of({ updated: 3 }));
    const send = jest.fn(() => of({ id: '9', role: Role.AFFILIATE }));
    const ctrl = makeController(send, leadSend);
    const admin = { sub: '1', role: Role.ADMIN } as never;

    await ctrl.block(admin, '9', '');
    expect(leadSend).toHaveBeenLastCalledWith(
      { cmd: 'lead.affiliate.streams.set-status' },
      { affiliateId: '9', status: 'STOPPED' },
    );
    await ctrl.unblock(admin, '9', '');
    expect(leadSend).toHaveBeenLastCalledWith(
      { cmd: 'lead.affiliate.streams.set-status' },
      { affiliateId: '9', status: 'ACTIVE' },
    );

    leadSend.mockClear();
    for (const role of [
      Role.ADMIN,
      Role.WHOLESALER,
      Role.WAREHOUSE,
      Role.FINANCE,
    ])
      await makeController(
        jest.fn(() => of({ id: '10', role })),
        leadSend,
      ).block(admin, '10', '');
    expect(leadSend).not.toHaveBeenCalled();
  });

  it('bloklangan xodim lid bilan ishlasa bronlari navbatga (lead xatosi blokni yiqitmaydi); blokdan chiqarish va rad etilgan blok — tegilmaydi', async () => {
    const leadSend = jest.fn((): Observable<unknown> => of({ released: 2 }));
    const admin = { sub: '1', role: Role.ADMIN } as never;
    for (const role of [Role.OPERATOR_LEAD, Role.SUPERVISOR, Role.SUPERADMIN]) {
      const user = { id: '9', role };
      const ctrl = makeController(
        jest.fn(() => of(user)),
        leadSend as never,
      );
      await expect(ctrl.block(admin, '9', '')).resolves.toEqual(user);
      expect(leadSend.mock.calls).toEqual([
        [
          { cmd: REMOTE_ACCESS_RPC.RELEASE_OPERATOR },
          {
            operatorId: '9',
            actorId: '1',
            reason: OperatorReleaseReason.ACCOUNT_BLOCKED,
          },
        ],
      ]);
      leadSend.mockClear();
      await ctrl.unblock(admin, '9', '');
      expect(leadSend).not.toHaveBeenCalled();
    }

    const operator = { id: '9', role: Role.OPERATOR_LEAD };
    leadSend.mockReturnValueOnce(throwError(() => new Error('lead yo‘q')));
    await expect(
      makeController(
        jest.fn(() => of(operator)),
        leadSend as never,
      ).block(admin, '9', ''),
    ).resolves.toEqual(operator);

    leadSend.mockClear();
    const refused = jest.fn(() =>
      throwError(() => ({ statusCode: 409, message: 'x' })),
    );
    await expect(
      makeController(refused, leadSend as never).block(admin, '1', ''),
    ).rejects.toMatchObject({ status: 409 });
    expect(leadSend).not.toHaveBeenCalled();
    expect(refused).toHaveBeenCalledTimes(1); // `user.block` auditi ham yozilmaydi
  });

  it('BE-25 (FE-15 §5): blok sababi audit `meta.reason` ga; audit javobdan oldin yoziladi (karta uni ko‘rsin), xatosi yutiladi', async () => {
    let audited = false;
    const send = jest.fn((pattern: { cmd: string }) => {
      if (pattern.cmd !== 'identity.audit.log') return of({ id: '9' });
      return new Observable((sub) => {
        setTimeout(() => {
          audited = true;
          sub.error(new Error('audit sink yo‘q'));
        }, 5);
      });
    });
    const ctrl = makeController(send as never);
    await expect(
      ctrl.block({ sub: '1', role: Role.ADMIN } as never, '9', '1.2.3.4', {
        reason: 'Aldovli reklama',
      }),
    ).resolves.toEqual({ id: '9' });
    expect(audited).toBe(true);
    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({
        action: 'user.block',
        meta: { reason: 'Aldovli reklama', ip: '1.2.3.4' },
      }),
    );
  });

  it('BE-25 (FE-15 §9): 2FA tiklash sababi audit `user.2fa.reset` `meta.reason` ga; tanasiz ham ishlaydi', async () => {
    const send = jest.fn(() => of({ reset: true }));
    const ctrl = makeController(send);
    const admin = { sub: '1', role: Role.SUPERADMIN } as never;
    await expect(
      ctrl.resetTwoFactor(admin, '9', '1.2.3.4', {
        reason: 'Telefon yo‘qolgan',
      }),
    ).resolves.toEqual({ reset: true });
    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.2fa.reset' },
      { actorId: '1', userId: '9' },
    );
    expect(send).toHaveBeenCalledWith(
      { cmd: 'identity.audit.log' },
      {
        actorId: '1',
        action: 'user.2fa.reset',
        entityType: 'User',
        entityId: '9',
        meta: { reason: 'Telefon yo‘qolgan', ip: '1.2.3.4' },
      },
    );
    await ctrl.resetTwoFactor(admin, '9', '1.2.3.4');
    expect(send).toHaveBeenLastCalledWith(
      { cmd: 'identity.audit.log' },
      expect.objectContaining({ meta: { ip: '1.2.3.4' } }),
    );
  });

  it('BE-25 (FE-15 §9): 2FA sababi — ixtiyoriy, 500 belgigacha, bo‘shliqlar kesiladi', () => {
    const check = (body: object) =>
      validateSync(plainToInstance(AdminTwoFactorResetDto, body), {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
    expect(check({})).toHaveLength(0);
    expect(
      plainToInstance(AdminTwoFactorResetDto, { reason: '  Sabab  ' }).reason,
    ).toBe('Sabab');
    expect(check({ reason: 'x'.repeat(501) })).toHaveLength(1);
    expect(check({ reason: 'a\u0000b' })).toHaveLength(1);
  });
});
