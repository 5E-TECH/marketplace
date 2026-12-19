import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  AFFILIATE_MEASURES_RPC,
  AffiliateMeasuresRpcInput,
  RpcHttpExceptionFilter,
} from '@app/common';
import { AffiliateMeasuresService } from './affiliate-measures.service';

/** BE-66 RPC lari: sotuvchining o‘z choralari (gateway `GET /affiliate/measures*`, sotuvchi ID si tokendan). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class AffiliateMeasuresController {
  constructor(private readonly measures: AffiliateMeasuresService) {}

  @MessagePattern({ cmd: AFFILIATE_MEASURES_RPC.HISTORY })
  history(@Payload() input: AffiliateMeasuresRpcInput) {
    return this.measures.history(input);
  }

  @MessagePattern({ cmd: AFFILIATE_MEASURES_RPC.OVERVIEW })
  overview(@Payload() input: AffiliateMeasuresRpcInput) {
    return this.measures.overview(input);
  }

  /** BE-65: `GET /affiliate/quality`. */
  @MessagePattern({ cmd: AFFILIATE_MEASURES_RPC.QUALITY })
  quality(@Payload() input: AffiliateMeasuresRpcInput) {
    return this.measures.quality(input);
  }
}
