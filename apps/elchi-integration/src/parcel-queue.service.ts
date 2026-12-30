import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  PARCEL_QUEUE_MAX,
  ParcelQueueKey,
  ParcelQueueState,
} from '@app/common';

/** Navbatda kutayotgan (qayta urinadigan) holatlar — `nextAttemptAt` faqat ularda ma’noli. */
const WAITING = new Set(['PENDING', 'CANCEL_PENDING']);

/** Xato matni ro‘yxatda shu uzunlikdan qisqartiriladi (Elchi javobi uzun bo‘lishi mumkin). */
export const QUEUE_ERROR_MAX = 300;

/**
 * Xato kodi matndan: `ElchiApiError` xabari `Elchi API POST /path → 503: …` shaklida; tarmoq kutishi tugasa —
 * `TIMEOUT`. Alohida ustun yo‘q (migratsiyasiz), shuning uchun aniqlanmasa null.
 */
export function queueErrorCode(message: string | null): string | null {
  if (!message) return null;
  const http = /→ (\d{3})\b/.exec(message);
  if (http) return http[1];
  if (/timeout|timed out|aborted|vaqt tugadi|ETIMEDOUT/i.test(message))
    return 'TIMEOUT';
  return null;
}

function keyOf(orderId: string, parcelSeq: number): string {
  return `${orderId}:${parcelSeq}`;
}

/**
 * BE-142 (FE-37 §1.4): admin posilkalar ro‘yxati uchun navbat holati — faqat o‘qish.
 * Navbatda yo‘q posilka (masalan, eski do‘kon buyurtmasi) javobga kirmaydi.
 */
@Injectable()
export class ParcelQueueService {
  constructor(private readonly dataSource: DataSource) {}

  async state(input: { parcels?: unknown }): Promise<ParcelQueueState[]> {
    const keys = this.keys(input?.parcels);
    if (!keys.length) return [];
    const rows = (await this.dataSource.query(
      `SELECT r.order_id AS "orderId", r.parcel_seq AS "parcelSeq", r.status, r.attempts,
              r.last_error AS "lastError", r.updated_at AS "updatedAt", r.next_attempt_at AS "nextAttemptAt"
         FROM integration.parcel_request r
         JOIN unnest($1::text[], $2::smallint[]) AS k(order_id, parcel_seq)
           ON k.order_id = r.order_id AND k.parcel_seq = r.parcel_seq`,
      [keys.map((k) => k.orderId), keys.map((k) => k.parcelSeq)],
    )) as Array<{
      orderId: string;
      parcelSeq: number;
      status: string;
      attempts: number;
      lastError: string | null;
      updatedAt: Date;
      nextAttemptAt: Date | null;
    }>;
    return rows.map((r) => {
      const attempts = Number(r.attempts);
      const lastError = r.lastError
        ? r.lastError.slice(0, QUEUE_ERROR_MAX)
        : null;
      return {
        orderId: String(r.orderId),
        parcelSeq: Number(r.parcelSeq),
        status: r.status,
        attempts,
        lastError,
        lastErrorCode: queueErrorCode(r.lastError),
        lastAttemptAt:
          attempts > 0 && r.updatedAt
            ? new Date(r.updatedAt).toISOString()
            : null,
        nextAttemptAt:
          WAITING.has(r.status) && r.nextAttemptAt
            ? new Date(r.nextAttemptAt).toISOString()
            : null,
      };
    });
  }

  /** Kirish: `[{orderId, parcelSeq}]`, takrorlar tashlanadi; noto‘g‘ri shakl yoki > 100 — 400. */
  private keys(raw: unknown): ParcelQueueKey[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw))
      throw new BadRequestException('parcels massiv bo‘lishi kerak');
    const seen = new Map<string, ParcelQueueKey>();
    for (const item of raw as Array<Record<string, unknown>>) {
      const orderId = String(item?.orderId ?? '');
      const parcelSeq = Number(item?.parcelSeq ?? 1);
      if (
        !/^\d{1,19}$/.test(orderId) ||
        !Number.isInteger(parcelSeq) ||
        parcelSeq < 1 ||
        parcelSeq > 32767
      )
        throw new BadRequestException(
          'parcels: orderId yoki parcelSeq noto‘g‘ri',
        );
      seen.set(keyOf(orderId, parcelSeq), { orderId, parcelSeq });
    }
    if (seen.size > PARCEL_QUEUE_MAX)
      throw new BadRequestException(
        `parcels: ko‘pi bilan ${PARCEL_QUEUE_MAX} ta`,
      );
    return [...seen.values()];
  }
}
