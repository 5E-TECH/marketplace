import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  EsfPeriodInput,
  LEGAL_DOCUMENTS_RPC,
  RpcHttpExceptionFilter,
} from '@app/common';
import { LegalDocumentsService } from './legal-documents.service';

/** BE-125: Elchi oylik akt-sverkasi, komissioner hisoboti va ESF ma’lumoti. Rollar gateway’da (FINANCE, SUPERADMIN). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class LegalDocumentsDataController {
  constructor(private readonly documents: LegalDocumentsService) {}

  @MessagePattern({ cmd: LEGAL_DOCUMENTS_RPC.ELCHI_ACT })
  elchiAct(@Payload() input: { month: string }) {
    return this.documents.elchiAct(input);
  }

  @MessagePattern({ cmd: LEGAL_DOCUMENTS_RPC.COMMISSION_REPORT })
  commissionReport(
    @Payload() input: { wholesalerId: string; from: string; to: string },
  ) {
    return this.documents.commissionReport(input);
  }

  @MessagePattern({ cmd: LEGAL_DOCUMENTS_RPC.ESF_SUMMARY })
  esfSummary(@Payload() input: EsfPeriodInput) {
    return this.documents.esfSummary(input);
  }

  @MessagePattern({ cmd: LEGAL_DOCUMENTS_RPC.ESF_CHUNK })
  esfChunk(@Payload() input: EsfPeriodInput & { after: string | null }) {
    return this.documents.esfChunk(input);
  }
}
