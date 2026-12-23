import { ClientProxy } from '@nestjs/microservices';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import {
  emitWithin,
  OutboxMessage,
  OutboxPermanentError,
  publishOutboxEventSoon,
  recordOutboxEvent,
} from '@app/common';
import { OtpGuardService } from './affiliate-auth/otp-guard.service';

/** SMS kod hodisasi (BE-06) — notification-service `OtpSmsController`. */
export const VERIFICATION_CODE_EVENT = 'auth.verification-code.requested';
/** `identity.outbox_event` sxemasi. */
export const IDENTITY_OUTBOX = 'identity';

/** Outboxdagi shakl: kod shifrlangan (`codeCipher`), muddati bilan. */
interface StoredCode {
  eventId: string;
  phone: string;
  purpose: string;
  codeCipher: string;
  expiresAt: string;
}

/** notification-service ga ketadigan shakl (`VerificationCodeRequestedEvent`). */
export interface VerificationCodeMessage {
  eventId: string;
  phone: string;
  code: string;
  purpose: string;
  /** ISO; notification-service to‘xtab turgan bo‘lsa eskirgan kod yuborilmaydi (BE-71). */
  expiresAt: string;
}

/**
 * BE-68 (TZ T5 «Qoidalar»): SMS kod hodisasi kod bilan bitta tranzaksiyada `identity.outbox_event` ga — rollback
 * bo‘lsa kod ham, hodisa ham yo‘q. Kod ochiq yozilmaydi (`OtpGuardService.sealCode`). Har hodisa — alohida agregat:
 * eski kod yangisini kutib turmaydi. Qaytadi: outbox qatori ID si (`sendVerificationCodeNow` uchun).
 */
export async function recordVerificationCode(
  m: EntityManager,
  otp: OtpGuardService,
  input: { phone: string; code: string; purpose: string; expiresAt: Date },
): Promise<string> {
  const eventId = randomUUID();
  const payload: StoredCode = {
    eventId,
    phone: input.phone,
    purpose: input.purpose,
    codeCipher: otp.sealCode(input.code),
    expiresAt: input.expiresAt.toISOString(),
  };
  const { id } = await recordOutboxEvent(m, IDENTITY_OUTBOX, {
    aggregateType: 'verification_code',
    aggregateId: eventId,
    eventType: VERIFICATION_CODE_EVENT,
    payload,
  });
  return id;
}

/**
 * Outbox qatoridan yuboriladigan xabar: kod ochiladi. Kod muddati o‘tgan bo‘lsa (masalan, RabbitMQ uzoq ishlamagan)
 * — yuborilmaydi va `FAILED`: eskirgan kod SMS da chalkashtiradi, foydalanuvchi yangisini so‘raydi [taklif].
 */
export function verificationCodeMessage(
  event: Pick<OutboxMessage, 'payload'>,
  otp: OtpGuardService,
  now = new Date(),
): VerificationCodeMessage {
  const stored = event.payload as Partial<StoredCode>;
  const expiresAt = new Date(String(stored?.expiresAt ?? ''));
  if (!(expiresAt.getTime() > now.getTime()))
    throw new OutboxPermanentError('SMS kod muddati o‘tgan — yuborilmaydi');
  let code: string;
  try {
    code = otp.openCode(String(stored.codeCipher ?? ''));
  } catch {
    throw new OutboxPermanentError(
      'SMS kodni ochib bo‘lmadi (kalit almashganmi?)',
    );
  }
  return {
    eventId: String(stored.eventId),
    phone: String(stored.phone),
    code,
    purpose: String(stored.purpose),
    expiresAt: expiresAt.toISOString(),
  };
}

/**
 * Commitdan keyin darhol yuborish (TC5: kod kechikmasin — relay 10 s ni kutmaydi). Navbat javob bermasa (5 s) —
 * ogohlantirish logi, qator `PENDING` da qoladi va relay qayta yuboradi; foydalanuvchi so‘roviga xato qaytmaydi.
 */
export function sendVerificationCodeNow(
  dataSource: DataSource,
  otp: OtpGuardService,
  notifications: ClientProxy,
  outboxId: string,
): Promise<void> {
  return publishOutboxEventSoon(dataSource, IDENTITY_OUTBOX, outboxId, (e) =>
    emitWithin(
      notifications,
      VERIFICATION_CODE_EVENT,
      verificationCodeMessage(e, otp),
    ),
  );
}
