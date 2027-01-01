import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  ORDER_ADDRESS_RPC,
  ParcelRecipientUpdateInput,
  RpcHttpExceptionFilter,
} from '@app/common';
import { ParcelAddressService } from './parcel-address.service';

/** BE-143: buyurtma manzili tuzatilganda posilka so‘rovi va Elchi’dagi posilka (chaqiruvchi — checkout). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class ParcelAddressController {
  constructor(private readonly service: ParcelAddressService) {}

  @MessagePattern({ cmd: ORDER_ADDRESS_RPC.PARCEL_RECIPIENT })
  updateRecipient(@Payload() input: ParcelRecipientUpdateInput) {
    return this.service.updateRecipient(input);
  }
}
