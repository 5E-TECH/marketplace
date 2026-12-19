import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { LEAD_COMPLAINT_RPC, RpcHttpExceptionFilter } from '@app/common';
import { ComplaintService } from './complaint.service';

/** BE-67: mijoz shikoyatlari — yozish (operator, nazoratchi, admin), admin ro‘yxati, ko‘rish va izoh bilan yopish. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class ComplaintController {
  constructor(private readonly complaints: ComplaintService) {}

  @MessagePattern({ cmd: LEAD_COMPLAINT_RPC.CREATE })
  create(@Payload() data: unknown) {
    return this.complaints.create(data);
  }

  @MessagePattern({ cmd: LEAD_COMPLAINT_RPC.LIST })
  list(@Payload() data: { query?: unknown }) {
    return this.complaints.list(data?.query);
  }

  @MessagePattern({ cmd: LEAD_COMPLAINT_RPC.GET })
  get(@Payload() data: unknown) {
    return this.complaints.get(data);
  }

  @MessagePattern({ cmd: LEAD_COMPLAINT_RPC.REVIEW })
  review(@Payload() data: unknown) {
    return this.complaints.review(data);
  }

  @MessagePattern({ cmd: LEAD_COMPLAINT_RPC.CLOSE })
  close(@Payload() data: unknown) {
    return this.complaints.close(data);
  }
}
