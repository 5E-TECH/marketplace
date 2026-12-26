import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  LEAD_COMPLAINT_RPC,
  ORDER_STATUS_RPC,
  RpcHttpExceptionFilter,
} from '@app/common';
import { OrderStatusService } from './order-status.service';
import { SiteComplaintService } from './site-complaint.service';

/** BE-137: saytning ochiq yo‘llari — tokenli buyurtma holati (SF-18) va shikoyat formasi (SF-19). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class SiteSupportController {
  constructor(
    private readonly orders: OrderStatusService,
    private readonly complaints: SiteComplaintService,
  ) {}

  @MessagePattern({ cmd: ORDER_STATUS_RPC })
  status(@Payload() data: { token?: unknown }) {
    return this.orders.status(data?.token);
  }

  @MessagePattern({ cmd: LEAD_COMPLAINT_RPC.SITE_CREATE })
  createComplaint(@Payload() data: unknown) {
    return this.complaints.create(data);
  }
}
