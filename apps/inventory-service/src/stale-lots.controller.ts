import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { RpcHttpExceptionFilter, STALE_LOTS_RPC } from '@app/common';
import { StaleLotsService } from './stale-lots.service';

/** BE-98 (OMB-8): 90 kun sotilmagan partiyalar — optovik kabineti, admin ro‘yxati va haftalik xabarni qo‘lda ishga tushirish. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class StaleLotsController {
  constructor(private readonly staleLots: StaleLotsService) {}

  @MessagePattern({ cmd: STALE_LOTS_RPC.WHOLESALER })
  wholesaler(
    @Payload() data: Parameters<StaleLotsService['wholesalerLots']>[0],
  ) {
    return this.staleLots.wholesalerLots(data);
  }

  @MessagePattern({ cmd: STALE_LOTS_RPC.ADMIN_LIST })
  adminList(@Payload() data: Parameters<StaleLotsService['adminList']>[0]) {
    return this.staleLots.adminList(data ?? {});
  }

  @MessagePattern({ cmd: STALE_LOTS_RPC.NOTIFY })
  notify() {
    return this.staleLots.notifyNow();
  }
}
