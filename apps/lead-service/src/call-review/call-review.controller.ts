import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  CALL_REVIEW_RPC,
  CallReviewListQueryDto,
  CallReviewQuotaQueryDto,
  CreateCallReviewDto,
  RpcHttpExceptionFilter,
  SetCallReviewTemplateDto,
} from '@app/common';
import { CallReviewActor, CallReviewService } from './call-review.service';

/** BE-89 (TEL-12) RPC lari: varaqa shabloni, baho, ro‘yxat, kvota. Kim — gateway tokenidan. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class CallReviewController {
  constructor(private readonly reviews: CallReviewService) {}

  @MessagePattern({ cmd: CALL_REVIEW_RPC.TEMPLATE_GET })
  template() {
    return this.reviews.template();
  }

  @MessagePattern({ cmd: CALL_REVIEW_RPC.TEMPLATE_VERSIONS })
  templateVersions() {
    return this.reviews.templateVersions();
  }

  @MessagePattern({ cmd: CALL_REVIEW_RPC.TEMPLATE_SET })
  setTemplate(
    @Payload() input: { dto: SetCallReviewTemplateDto; actorId: string },
  ) {
    return this.reviews.setTemplate(input?.dto, input?.actorId);
  }

  @MessagePattern({ cmd: CALL_REVIEW_RPC.CREATE })
  create(
    @Payload()
    input: {
      callId: string;
      actorId: string;
      dto: CreateCallReviewDto;
    },
  ) {
    return this.reviews.create(input);
  }

  @MessagePattern({ cmd: CALL_REVIEW_RPC.GET })
  get(@Payload() input: { id: string; actor: CallReviewActor }) {
    return this.reviews.get(input);
  }

  @MessagePattern({ cmd: CALL_REVIEW_RPC.LIST })
  list(@Payload() input: { query: CallReviewListQueryDto; ownerId?: string }) {
    return this.reviews.list(input);
  }

  @MessagePattern({ cmd: CALL_REVIEW_RPC.QUOTA })
  quota(@Payload() input: { query: CallReviewQuotaQueryDto }) {
    return this.reviews.quota(input?.query ?? {});
  }
}
