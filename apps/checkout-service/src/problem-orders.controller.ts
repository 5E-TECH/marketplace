import { Controller, UseFilters } from '@nestjs/common';
import { EventPattern, MessagePattern, Payload } from '@nestjs/microservices';
import {
  LEAD_EVENTS,
  LeadOrderReaskedEvent,
  OrderViewer,
  PROBLEM_ORDERS_RPC,
  ProblemOrderReason,
  ProblemOrdersQueryDto,
  RpcHttpExceptionFilter,
} from '@app/common';
import { ProblemOrdersService } from './problem-orders.service';

interface Actor {
  id: string;
  role?: string | null;
}

/** BE-96 (BUY-7): muammoli buyurtmalar RPC lari (gateway — nazoratchi, admin, operator belgisi) va qayta so‘rov hodisasi. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class ProblemOrdersController {
  constructor(private readonly problems: ProblemOrdersService) {}

  @MessagePattern({ cmd: PROBLEM_ORDERS_RPC.LIST })
  list(@Payload() data: { query?: ProblemOrdersQueryDto }) {
    return this.problems.list(data?.query ?? {});
  }

  @MessagePattern({ cmd: PROBLEM_ORDERS_RPC.RESOLVE })
  resolve(
    @Payload()
    data: {
      orderId: string;
      reason: ProblemOrderReason;
      note: string;
      actor: Actor;
    },
  ) {
    return this.problems.resolve(data);
  }

  @MessagePattern({ cmd: PROBLEM_ORDERS_RPC.HISTORY })
  history(@Payload() data: { orderId: string }) {
    return this.problems.history(String(data?.orderId ?? ''));
  }

  @MessagePattern({ cmd: PROBLEM_ORDERS_RPC.FLAG_ADDRESS })
  flagAddress(
    @Payload()
    data: {
      orderId: string;
      note: string;
      actor: Actor;
      viewer: OrderViewer;
    },
  ) {
    return this.problems.flagAddress(data);
  }

  @EventPattern(LEAD_EVENTS.ORDER_REASKED)
  async onReasked(@Payload() event: LeadOrderReaskedEvent): Promise<void> {
    await this.problems.onReasked(event);
  }
}
