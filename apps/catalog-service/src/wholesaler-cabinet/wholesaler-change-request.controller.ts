import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  RpcHttpExceptionFilter,
  WHOLESALER_CHANGE_RPC as RPC,
  WholesalerBankPrepareInput,
  WholesalerBankRequestRef,
  WholesalerChangeCancelInput,
  WholesalerChangeReviewInput,
  WholesalerLoginPhoneChangedInput,
  WholesalerRequisitesChangeInput,
} from '@app/common';
import { WholesalerChangeRequestService } from './wholesaler-change-request.service';

/**
 * BE-25 13-tur (FE-23 §10, FE-25 §8): optovik rekvizit va bank so‘rovlari — gateway `wholesaler/profile/*` (optovik
 * JWT dan `ownerUserId`) va `admin/wholesalers/:id/*-change/:requestId/review`.
 */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class WholesalerChangeRequestController {
  constructor(private readonly svc: WholesalerChangeRequestService) {}

  @MessagePattern({ cmd: RPC.REQUISITES_CREATE })
  createRequisites(@Payload() data: WholesalerRequisitesChangeInput) {
    return this.svc.createRequisites(data);
  }

  @MessagePattern({ cmd: RPC.BANK_PREPARE })
  prepareBank(@Payload() data: WholesalerBankPrepareInput) {
    return this.svc.prepareBank(data);
  }

  @MessagePattern({ cmd: RPC.BANK_ABORT })
  abortBank(@Payload() data: WholesalerBankRequestRef) {
    return this.svc.abortBank(data);
  }

  @MessagePattern({ cmd: RPC.BANK_PRE_CONFIRM })
  preConfirmBank(@Payload() data: WholesalerBankRequestRef) {
    return this.svc.preConfirmBank(data);
  }

  @MessagePattern({ cmd: RPC.BANK_CONFIRM })
  confirmBank(@Payload() data: WholesalerBankRequestRef) {
    return this.svc.confirmBank(data);
  }

  @MessagePattern({ cmd: RPC.CANCEL })
  cancel(@Payload() data: WholesalerChangeCancelInput) {
    return this.svc.cancel(data);
  }

  @MessagePattern({ cmd: RPC.REVIEW })
  review(@Payload() data: WholesalerChangeReviewInput) {
    return this.svc.review(data);
  }

  @MessagePattern({ cmd: RPC.LOGIN_PHONE_CHANGED })
  loginPhoneChanged(@Payload() data: WholesalerLoginPhoneChangedInput) {
    return this.svc.loginPhoneChanged(data);
  }
}
