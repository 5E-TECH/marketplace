import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  OPERATOR_APPLICATION_RPC as RPC,
  RpcHttpExceptionFilter,
  type AcceptOperatorAgreementDto,
  type AuthClientInfo,
  type DecideOperatorApplicationInput,
  type OperatorApplicationListQueryDto,
  type RegisterOperatorDto,
  type SubmitOperatorApplicationInput,
} from '@app/common';
import { AffiliateAuthService } from '../affiliate-auth/affiliate-auth.service';
import { OperatorApplicationService } from './operator-application.service';
import { OperatorReviewService } from './operator-review.service';

/** BE-80: gateway `auth/register/operator`, `operator/application`, `admin/operator-applications`. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class OperatorApplicationController {
  constructor(
    private readonly auth: AffiliateAuthService,
    private readonly applications: OperatorApplicationService,
    private readonly reviews: OperatorReviewService,
  ) {}

  @MessagePattern({ cmd: RPC.REGISTER })
  register(
    @Payload()
    data: {
      dto: RegisterOperatorDto;
      ip?: string | null;
      client?: AuthClientInfo;
    },
  ) {
    return this.auth.registerOperator(
      data?.dto,
      data?.ip ?? null,
      data?.client,
    );
  }

  @MessagePattern({ cmd: RPC.MINE })
  mine(@Payload() data: { operatorId: string }) {
    return this.applications.mine(data?.operatorId);
  }

  @MessagePattern({ cmd: RPC.SUBMIT })
  submit(@Payload() data: SubmitOperatorApplicationInput) {
    return this.applications.submit(data);
  }

  @MessagePattern({ cmd: RPC.AGREEMENT_ACCEPT })
  acceptAgreement(
    @Payload()
    data: {
      operatorId: string;
      dto: AcceptOperatorAgreementDto;
      ip?: string | null;
    },
  ) {
    return this.applications.acceptAgreement(
      data?.operatorId,
      data?.dto,
      data?.ip ?? null,
    );
  }

  @MessagePattern({ cmd: RPC.DOCUMENT_MINE })
  myDocument(@Payload() data: { operatorId: string }) {
    return this.applications.myDocument(data?.operatorId);
  }

  @MessagePattern({ cmd: RPC.FILE })
  file(@Payload() data: { id: string }) {
    return this.applications.file(data?.id);
  }

  @MessagePattern({ cmd: RPC.LIST })
  list(@Payload() data: { query: OperatorApplicationListQueryDto }) {
    return this.reviews.list(data?.query ?? {});
  }

  @MessagePattern({ cmd: RPC.GET })
  get(@Payload() data: { id: string }) {
    return this.reviews.get(data?.id);
  }

  @MessagePattern({ cmd: RPC.DOCUMENT })
  document(
    @Payload() data: { id: string; actorId: string; ip?: string | null },
  ) {
    return this.reviews.document(data?.id, data?.actorId, data?.ip ?? null);
  }

  @MessagePattern({ cmd: RPC.APPROVE })
  approve(@Payload() data: DecideOperatorApplicationInput) {
    return this.reviews.approve(data);
  }

  @MessagePattern({ cmd: RPC.REJECT })
  reject(@Payload() data: DecideOperatorApplicationInput) {
    return this.reviews.reject(data);
  }

  @MessagePattern({ cmd: RPC.REVOKE })
  revoke(@Payload() data: DecideOperatorApplicationInput) {
    return this.reviews.revoke(data);
  }
}
