import {
  applyDecorators,
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ApiBearerAuth, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { customerPhoneOf, ProviderCallback } from '@app/common';

interface CustomerRequest {
  headers?: { authorization?: string };
  customerPhone?: string;
}

/**
 * BE-107: mijoz tokenini tekshiradi va tasdiqlangan telefonni so‘rovga qo‘yadi. Token faqat `Authorization: Bearer` da —
 * cookie o‘qilmaydi (CSRF yo‘q).
 */
@Injectable()
export class CustomerSessionGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<CustomerRequest>();
    const [, token] =
      /^Bearer (\S+)$/.exec(request.headers?.authorization ?? '') ?? [];
    const phone = token && customerPhoneOf(this.jwt, this.config, token);
    if (!phone)
      throw new UnauthorizedException(
        'Kabinetga kirilmagan yoki muddat tugagan — SMS kod bilan qayta kiring',
      );
    request.customerPhone = phone;
    return true;
  }
}

/**
 * Mijoz yo‘li: platforma guardlari (`JwtAuthGuard`, rol) o‘tkazib yuboriladi — ular bu tokenni 401 qilardi, o‘rniga
 * `CustomerSessionGuard` tekshiradi.
 */
export const CustomerAuth = () =>
  applyDecorators(
    ProviderCallback(),
    UseGuards(CustomerSessionGuard),
    ApiBearerAuth(),
    ApiUnauthorizedResponse({
      description:
        'Mijoz tokeni yo‘q, noto‘g‘ri yoki muddati tugagan (yoki boshqa rol tokeni)',
    }),
  );

/** Tokendagi tasdiqlangan telefon. */
export const CustomerPhone = createParamDecorator(
  (_: unknown, context: ExecutionContext): string =>
    context.switchToHttp().getRequest<CustomerRequest>().customerPhone!,
);
