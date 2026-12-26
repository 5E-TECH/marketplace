import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  activePiiTerms,
  isLeadBigintId,
  PII_RETENTION_MAX_DAYS,
  PII_RETENTION_MIN_DAYS,
  PiiRetentionSetInput,
  PiiRetentionSetResult,
  PiiRetentionSettingDto,
  PiiRetentionTerms,
} from '@app/common';

interface SettingRow {
  enabled: boolean;
  leadDays: number | null;
  orderDays: number | null;
  comment: string;
  changedBy: string;
  createdAt: Date;
}

type Queryable = Pick<DataSource, 'query'>;

/**
 * BE-127: shaxsiy ma’lumotni saqlash muddati sozlamasi (superadmin). Jadval faqat qo‘shiladi — amaldagisi oxirgi qator,
 * oldingilari tarix. Hech qachon kiritilmagan bo‘lsa — o‘chiq, muddatlar bo‘sh (ega qarori 2026-12-22; EQ-35).
 */
@Injectable()
export class PiiRetentionSettingService {
  constructor(private readonly db: DataSource) {}

  async state(source: Queryable = this.db): Promise<PiiRetentionSettingDto> {
    const [row] = (await source.query(
      `SELECT enabled, lead_days AS "leadDays", order_days AS "orderDays", comment, changed_by::text AS "changedBy",
              created_at AS "createdAt"
         FROM lead.pii_retention_setting ORDER BY id DESC LIMIT 1`,
    )) as SettingRow[];
    return {
      enabled: row?.enabled ?? false,
      leadRetentionDays: row?.leadDays ?? null,
      orderRetentionDays: row?.orderDays ?? null,
      comment: row?.comment ?? null,
      updatedBy: row?.changedBy ?? null,
      updatedAt: row ? new Date(row.createdAt).toISOString() : null,
    };
  }

  /** Amaldagi muddatlar; o‘chiq — null. */
  async terms(): Promise<PiiRetentionTerms | null> {
    return activePiiTerms(await this.state());
  }

  async set(input: PiiRetentionSetInput): Promise<PiiRetentionSetResult> {
    const errors: string[] = [];
    if (typeof input?.enabled !== 'boolean')
      errors.push('enabled true yoki false bo‘lishi kerak');
    const leadDays = daysOf('leadRetentionDays', input, errors);
    const orderDays = daysOf('orderRetentionDays', input, errors);
    if (input?.enabled === true && leadDays === null && orderDays === null)
      errors.push(
        'enabled: yoqish uchun leadRetentionDays yoki orderRetentionDays kerak',
      );
    const comment = String(input?.comment ?? '').trim();
    if (comment.length < 3 || comment.length > 500)
      errors.push('comment asos majburiy (3–500 belgi)');
    if (errors.length) throw new BadRequestException({ message: errors });
    if (!isLeadBigintId(String(input.actorId ?? '')))
      throw new BadRequestException('Superadmin aniqlanmadi');
    return this.db.transaction(async (m) => {
      // ikki superadmin bir vaqtda: «avvalgi qiymat» aniq bo‘lsin
      await m.query(
        `LOCK TABLE lead.pii_retention_setting IN SHARE ROW EXCLUSIVE MODE`,
      );
      const before = await this.state(m);
      await m.query(
        `INSERT INTO lead.pii_retention_setting (enabled, lead_days, order_days, comment, changed_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [input.enabled, leadDays, orderDays, comment, String(input.actorId)],
      );
      return { before, after: await this.state(m) };
    });
  }
}

function daysOf(
  field: 'leadRetentionDays' | 'orderRetentionDays',
  input: PiiRetentionSetInput,
  errors: string[],
): number | null {
  const value = input?.[field];
  if (value === null) return null;
  if (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= PII_RETENTION_MIN_DAYS &&
    value <= PII_RETENTION_MAX_DAYS
  )
    return value;
  errors.push(
    `${field} null yoki ${PII_RETENTION_MIN_DAYS}–${PII_RETENTION_MAX_DAYS} oralig‘ida butun son (kun)`,
  );
  return null;
}
