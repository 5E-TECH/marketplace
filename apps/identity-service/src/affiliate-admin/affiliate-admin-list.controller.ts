import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { IDENTITY_AFFILIATE_RPC, RpcHttpExceptionFilter } from '@app/common';
import { parseAffiliateAdminList } from './affiliate-admin-list-query';
import { AffiliateAdminListService } from './affiliate-admin-list.service';

/** BE-55: admin «Sotuvchilar» ro‘yxatining identity qismi (gateway lead va finance bilan birlashtiradi). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class AffiliateAdminListController {
  constructor(private readonly affiliates: AffiliateAdminListService) {}

  @MessagePattern({ cmd: IDENTITY_AFFILIATE_RPC.ADMIN_LIST })
  async adminList(@Payload() data: unknown) {
    return this.affiliates.list(parseAffiliateAdminList(data));
  }
}
