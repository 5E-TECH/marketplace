import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  CUSTOMER_TOKEN_TTL_SECONDS,
  customerPhoneOf,
  signCustomerToken,
} from './customer-token.util';

/** BE-107: mijoz tokeni — alohida kalit, auditoriya va muddat. */
describe('customer-token', () => {
  const PHONE = '+998901234567';
  const config = new ConfigService({ JWT_SECRET: 'customer-token-secret' });
  const jwt = new JwtService({ secret: 'customer-token-secret' });

  afterEach(() => jest.useRealTimers());

  it('telefonni qaytaradi; muddat tugagach — null', () => {
    jest.useFakeTimers();
    const token = signCustomerToken(jwt, config, PHONE);
    expect(customerPhoneOf(jwt, config, token)).toBe(PHONE);
    jest.advanceTimersByTime((CUSTOMER_TOKEN_TTL_SECONDS + 1) * 1_000);
    expect(customerPhoneOf(jwt, config, token)).toBeNull();
  });

  it('platforma kaliti bilan tekshirilmaydi va platforma tokeni qabul qilinmaydi', () => {
    expect(() => jwt.verify(signCustomerToken(jwt, config, PHONE))).toThrow();
    expect(
      customerPhoneOf(
        jwt,
        config,
        jwt.sign({ sub: PHONE }, { audience: 'customer-cabinet' }),
      ),
    ).toBeNull();
  });

  it('boshqa muhit kaliti, imzosiz (`alg: none`) va buzilgan token — null', () => {
    const foreign = new ConfigService({ JWT_SECRET: 'another-secret-value' });
    const part = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${part({ alg: 'none', typ: 'JWT' })}.${part({
      sub: PHONE,
      aud: 'customer-cabinet',
      iat: now,
      exp: now + 60,
    })}.`;
    for (const token of [
      signCustomerToken(jwt, foreign, PHONE),
      unsigned,
      '',
      'a.b.c',
    ])
      expect(customerPhoneOf(jwt, config, token)).toBeNull();
  });
});
