import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { AuthClientInfo, RpcHttpExceptionFilter } from '@app/common';
import { TwoFactorService } from './two-factor.service';

/** BE-26: xodim 2FA (TOTP) — gateway `auth/2fa/*`, `admin/users/:id/2fa/reset`. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class TwoFactorController {
  constructor(private readonly svc: TwoFactorService) {}

  @MessagePattern({ cmd: 'auth.2fa.setup' })
  setup(@Payload() data: { challengeToken: string }) {
    return this.svc.setup(String(data?.challengeToken ?? ''));
  }

  /** BE-25 (FE-15 §7): `client` (IP, User-Agent) — sessiya va kirishlar jurnali uchun, gateway qo‘shadi. */
  @MessagePattern({ cmd: 'auth.2fa.enable' })
  enable(
    @Payload()
    data: {
      challengeToken: string;
      code: string;
      client?: AuthClientInfo;
    },
  ) {
    return this.svc.enable(
      String(data?.challengeToken ?? ''),
      String(data?.code ?? ''),
      data?.client,
    );
  }

  @MessagePattern({ cmd: 'auth.2fa.verify' })
  verify(
    @Payload()
    data: {
      challengeToken: string;
      code?: string;
      recoveryCode?: string;
      client?: AuthClientInfo;
    },
  ) {
    return this.svc.verify(
      String(data?.challengeToken ?? ''),
      data?.code,
      data?.recoveryCode,
      data?.client,
    );
  }

  @MessagePattern({ cmd: 'identity.2fa.reset' })
  reset(@Payload() data: { actorId: string; userId: string }) {
    return this.svc.reset(
      String(data?.actorId ?? ''),
      String(data?.userId ?? ''),
    );
  }
}
