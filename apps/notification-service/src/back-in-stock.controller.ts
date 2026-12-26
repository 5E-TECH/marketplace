import { Controller, Logger, UseFilters } from '@nestjs/common';
import { EventPattern, MessagePattern, Payload } from '@nestjs/microservices';
import {
  BACK_IN_STOCK_CONFIRMED_EVENT,
  BACK_IN_STOCK_RPC,
  BackInStockConfirmedEvent,
  BackInStockUnsubscribeDto,
  RpcHttpExceptionFilter,
  STOCK_RESTOCKED_EVENT,
  StockRestockedEvent,
} from '@app/common';
import { BackInStockService } from './back-in-stock.service';

/** BE-136 (SAYT-2): «Qaytganda xabar bering» — obuna (identity), qoldiq qaytgani (ombor), bekor qilish (gateway). */
@Controller()
export class BackInStockController {
  private readonly logger = new Logger(BackInStockController.name);

  constructor(private readonly subscriptions: BackInStockService) {}

  @EventPattern(BACK_IN_STOCK_CONFIRMED_EVENT)
  onConfirmed(@Payload() event: BackInStockConfirmedEvent): Promise<void> {
    return this.subscriptions.subscribe(event);
  }

  @EventPattern(STOCK_RESTOCKED_EVENT)
  async onRestocked(@Payload() event: StockRestockedEvent): Promise<void> {
    const variantIds = (event?.variantIds ?? []).map(String);
    if (!variantIds.length) return;
    try {
      await this.subscriptions.onRestocked(variantIds);
    } catch (error) {
      // navbatda qayta urinish yo‘q (maxAttempts 1) — 5 daqiqalik tekshiruv oladi
      this.logger.warn(
        `«Yana sotuvda» hodisasi ishlanmadi, keyingi tekshiruv oladi: ${(error as Error)?.message}`,
      );
    }
  }

  @MessagePattern({ cmd: BACK_IN_STOCK_RPC.UNSUBSCRIBE })
  @UseFilters(RpcHttpExceptionFilter)
  unsubscribe(@Payload() dto: BackInStockUnsubscribeDto) {
    return this.subscriptions.unsubscribe(dto?.token);
  }
}
