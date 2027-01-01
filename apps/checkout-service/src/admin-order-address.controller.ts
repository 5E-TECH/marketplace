import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { ORDER_ADDRESS_RPC, RpcHttpExceptionFilter } from '@app/common';
import {
  AdminOrderAddressService,
  OrderAddressUpdateInput,
} from './admin-order-address.service';

/** BE-143: buyurtma manzilini tuzatish (gateway `PATCH /admin/orders/{id}/address`). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class AdminOrderAddressController {
  constructor(private readonly service: AdminOrderAddressService) {}

  @MessagePattern({ cmd: ORDER_ADDRESS_RPC.UPDATE })
  update(@Payload() input: OrderAddressUpdateInput) {
    return this.service.update(input);
  }
}
