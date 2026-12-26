import { Controller, UseFilters } from '@nestjs/common';
import { EventPattern, MessagePattern, Payload } from '@nestjs/microservices';
import {
  CALL_RPC,
  ELCHI_STATUS_CONFLICT_EVENT,
  ElchiStatusConflictEvent,
  ORDER_DISPUTE_OPENED_EVENT,
  OrderDisputeOpenedEvent,
  RpcHttpExceptionFilter,
  UpdateRecordingRetentionDto,
} from '@app/common';
import { CallRecordingRetentionService } from './call-recording-retention.service';

/** BE-52 (TEL-6): yozuv muddati, nizo belgisi va tinglash manbai; checkout nizo hodisalari. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class CallRecordingController {
  constructor(private readonly retention: CallRecordingRetentionService) {}

  @MessagePattern({ cmd: CALL_RPC.RECORDING_SOURCE })
  source(@Payload() input: { callId: string }) {
    return this.retention.source(input?.callId);
  }

  @MessagePattern({ cmd: CALL_RPC.DISPUTE_SET })
  setDispute(
    @Payload() input: { callId: string; note: string; actorId: string },
  ) {
    return this.retention.setDispute(
      input?.callId,
      input?.note,
      input?.actorId,
    );
  }

  @MessagePattern({ cmd: CALL_RPC.DISPUTE_CLEAR })
  clearDispute(@Payload() input: { callId: string; actorId: string }) {
    return this.retention.clearDispute(input?.callId, input?.actorId);
  }

  @MessagePattern({ cmd: CALL_RPC.RETENTION_GET })
  setting() {
    return this.retention.setting();
  }

  @MessagePattern({ cmd: CALL_RPC.RETENTION_SET })
  setSetting(
    @Payload() input: { dto: UpdateRecordingRetentionDto; actorId: string },
  ) {
    return this.retention.setSetting(input?.dto?.retentionDays, input?.actorId);
  }

  @EventPattern(ORDER_DISPUTE_OPENED_EVENT)
  onOrderDispute(@Payload() event: OrderDisputeOpenedEvent) {
    return this.retention.onOrderDisputeOpened(event);
  }

  @EventPattern(ELCHI_STATUS_CONFLICT_EVENT)
  onElchiConflict(@Payload() event: ElchiStatusConflictEvent) {
    return this.retention.onElchiConflict(event);
  }
}
