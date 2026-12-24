import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  LEAD_DISTRIBUTION_RPC,
  LeadDistributionSettingsSetInput,
  RpcHttpExceptionFilter,
  SellerOwnOperatorSetInput,
  StreamDistributionSetInput,
} from '@app/common';
import { LeadDistributionService } from './lead-distribution.service';

/**
 * BE-82 (16-qoida): gateway `affiliate/streams/{id}/distribution`, `affiliate/distribution-operators`,
 * `admin/settings/lead-distribution` va `admin/lead-distribution/own-operators`.
 */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class LeadDistributionController {
  constructor(private readonly distribution: LeadDistributionService) {}

  @MessagePattern({ cmd: LEAD_DISTRIBUTION_RPC.STREAM_GET })
  getStream(@Payload() data: { affiliateId: string; streamId: string }) {
    return this.distribution.getStream(
      String(data?.affiliateId),
      String(data?.streamId),
    );
  }

  @MessagePattern({ cmd: LEAD_DISTRIBUTION_RPC.STREAM_SET })
  setStream(@Payload() data: StreamDistributionSetInput) {
    return this.distribution.setStream(data);
  }

  @MessagePattern({ cmd: LEAD_DISTRIBUTION_RPC.OPERATORS })
  operators(@Payload() data: { affiliateId: string }) {
    return this.distribution.operators(String(data?.affiliateId));
  }

  @MessagePattern({ cmd: LEAD_DISTRIBUTION_RPC.SETTINGS_GET })
  getSettings() {
    return this.distribution.getSettings();
  }

  @MessagePattern({ cmd: LEAD_DISTRIBUTION_RPC.SETTINGS_SET })
  setSettings(@Payload() data: LeadDistributionSettingsSetInput) {
    return this.distribution.setSettings(data);
  }

  @MessagePattern({ cmd: LEAD_DISTRIBUTION_RPC.OWN_LIST })
  listOwn(@Payload() data: { affiliateId?: string }) {
    return this.distribution.listOwn(data?.affiliateId);
  }

  @MessagePattern({ cmd: LEAD_DISTRIBUTION_RPC.OWN_SET })
  setOwn(@Payload() data: SellerOwnOperatorSetInput) {
    return this.distribution.setOwn(data);
  }

  @MessagePattern({ cmd: LEAD_DISTRIBUTION_RPC.OWN_REMOVE })
  removeOwn(@Payload() data: { operatorId: string }) {
    return this.distribution.removeOwn(String(data?.operatorId));
  }
}
