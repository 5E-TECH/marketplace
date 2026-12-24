import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  ELCHI_FORECAST_RPC,
  ElchiForecastDispatchQueryDto,
  RpcHttpExceptionFilter,
} from '@app/common';
import { ElchiForecastService } from './elchi-forecast.service';

/** BE-101 (ELC-7): Elchi quvvat prognozi — admin RPC lari (hozirgi prognoz va yuborish tarixi). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class ElchiForecastController {
  constructor(private readonly forecast: ElchiForecastService) {}

  @MessagePattern({ cmd: ELCHI_FORECAST_RPC.PREVIEW })
  preview() {
    return this.forecast.preview();
  }

  @MessagePattern({ cmd: ELCHI_FORECAST_RPC.DISPATCHES })
  dispatches(@Payload() data: { query?: ElchiForecastDispatchQueryDto }) {
    return this.forecast.dispatches(data?.query ?? {});
  }
}
