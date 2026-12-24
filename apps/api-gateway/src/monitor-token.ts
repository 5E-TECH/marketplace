import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';

/** BE-26, BE-74: `health/ops` va `metrics` uchun `MONITOR_TOKEN`. Sozlanmagan yoki 16 belgidan qisqa — hech kim o‘tmaydi. */
export function monitorTokenValid(
  config: ConfigService,
  token: string | undefined,
): boolean {
  const expected = config.get<string>('MONITOR_TOKEN') ?? '';
  if (expected.length < 16 || !token) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
