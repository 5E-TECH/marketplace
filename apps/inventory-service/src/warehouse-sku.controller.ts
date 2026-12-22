import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { RpcHttpExceptionFilter, WAREHOUSE_SKU_RPC } from '@app/common';
import { WarehouseSkuService } from './warehouse-sku.service';

/** BE-59 (OMB-2): ombor SKU va yacheykalari (gateway `warehouse/sku/*`, `warehouse/cells`). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class WarehouseSkuController {
  constructor(private readonly service: WarehouseSkuService) {}

  @MessagePattern({ cmd: WAREHOUSE_SKU_RPC.LOOKUP })
  lookup(@Payload() data: Parameters<WarehouseSkuService['lookup']>[0]) {
    return this.service.lookup(data);
  }

  @MessagePattern({ cmd: WAREHOUSE_SKU_RPC.MOVE })
  move(@Payload() data: Parameters<WarehouseSkuService['move']>[0]) {
    return this.service.move(data);
  }

  @MessagePattern({ cmd: WAREHOUSE_SKU_RPC.LABEL })
  label(@Payload() data: Parameters<WarehouseSkuService['label']>[0]) {
    return this.service.label(data);
  }

  @MessagePattern({ cmd: WAREHOUSE_SKU_RPC.CELLS_LIST })
  cells(@Payload() data: Parameters<WarehouseSkuService['cells']>[0]) {
    return this.service.cells(data ?? {});
  }

  @MessagePattern({ cmd: WAREHOUSE_SKU_RPC.CELL_CREATE })
  createCell(
    @Payload() data: Parameters<WarehouseSkuService['createCell']>[0],
  ) {
    return this.service.createCell(data);
  }

  @MessagePattern({ cmd: WAREHOUSE_SKU_RPC.CELL_UPDATE })
  updateCell(
    @Payload() data: Parameters<WarehouseSkuService['updateCell']>[0],
  ) {
    return this.service.updateCell(data);
  }

  @MessagePattern({ cmd: WAREHOUSE_SKU_RPC.LABEL_SETTINGS_GET })
  labelSettings() {
    return this.service.labelSettings();
  }

  @MessagePattern({ cmd: WAREHOUSE_SKU_RPC.LABEL_SETTINGS_SET })
  setLabelSettings(
    @Payload() data: Parameters<WarehouseSkuService['setLabelSettings']>[0],
  ) {
    return this.service.setLabelSettings(data);
  }
}
