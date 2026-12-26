import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ElchiForecastDto } from '@app/common';

/**
 * BE-101: Elchi’ga prognoz yuborish kanali. Haqiqiy kanal (partner API, e-pochta yoki Telegram) — EQ-06 qarori;
 * shungacha sukutda `off` (prognoz saqlanadi, yuborilmaydi), sinov uchun `stub` (faqat log).
 *
 * Kontrakt: `send` muvaffaqiyatda qaytadi, kanal xatosida — istisno (servis qayta urinadi). Bir kunga bir xil
 * `forecast.key` bilan bir necha marta chaqirilishi mumkin (javob yo‘qolsa) — haqiqiy kanal takrorni shu kalit bilan
 * tashlashi kerak.
 */
export interface ElchiForecastChannel {
  /** Tarixda ko‘rinadigan nom (≤ 20 belgi). */
  readonly name: string;
  /** false — kanal o‘chiq: prognoz saqlanadi (`SKIPPED`), yuborilmaydi. */
  readonly enabled: boolean;
  send(forecast: ElchiForecastDto): Promise<{ reference?: string | null }>;
}

export const ELCHI_FORECAST_CHANNEL = Symbol('ELCHI_FORECAST_CHANNEL');

/** EQ-06 gacha sukut: kanal yo‘q. */
export class OffElchiForecastChannel implements ElchiForecastChannel {
  readonly name = 'off';
  readonly enabled = false;
  send(): Promise<{ reference?: string | null }> {
    return Promise.reject(new Error('Elchi prognoz kanali o‘chiq'));
  }
}

/** Sinov kanali: Elchi’ga hech narsa yubormaydi, faqat log (staging, qo‘lda sinov). */
export class StubElchiForecastChannel implements ElchiForecastChannel {
  readonly name = 'stub';
  readonly enabled = true;
  private readonly logger = new Logger('ElchiForecastStubChannel');

  send(forecast: ElchiForecastDto): Promise<{ reference?: string | null }> {
    const [first] = forecast.days;
    this.logger.log(
      `[stub] Elchi prognozi ${forecast.key}: ${forecast.days.length} kun, ertaga (${first?.date ?? '—'}) ${first?.total ?? 0} ta`,
    );
    return Promise.resolve({ reference: null });
  }
}

/** `ELCHI_FORECAST_CHANNEL` = off (sukut) | stub. Noma’lum qiymat — off (log bilan). */
export function elchiForecastChannelFactory(
  config: ConfigService,
): ElchiForecastChannel {
  const kind = String(config.get<string>('ELCHI_FORECAST_CHANNEL') ?? 'off')
    .trim()
    .toLowerCase();
  if (kind === 'stub') return new StubElchiForecastChannel();
  if (kind && kind !== 'off')
    new Logger('ElchiForecastChannel').warn(
      `ELCHI_FORECAST_CHANNEL=${kind} noma’lum (off | stub) — kanal o‘chiq`,
    );
  return new OffElchiForecastChannel();
}
