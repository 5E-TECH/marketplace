import { Controller, Get, Inject } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  defectActNumber,
  DefectActHandoverState,
  DefectInspectionRow,
  RETURN_INSPECTION_RPC,
  RETURN_RECEIPT_RPC,
  ReturnedOrderInfo,
  RmqClient,
  Role,
  Roles,
  sendRpc,
  WarehouseDefectActsDto,
  wholesalerReturnActNumber,
} from '@app/common';

/**
 * BE-25 (FE-18 §3.4, dizayn `ombor-qaytganlar`): qaytgan tovar saralashidagi brak aktlari (`BA-…`), optovikka hali
 * topshirilmaganlari va bugun topshirilganlari — OT-akt holati bilan (BE-57).
 */
@ApiTags('warehouse')
@ApiBearerAuth()
@Roles(Role.ADMIN, Role.WAREHOUSE, Role.SUPERADMIN)
@Controller('warehouse/defect-acts')
export class WarehouseDefectActsController {
  constructor(
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
    @Inject(RmqClient.INVENTORY) private readonly inventory: ClientProxy,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Optovikka hali topshirilmagan brak aktlari (FE-18 §3.4)',
    description:
      'Har qator — brak aktidagi bitta tovar, eskisi birinchi. `NEXT` — hali OT-aktga kirmagan; `AWAITING_SIGNATURE` — OT-aktda, vakil imzosi kutilmoqda; `HANDED` — bugun topshirilgan. Bir tovar qisman aktga kirgan bo‘lsa, ikki qator chiqadi.',
  })
  @ApiOkResponse({ type: WarehouseDefectActsDto })
  async list(): Promise<WarehouseDefectActsDto> {
    const { rows, truncated } = await sendRpc<{
      rows: DefectInspectionRow[];
      truncated: boolean;
    }>(this.inventory, { cmd: RETURN_INSPECTION_RPC.DEFECT_ACTS }, {});
    if (!rows.length) return { items: [], truncated };
    const orders = await sendRpc<ReturnedOrderInfo[]>(
      this.checkout,
      { cmd: RETURN_RECEIPT_RPC.ORDERS_INFO },
      { orderIds: [...new Set(rows.map((row) => row.orderId))] },
    );
    const products = new Map(
      orders.map((order) => [order.orderId, order.products]),
    );
    return {
      items: rows.map((row) => ({
        number: defectActNumber(row.orderId),
        orderId: row.orderId,
        variantId: row.variantId,
        productName:
          products.get(row.orderId)?.[row.variantId] ??
          `variant ${row.variantId}`,
        quantity: row.defective,
        createdAt: row.inspectedAt,
        wholesalerActId: row.actId
          ? wholesalerReturnActNumber(row.actId)
          : null,
        handoverState:
          row.actStatus === 'HANDED'
            ? DefectActHandoverState.HANDED
            : row.actStatus === 'AWAITING_SIGNATURE'
              ? DefectActHandoverState.AWAITING_SIGNATURE
              : DefectActHandoverState.NEXT,
      })),
      truncated,
    };
  }
}
