import { AsyncLocalStorage } from 'async_hooks';

/** So'rov ID sarlavhasi: HTTP so'rov va javobda ham, RabbitMQ xabarida ham shu nom (BE-73). */
export const REQUEST_ID_HEADER = 'x-request-id';

/** Tashqaridan kelgan ID faqat xavfsiz belgilardan iborat bo'lsa qabul qilinadi (log va sarlavha in'yeksiyasi). */
const MAX_REQUEST_ID_LENGTH = 128;
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]+$/;

export function safeRequestId(value: unknown): string | undefined {
  return typeof value === 'string' &&
    value.length <= MAX_REQUEST_ID_LENGTH &&
    SAFE_REQUEST_ID.test(value)
    ? value
    : undefined;
}

/**
 * So'rov davomida saqlanadigan kontekst — log va xato javoblarida bir xil
 * `requestId` ko'rsatish uchun. Gateway'da `RequestIdMiddleware`, servislarda
 * `ReliableRmqServer` to'ldiradi; `RequestIdSerializer` uni keyingi servisga uzatadi.
 */
export interface RequestStore {
  requestId: string;
}

const storage = new AsyncLocalStorage<RequestStore>();

export const RequestContext = {
  /** Berilgan kontekst ichida funksiyani ishga tushiradi. */
  run<T>(store: RequestStore, fn: () => T): T {
    return storage.run(store, fn);
  },

  /** So'rovdan tashqarida: joriy so'rovga tegishli bo'lmagan fon ishi uning ID'sini olib yurmasin. */
  detached<T>(fn: () => T): T {
    return storage.run(undefined as unknown as RequestStore, fn);
  },

  /**
   * Funksiyani HOZIRGI kontekstga bog'laydi. RMQ javobi soketdan keladi va soket boshqa so'rov paytida ochilgan
   * bo'lishi mumkin — rxjs operatorlari (`catchError`, `tap`) ichidagi log o'sha begona ID bilan chiqmasin.
   */
  bind<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    return AsyncLocalStorage.bind(fn);
  },

  /** Joriy so'rovning requestId'si (kontekst tashqarisida — undefined). */
  requestId(): string | undefined {
    return storage.getStore()?.requestId;
  },
};
