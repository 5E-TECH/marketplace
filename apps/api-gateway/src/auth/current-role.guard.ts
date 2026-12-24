import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ClientProxy } from '@nestjs/microservices';
import {
  AccountGate,
  BusinessException,
  ErrorCode,
  IS_PUBLIC_KEY,
  isRemoteClient,
  JwtUser,
  RmqClient,
  sendRpc,
} from '@app/common';

export const ALLOW_STALE_TOKEN_KEY = 'allowStaleToken';
/**
 * Token yaroqli (imzo, muddat), lekin eskirgan bo‘lsa ham (bloklangan, rol yoki parol o‘zgargan) ishlaydigan yo‘l.
 * Faqat logout uchun: bloklangan foydalanuvchi ham chiqib, HttpOnly cookie'larini tozalay olsin (BE-05).
 */
export const AllowStaleToken = () => SetMetadata(ALLOW_STALE_TOKEN_KEY, true);

export const ALLOW_ACCOUNT_GATE_KEY = 'allowAccountGate';
/**
 * BE-140: hisobda shu qadam qolgan bo‘lsa ham ochiq yo‘l (parolni almashtirish, ofertani qabul qilish va ular uchun
 * kerakli o‘qishlar). Belgisiz yo‘llar qadam tugaguncha 403. `@Public` va logout baribir ochiq.
 */
export const AllowAccountGate = (...gates: AccountGate[]) =>
  SetMetadata(ALLOW_ACCOUNT_GATE_KEY, gates);

const GATE_ERRORS: Record<AccountGate, [string, ErrorCode]> = {
  [AccountGate.PASSWORD_CHANGE_REQUIRED]: [
    'Avval vaqtinchalik parolni almashtiring',
    ErrorCode.PASSWORD_CHANGE_REQUIRED,
  ],
  [AccountGate.OFFER_NOT_ACCEPTED]: [
    'Avval sotuvchi ofertasi va rozilikni qabul qiling',
    ErrorCode.OFFER_NOT_ACCEPTED,
  ],
  [AccountGate.OPERATOR_NOT_APPROVED]: [
    'Arizangiz hali tasdiqlanmagan — ish joyi admin tasdig‘idan keyin ochiladi',
    ErrorCode.OPERATOR_NOT_APPROVED,
  ],
};

/**
 * C6.5 — JWT ichidagi rol/versiyani joriy DB holati bilan tekshiradi. Rol yoki authVersion o'zgargan (masalan,
 * bloklangan) foydalanuvchining eski access tokeni darhol 401 oladi.
 * BE-05: `@Roles` bo‘lmagan yopiq yo‘llarda ham (profil, sessiyalar, bildirishnomalar, murojaatlar) — bloklangan
 * foydalanuvchi ular orqali ham ishlay olmaydi. `@Public` yo‘llarda token ixtiyoriy, tekshirilmaydi.
 * BE-78 (DZ-11): so‘rov telefon yoki planshetdan bo‘lsa (`isRemoteClient`) — ruxsatsiz operator 403.
 * BE-140: hisobda qadam qolgan (vaqtinchalik parol, oferta; BE-80 — YaTT operator arizasi) — `@AllowAccountGate`
 * belgisiz yo‘llar 403.
 */
@Injectable()
export class CurrentRoleGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    if (
      this.reflector.getAllAndOverride<boolean>(ALLOW_STALE_TOKEN_KEY, [
        context.getHandler(),
        context.getClass(),
      ])
    )
      return true;

    const request = context.switchToHttp().getRequest();
    const user = request.user as JwtUser | undefined;
    if (!user?.sub) return true; // tokensiz yopiq yo‘lni JwtAuthGuard allaqachon 401 qilgan
    const state = await sendRpc<{ gate?: AccountGate } | undefined>(
      this.identity,
      { cmd: 'identity.user.authorize-token' },
      {
        userId: user.sub,
        role: user.role,
        authVersion: user.authVersion,
        // BE-25 (FE-15 §7): admin shu sessiyani (qurilmani) tugatgan bo‘lsa — 401
        ...(user.sid ? { sid: user.sid } : {}),
        // BE-78 (DZ-11): telefon yoki planshetdan — ruxsatsiz operator 403 (token yaroqli bo‘lsa ham)
        ...(isRemoteClient(request.headers) ? { remote: true } : {}),
      },
    );
    const gate = state?.gate;
    if (
      gate &&
      !this.reflector
        .getAllAndOverride<AccountGate[] | undefined>(ALLOW_ACCOUNT_GATE_KEY, [
          context.getHandler(),
          context.getClass(),
        ])
        ?.includes(gate)
    ) {
      const [message, errorCode] = GATE_ERRORS[gate];
      throw new BusinessException(message, errorCode, HttpStatus.FORBIDDEN);
    }
    return true;
  }
}
