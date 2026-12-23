import type { ConfigService } from '@nestjs/config';
import { envFlagOn } from './env-flag';

/**
 * BE-109: mijozga reklama SMS i (`customer_marketing`) — `on|off|true|false`, sukut O‘CHIQ. Ega qarori (2026-12-23):
 * yurist rozilik matnini tasdiqlagach yoqiladi. lead-service (kampaniyani boshlaydi va navbatga beradi) va
 * notification-service (yuboradi) bir xil o‘qiydi: birida o‘chiq bo‘lsa ham SMS ketmaydi.
 */
export const CUSTOMER_MARKETING_SMS_ENV = 'CUSTOMER_MARKETING_SMS_ENABLED';

export function customerMarketingSmsEnabled(
  config: Pick<ConfigService, 'get'>,
): boolean {
  return envFlagOn(config, CUSTOMER_MARKETING_SMS_ENV);
}
