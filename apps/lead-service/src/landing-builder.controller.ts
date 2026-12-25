import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  AdminLandingQueryDto,
  LANDING_BUILDER_RPC,
  RpcHttpExceptionFilter,
} from '@app/common';
import { LandingBuilderService } from './landing-builder.service';

/** BE-116 (LID-7): landing konstruktori — gateway `affiliate/streams/{id}/landing` va `admin/landings`. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class LandingBuilderController {
  constructor(private readonly landings: LandingBuilderService) {}

  @MessagePattern({ cmd: LANDING_BUILDER_RPC.AFFILIATE_GET })
  affiliateGet(@Payload() data: { affiliateId: string; streamId: string }) {
    return this.landings.affiliateGet(
      String(data.affiliateId),
      String(data.streamId),
    );
  }

  @MessagePattern({ cmd: LANDING_BUILDER_RPC.SAVE_DRAFT })
  saveDraft(
    @Payload() data: { affiliateId: string; streamId: string; blocks: unknown },
  ) {
    return this.landings.saveDraft(
      String(data.affiliateId),
      String(data.streamId),
      data.blocks,
    );
  }

  @MessagePattern({ cmd: LANDING_BUILDER_RPC.SUBMIT })
  submit(@Payload() data: { affiliateId: string; streamId: string }) {
    return this.landings.submit(
      String(data.affiliateId),
      String(data.streamId),
    );
  }

  @MessagePattern({ cmd: LANDING_BUILDER_RPC.ADMIN_LIST })
  adminList(@Payload() data: { query?: AdminLandingQueryDto }) {
    return this.landings.adminList(data?.query ?? {});
  }

  @MessagePattern({ cmd: LANDING_BUILDER_RPC.ADMIN_GET })
  adminGet(@Payload() data: { id: string }) {
    return this.landings.adminGet(String(data.id));
  }

  @MessagePattern({ cmd: LANDING_BUILDER_RPC.APPROVE })
  approve(@Payload() data: { id: string; actorId: string }) {
    return this.landings.approve(String(data.id), String(data.actorId));
  }

  @MessagePattern({ cmd: LANDING_BUILDER_RPC.REJECT })
  reject(@Payload() data: { id: string; reason: string; actorId: string }) {
    return this.landings.reject(
      String(data.id),
      data.reason,
      String(data.actorId),
    );
  }
}
