import { OperatorApplication } from '../entities/operator-application.entity';

/** Oxirgi qaror vaqti: yopilgan (rad, qaytarib olish) yoki tasdiqlangan; tekshiruvda — null. */
export const decidedAt = (
  row: Pick<OperatorApplication, 'approvedAt' | 'closedAt'>,
): string | null => iso(row.closedAt ?? row.approvedAt);

export const iso = (at: Date | null): string | null =>
  at ? new Date(at).toISOString() : null;
