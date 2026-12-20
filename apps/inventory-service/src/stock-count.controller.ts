import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  CreateStockCountDto,
  RpcHttpExceptionFilter,
  STOCK_COUNT_RPC,
  StockCountListQueryDto,
  StockCountRecordLineDto,
} from '@app/common';
import { StockCountService } from './stock-count.service';

/** BE-97 (OMB-7): inventarizatsiya — gateway `admin/inventory/counts`. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class StockCountController {
  constructor(private readonly counts: StockCountService) {}

  @MessagePattern({ cmd: STOCK_COUNT_RPC.CREATE })
  create(@Payload() data: CreateStockCountDto & { actorId: string }) {
    return this.counts.create(
      { kind: data.kind, size: data.size },
      String(data.actorId),
    );
  }

  @MessagePattern({ cmd: STOCK_COUNT_RPC.LIST })
  list(@Payload() data: { query?: StockCountListQueryDto }) {
    return this.counts.list(data?.query ?? {});
  }

  @MessagePattern({ cmd: STOCK_COUNT_RPC.GET })
  get(@Payload() data: { id: string }) {
    return this.counts.get(String(data.id));
  }

  @MessagePattern({ cmd: STOCK_COUNT_RPC.RECORD })
  record(
    @Payload()
    data: {
      id: string;
      lines: StockCountRecordLineDto[];
      actorId: string;
    },
  ) {
    return this.counts.record(
      String(data.id),
      data.lines ?? [],
      String(data.actorId),
    );
  }

  @MessagePattern({ cmd: STOCK_COUNT_RPC.CLOSE })
  close(@Payload() data: { id: string; reason: string; actorId: string }) {
    return this.counts.close(
      String(data.id),
      data.reason,
      String(data.actorId),
    );
  }

  @MessagePattern({ cmd: STOCK_COUNT_RPC.CANCEL })
  cancel(@Payload() data: { id: string; reason: string; actorId: string }) {
    return this.counts.cancel(
      String(data.id),
      data.reason,
      String(data.actorId),
    );
  }
}
