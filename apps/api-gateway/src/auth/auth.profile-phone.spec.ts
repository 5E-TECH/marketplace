import { ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { of } from 'rxjs';
import { PHONE_CHANGE_MESSAGES, Role } from '@app/common';
import { AuthController } from './auth.controller';

describe('BE-25 13-tur: PATCH /auth/profile — optovik kirish raqamini faqat SMS kod bilan almashtiradi', () => {
  const make = () => {
    const send = jest.fn(() => of({ id: '42' }));
    return {
      send,
      controller: new AuthController(
        { send } as never,
        new JwtService({ secret: 'test-secret' }),
      ),
    };
  };
  const wholesaler = { sub: '42', role: Role.WHOLESALER } as never;

  it('WHOLESALER `phone` yuborsa — 403 profil sahifasiga yo‘naltiruvchi matn bilan, identity ga bormaydi', () => {
    const { controller, send } = make();
    for (const dto of [
      { phone: '+998935554433' },
      { phone: '+998935554433', name: 'Ali' },
    ])
      expect(() => controller.updateProfile(wholesaler, dto)).toThrow(
        new ForbiddenException(PHONE_CHANGE_MESSAGES.VIA_PROFILE),
      );
    expect(send).not.toHaveBeenCalled();
  });

  it('WHOLESALER ism — avvalgidek identity ga; AFFILIATE telefoni ham gatewayda to‘silmaydi (hozirgi raqam bilan solishtirish — identity da)', async () => {
    const { controller, send } = make();
    await controller.updateProfile(wholesaler, { name: 'Ali' });
    await controller.updateProfile(
      { sub: '43', role: Role.AFFILIATE } as never,
      { phone: '+998935554433' },
    );
    const session = { mfa: false, ip: null };
    expect(send.mock.calls).toEqual([
      [
        { cmd: 'auth.profile.update' },
        { userId: '42', dto: { name: 'Ali' }, ...session },
      ],
      [
        { cmd: 'auth.profile.update' },
        { userId: '43', dto: { phone: '+998935554433' }, ...session },
      ],
    ]);
  });

  it('xodim: hozirgi parol, sessiyaning 2FA belgisi va IP identity ga uzatiladi (tekshiruv — identity da)', async () => {
    const { controller, send } = make();
    const dto = { phone: '+998935554433', currentPassword: 'Xodim-Parol-1' };
    await controller.updateProfile(
      { sub: '44', role: Role.ADMIN, mfa: true } as never,
      dto,
      '10.0.0.7',
    );
    expect(send).toHaveBeenCalledWith(
      { cmd: 'auth.profile.update' },
      { userId: '44', dto, mfa: true, ip: '10.0.0.7' },
    );
  });
});
