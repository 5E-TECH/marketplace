import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  METRICS_GATES_RPC,
  MetricsGatesQuery,
  RpcHttpExceptionFilter,
} from '@app/common';
import { GateStatsService } from './gate-stats.service';

/** BE-123: darvozalar kuzatuvi (TZ 10-bo‘lim) — lid-servis qismi. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class GateStatsController {
  constructor(private readonly gates: GateStatsService) {}

  @MessagePattern({ cmd: METRICS_GATES_RPC })
  gatesStats(@Payload() data: MetricsGatesQuery) {
    return this.gates.gates(data);
  }
}
