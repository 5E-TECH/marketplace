import { HttpStatus } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { ErrorCode } from '../constants/error-codes';
import { BusinessException } from '../exceptions/business.exception';

/**
 * BE-136: «Qaytganda xabar bering» sozlamasi (`on|off|true|false`); berilmasa — o‘chiq, chunki MVP da SMS yo‘q (ega
 * qarori). api-gateway, identity-service va notification-service bir xil o‘qiydi.
 */
export const BACK_IN_STOCK_ENABLED_ENV = 'BACK_IN_STOCK_SMS_ENABLED';

export function backInStockEnabled(
  config: Pick<ConfigService, 'get'>,
): boolean {
  const flag = String(config.get<string>(BACK_IN_STOCK_ENABLED_ENV) ?? '')
    .trim()
    .toLowerCase();
  return flag === 'on' || flag === 'true';
}

/** O‘chiq — 503 `BACK_IN_STOCK_DISABLED`: kod yuborilmaydi va obuna yozilmaydi. */
export function assertBackInStockEnabled(
  config: Pick<ConfigService, 'get'>,
): void {
  if (!backInStockEnabled(config))
    throw new BusinessException(
      '«Qaytganda xabar bering» hozircha ishlamaydi',
      ErrorCode.BACK_IN_STOCK_DISABLED,
      HttpStatus.SERVICE_UNAVAILABLE,
    );
}
