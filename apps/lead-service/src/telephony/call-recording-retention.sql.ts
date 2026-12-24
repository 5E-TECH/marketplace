import { EntityManager } from 'typeorm';
import {
  CallRecordingCopyStatus,
  CallRecordingDisputeReason,
  CallRecordingRetentionDto,
  RECORDING_RETENTION_DEFAULT_DAYS,
} from '@app/common';

/**
 * BE-52 (TEL-6): yozuv muddatining SQL qismi — `CallService` va `CallRecordingRetentionService` uchun umumiy.
 * Amaldagi muddat — `GREATEST(retain_until, dispute_until)` (PostgreSQL da NULL e’tiborga olinmaydi).
 */

/** Yozuv hali o‘chirilmagan va muddati tugamagan (`c` — `lead.call`). */
export const RECORDING_LIVE = `recording_expired_at IS NULL
  AND COALESCE(GREATEST(retain_until, dispute_until) > now(), TRUE)`;

/** `CALL_SELECT` ga qo‘shiladigan ustunlar (`c` — call, `cr` — call_recording). */
export const RETENTION_COLUMNS = `CASE WHEN c.recording_ready_at IS NOT NULL
      THEN GREATEST(c.retain_until, c.dispute_until) END AS "keepUntil",
    c.dispute_reason AS "disputeReason", c.dispute_note AS "disputeNote", c.dispute_at AS "disputeAt",
    c.dispute_until AS "disputeUntil", cr.status AS "copyStatus"`;

export interface RetentionRow {
  keepUntil: Date | null;
  disputeReason: CallRecordingDisputeReason | null;
  disputeNote: string | null;
  disputeAt: Date | null;
  disputeUntil: Date | null;
  copyStatus: CallRecordingCopyStatus | null;
}

export function retentionView(row: RetentionRow): CallRecordingRetentionDto {
  return {
    keepUntil: row.keepUntil ? new Date(row.keepUntil).toISOString() : null,
    dispute:
      row.disputeReason && row.disputeAt && row.disputeUntil
        ? {
            reason: row.disputeReason,
            note: row.disputeNote,
            at: new Date(row.disputeAt).toISOString(),
            until: new Date(row.disputeUntil).toISOString(),
          }
        : null,
    copy: row.copyStatus ?? null,
  };
}

/** Joriy `recording_retention_days`. */
export async function recordingRetentionDays(
  manager: Pick<EntityManager, 'query'>,
): Promise<number> {
  const [row] = (await manager.query(
    `SELECT retention_days AS days FROM lead.call_recording_setting WHERE id = 1`,
  )) as Array<{ days: number }>;
  return Number(row?.days ?? RECORDING_RETENTION_DEFAULT_DAYS);
}

/**
 * Yozuv kelganda (`recording.ready`): oddiy muddat shu paytdagi sozlama bilan (keyin o‘zgarsa ham eski yozuvga
 * ta’sir qilmaydi — TC3). Qo‘ng‘iroq allaqachon nizoli bo‘lsa — o‘z nusxasi navbatga.
 */
export async function applyRecordingRetention(
  manager: EntityManager,
  callId: string,
): Promise<void> {
  const days = await recordingRetentionDays(manager);
  await manager.query(
    `UPDATE lead.call SET retain_until = recording_ready_at + make_interval(days => $2::int)
      WHERE id = $1 AND recording_ready_at IS NOT NULL`,
    [callId, days],
  );
  await enqueueCopies(manager, [callId]);
}

/** Nizoli, yozuvi bor va o‘chirilmagan qo‘ng‘iroqlar uchun nusxa navbati (bor bo‘lsa — tegmaydi). */
export async function enqueueCopies(
  manager: Pick<EntityManager, 'query'>,
  callIds: string[],
): Promise<void> {
  if (!callIds.length) return;
  await manager.query(
    `INSERT INTO lead.call_recording (call_id)
     SELECT id FROM lead.call
      WHERE id = ANY($1::bigint[]) AND dispute_at IS NOT NULL AND recording_ref IS NOT NULL
        AND recording_ready_at IS NOT NULL AND recording_expired_at IS NULL
     ON CONFLICT (call_id) DO NOTHING`,
    [callIds],
  );
}
