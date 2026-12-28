import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { PARCEL_QUEUE_RPC } from '@app/common';
import { ParcelQueueService } from './parcel-queue.service';

/** BE-142: admin posilkalar ro‘yxatidagi `queue` maydoni (gateway chaqiradi). */
@Controller()
export class ParcelQueueController {
  constructor(private readonly queue: ParcelQueueService) {}

  @MessagePattern({ cmd: PARCEL_QUEUE_RPC.STATE })
  state(@Payload() data: { parcels?: unknown }) {
    return this.queue.state(data ?? {});
  }
}
