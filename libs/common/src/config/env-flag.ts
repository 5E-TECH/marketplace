import type { ConfigService } from '@nestjs/config';

/** Ha/yo‘q sozlamasi (`on|off|true|false`): faqat `on` yoki `true` — yoqilgan; berilmasa — o‘chiq. */
export function envFlagOn(
  config: Pick<ConfigService, 'get'>,
  key: string,
): boolean {
  const flag = String(config.get<string>(key) ?? '')
    .trim()
    .toLowerCase();
  return flag === 'on' || flag === 'true';
}
