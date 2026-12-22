import {
  CanActivate,
  ConflictException,
  ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  CALL_RPC,
  isRemoteClient,
  JwtUser,
  OperatorPhoneDto,
  OperatorPhoneKind,
  REMOTE_GATED_ROLES,
  RemoteAccessErrorCode,
  RmqClient,
  sendRpc,
} from '@app/common';

/**
 * BE-78 (DZ-11; ega-savollari 72, 76): masofaviy (telefon, planshet) operatorga qo‘ng‘iroq uning mobil raqamiga
 * boradi — mobil raqam (`MOBILE` telefon, BE-15) biriktirilmagan bo‘lsa lid berilmaydi va qo‘ng‘iroq boshlanmaydi:
 * 409 `OPERATOR_MOBILE_MISSING` (TC4). Kompyuterdan ishlayotgan operator va boshqa rollar — tekshiruvsiz.
 * Ruxsatning o‘zi (403) `CurrentRoleGuard` da — bu guard undan keyin ishlaydi.
 */
@Injectable()
export class RemoteMobileGuard implements CanActivate {
  constructor(@Inject(RmqClient.LEAD) private readonly lead: ClientProxy) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = request.user as JwtUser | undefined;
    if (!user?.sub || !REMOTE_GATED_ROLES.includes(user.role)) return true;
    if (!isRemoteClient(request.headers)) return true;
    const phone = await sendRpc<OperatorPhoneDto | null>(
      this.lead,
      { cmd: CALL_RPC.PHONE_GET },
      { operatorId: user.sub },
    );
    if (phone?.kind !== OperatorPhoneKind.MOBILE)
      throw new ConflictException({
        message:
          'Telefondan ishlash uchun mobil raqamingiz biriktirilmagan. Adminga murojaat qiling',
        errorCode: RemoteAccessErrorCode.OPERATOR_MOBILE_MISSING,
      });
    return true;
  }
}
