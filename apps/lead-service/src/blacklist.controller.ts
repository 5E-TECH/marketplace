import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  BlacklistQueryDto,
  LEAD_BLACKLIST_RPC,
  RpcHttpExceptionFilter,
} from '@app/common';
import { BlacklistService } from './blacklist.service';

/** BE-64: qora ro‘yxat yozuvlari va qo‘lda chiqarish (admin). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class BlacklistController {
  constructor(private readonly blacklist: BlacklistService) {}

  @MessagePattern({ cmd: LEAD_BLACKLIST_RPC.LIST })
  list(@Payload() data: { query?: BlacklistQueryDto }) {
    return this.blacklist.list(data?.query ?? {});
  }

  @MessagePattern({ cmd: LEAD_BLACKLIST_RPC.RELEASE })
  release(
    @Payload() data: { leadId: string; actorId: string; reason: string },
  ) {
    return this.blacklist.release(data?.leadId, data?.actorId, data?.reason);
  }
}
