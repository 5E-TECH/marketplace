import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  ADMIN_STREAM_RPC,
  AdminStreamResumeRpc,
  AdminStreamsQueryDto,
  AdminStreamStopRpc,
  RpcHttpExceptionFilter,
} from '@app/common';
import { AdminStreamListService } from './admin-stream-list.service';
import { AdminStreamService } from './admin-stream.service';

/** BE-55 RPC lari: admin — sotuvchi sahifalari ro‘yxati, bitta sahifa, to‘xtatish va qayta ochish. Kim — gateway tokenidan. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class AdminStreamController {
  constructor(
    private readonly streams: AdminStreamService,
    private readonly view: AdminStreamListService,
  ) {}

  @MessagePattern({ cmd: ADMIN_STREAM_RPC.LIST })
  list(@Payload() input: { query?: AdminStreamsQueryDto }) {
    return this.view.list(input?.query);
  }

  @MessagePattern({ cmd: ADMIN_STREAM_RPC.GET })
  get(@Payload() input: { id: string }) {
    return this.view.get(input?.id);
  }

  @MessagePattern({ cmd: ADMIN_STREAM_RPC.STOP })
  stop(@Payload() input: AdminStreamStopRpc) {
    return this.streams.stop(input);
  }

  @MessagePattern({ cmd: ADMIN_STREAM_RPC.RESUME })
  resume(@Payload() input: AdminStreamResumeRpc) {
    return this.streams.resume(input);
  }
}
