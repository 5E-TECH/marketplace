import { BadRequestException, Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  isLeadBigintId,
  REMOTE_ACCESS_RPC,
  RpcHttpExceptionFilter,
} from '@app/common';
import { OperatorReleaseService } from './operator-release.service';

/** BE-78 (DZ-11): masofaviy ruxsat olingan operatorning bronlari navbatga (gateway admin yo‘lidan). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class OperatorReleaseController {
  constructor(private readonly releases: OperatorReleaseService) {}

  @MessagePattern({ cmd: REMOTE_ACCESS_RPC.RELEASE_OPERATOR })
  release(@Payload() input: { operatorId: string; actorId?: string }) {
    const operatorId = String(input?.operatorId ?? '');
    if (!isLeadBigintId(operatorId))
      throw new BadRequestException('operatorId noto‘g‘ri');
    const actorId = input?.actorId ? String(input.actorId) : null;
    return this.releases.release(
      operatorId,
      actorId && isLeadBigintId(actorId) ? actorId : null,
    );
  }
}
