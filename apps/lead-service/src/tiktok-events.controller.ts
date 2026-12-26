import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { RpcHttpExceptionFilter } from '@app/common';
import { DeliveryJournalQuery } from './delivery-journal';
import { TiktokEventsService } from './tiktok-events.service';

/** BE-111: sotuvchining TikTok Events API jurnali (`lead.capi.*` namunasi). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class TiktokEventsController {
  constructor(private readonly tiktok: TiktokEventsService) {}

  @MessagePattern({ cmd: 'lead.tiktok.journal' })
  journal(
    @Payload() input: { affiliateId: string; query: DeliveryJournalQuery },
  ) {
    return this.tiktok.journal(input.affiliateId, input.query ?? {});
  }

  @MessagePattern({ cmd: 'lead.tiktok.detail' })
  detail(@Payload() input: { affiliateId: string; id: string }) {
    return this.tiktok.detail(input.affiliateId, String(input.id ?? ''));
  }
}
