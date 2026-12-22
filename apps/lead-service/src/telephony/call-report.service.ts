import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  CALL_REPORT_DEFAULT_DAYS,
  CALL_REPORT_MAX_DAYS,
  CallReportDto,
  CallReportGroup,
  CallReportQueryDto,
} from '@app/common';
import { tashkentDayStart, tashkentParts } from '../lead-schedule';
import { UserNamesClient } from '../user-names.client';
import { CALL_STATS_COLUMNS, callStats, CallStatsRow } from './call-stats';

const DAY_MS = 86_400_000;

const GROUP_KEY: Record<CallReportGroup, string> = {
  [CallReportGroup.NUMBER]: 'c.platform_number',
  [CallReportGroup.DAY]: `to_char(c.requested_at AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD')`,
  [CallReportGroup.OPERATOR]: 'c.operator_id::text',
  [CallReportGroup.CHANNEL]: 'c.channel',
};

const PROVIDER_CHOSEN = 'Raqamni provayder tanlagan';

/**
 * Telefoniya hisoboti (BE-93; TZ TEL-15): davr va kesim bo‘yicha qo‘ng‘iroqlar soni, javob foizi, o‘rtacha davomiylik.
 * Manba va davr filtri — BE-15 `GET /calls` bilan bir xil (`requested_at`, Toshkent kunlari), shuning uchun
 * `totals.calls` = o‘sha ro‘yxatdagi `total`. Jami va kesim bitta so‘rovda (`GROUPING SETS`) — bir-biriga mos.
 */
@Injectable()
export class CallReportService {
  constructor(
    private readonly db: DataSource,
    @Optional() private readonly names?: UserNamesClient,
  ) {}

  async report(
    query: CallReportQueryDto = {},
    now = new Date(),
  ): Promise<CallReportDto> {
    const { from, to } = period(query, now);
    const groupBy = query.groupBy ?? CallReportGroup.NUMBER;
    const params: unknown[] = [tashkentDayStart(from), tashkentDayStart(to, 1)];
    const where = ['c.requested_at >= $1', 'c.requested_at < $2'];
    if (query.operatorId)
      where.push(`c.operator_id = $${params.push(query.operatorId)}`);
    if (query.number)
      where.push(`c.platform_number = $${params.push(query.number)}`);
    const rows = (await this.db.query(
      `SELECT k.key, GROUPING(k.key) = 1 AS total, ${CALL_STATS_COLUMNS}
         FROM lead.call c CROSS JOIN LATERAL (SELECT ${GROUP_KEY[groupBy]} AS key) k
        WHERE ${where.join(' AND ')}
        GROUP BY GROUPING SETS ((k.key), ())
        ORDER BY total DESC, ${groupBy === CallReportGroup.DAY ? '' : 'calls DESC, '}k.key`,
      params,
    )) as Array<CallStatsRow & { key: string | null; total: boolean }>;
    const groups = rows.filter((row) => !row.total);
    const label = await this.labels(
      groupBy,
      groups.map((row) => row.key),
    );
    return {
      from,
      to,
      groupBy,
      totals: callStats(rows.find((row) => row.total)!),
      rows: groups.map((row) => ({
        key: row.key,
        label: label(row.key),
        ...callStats(row),
      })),
    };
  }

  private async labels(
    groupBy: CallReportGroup,
    keys: Array<string | null>,
  ): Promise<(key: string | null) => string> {
    if (groupBy !== CallReportGroup.OPERATOR)
      return (key) => key ?? PROVIDER_CHOSEN;
    const name =
      this.names && keys.length
        ? await this.names.resolve(keys)
        : (id: string) => `#${id}`;
    return (key) => name(String(key));
  }
}

function period(
  query: CallReportQueryDto,
  now: Date,
): { from: string; to: string } {
  const to = query.to ?? tashkentDate(now);
  const from =
    query.from ??
    new Date(Date.parse(to) - (CALL_REPORT_DEFAULT_DAYS - 1) * DAY_MS)
      .toISOString()
      .slice(0, 10);
  if (from > to) throw new BadRequestException('from to dan katta');
  if ((Date.parse(to) - Date.parse(from)) / DAY_MS + 1 > CALL_REPORT_MAX_DAYS)
    throw new BadRequestException(
      `Davr ko‘pi bilan ${CALL_REPORT_MAX_DAYS} kun`,
    );
  return { from, to };
}

/** Toshkent kuni, YYYY-MM-DD. */
export function tashkentDate(at: Date): string {
  const { year, month, day } = tashkentParts(at);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
