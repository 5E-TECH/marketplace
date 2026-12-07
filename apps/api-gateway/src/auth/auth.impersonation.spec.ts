import { ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { of } from 'rxjs';
import { PHONE_CHANGE_MESSAGES, Role } from '@app/common';
import { AuthController } from './auth.controller';

describe('AuthController impersonation xavfsizligi (C6.5)', () => {
  it('impersonation rejimida parolni o‘zgartirishni bloklaydi', () => {
    const send = jest.fn();
    const controller = new AuthController(
      { send } as never,
      new JwtService({ secret: 'test-secret' }),
    );

    expect(() =>
      controller.updateProfile(
        {
          sub: '42',
          role: Role.AFFILIATE,
          impersonatedBy: '1',
          tokenType: 'impersonation',
        },
        { password: 'NewSecret123' },
      ),
    ).toThrow(ForbiddenException);
    expect(send).not.toHaveBeenCalled();
  });

  it('BE-05: impersonation rejimida telefonni ham o‘zgartirib bo‘lmaydi (parol tiklash orqali egallash)', () => {
    const send = jest.fn();
    const controller = new AuthController(
      { send } as never,
      new JwtService({ secret: 'test-secret' }),
    );
    expect(() =>
      controller.updateProfile(
        {
          sub: '42',
          role: Role.AFFILIATE,
          impersonatedBy: '1',
          tokenType: 'impersonation',
        },
        { phone: '+998901112233' },
      ),
    ).toThrow(ForbiddenException);
    expect(send).not.toHaveBeenCalled();
  });
});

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

  it('WHOLESALER ism (va parol) — avvalgidek identity ga; AFFILIATE telefoni — o‘zgarmagan xatti-harakat', async () => {
    const { controller, send } = make();
    await controller.updateProfile(wholesaler, { name: 'Ali' });
    // parol — avvalgidek (ochiq xavf, hujjatda): bu qismda faqat raqam yopiladi
    await controller.updateProfile(wholesaler, { password: 'NewSecret123' });
    await controller.updateProfile(
      { sub: '43', role: Role.AFFILIATE } as never,
      { phone: '+998935554433' },
    );
    expect(send.mock.calls).toEqual([
      [{ cmd: 'auth.profile.update' }, { userId: '42', dto: { name: 'Ali' } }],
      [
        { cmd: 'auth.profile.update' },
        { userId: '42', dto: { password: 'NewSecret123' } },
      ],
      [
        { cmd: 'auth.profile.update' },
        { userId: '43', dto: { phone: '+998935554433' } },
      ],
    ]);
  });
});
