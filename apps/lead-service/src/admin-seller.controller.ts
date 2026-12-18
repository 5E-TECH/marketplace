import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  LEAD_ADMIN_SELLER_RPC,
  RpcHttpExceptionFilter,
  SellerSanctionsQuery,
  SellerSummaryQuery,
} from '@app/common';
import { AdminSellerService } from './admin-seller.service';

/** BE-55 RPC lari: admin «Sotuvchilar» — jazolar (holat filtri) va sahifadagi sotuvchilar ko‘rsatkichlari. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class AdminSellerController {
  constructor(private readonly sellers: AdminSellerService) {}

  @MessagePattern({ cmd: LEAD_ADMIN_SELLER_RPC.SANCTIONS })
  sanctions(@Payload() input: SellerSanctionsQuery) {
    return this.sellers.sanctions(input);
  }

  @MessagePattern({ cmd: LEAD_ADMIN_SELLER_RPC.SUMMARY })
  summary(@Payload() input: SellerSummaryQuery) {
    return this.sellers.summary(input);
  }
}
