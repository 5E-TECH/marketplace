import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  FinanceRepeatShareQuery,
  moneyFromDb,
  RepeatShareStatsDto,
} from '@app/common';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^\d{1,19}$/;

function day(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  const s = String(value);
  const d = new Date(`${s}T00:00:00Z`);
  if (
    !DAY.test(s) ||
    Number.isNaN(d.getTime()) ||
    d.toISOString().slice(0, 10) !== s
  )
    throw new BadRequestException(`${field}: YYYY-MM-DD sana kerak`);
  return s;
}

/**
 * BE-110 (SAYT-5): sotuvchi statistikasi «Takroriy xarid ulushi» — ledgerdan (pul faqat ledgerdan, BE-28 qoidasi).
 * Takroriy xarid jurnallaridagi sotuvchining asl yozuvlari holati bo‘yicha: HOLD, AVAILABLE, REVERSED (qaytarilgan —
 * teskari yozuv bilan). Davr — yetkazilgan kun (Toshkent).
 */
@Injectable()
export class RepeatShareService {
  constructor(private readonly dataSource: DataSource) {}

  async stats(query: FinanceRepeatShareQuery): Promise<RepeatShareStatsDto> {
    const affiliateId = String(query?.affiliateId ?? '');
    if (!ID.test(affiliateId))
      throw new BadRequestException('affiliateId noto‘g‘ri');
    const from = day(query?.from, 'from');
    const to = day(query?.to, 'to');
    if (from && to && from > to)
      throw new BadRequestException('from to dan katta bo‘lmasin');
    const [row] = (await this.dataSource.query(
      `WITH r AS (
         SELECT r.journal_id, r.share_percent, j.occurred_at
           FROM finance.repeat_purchase_share r
           JOIN finance.journal j ON j.id = r.journal_id
          WHERE r.affiliate_id = $1
            AND ($2::date IS NULL OR (j.occurred_at AT TIME ZONE 'Asia/Tashkent')::date >= $2::date)
            AND ($3::date IS NULL OR (j.occurred_at AT TIME ZONE 'Asia/Tashkent')::date <= $3::date))
       SELECT (SELECT count(*) FROM r)::int AS orders,
              COALESCE(SUM(e.amount), 0)::text AS total,
              COALESCE(SUM(e.amount) FILTER (WHERE e.state = 'HOLD'), 0)::text AS hold,
              COALESCE(SUM(e.amount) FILTER (WHERE e.state = 'AVAILABLE'), 0)::text AS available,
              COALESCE(SUM(e.amount) FILTER (WHERE e.state = 'REVERSED'), 0)::text AS reversed,
              (SELECT share_percent::float8 FROM r ORDER BY occurred_at DESC, journal_id DESC LIMIT 1)
                AS "lastSharePercent"
         FROM r
         JOIN finance.ledger_entry e ON e.journal_id = r.journal_id AND e.reverses_entry_id IS NULL
         JOIN finance.account a ON a.id = e.account_id AND a.type = 'AFFILIATE' AND a.owner_id = $1`,
      [affiliateId, from, to],
    )) as Array<Record<string, string | number | null>>;
    return {
      orders: Number(row?.orders ?? 0),
      total: moneyFromDb(String(row?.total ?? '0')),
      hold: moneyFromDb(String(row?.hold ?? '0')),
      available: moneyFromDb(String(row?.available ?? '0')),
      reversed: moneyFromDb(String(row?.reversed ?? '0')),
      lastSharePercent:
        row?.lastSharePercent == null ? null : Number(row.lastSharePercent),
    };
  }
}
