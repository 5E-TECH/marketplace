import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { REMOTE_ACCESS_RPC, RpcHttpExceptionFilter } from '@app/common';
import { RemoteAccessService } from './remote-access.service';

/** BE-78 (DZ-11): operatorga masofadan ishlash ruxsati (gateway → identity). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class RemoteAccessController {
  constructor(private readonly remote: RemoteAccessService) {}

  @MessagePattern({ cmd: REMOTE_ACCESS_RPC.GET })
  get(@Payload() data: { userId: string }) {
    return this.remote.get(String(data?.userId));
  }

  @MessagePattern({ cmd: REMOTE_ACCESS_RPC.SET })
  set(
    @Payload()
    data: {
      actorId: string;
      userId: string;
      allowed: boolean;
      ip?: string | null;
    },
  ) {
    return this.remote.set(
      String(data?.actorId),
      String(data?.userId),
      data?.allowed,
      data?.ip,
    );
  }
}
