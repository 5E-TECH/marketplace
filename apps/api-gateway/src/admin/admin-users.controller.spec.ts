import { BadRequestException } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { of } from 'rxjs';
import {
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
      'impersonate',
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

  it('C6.5: role va impersonate faqat SUPERADMIN uchun', () => {
    for (const method of ['updateRole', 'impersonate'] as const) {
      expect(
        Reflect.getMetadata(ROLES_KEY, AdminUsersController.prototype[method]),
      ).toEqual([Role.SUPERADMIN]);
    }
  });

  it('C6.5: role update va impersonate identity servisiga uzatiladi', async () => {
    const send = jest.fn(() => of({ id: '9' }));
    const ctrl = makeController(send);
    const actor = { sub: '1', role: Role.SUPERADMIN } as never;

    await ctrl.updateRole(actor, '9', { role: Role.OPERATOR_LEAD }, '1.2.3.4');
    await ctrl.impersonate(actor, '9', '1.2.3.4');

    expect(send).toHaveBeenNthCalledWith(
      1,
      { cmd: 'identity.user.role.update' },
      {
        actorId: '1',
        userId: '9',
        dto: { role: Role.OPERATOR_LEAD },
        ip: '1.2.3.4',
      },
    );
    expect(send).toHaveBeenNthCalledWith(
      2,
      { cmd: 'identity.user.impersonate' },
      { actorId: '1', userId: '9', ip: '1.2.3.4' },
    );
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

  it('BE-27 (BE-11 TC11): sotuvchi bloklansa sahifalari STOPPED, blokdan chiqsa ACTIVE; boshqa rolda lead ga murojaat yo‘q', async () => {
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
    const operator = makeController(
      jest.fn(() => of({ id: '10', role: Role.OPERATOR_LEAD })),
      leadSend,
    );
    await operator.block(admin, '10', '');
    expect(leadSend).not.toHaveBeenCalled();
  });
});
