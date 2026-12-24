import { BadRequestException, Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  isLeadBigintId,
  OperatorReleaseReason,
  REMOTE_ACCESS_RPC,
  RpcHttpExceptionFilter,
} from '@app/common';
import { OperatorReleaseService } from './operator-release.service';

/** BE-78 (DZ-11): masofaviy ruxsati (BE-80: tasdig‘i) olingan, roli almashgan yoki hisobi yopilgan operatorning bronlari navbatga (gateway admin yo‘lidan). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class OperatorReleaseController {
  constructor(private readonly releases: OperatorReleaseService) {}

  @MessagePattern({ cmd: REMOTE_ACCESS_RPC.RELEASE_OPERATOR })
  release(
    @Payload()
    input: {
      operatorId: string;
      actorId?: string;
      reason?: OperatorReleaseReason;
    },
  ) {
    const operatorId = String(input?.operatorId ?? '');
    if (!isLeadBigintId(operatorId))
      throw new BadRequestException('operatorId noto‘g‘ri');
    const actorId = input?.actorId ? String(input.actorId) : null;
    return this.releases.release(
      operatorId,
      actorId && isLeadBigintId(actorId) ? actorId : null,
      input.reason &&
        Object.values(OperatorReleaseReason).includes(input.reason)
        ? input.reason
        : OperatorReleaseReason.REMOTE_REVOKED,
    );
  }
}
