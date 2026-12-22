import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  CreateDeliveryTestDto,
  DELIVERY_TEST_RPC,
  RpcHttpExceptionFilter,
} from '@app/common';
import { DeliveryTestService } from './delivery-test.service';

/** BE-102 RPC lari: yetkazish rejimi sinovi (faqat admin — gateway). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class DeliveryTestController {
  constructor(private readonly tests: DeliveryTestService) {}

  @MessagePattern({ cmd: DELIVERY_TEST_RPC.CREATE })
  create(
    @Payload() input: { actorId?: string | null; dto: CreateDeliveryTestDto },
  ) {
    return this.tests.create(input);
  }

  @MessagePattern({ cmd: DELIVERY_TEST_RPC.LIST })
  list(@Payload() input: { query?: { productId?: string } }) {
    return this.tests.list(input?.query);
  }

  @MessagePattern({ cmd: DELIVERY_TEST_RPC.GET })
  get(@Payload() input: { id: string }) {
    return this.tests.get(input?.id);
  }

  @MessagePattern({ cmd: DELIVERY_TEST_RPC.STOP })
  stop(@Payload() input: { id: string; actorId?: string | null }) {
    return this.tests.stop(input);
  }

  @MessagePattern({ cmd: DELIVERY_TEST_RPC.REPORT })
  report(@Payload() input: { id: string }) {
    return this.tests.report(input?.id);
  }
}
