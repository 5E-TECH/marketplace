import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  RpcHttpExceptionFilter,
  SELLER_SEGMENT_RPC,
  SellerSegmentIdentityQuery,
} from '@app/common';
import { BroadcastRecipientsService } from './broadcast-recipients.service';

/** BE-87: ommaviy xabar — sotuvchilar segmenti (identity qismi) va yuborish paytidagi aloqa. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class BroadcastRecipientsController {
  constructor(private readonly recipients: BroadcastRecipientsService) {}

  @MessagePattern({ cmd: SELLER_SEGMENT_RPC.IDENTITY_IDS })
  segment(@Payload() data: SellerSegmentIdentityQuery) {
    return this.recipients.segment(data);
  }

  @MessagePattern({ cmd: SELLER_SEGMENT_RPC.IDENTITY_CONTACTS })
  contacts(@Payload() data: { ids: string[] }) {
    return this.recipients.contacts(data);
  }
}
