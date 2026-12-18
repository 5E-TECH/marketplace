import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { RpcHttpExceptionFilter, WHOLESALER_RETURN_RPC } from '@app/common';
import { WholesalerReturnService } from './wholesaler-return.service';

/**
 * BE-57 (OMB-6): optovikka topshirish RPC lari. Gateway rollarni tekshiradi va katalog variantlarini beradi (saralashdagi
 * brak egasi va optovik nomi — R6); `actorId` — JWT dan.
 */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class WholesalerReturnController {
  constructor(private readonly returns: WholesalerReturnService) {}

  @MessagePattern({ cmd: WHOLESALER_RETURN_RPC.BOARD })
  board(@Payload() data: Parameters<WholesalerReturnService['board']>[0]) {
    return this.returns.board(data ?? {});
  }

  @MessagePattern({ cmd: WHOLESALER_RETURN_RPC.ACT_CREATE })
  createAct(
    @Payload() data: Parameters<WholesalerReturnService['createAct']>[0],
  ) {
    return this.returns.createAct(data ?? {});
  }

  @MessagePattern({ cmd: WHOLESALER_RETURN_RPC.ACT_CANCEL })
  cancelAct(
    @Payload() data: Parameters<WholesalerReturnService['cancelAct']>[0],
  ) {
    return this.returns.cancelAct(data ?? {});
  }
}
