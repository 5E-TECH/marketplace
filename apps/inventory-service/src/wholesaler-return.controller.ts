import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  LOT_RETURN_REQUEST_RPC,
  RpcHttpExceptionFilter,
  WHOLESALER_RETURN_RPC,
} from '@app/common';
import { LotReturnDecisionService } from './lot-return-decision.service';
import { WholesalerReturnDocumentsService } from './wholesaler-return-documents.service';
import { WholesalerReturnService } from './wholesaler-return.service';

/**
 * BE-57 (OMB-6): optovikka topshirish RPC lari, akt hujjatlari (PDF, imzoli skan) va qaytarib olish so‘rovi bo‘yicha
 * admin qarori (kun belgilash, rad etish). Gateway rollarni tekshiradi va katalog variantlarini beradi (saralashdagi
 * brak egasi va optovik nomi — R6); `actorId` — JWT dan, optovik kabinetida `wholesalerId` — o‘z yozuvidan.
 */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class WholesalerReturnController {
  constructor(
    private readonly returns: WholesalerReturnService,
    private readonly decisions: LotReturnDecisionService,
    private readonly documents: WholesalerReturnDocumentsService,
  ) {}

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

  @MessagePattern({ cmd: WHOLESALER_RETURN_RPC.ACT_HANDOVER })
  handoverAct(
    @Payload() data: Parameters<WholesalerReturnService['handoverAct']>[0],
  ) {
    return this.returns.handoverAct(data ?? {});
  }

  @MessagePattern({ cmd: WHOLESALER_RETURN_RPC.ACT_CANCEL })
  cancelAct(
    @Payload() data: Parameters<WholesalerReturnService['cancelAct']>[0],
  ) {
    return this.returns.cancelAct(data ?? {});
  }

  /** Akt PDF: ombor (`wholesalerId` siz) yoki optovik kabineti (o‘z akti) — `{fileName, contentType, base64}`. */
  @MessagePattern({ cmd: WHOLESALER_RETURN_RPC.ACT_PDF })
  actPdf(
    @Payload()
    data: Parameters<WholesalerReturnDocumentsService['actPdf']>[0],
  ) {
    return this.documents.actPdf(data ?? { id: '' });
  }

  @MessagePattern({ cmd: WHOLESALER_RETURN_RPC.SIGNED_CHECK })
  signedCheck(
    @Payload()
    data: Parameters<WholesalerReturnDocumentsService['signedCheck']>[0],
  ) {
    return this.documents.signedCheck(data ?? {});
  }

  @MessagePattern({ cmd: WHOLESALER_RETURN_RPC.SIGNED_ATTACH })
  signedAttach(
    @Payload()
    data: Parameters<WholesalerReturnDocumentsService['signedAttach']>[0],
  ) {
    return this.documents.signedAttach(data ?? {});
  }

  @MessagePattern({ cmd: LOT_RETURN_REQUEST_RPC.SCHEDULE })
  scheduleRequest(
    @Payload() data: Parameters<LotReturnDecisionService['schedule']>[0],
  ) {
    return this.decisions.schedule(data ?? {});
  }

  @MessagePattern({ cmd: LOT_RETURN_REQUEST_RPC.REJECT })
  rejectRequest(
    @Payload() data: Parameters<LotReturnDecisionService['reject']>[0],
  ) {
    return this.decisions.reject(data ?? {});
  }
}
