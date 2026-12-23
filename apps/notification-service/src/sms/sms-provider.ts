import { ConfigService } from '@nestjs/config';
import {
  AdapterMessage,
  DeliveryReceipt,
} from '../adapters/notification-adapter';

/**
 * BE-71 (EQ-03): SMS provayderi. Hozir — Eskiz (`eskiz`) va umumiy webhook (`webhook`). Zaxira provayder (Play Mobile)
 * shu interfeysni amalga oshiradi va `createSmsProvider` ga bitta qator bilan qo‘shiladi.
 */
export interface SmsProvider {
  /** Yetkazish jurnalidagi nom (`sms_message.provider`). */
  readonly name: string;
  /** Yo‘lga qo‘yilganda logga chiqadigan sozlama — sirsiz. */
  describe(): string;
  /** Provayder qabul qildi. Xatoda — `SmsProviderError` yoki oddiy `Error` (qayta urinish mumkin). */
  send(message: AdapterMessage): Promise<DeliveryReceipt | void>;
}

/**
 * `retryable: false` — provayder xabarning o‘zini rad etdi (raqam, matn): takrorlash foydasiz, darhol FAILED.
 * `outcomeUnknown: true` — javob yo‘q yoki noaniq (tarmoq uzildi, 5xx): SMS ketgan bo‘lishi mumkin (BE-109).
 */
export class SmsProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly outcomeUnknown = false,
  ) {
    super(message);
    this.name = 'SmsProviderError';
  }
}

export const isPermanentSmsError = (error: unknown): boolean =>
  error instanceof SmsProviderError && !error.retryable;

/** BE-109: provayder SMS ni olmagani aniq — qayta yuborilsa mijozga ikkinchi nusxa bormaydi. */
export const isSmsRejection = (error: unknown): boolean =>
  error instanceof SmsProviderError && !error.outcomeUnknown;

/** Provayder javob bermasa (tarmoq, 5xx, 429): 15 s va 60 s dan keyin qayta (BE-24 TC5, BE-71 TC3). */
export const SMS_RETRY_DELAYS_MS: readonly number[] = [15_000, 60_000];

export const envValue = (config: ConfigService, key: string): string =>
  String(config.get<string>(key) ?? '').trim();
