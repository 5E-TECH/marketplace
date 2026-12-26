import { Controller, UseFilters } from '@nestjs/common';
import { EventPattern, MessagePattern, Payload } from '@nestjs/microservices';
import {
  RpcHttpExceptionFilter,
  STORAGE_DAILY_EVENT,
  StorageDailyEvent,
  WHOLESALER_SERVICES_RPC,
  WholesalerServicesInput,
} from '@app/common';
import { StorageFeeService } from './storage-fee.service';

/** BE-118 (OMB-9): pullik saqlash — inventory ning kunlik soni va optovik kabinetidagi xizmatlar ro‘yxati. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class StorageFeeController {
  constructor(private readonly storage: StorageFeeService) {}

  @EventPattern(STORAGE_DAILY_EVENT)
  daily(@Payload() event: StorageDailyEvent) {
    return this.storage.onDaily(event);
  }

  @MessagePattern({ cmd: WHOLESALER_SERVICES_RPC.LIST })
  list(@Payload() input: WholesalerServicesInput) {
    return this.storage.list(input);
  }
}
