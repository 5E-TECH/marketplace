import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { REPEAT_CAMPAIGN_RPC, RpcHttpExceptionFilter } from '@app/common';
import { RepeatCampaignService } from './repeat-campaign.service';
import { RepeatOfferService } from './repeat-offer.service';

/** BE-109: takroriy xarid kampaniyasi RPC lari (gateway: admin; sayt: shaxsiy havola). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class RepeatCampaignController {
  constructor(
    private readonly campaigns: RepeatCampaignService,
    private readonly offers: RepeatOfferService,
  ) {}

  @MessagePattern({ cmd: REPEAT_CAMPAIGN_RPC.PREVIEW })
  preview(@Payload() input: unknown) {
    return this.campaigns.preview(input);
  }

  @MessagePattern({ cmd: REPEAT_CAMPAIGN_RPC.CREATE })
  create(@Payload() input: { dto?: unknown; actorId?: unknown }) {
    return this.campaigns.create(input);
  }

  @MessagePattern({ cmd: REPEAT_CAMPAIGN_RPC.LIST })
  list(@Payload() input: unknown) {
    return this.campaigns.list(input);
  }

  @MessagePattern({ cmd: REPEAT_CAMPAIGN_RPC.GET })
  get(@Payload() input: { id?: unknown }) {
    return this.campaigns.get(input);
  }

  @MessagePattern({ cmd: REPEAT_CAMPAIGN_RPC.START })
  start(@Payload() input: { id?: unknown; actorId?: unknown }) {
    return this.campaigns.start(input);
  }

  @MessagePattern({ cmd: REPEAT_CAMPAIGN_RPC.CANCEL })
  cancel(@Payload() input: { id?: unknown }) {
    return this.campaigns.cancel(input);
  }

  @MessagePattern({ cmd: REPEAT_CAMPAIGN_RPC.OPEN_OFFER })
  openOffer(@Payload() input: { token?: unknown }) {
    return this.offers.open(input);
  }
}
