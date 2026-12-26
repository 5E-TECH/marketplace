import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import { PHONE_UZ_PATTERN } from '../dto/lead.dto';

/** BE-107: mijoz tokeni muddati, soniya — 1 soat [taklif]. Yangilash yo‘q: tugasa SMS kod bilan qayta kiriladi. */
export const CUSTOMER_TOKEN_TTL_SECONDS = 3_600;
const AUDIENCE = 'customer-cabinet';
const ALGORITHM = 'HS256';

type Config = Pick<ConfigService, 'getOrThrow'>;

/**
 * Kalit platforma tokenlarinikidan boshqa: mijoz tokeni xodim, sotuvchi va optovik yo‘llarida (`JwtAuthGuard`),
 * ularning tokeni esa mijoz yo‘llarida imzo tekshiruvidan o‘tmaydi.
 */
const secretOf = (config: Config) =>
  `${config.getOrThrow<string>('JWT_SECRET')}:customer-cabinet`;

/** Mijoz sessiyasi — tasdiqlangan telefon (`sub`). Rol ham, foydalanuvchi ID si ham yo‘q. */
export function signCustomerToken(
  jwt: JwtService,
  config: Config,
  phone: string,
): string {
  return jwt.sign(
    { sub: phone },
    {
      secret: secretOf(config),
      audience: AUDIENCE,
      algorithm: ALGORITHM,
      expiresIn: CUSTOMER_TOKEN_TTL_SECONDS,
    },
  );
}

/** Tokendagi telefon; imzo, muddat yoki shakl noto‘g‘ri — null. */
export function customerPhoneOf(
  jwt: JwtService,
  config: Config,
  token: string,
): string | null {
  try {
    const { sub } = jwt.verify<{ sub?: unknown }>(token, {
      secret: secretOf(config),
      audience: AUDIENCE,
      algorithms: [ALGORITHM],
      maxAge: CUSTOMER_TOKEN_TTL_SECONDS,
    });
    return typeof sub === 'string' && PHONE_UZ_PATTERN.test(sub) ? sub : null;
  } catch {
    return null;
  }
}
