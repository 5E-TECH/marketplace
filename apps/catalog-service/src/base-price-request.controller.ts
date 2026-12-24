import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  BASE_PRICE_RPC as RPC,
  BasePriceApproveInput,
  BasePriceRejectInput,
  BasePriceRequestInput,
  RpcHttpExceptionFilter,
} from '@app/common';
import { BasePriceRequestService } from './base-price-request.service';

/**
 * BE-100 (OPT-6): bazaviy narxni o‘zgartirish so‘rovi — gateway `wholesaler/products/:id/price-change` (optovik JWT dan
 * `ownerUserId`) va `admin/moderation/base-prices/*`.
 */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class BasePriceRequestController {
  constructor(private readonly svc: BasePriceRequestService) {}

  @MessagePattern({ cmd: RPC.REQUEST })
  request(@Payload() data: BasePriceRequestInput) {
    return this.svc.request(data);
  }

  @MessagePattern({ cmd: RPC.LATEST })
  latest(@Payload() data: { ownerUserId: string; productId: string }) {
    return this.svc.latest(data);
  }

  @MessagePattern({ cmd: RPC.QUEUE })
  queue() {
    return this.svc.queue();
  }

  @MessagePattern({ cmd: RPC.APPROVE })
  approve(@Payload() data: BasePriceApproveInput) {
    return this.svc.approve(data);
  }

  @MessagePattern({ cmd: RPC.REJECT })
  reject(@Payload() data: BasePriceRejectInput) {
    return this.svc.reject(data);
  }
}
