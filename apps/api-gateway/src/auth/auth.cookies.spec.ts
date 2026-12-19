import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { of, throwError } from 'rxjs';
import { AuthController } from './auth.controller';

describe('AuthController — HttpOnly auth cookie’lari', () => {
  const jwt = new JwtService({ secret: 'test-secret' });
  const refreshToken = jwt.sign({ sub: '42' }, { expiresIn: '7d' });
  const tokens = { accessToken: 'access-1', refreshToken };
  const request = { secure: true, headers: {} } as never;
  const response = () => ({ cookie: jest.fn(), clearCookie: jest.fn() });

  it('login access va refresh tokenni HttpOnly cookie’ga yozadi', async () => {
    const controller = new AuthController(
      { send: jest.fn(() => of({ user: {}, ...tokens })) } as never,
      jwt,
    );
    const res = response();

    const body = await controller.login(
      { phone: '+998901234567', password: 'secret123' },
      request,
      res as never,
    );

    expect(res.cookie).toHaveBeenCalledWith(
      'accessToken',
      'access-1',
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: 'none',
        path: '/api/v1',
      }),
    );
    expect(res.cookie).toHaveBeenCalledWith(
      'refreshToken',
      refreshToken,
      expect.objectContaining({ httpOnly: true, path: '/api/v1/auth' }),
    );
    // Hozirgi frontend buzilmasligi uchun body'da ham qoladi.
    expect(body).toMatchObject({ accessToken: 'access-1' });
  });

  it('refresh cookie’dagi tokenni o‘qib, ikkala cookie’ni yangilaydi', async () => {
    const send = jest.fn(() => of(tokens));
    const controller = new AuthController({ send } as never, jwt);
    const res = response();

    await controller.refresh(
      {},
      {
        ip: '203.0.113.31',
        headers: {
          cookie: `accessToken=old; refreshToken=${refreshToken}`,
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0',
        },
      } as never,
      res as never,
    );

    // BE-25 (FE-15 §7): qurilma (IP, User-Agent) sessiya qatoriga — «Faol sessiyalar»
    expect(send).toHaveBeenCalledWith(
      { cmd: 'auth.refresh' },
      {
        refreshToken,
        client: {
          ip: '203.0.113.31',
          userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0',
        },
      },
    );
    expect(res.cookie).toHaveBeenCalledWith(
      'accessToken',
      'access-1',
      expect.objectContaining({ path: '/api/v1' }),
    );
  });

  it('refresh rad etilsa ikkala cookie ham tozalanadi', async () => {
    const controller = new AuthController(
      {
        send: jest.fn(() =>
          throwError(() => new UnauthorizedException('Refresh yaroqsiz')),
        ),
      } as never,
      jwt,
    );
    const res = response();

    await expect(
      controller.refresh(
        {},
        { headers: { cookie: 'refreshToken=revoked' } } as never,
        res as never,
      ),
    ).rejects.toThrow();

    expect(res.clearCookie).toHaveBeenCalledWith(
      'accessToken',
      expect.objectContaining({ path: '/api/v1' }),
    );
    expect(res.clearCookie).toHaveBeenCalledWith(
      'refreshToken',
      expect.objectContaining({ path: '/api/v1/auth' }),
    );
    expect(res.cookie).not.toHaveBeenCalled();
  });

  it('logout ikkala cookie’ni tozalaydi', async () => {
    const controller = new AuthController(
      { send: jest.fn(() => of({ loggedOut: true })) } as never,
      jwt,
    );
    const res = response();

    await controller.logout({ sub: '42' } as never, request, res as never);

    expect(res.clearCookie).toHaveBeenCalledWith(
      'accessToken',
      expect.objectContaining({ httpOnly: true, path: '/api/v1' }),
    );
    expect(res.clearCookie).toHaveBeenCalledWith(
      'refreshToken',
      expect.objectContaining({ httpOnly: true, path: '/api/v1/auth' }),
    );
  });
});

describe('AuthController — AUTH_TOKENS_IN_BODY=false', () => {
  const jwt = new JwtService({ secret: 'test-secret' });
  const refreshToken = jwt.sign({ sub: '42' }, { expiresIn: '7d' });
  const tokens = { accessToken: 'access-1', refreshToken };
  const config = { get: () => false };
  const request = { secure: true, headers: {} } as never;
  const response = () => ({ cookie: jest.fn(), clearCookie: jest.fn() });

  it('login tokenni body’da qaytarmaydi, faqat cookie’ga yozadi', async () => {
    const controller = new AuthController(
      { send: jest.fn(() => of({ user: {}, ...tokens })) } as never,
      jwt,
      config as never,
    );
    const res = response();

    const body = await controller.login(
      { phone: '+998901234567', password: 'secret123' },
      request,
      res as never,
    );

    expect(body).not.toHaveProperty('accessToken');
    expect(res.cookie).toHaveBeenCalledWith(
      'accessToken',
      'access-1',
      expect.objectContaining({ httpOnly: true }),
    );
  });

  it('refresh tokenni body’da qaytarmaydi', async () => {
    const controller = new AuthController(
      { send: jest.fn(() => of(tokens)) } as never,
      jwt,
      config as never,
    );

    const body = await controller.refresh(
      {},
      { headers: { cookie: `refreshToken=${refreshToken}` } } as never,
      response() as never,
    );

    expect(body).not.toHaveProperty('accessToken');
  });

  it('register faqat user’ni qaytaradi', async () => {
    const controller = new AuthController(
      { send: jest.fn(() => of({ user: { id: '42' }, ...tokens })) } as never,
      jwt,
      config as never,
    );

    const body = await controller.register(
      {} as never,
      request,
      response() as never,
    );

    expect(body).toEqual({ user: { id: '42' } });
  });

  it('BE-06: SMS kod — REGISTER token qaytaradi (cookie yo‘q); LOGIN va ro‘yxat sessiya cookie’larini yozadi', async () => {
    const send = jest
      .fn()
      .mockReturnValueOnce(of({ registrationToken: 'reg-1' }))
      .mockReturnValueOnce(of(tokens))
      .mockReturnValueOnce(of(tokens));
    const controller = new AuthController({ send } as never, jwt);
    const phone = '+998901234567';

    const reg = response();
    await expect(
      controller.verifyOtp(
        { phone, code: '305918', purpose: 'REGISTER' as never },
        request,
        reg as never,
      ),
    ).resolves.toEqual({ registrationToken: 'reg-1' });
    expect(reg.cookie).not.toHaveBeenCalled();

    const login = response();
    await controller.verifyOtp(
      { phone, code: '305918', purpose: 'LOGIN' as never },
      request,
      login as never,
    );
    expect(login.cookie).toHaveBeenCalledWith(
      'refreshToken',
      refreshToken,
      expect.objectContaining({ httpOnly: true }),
    );

    const created = response();
    await controller.registerAffiliate(
      {
        registrationToken: 'reg-1',
        offerVersion: '1.0',
        consentVersion: '1.0',
      },
      '10.0.0.1',
      request,
      created as never,
    );
    expect(send).toHaveBeenLastCalledWith(
      { cmd: 'auth.register.affiliate' },
      {
        dto: {
          registrationToken: 'reg-1',
          offerVersion: '1.0',
          consentVersion: '1.0',
        },
        ip: '10.0.0.1',
      },
    );
    expect(created.cookie).toHaveBeenCalledWith(
      'accessToken',
      'access-1',
      expect.objectContaining({ httpOnly: true }),
    );
  });

  it('BE-26: 2FA kerak bo‘lsa login sessiya ochmaydi — cookie yo‘q, challengeToken qaytadi', async () => {
    const challenge = {
      twoFactorRequired: true,
      twoFactorSetupRequired: false,
      challengeToken: 'challenge-1',
    };
    const controller = new AuthController(
      { send: jest.fn(() => of(challenge)) } as never,
      jwt,
    );
    const res = response();
    const body = await controller.login(
      { phone: '+998901234567', password: 'secret123' },
      request,
      res as never,
    );
    expect(res.cookie).not.toHaveBeenCalled();
    expect(body).toMatchObject(challenge);
  });
});
