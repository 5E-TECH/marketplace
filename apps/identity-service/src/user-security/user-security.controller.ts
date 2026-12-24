import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  ADMIN_USER_SECURITY_RPC,
  PasswordDelivery,
  RpcHttpExceptionFilter,
} from '@app/common';
import { UserSecurityService } from './user-security.service';

/** BE-25 (FE-15 §6, §7): gateway `admin/users/:id/sessions|logins|password/reset`. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class UserSecurityController {
  constructor(private readonly svc: UserSecurityService) {}

  @MessagePattern({ cmd: ADMIN_USER_SECURITY_RPC.SESSIONS_LIST })
  sessions(
    @Payload() data: { actorId: string; actorSid?: string; userId: string },
  ) {
    return this.svc.sessions(
      { id: String(data?.actorId ?? ''), sid: data?.actorSid ?? null },
      String(data?.userId ?? ''),
    );
  }

  @MessagePattern({ cmd: ADMIN_USER_SECURITY_RPC.SESSION_END })
  endSession(
    @Payload()
    data: {
      actorId: string;
      userId: string;
      sessionId: string;
      ip?: string;
    },
  ) {
    return this.svc.endSession(
      String(data?.actorId ?? ''),
      String(data?.userId ?? ''),
      String(data?.sessionId ?? ''),
      data?.ip ?? null,
    );
  }

  @MessagePattern({ cmd: ADMIN_USER_SECURITY_RPC.SESSIONS_END_ALL })
  endAll(@Payload() data: { actorId: string; userId: string; ip?: string }) {
    return this.svc.endAllSessions(
      String(data?.actorId ?? ''),
      String(data?.userId ?? ''),
      data?.ip ?? null,
    );
  }

  @MessagePattern({ cmd: ADMIN_USER_SECURITY_RPC.LOGINS })
  logins(@Payload() data: { actorId: string; userId: string; limit?: number }) {
    return this.svc.logins(
      String(data?.actorId ?? ''),
      String(data?.userId ?? ''),
      data?.limit,
    );
  }

  @MessagePattern({ cmd: ADMIN_USER_SECURITY_RPC.PASSWORD_RESET })
  resetPassword(
    @Payload()
    data: {
      actorId: string;
      userId: string;
      delivery: PasswordDelivery;
      ip?: string;
    },
  ) {
    return this.svc.resetPassword(
      String(data?.actorId ?? ''),
      String(data?.userId ?? ''),
      data?.delivery,
      data?.ip ?? null,
    );
  }
}
