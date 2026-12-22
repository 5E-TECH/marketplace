import { ValueTransformer } from 'typeorm';
import { RequestContext, safeRequestId } from '../context/request-context';

/**
 * BE-73: outbox hodisasini keyinroq relay yuboradi — boshqa so‘rov yoki cron kontekstida. Shuning uchun so‘rov ID si
 * hodisaning o‘zi bilan saqlanadi: `payload` ichida shu xizmat kaliti. Navbatga yuborishda u xabar sarlavhasiga
 * ko‘chiriladi (`RequestIdSerializer`) — qabul qiluvchi hodisani avvalgi shaklida oladi. Alohida ustun emas: sakkiz
 * servisda migratsiya kerak bo‘lardi.
 */
export const OUTBOX_REQUEST_ID_KEY = '_requestId';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

/** Yozishda: joriy so‘rov ID si qo‘shiladi (kontekst yo‘q yoki ID allaqachon bor — o‘zgarmaydi). */
export function attachRequestId<T>(payload: T): T {
  const requestId = RequestContext.requestId();
  if (!requestId || !isPlainObject(payload) || OUTBOX_REQUEST_ID_KEY in payload)
    return payload;
  return { ...payload, [OUTBOX_REQUEST_ID_KEY]: requestId };
}

/** Yuborishda: ID ajratiladi, hodisa xizmat kalitisiz qaytadi. */
export function detachRequestId(payload: unknown): {
  payload: unknown;
  requestId?: string;
} {
  if (!isPlainObject(payload) || !(OUTBOX_REQUEST_ID_KEY in payload))
    return { payload };
  const { [OUTBOX_REQUEST_ID_KEY]: requestId, ...rest } = payload;
  return { payload: rest, requestId: safeRequestId(requestId) };
}

/** Hodisani o‘zini yaratgan so‘rov kontekstida ishlaydi — relay loglari ham o‘sha ID bilan. */
export function runInEventContext<T>(
  event: { payload: unknown },
  fn: () => T,
): T {
  const { requestId } = detachRequestId(event.payload);
  return requestId ? RequestContext.run({ requestId }, fn) : fn();
}

/** `OutboxEvent.payload` ustuni: entity orqali yoziladigan har hodisa so‘rov ID sini oladi. */
export const outboxPayloadTransformer: ValueTransformer = {
  to: attachRequestId,
  from: (value: unknown) => value,
};
