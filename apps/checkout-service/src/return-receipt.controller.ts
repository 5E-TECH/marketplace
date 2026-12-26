import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { DataSource } from 'typeorm';
import { RETURN_RECEIPT_RPC, RpcHttpExceptionFilter } from '@app/common';
import { returnReceiptPdf } from './return-receipt-pdf';
import { ReturnReceiptService } from './return-receipt.service';
import { returnedOrdersInfo } from './returned-orders-info';

/** BE-25 (FE-18 §3–§4): gateway `warehouse/return-receipts` va `warehouse/returns/*` uchun RPC. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class ReturnReceiptController {
  constructor(
    private readonly receipts: ReturnReceiptService,
    private readonly dataSource: DataSource,
  ) {}

  @MessagePattern({ cmd: RETURN_RECEIPT_RPC.LIST })
  list(@Payload() data: { date?: string }) {
    return this.receipts.list(data ?? {});
  }

  @MessagePattern({ cmd: RETURN_RECEIPT_RPC.CREATE })
  create(
    @Payload()
    data: {
      elchiListNo?: string;
      expectedCount?: number;
      actorId: string;
    },
  ) {
    return this.receipts.create(data);
  }

  @MessagePattern({ cmd: RETURN_RECEIPT_RPC.SCAN })
  scan(@Payload() data: { receiptId: string; code: string; actorId: string }) {
    return this.receipts.scan(data);
  }

  @MessagePattern({ cmd: RETURN_RECEIPT_RPC.FINISH })
  finish(
    @Payload() data: { receiptId: string; note?: string; actorId: string },
  ) {
    return this.receipts.finish(data);
  }

  @MessagePattern({ cmd: RETURN_RECEIPT_RPC.CANCEL })
  cancel(@Payload() data: { receiptId: string; actorId: string }) {
    return this.receipts.cancel(data);
  }

  @MessagePattern({ cmd: RETURN_RECEIPT_RPC.PDF })
  async pdf(@Payload() data: { receiptId: string }) {
    return returnReceiptPdf(await this.receipts.get(data?.receiptId));
  }

  @MessagePattern({ cmd: RETURN_RECEIPT_RPC.ALERT })
  alert(
    @Payload() data: { code: string; receiptId?: string; actorId: string },
  ) {
    return this.receipts.alert(data);
  }

  @MessagePattern({ cmd: RETURN_RECEIPT_RPC.ORDERS_INFO })
  ordersInfo(@Payload() data: { orderIds: string[] }) {
    return returnedOrdersInfo(this.dataSource, data);
  }
}
